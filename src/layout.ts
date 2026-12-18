// Pure page maths: which pages share the screen and where they go. No DOM here.

export type Dir = "rtl" | "ltr";
export type Fit = "page" | "width" | "height" | "original";
export interface Size { w: number; h: number }
/** part: 0 = whole page, 1 / 2 = first / second half in reading order (split wide pages). */
export interface Slice { page: number; part: 0 | 1 | 2 }
export type Frame = Slice[];
export interface Rect { x: number; y: number; w: number; h: number }

/** Sizes are unknown (0) while an archive is still unpacking. */
export const isWide = (p: Size) => p.w > 0 && p.w > p.h * 1.05;

export interface FrameOpts {
  double: boolean;
  coverAlone: boolean;
  splitWide: boolean;
  /** Pages that must stand alone: the reader shifts a spread by adding one here. */
  alone: ReadonlySet<number>;
}

export function buildFrames(pages: readonly Size[], o: FrameOpts): Frame[] {
  const out: Frame[] = [];
  let i = 0;
  while (i < pages.length) {
    const wide = isWide(pages[i]);
    if (wide && o.splitWide && !o.double) {
      out.push([{ page: i, part: 1 }], [{ page: i, part: 2 }]);
      i++;
      continue;
    }
    const single = !o.double || wide || (i === 0 && o.coverAlone) || o.alone.has(i);
    if (single || i + 1 >= pages.length || isWide(pages[i + 1]) || o.alone.has(i + 1)) {
      out.push([{ page: i, part: 0 }]);
      i++;
    } else {
      out.push([{ page: i, part: 0 }, { page: i + 1, part: 0 }]);
      i += 2;
    }
  }
  return out;
}

export function frameOf(frames: readonly Frame[], s: Slice): number {
  const exact = frames.findIndex((f) => f.some((x) => x.page === s.page && x.part === s.part));
  if (exact >= 0) return exact;
  return Math.max(0, frames.findIndex((f) => f.some((x) => x.page === s.page)));
}

/** Region of the page shown by a slice, as fractions. In RTL the right half is read first. */
export function sliceRegion(part: 0 | 1 | 2, dir: Dir): Rect {
  if (part === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const right = (part === 1) === (dir === "rtl");
  return { x: right ? 0.5 : 0, y: 0, w: 0.5, h: 1 };
}

export interface FitOpts { fit: Fit; zoom: number; gap: number; pad: number; upscale: boolean; dpr: number }

/** Places slices (given in reading order) next to each other at equal height, centred in the view. */
export function fitFrame(sizes: readonly Size[], view: Size, dir: Dir, o: FitOpts): { boxes: Rect[]; content: Size } {
  const snap = (v: number) => Math.round(v * o.dpr) / o.dpr; // whole device pixels keep lines sharp
  const ratios = sizes.map((s) => s.w / s.h);
  const sum = ratios.reduce((a, b) => a + b, 0);
  const gaps = o.gap * (sizes.length - 1);
  const W = Math.max(50, view.w - 2 * o.pad), H = Math.max(50, view.h - 2 * o.pad);
  const native = Math.max(...sizes.map((s) => s.h)) / o.dpr;
  const byW = (W - gaps) / sum;
  let h = o.fit === "width" ? byW : o.fit === "height" ? H : o.fit === "original" ? native : Math.min(H, byW);
  if (!o.upscale) h = Math.min(h, native);
  h = snap(h * o.zoom);
  const ws = ratios.map((r) => snap(h * r));
  const total = ws.reduce((a, b) => a + b, 0) + gaps;
  const content = { w: Math.max(view.w, total + 2 * o.pad), h: Math.max(view.h, h + 2 * o.pad) };
  // Do not let rounding alone create a scrollbar-sized overflow.
  if (content.w - view.w < 2) content.w = view.w;
  if (content.h - view.h < 2) content.h = view.h;
  const y = snap((content.h - h) / 2);
  let x = snap((content.w - total) / 2);
  const boxes: Rect[] = new Array(sizes.length);
  const order = sizes.map((_, i) => i);
  if (dir === "rtl") order.reverse();
  for (const i of order) {
    boxes[i] = { x, y, w: ws[i], h };
    x = snap(x + ws[i] + o.gap);
  }
  return { boxes, content };
}

export interface StripOpts {
  percent: number; maxPx: number; gap: number; upscale: boolean; dpr: number;
  /** Multiplies the width chosen by `percent`, like the zoom of single pages. */
  zoom?: number;
  /** Free space left and right, so that a zoomed strip can be dragged sideways. */
  margin?: number;
}

/** Long vertical strip. Unknown sizes borrow the proportions of the known ones. */
export function layoutStrip(pages: readonly Size[], view: Size, o: StripOpts): { boxes: Rect[]; height: number; width: number } {
  const snap = (v: number) => Math.round(v * o.dpr) / o.dpr;
  const known = pages.find((p) => p.w > 0) ?? { w: 2, h: 3 };
  const zoom = o.zoom ?? 1, m = Math.max(0, o.margin ?? 0);
  const ws = pages.map((p) => {
    const s = p.w > 0 ? p : known;
    let w = Math.min((view.w * o.percent) / 100, o.maxPx > 0 ? o.maxPx : Infinity);
    if (!o.upscale) w = Math.min(w, s.w / o.dpr);
    return snap(Math.max(40, w) * zoom);
  });
  // Pages are centred on the widest one, so that a zoomed strip stays one straight column.
  const column = Math.max(view.w, ...ws);
  let y = 0;
  const boxes = pages.map((p, i) => {
    const s = p.w > 0 ? p : known, w = ws[i];
    const h = Math.max(1 / o.dpr, snap((w * s.h) / s.w));
    const b = { x: snap(m + (column - w) / 2), y, w, h };
    y = snap(y + h + o.gap);
    return b;
  });
  return { boxes, height: Math.max(0, y - o.gap), width: column + 2 * m };
}

/** First box whose bottom is below `y`. */
export function boxAt(boxes: readonly Rect[], y: number): number {
  let lo = 0, hi = boxes.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (boxes[m].y + boxes[m].h > y) hi = m;
    else lo = m + 1;
  }
  return Math.max(0, lo);
}

/** Webtoon chapters are made of very tall images. */
export function looksLikeStrip(pages: readonly Size[]): boolean {
  const k = pages.filter((p) => p.w > 0);
  return k.length > 0 && k.filter((p) => p.h / p.w > 2.2).length > k.length / 2;
}

/** `r` shifted by (dx, dy) but kept inside `bounds`; a rectangle larger than the bounds sticks to the top left. */
export function moveRect(r: Rect, dx: number, dy: number, bounds: { left: number; top: number; right: number; bottom: number }): Rect {
  const x = Math.max(bounds.left, Math.min(r.x + dx, bounds.right - r.w));
  const y = Math.max(bounds.top, Math.min(r.y + dy, bounds.bottom - r.h));
  return { x, y, w: r.w, h: r.h };
}
