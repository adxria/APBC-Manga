//! Built-in engine: PP-OCR models (text finder + English reader, ~10 MB) run on the CPU by `rten`.
//! The models are inside the .exe, so this works offline and needs nothing installed.
use super::{Fragment, Image};
use rten::Model;
use rten_tensor::prelude::*;
use rten_tensor::NdTensor;
use std::sync::OnceLock;

static DET: &[u8] = include_bytes!("../../models/det.onnx");
static REC: &[u8] = include_bytes!("../../models/rec_en.onnx");
static CHARS: &str = include_str!("../../models/rec_en.txt");

const REC_H: usize = 48;

struct Engine {
    det: Model,
    rec: Model,
    chars: Vec<&'static str>,
}

fn engine() -> Result<&'static Engine, String> {
    static E: OnceLock<Result<Engine, String>> = OnceLock::new();
    E.get_or_init(|| {
        let load = |b| Model::load_static_slice(b).map_err(|e| format!("The OCR model did not load: {e}"));
        // First dictionary row is the CTC blank; the space is not in the file.
        let mut chars: Vec<&str> = CHARS.split('\n').map(|s| s.trim_end_matches('\r')).collect();
        if chars.last() == Some(&"") {
            chars.pop();
        }
        chars.push(" ");
        Ok(Engine { det: load(DET)?, rec: load(REC)?, chars })
    })
    .as_ref()
    .map_err(|e| e.clone())
}

/// Load the models ahead of time so that the first selection is as fast as the rest.
pub fn warm_up() {
    let px = vec![255u8; 64 * 64 * 4];
    let _ = Image::new(64, 64, &px).and_then(|i| recognize(&i));
}

pub fn recognize(img: &Image) -> Result<Vec<Fragment>, String> {
    let e = engine()?;
    let boxes = find_text(e, img)?;
    let mut out = vec![];
    for b in &boxes {
        let (text, conf) = read_line(e, img, b)?;
        let text = text.trim();
        if conf < 0.5 || text.is_empty() {
            continue;
        }
        out.push(Fragment { text: text.into(), cx: b.cx, cy: b.cy, w: b.hw * 2.0, h: b.hh * 2.0, angle: b.sin.atan2(b.cos), conf });
    }
    Ok(out)
}

// ---------------------------------------------------------------- finding text

/// A rotated rectangle: centre, half sizes, direction of the text.
#[derive(Debug, Clone, Copy)]
struct RBox {
    cx: f32,
    cy: f32,
    hw: f32,
    hh: f32,
    cos: f32,
    sin: f32,
}

fn find_text(e: &Engine, img: &Image) -> Result<Vec<RBox>, String> {
    let long = img.w.max(img.h) as f32;
    let k = if long < 640.0 { 640.0 / long } else { (1280.0 / long).min(1.0) };
    let side = |v: usize| (((v as f32 * k) / 32.0).round() as usize * 32).max(32);
    let (w, h) = (side(img.w), side(img.h));
    let rgb = resample(img, &RBox { cx: img.w as f32 / 2.0, cy: img.h as f32 / 2.0, hw: img.w as f32 / 2.0, hh: img.h as f32 / 2.0, cos: 1.0, sin: 0.0 }, w, h);
    // The models were trained on BGR.
    const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
    const STD: [f32; 3] = [0.229, 0.224, 0.225];
    let mut x = vec![0f32; 3 * w * h];
    for c in 0..3 {
        let (m, s) = (MEAN[c], STD[c]);
        for (d, p) in x[c * w * h..(c + 1) * w * h].iter_mut().zip(rgb.chunks_exact(3)) {
            *d = (p[2 - c] / 255.0 - m) / s;
        }
    }
    let t = NdTensor::from_data([1, 3, h, w], x);
    let out: NdTensor<f32, 4> = e.det.run_one(t.view().into(), None).map_err(|e| e.to_string())?.try_into().map_err(|_| "det: shape")?;
    let map = out.to_vec();
    let (sx, sy) = (img.w as f32 / w as f32, img.h as f32 / h as f32);
    Ok(components(&map, w, h).into_iter().map(|b| scale_box(b, sx, sy)).collect())
}

fn scale_box(b: RBox, sx: f32, sy: f32) -> RBox {
    let (ux, uy) = (b.cos * sx, b.sin * sy);
    let l = ux.hypot(uy);
    let lv = (b.sin * sx).hypot(b.cos * sy);
    RBox { cx: b.cx * sx, cy: b.cy * sy, hw: b.hw * l, hh: b.hh * lv, cos: ux / l, sin: uy / l }
}

/// Connected blobs of the probability map -> rotated boxes, grown to cover whole letters.
fn components(map: &[f32], w: usize, h: usize) -> Vec<RBox> {
    let mut seen = vec![false; w * h];
    let (mut out, mut stack) = (vec![], vec![]);
    for start in 0..w * h {
        if seen[start] || map[start] <= 0.3 {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        let (mut sum, mut pts) = (0f32, vec![]);
        while let Some(i) = stack.pop() {
            sum += map[i];
            let (x, y) = (i % w, i / w);
            pts.push((x as f32 + 0.5, y as f32 + 0.5));
            for ny in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for nx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = ny * w + nx;
                    if !seen[j] && map[j] > 0.3 {
                        seen[j] = true;
                        stack.push(j);
                    }
                }
            }
        }
        if pts.len() < 12 || sum / (pts.len() as f32) < 0.5 {
            continue;
        }
        let mut b = min_rect(&mut pts);
        if b.hw.min(b.hh) < 1.5 {
            continue;
        }
        // Same growth rule the models were trained with: area * ratio / perimeter.
        let grow = 1.6 * (4.0 * b.hw * b.hh) / (4.0 * (b.hw + b.hh));
        b.hw += grow;
        b.hh += grow;
        out.push(b);
    }
    out
}

/// Smallest rectangle around the points, with its axis taken as close to horizontal as possible.
fn min_rect(p: &mut [(f32, f32)]) -> RBox {
    let hull = hull(p);
    let project = |cos: f32, sin: f32| {
        let (mut a, mut b, mut c, mut d) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
        for &(x, y) in &hull {
            let (u, v) = (x * cos + y * sin, y * cos - x * sin);
            (a, b, c, d) = (a.min(u), b.max(u), c.min(v), d.max(v));
        }
        (a - 0.5, b + 0.5, c - 0.5, d + 0.5)
    };
    let area = |(a, b, c, d): (f32, f32, f32, f32)| (b - a) * (d - c);
    let (mut cos, mut sin) = (1.0, 0.0);
    let flat = area(project(1.0, 0.0));
    let mut best = flat;
    for i in 0..hull.len() {
        let (a, b) = (hull[i], hull[(i + 1) % hull.len()]);
        let mut t = (b.1 - a.1).atan2(b.0 - a.0);
        let q = std::f32::consts::FRAC_PI_2;
        t -= (t / q).round() * q;
        let s = area(project(t.cos(), t.sin()));
        if s < best {
            (best, cos, sin) = (s, t.cos(), t.sin());
        }
    }
    // Straight text stays straight: tiny tilts and round blobs are noise.
    if sin.abs() < 0.05 || best > flat * 0.9 {
        (cos, sin) = (1.0, 0.0);
    }
    let (a, b, c, d) = project(cos, sin);
    let (u, v) = ((a + b) / 2.0, (c + d) / 2.0);
    RBox { cx: u * cos - v * sin, cy: u * sin + v * cos, hw: (b - a) / 2.0, hh: (d - c) / 2.0, cos, sin }
}

fn hull(p: &mut [(f32, f32)]) -> Vec<(f32, f32)> {
    p.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let cross = |o: (f32, f32), a: (f32, f32), b: (f32, f32)| (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0);
    let mut h: Vec<(f32, f32)> = vec![];
    for pass in 0..2 {
        let base = h.len();
        let mut add = |q: (f32, f32)| {
            while h.len() >= base + 2 && cross(h[h.len() - 2], h[h.len() - 1], q) <= 0.0 {
                h.pop();
            }
            h.push(q);
        };
        if pass == 0 {
            p.iter().for_each(|&q| add(q));
        } else {
            p.iter().rev().for_each(|&q| add(q));
        }
        h.pop();
    }
    if h.is_empty() {
        h.extend(p.first());
    }
    h
}

// ---------------------------------------------------------------- reading a line

fn read_line(e: &Engine, img: &Image, b: &RBox) -> Result<(String, f32), String> {
    let w = ((REC_H as f32 * b.hw / b.hh).ceil() as usize).clamp(16, 3200);
    let rgb = resample(img, b, w, REC_H);
    let full = w.max(320);
    let mut x = vec![0f32; 3 * REC_H * full];
    for c in 0..3 {
        for y in 0..REC_H {
            for i in 0..w {
                x[(c * REC_H + y) * full + i] = rgb[(y * w + i) * 3 + 2 - c] / 127.5 - 1.0;
            }
        }
    }
    let t = NdTensor::from_data([1, 3, REC_H, full], x);
    let out: NdTensor<f32, 3> = e.rec.run_one(t.view().into(), None).map_err(|e| e.to_string())?.try_into().map_err(|_| "rec: shape")?;
    let classes = out.shape()[2];
    let data = out.to_vec();
    let (mut s, mut prev, mut sum, mut n) = (String::new(), 0, 0f32, 0);
    for step in data.chunks_exact(classes) {
        let (k, p) = step.iter().copied().enumerate().fold((0, f32::MIN), |a, b| if b.1 > a.1 { b } else { a });
        if k != prev && k > 0 {
            if let Some(c) = e.chars.get(k) {
                s.push_str(c);
                sum += p;
                n += 1;
            }
        }
        prev = k;
    }
    Ok((s, if n > 0 { sum / n as f32 } else { 0.0 }))
}

/// Cut a (rotated) rectangle out and scale it to w×h RGB. Shrinking averages several samples.
fn resample(img: &Image, b: &RBox, w: usize, h: usize) -> Vec<f32> {
    let (stepx, stepy) = (2.0 * b.hw / w as f32, 2.0 * b.hh / h as f32);
    let (nx, ny) = ((stepx.ceil() as usize).clamp(1, 6), (stepy.ceil() as usize).clamp(1, 6));
    let norm = 1.0 / (nx * ny) as f32;
    let mut out = vec![0f32; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let px = &mut out[(y * w + x) * 3..][..3];
            for sy in 0..ny {
                for sx in 0..nx {
                    let u = (x as f32 + (sx as f32 + 0.5) / nx as f32) * stepx - b.hw;
                    let v = (y as f32 + (sy as f32 + 0.5) / ny as f32) * stepy - b.hh;
                    bilinear(img, b.cx + u * b.cos - v * b.sin, b.cy + u * b.sin + v * b.cos, norm, px);
                }
            }
        }
    }
    out
}

#[inline]
fn bilinear(img: &Image, x: f32, y: f32, k: f32, out: &mut [f32]) {
    let (x, y) = ((x - 0.5).clamp(0.0, (img.w - 1) as f32), (y - 0.5).clamp(0.0, (img.h - 1) as f32));
    let (x0, y0) = (x as usize, y as usize);
    let (fx, fy) = (x - x0 as f32, y - y0 as f32);
    let (x1, y1) = ((x0 + 1).min(img.w - 1), (y0 + 1).min(img.h - 1));
    for (xx, yy, f) in [(x0, y0, (1.0 - fx) * (1.0 - fy)), (x1, y0, fx * (1.0 - fy)), (x0, y1, (1.0 - fx) * fy), (x1, y1, fx * fy)] {
        let p = &img.data[(yy * img.w + xx) * 4..][..3];
        for c in 0..3 {
            out[c] += p[c] as f32 * f * k;
        }
    }
}
