//! Chrome Screen AI: the offline OCR library that Google ships as a Chrome component.
//!
//! It is proprietary, so it is never bundled: we use the copy Chrome already downloaded, or one
//! fetched from Google's public package server at the user's request. The library has a C++ ABI
//! meant only for Chrome (see services/screen_ai in Chromium), so it lives in a separate helper
//! process: if a new version changes something and crashes, the reader just falls back.
use super::{Fragment, Image};
use serde::{Deserialize, Serialize};
use std::{
    ffi::{c_char, c_void, CStr},
    fs,
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};

#[cfg(windows)]
pub const LIB: &str = "chrome_screen_ai.dll";
#[cfg(not(windows))]
pub const LIB: &str = "libchromescreenai.so";

pub const WORKER_ARG: &str = "--screenai-worker";
pub const PACKAGE_URL: &str = "https://chrome-infra-packages.appspot.com/dl/chromium/third_party/screen-ai/windows-amd64/+/latest";
const MAGIC: &[u8; 8] = b"APBCocr1";

// ---------------------------------------------------------------- finding the library

/// Newest usable copy: our own download first, then Chrome-family profiles.
pub fn find(own: &Path) -> Option<PathBuf> {
    let mut roots = vec![own.to_path_buf()];
    if let Some(l) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        for b in ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Dev", "Google/Chrome SxS", "Chromium"] {
            roots.push(l.join(b).join("User Data").join("screen_ai"));
        }
    }
    roots.iter().find_map(|r| find_in(r))
}

fn find_in(root: &Path) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = fs::read_dir(root).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort_by(|a, b| crate::natural::cmp(&b.to_string_lossy(), &a.to_string_lossy()));
    dirs.insert(0, root.to_path_buf());
    dirs.into_iter().find(|d| d.join(LIB).is_file())
}

/// Unpack the downloaded package (a ZIP with a `resources` folder) into `dest`.
pub fn install(zip: &Path, dest: &Path) -> Result<PathBuf, String> {
    let f = fs::File::open(zip).map_err(|e| e.to_string())?;
    let mut z = zip::ZipArchive::new(f).map_err(|_| "The wrong file was downloaded: Google's server returned an error".to_string())?;
    let tmp = dest.with_extension("new");
    let _ = fs::remove_dir_all(&tmp);
    z.extract(&tmp).map_err(|e| e.to_string())?;
    let lib = find_in(&tmp).ok_or("The package does not contain Screen AI")?;
    let rel = lib.strip_prefix(&tmp).unwrap().to_path_buf();
    let _ = fs::remove_dir_all(dest);
    fs::rename(&tmp, dest).map_err(|e| e.to_string())?;
    Ok(dest.join(rel))
}

// ---------------------------------------------------------------- client side

struct Worker {
    child: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<Reply>,
    dir: PathBuf,
}
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Serialize, Deserialize)]
enum Reply {
    Ready,
    Text(Vec<Fragment>),
    Error(String),
}

#[derive(Default)]
pub struct ScreenAi {
    worker: Mutex<Option<Worker>>,
}

impl ScreenAi {
    /// `exe` is this very program; it becomes the helper when started with WORKER_ARG.
    pub fn recognize(&self, exe: &Path, dir: &Path, img: &Image) -> Result<Vec<Fragment>, String> {
        let mut slot = self.worker.lock().unwrap();
        if slot.as_ref().is_some_and(|w| w.dir != dir) {
            *slot = None;
        }
        if slot.is_none() {
            *slot = Some(start(exe, dir)?);
        }
        let r = ask(slot.as_mut().unwrap(), img);
        if r.is_err() {
            *slot = None; // Start clean next time.
        }
        r
    }
    pub fn warm_up(&self, exe: &Path, dir: &Path) -> Result<(), String> {
        let px = vec![255u8; 64 * 64 * 4];
        self.recognize(exe, dir, &Image::new(64, 64, &px)?).map(|_| ())
    }
    pub fn stop(&self) {
        *self.worker.lock().unwrap() = None;
    }
}

fn start(exe: &Path, dir: &Path) -> Result<Worker, String> {
    let mut cmd = Command::new(exe);
    cmd.arg(WORKER_ARG).arg(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // no console window
    let mut child = cmd.spawn().map_err(|e| format!("Screen AI did not start: {e}"))?;
    let stdin = child.stdin.take().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        while let Ok(r) = read_reply(&mut out) {
            if tx.send(r).is_err() {
                break;
            }
        }
    });
    let w = Worker { child, stdin, rx, dir: dir.into() };
    match w.rx.recv_timeout(Duration::from_secs(30)) {
        Ok(Reply::Ready) => Ok(w),
        Ok(Reply::Error(e)) => Err(e),
        _ => Err("Screen AI did not respond at start".into()),
    }
}

fn ask(w: &mut Worker, img: &Image) -> Result<Vec<Fragment>, String> {
    let send = |s: &mut ChildStdin| -> std::io::Result<()> {
        s.write_all(&(img.w as u32).to_le_bytes())?;
        s.write_all(&(img.h as u32).to_le_bytes())?;
        s.write_all(img.data)?;
        s.flush()
    };
    send(&mut w.stdin).map_err(|_| "Screen AI crashed")?;
    match w.rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Reply::Text(t)) => Ok(t),
        Ok(Reply::Error(e)) => Err(e),
        _ => Err("Screen AI crashed or froze".into()),
    }
}

/// The library may print to stdout; skip until our marker.
fn read_reply(r: &mut impl Read) -> std::io::Result<Reply> {
    let mut win = [0u8; 8];
    r.read_exact(&mut win)?;
    while &win != MAGIC {
        win.rotate_left(1);
        r.read_exact(&mut win[7..])?;
    }
    let mut len = [0u8; 4];
    r.read_exact(&mut len)?;
    let mut b = vec![0; u32::from_le_bytes(len).min(64 << 20) as usize];
    r.read_exact(&mut b)?;
    serde_json::from_slice(&b).map_err(std::io::Error::other)
}

fn write_reply(r: &Reply) -> std::io::Result<()> {
    let b = serde_json::to_vec(r)?;
    let mut o = std::io::stdout().lock();
    o.write_all(MAGIC)?;
    o.write_all(&(b.len() as u32).to_le_bytes())?;
    o.write_all(&b)?;
    o.flush()
}

// ---------------------------------------------------------------- helper process

/// Memory layout of Skia's SkBitmap as the library expects it.
#[repr(C)]
struct SkBitmap {
    pixel_ref: *mut c_void,
    pixels: *const u8,
    row_bytes: usize,
    color_space: *mut c_void,
    color_type: i32,
    alpha_type: i32,
    width: i32,
    height: i32,
    reserved: [usize; 4],
}

static MODEL_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

fn model_file(name: *const c_char) -> Option<PathBuf> {
    let rel = unsafe { CStr::from_ptr(name) }.to_str().ok()?;
    let p = MODEL_DIR.lock().ok()?.as_ref()?.join(rel);
    p.is_file().then_some(p)
}
extern "C" fn file_size(name: *const c_char) -> u32 {
    model_file(name).and_then(|p| fs::metadata(p).ok()).map(|m| m.len() as u32).unwrap_or(0)
}
extern "C" fn file_content(name: *const c_char, size: u32, buf: *mut u8) {
    if let Some(d) = model_file(name).and_then(|p| fs::read(p).ok()) {
        unsafe { std::ptr::copy_nonoverlapping(d.as_ptr(), buf, d.len().min(size as usize)) }
    }
}

/// Entry point of the helper process. Never returns to the normal program.
pub fn worker_main(dir: &str) -> i32 {
    match unsafe { worker(Path::new(dir)) } {
        Ok(()) => 0,
        Err(e) => {
            let _ = write_reply(&Reply::Error(e));
            1
        }
    }
}

unsafe fn worker(dir: &Path) -> Result<(), String> {
    type Perform = unsafe extern "C" fn(*const SkBitmap, *mut u32) -> *mut u8;
    let bad = |e: libloading::Error| format!("This Screen AI version is not compatible: {e}");
    *MODEL_DIR.lock().unwrap() = Some(dir.to_path_buf());
    let lib = libloading::Library::new(dir.join(LIB)).map_err(bad)?;
    let set_files: libloading::Symbol<unsafe extern "C" fn(extern "C" fn(*const c_char) -> u32, extern "C" fn(*const c_char, u32, *mut u8))> =
        lib.get(b"SetFileContentFunctions\0").map_err(bad)?;
    let init: libloading::Symbol<unsafe extern "C" fn() -> bool> = lib.get(b"InitOCRUsingCallback\0").map_err(bad)?;
    let perform: libloading::Symbol<Perform> = lib.get(b"PerformOCR\0").map_err(bad)?;
    let free: libloading::Symbol<unsafe extern "C" fn(*mut u8)> = lib.get(b"FreeLibraryAllocatedCharArray\0").map_err(bad)?;
    set_files(file_size, file_content);
    if !init() {
        return Err("Screen AI could not load its models".into());
    }
    if let Ok(light) = lib.get::<unsafe extern "C" fn(bool)>(b"SetOCRLightMode\0") {
        light(false);
    }
    let _ = write_reply(&Reply::Ready);

    let mut input = std::io::stdin().lock();
    loop {
        let mut head = [0u8; 8];
        if input.read_exact(&mut head).is_err() {
            return Ok(()); // The reader has closed.
        }
        let w = u32::from_le_bytes(head[..4].try_into().unwrap()) as usize;
        let h = u32::from_le_bytes(head[4..].try_into().unwrap()) as usize;
        let mut px = vec![0u8; w * h * 4];
        input.read_exact(&mut px).map_err(|e| e.to_string())?;
        let bmp = SkBitmap {
            pixel_ref: std::ptr::null_mut(),
            pixels: px.as_ptr(),
            row_bytes: w * 4,
            color_space: std::ptr::null_mut(),
            color_type: 4, // kRGBA_8888
            alpha_type: 1, // kOpaque
            width: w as i32,
            height: h as i32,
            reserved: [0; 4],
        };
        let mut len = 0u32;
        let p = perform(&bmp, &mut len);
        let reply = if p.is_null() {
            Reply::Text(vec![])
        } else {
            let t = parse_annotation(std::slice::from_raw_parts(p, len as usize));
            free(p);
            Reply::Text(t)
        };
        write_reply(&reply).map_err(|e| e.to_string())?;
    }
}

// ---------------------------------------------------------------- result: VisualAnnotation protobuf

enum Val<'a> {
    Int(u64),
    Bytes(&'a [u8]),
    F32(f32),
}

/// Iterate protobuf fields; stops quietly at anything malformed.
fn fields(mut b: &[u8]) -> impl Iterator<Item = (u32, Val<'_>)> {
    fn varint(b: &mut &[u8]) -> Option<u64> {
        let mut v = 0u64;
        for s in 0..10 {
            let (&x, rest) = b.split_first()?;
            *b = rest;
            v |= ((x & 0x7f) as u64) << (7 * s);
            if x < 0x80 {
                return Some(v);
            }
        }
        None
    }
    std::iter::from_fn(move || {
        let key = varint(&mut b)?;
        let val = match key & 7 {
            0 => Val::Int(varint(&mut b)?),
            2 => {
                let n = varint(&mut b)? as usize;
                let (a, rest) = b.split_at_checked(n)?;
                b = rest;
                Val::Bytes(a)
            }
            5 => {
                let (a, rest) = b.split_at_checked(4)?;
                b = rest;
                Val::F32(f32::from_le_bytes(a.try_into().ok()?))
            }
            1 => {
                b = b.get(8..)?;
                Val::Int(0)
            }
            _ => return None,
        };
        Some(((key >> 3) as u32, val))
    })
}

fn parse_annotation(b: &[u8]) -> Vec<Fragment> {
    let mut out = vec![];
    for (n, v) in fields(b) {
        let (2, Val::Bytes(line)) = (n, v) else { continue };
        let mut f = Fragment { text: String::new(), cx: 0.0, cy: 0.0, w: 0.0, h: 0.0, angle: 0.0, conf: 1.0 };
        for (n, v) in fields(line) {
            match (n, v) {
                (2, Val::Bytes(r)) => {
                    let (mut q, mut angle) = ([0f32; 4], 0f32);
                    for (n, v) in fields(r) {
                        match (n, v) {
                            (1..=4, Val::Int(i)) => q[n as usize - 1] = i as i64 as i32 as f32,
                            (5, Val::F32(a)) => angle = a,
                            _ => {}
                        }
                    }
                    // x,y is the top-left corner, rotated around itself by `angle` degrees.
                    let (s, c) = angle.to_radians().sin_cos();
                    (f.w, f.h, f.angle) = (q[2], q[3], angle.to_radians());
                    f.cx = q[0] + q[2] / 2.0 * c - q[3] / 2.0 * s;
                    f.cy = q[1] + q[2] / 2.0 * s + q[3] / 2.0 * c;
                }
                (3, Val::Bytes(t)) => f.text = String::from_utf8_lossy(t).trim().to_string(),
                (10, Val::F32(c)) => f.conf = c,
                _ => {}
            }
        }
        if !f.text.is_empty() {
            out.push(f);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layout_and_proto() {
        assert_eq!(std::mem::offset_of!(SkBitmap, color_type), 32);
        assert_eq!(std::mem::offset_of!(SkBitmap, height), 44);
        // lines { bounding_box { x:10 y:20 width:30 height:8 } utf8_string:"HI" confidence:0.5 }
        let rect = [8, 10, 16, 20, 24, 30, 32, 8];
        let mut line = vec![0x12, 8];
        line.extend(rect);
        line.extend([0x1a, 2, b'H', b'I', 0x55]);
        line.extend(0.5f32.to_le_bytes());
        let mut msg = vec![0x12, line.len() as u8];
        msg.extend(&line);
        let f = parse_annotation(&msg);
        assert_eq!(f, vec![Fragment { text: "HI".into(), cx: 25.0, cy: 24.0, w: 30.0, h: 8.0, angle: 0.0, conf: 0.5 }]);
        assert!(parse_annotation(&msg[..9]).is_empty());
    }
}
