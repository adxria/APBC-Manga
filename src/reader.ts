// The reading surface: single pages, spreads and the long strip.
import type { BookInfo, PageMeta } from "./backend.ts";
import { boxAt, buildFrames, fitFrame, frameOf, isWide, layoutStrip, type Frame, type Rect, type Size, type Slice } from "./layout.ts";
import { PageBox, Renderer, type PageSource } from "./renderer.ts";
import type { CropPart } from "./render.worker.ts";
import { settings, type ViewSettings } from "./settings.ts";

interface Stage { index: number; el: HTMLElement; inner: HTMLElement; boxes: PageBox[] }

export interface ReaderEvents {
  /** Position or page count changed. */
  moved(): void;
  /** The reader tries to go past the first (-1) or last (1) page. */
  edge(dir: 1 | -1): void;
  /** Click outside of the page-turning zones. */
  tap(): void;
}

export class Reader {
  readonly el = document.createElement("div");
  readonly renderer = new Renderer();
  book?: BookInfo;
  pages: PageMeta[] = [];
  view: ViewSettings = { ...settings.view };
  alone = new Set<number>();
  zoom = 1;

  private frames: Frame[] = [];
  private frame = 0;
  private at: Slice = { page: 0, part: 0 };
  private stages = new Map<number, Stage>();
  /** `cw`: the view width the strip was last laid out for. */
  private strip?: { el: HTMLElement; inner: HTMLElement; rects: Rect[]; boxes: Map<number, PageBox>; foot: HTMLElement; cw: number };
  private size: Size = { w: 1, h: 1 };
  private running: Animation[] = [];
  private relayoutTimer = 0;
  private zoomTimer = 0;
  private glide = { el: null as HTMLElement | null, x: 0, y: 0, raf: 0 };
  private restoring = false;
  private ended = false;

  constructor(private on: ReaderEvents) {
    this.el.className = "reader";
    this.el.tabIndex = -1;
    new ResizeObserver(() => this.resized()).observe(this.el);
    // Moving the window to a monitor with another scale changes devicePixelRatio without a resize.
    const watch = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => (this.relayout(), watch()), { once: true });
    watch();
    this.renderer.onSize = (page, w, h) => this.sizeKnown(page, w, h);
    this.bindMouse();
  }

  // ---------------------------------------------------------- book

  open(book: BookInfo, pages: PageMeta[], start: number, view: ViewSettings, alone: number[], source?: PageSource) {
    this.close();
    this.book = book;
    this.pages = pages.map((p) => ({ ...p }));
    this.view = { ...view };
    this.alone = new Set(alone);
    this.zoom = 1;
    this.at = { page: Math.min(Math.max(0, start), pages.length - 1), part: 0 };
    this.renderer.setBook(book, source);
    this.rebuild();
  }
  close() {
    this.clear();
    this.book = undefined;
    this.pages = [];
    this.frames = [];
  }
  /** Sizes arriving while an archive unpacks. */
  updateSizes(sizes: [number, number][]) {
    let changed = false;
    sizes.forEach(([w, h], i) => {
      const p = this.pages[i];
      if (p && w && (p.w !== w || p.h !== h)) (p.w = w), (p.h = h), (changed = true);
    });
    if (changed) this.later();
  }
  private sizeKnown(page: number, w: number, h: number) {
    const p = this.pages[page];
    // PDF and rotated photos: proportions decide, not exact pixels.
    if (!p || (p.w && Math.abs(p.w / p.h - w / h) < 0.004)) return;
    p.w = w;
    p.h = h;
    this.later();
  }
  private later() {
    clearTimeout(this.relayoutTimer);
    this.relayoutTimer = window.setTimeout(() => this.rebuild(), 30);
  }

  // ---------------------------------------------------------- position

  get isStrip() {
    return this.view.mode === "strip";
  }
  get isDouble() {
    return this.view.mode === "double" || (this.view.mode === "auto" && this.size.w > this.size.h * 1.15);
  }
  get page() {
    return this.at.page;
  }
  /** Pages on screen now, as "12" or "12–13". */
  get label() {
    const f = this.isStrip ? [this.at] : (this.frames[this.frame] ?? [this.at]);
    const n = f.map((s) => s.page + 1);
    return n.length > 1 ? `${n[0]}–${n[n.length - 1]}` : `${n[0]}`;
  }
  /** Pages run right to left; a strip has no direction. */
  get rtl() {
    return !this.isStrip && this.view.dir === "rtl";
  }
  get atEnd() {
    if (!this.isStrip) return this.frame >= this.frames.length - 1;
    const s = this.strip, last = s?.rects[s.rects.length - 1];
    return !!last && s.el.scrollTop + s.el.clientHeight >= last.y + last.h - 4;
  }

  goto(page: number, animate = false) {
    page = Math.min(Math.max(0, page), this.pages.length - 1);
    this.at = { page, part: 0 };
    if (this.isStrip) {
      const s = this.strip!;
      this.stopGlide();
      s.el.scrollTo({ top: s.rects[page]?.y ?? 0, behavior: animate ? "smooth" : "instant" });
      this.stripScrolled();
      this.on.moved();
    } else this.flipTo(frameOf(this.frames, { page, part: isWide(this.pages[page]) ? 1 : 0 }), animate, "start");
  }
  /** One step in reading order. */
  turn(d: 1 | -1) {
    if (!this.book) return;
    if (this.isStrip) return this.scrollScreen(d);
    const t = this.frame + d;
    if (t < 0 || t >= this.frames.length) return this.on.edge(d);
    this.flipTo(t, true, d < 0 && settings.flip.startAtEnd ? "end" : "start");
  }
  /** Physical direction: in RTL the left side is the next page. */
  side(d: "left" | "right") {
    this.turn((d === "left") === (this.view.dir === "rtl") ? 1 : -1);
  }
  /** Space: go down the page first, then to the next one. */
  stepScreen(d: 1 | -1) {
    if (this.isStrip) return this.scrollScreen(d);
    const s = this.stages.get(this.frame)?.el;
    if (s && this.canScroll(s, d)) this.glideBy(0, d * s.clientHeight * (settings.flip.step / 100));
    else this.turn(d);
  }
  scrollLines(d: 1 | -1) {
    const s = this.scroller;
    if (!s) return;
    if (!this.canScroll(s, d)) return this.isStrip ? this.on.edge(d) : undefined;
    this.glideBy(0, d * 140);
  }
  private scrollScreen(d: 1 | -1) {
    const s = this.strip!.el;
    if (!this.canScroll(s, d)) return this.on.edge(d);
    this.glideBy(0, d * s.clientHeight * (settings.flip.step / 100));
  }
  private get scroller() {
    return this.isStrip ? this.strip?.el : this.stages.get(this.frame)?.el;
  }
  private canScroll(s: HTMLElement, d: number) {
    const y = this.glide.el === s ? this.glide.y : s.scrollTop;
    const l = this.limits(s);
    return d > 0 ? y < l.y1 - 2 : y > l.y0 + 2;
  }
  /**
   * How far keys and the wheel may scroll. A zoomed spread has free space around it for dragging;
   * reading stops at the edges of the pages so that the next turn is not delayed by empty space.
   */
  private limits(s: HTMLElement) {
    const maxX = s.scrollWidth - s.clientWidth, maxY = s.scrollHeight - s.clientHeight;
    const st = this.isStrip ? undefined : [...this.stages.values()].find((x) => x.el === s);
    if (!st) return { x0: 0, x1: maxX, y0: 0, y1: maxY };
    const b = bounds(st.boxes);
    const fit = (lo: number, len: number, view: number, max: number): [number, number] => {
      const a = len <= view ? lo + len / 2 - view / 2 : lo, z = len <= view ? a : lo + len - view;
      return [Math.min(Math.max(0, a), max), Math.min(Math.max(0, z), max)];
    };
    const [x0, x1] = fit(b.x, b.w, s.clientWidth, maxX), [y0, y1] = fit(b.y, b.h, s.clientHeight, maxY);
    return { x0, x1, y0, y1 };
  }

  // ---------------------------------------------------------- smooth scrolling

  private glideBy(dx: number, dy: number) {
    const s = this.scroller;
    if (!s) return;
    const g = this.glide;
    if (g.el !== s) Object.assign(g, { el: s, x: s.scrollLeft, y: s.scrollTop });
    // Never jump: from outside the limits, only movement back towards them is clamped.
    const l = this.limits(s), cx = s.scrollLeft, cy = s.scrollTop;
    g.x = Math.min(Math.max(Math.min(l.x0, cx), g.x + dx), Math.max(l.x1, cx));
    g.y = Math.min(Math.max(Math.min(l.y0, cy), g.y + dy), Math.max(l.y1, cy));
    if (settings.flip.anim === "none") {
      s.scrollTo({ left: g.x, top: g.y, behavior: "instant" });
      return this.stopGlide();
    }
    if (g.raf) return;
    let last = performance.now(), y = s.scrollTop, x = s.scrollLeft;
    const tick = (t: number) => {
      const k = 1 - Math.exp(-(t - last) / 55); // same feel at 60 and 165 Hz
      last = t;
      y += (g.y - y) * k;
      x += (g.x - x) * k;
      const done = Math.abs(g.y - y) < 0.6 && Math.abs(g.x - x) < 0.6;
      s.scrollTo({ left: done ? g.x : x, top: done ? g.y : y, behavior: "instant" });
      g.raf = done ? 0 : requestAnimationFrame(tick);
      if (done) g.el = null;
    };
    g.raf = requestAnimationFrame(tick);
  }
  private stopGlide() {
    cancelAnimationFrame(this.glide.raf);
    this.glide.raf = 0;
    this.glide.el = null;
  }

  // ---------------------------------------------------------- layout

  /** Settings changed: what depends on them is decided by a full rebuild, which is cheap. */
  rebuild() {
    clearTimeout(this.relayoutTimer);
    if (!this.book || !this.pages.length) return;
    this.measure();
    this.el.style.filter = filterCss();
    this.el.style.setProperty("--page-bg", settings.look.invert ? "#000" : "#fff");
    if (this.isStrip) {
      for (const s of this.stages.values()) this.dropStage(s);
      this.stages.clear();
      this.buildStrip();
    } else {
      this.dropStrip();
      this.frames = buildFrames(this.pages, { double: this.isDouble, coverAlone: settings.view.coverAlone, splitWide: settings.view.splitWide, alone: this.alone });
      this.frame = frameOf(this.frames, this.at);
      this.at = { ...this.frames[this.frame][0] };
      this.finishFlip();
      const keep = this.stages.get(this.frame);
      const same = keep && sameSlices(keep.boxes, this.frames[this.frame]);
      for (const [i, s] of this.stages) if (!(same && i === this.frame)) this.dropStage(s), this.stages.delete(i);
      this.ensureStages();
    }
    this.on.moved();
  }
  /** Colours, quality, direction: boxes must be created anew. */
  redraw() {
    this.keepPlace(() => {
      this.clear();
      this.rebuild();
    });
  }
  private keepPlace(f: () => void) {
    const s = this.strip, at = s ? this.stripAnchor() : null;
    // A zoomed page keeps the point in the middle of the view, e.g. when the sidebar opens.
    const st = s ? undefined : this.stages.get(this.frame);
    // The view has already changed size when this runs: its middle is taken from the old size.
    const mid = st && this.zoom !== 1 ? middleOf(st, this.size) : null;
    f();
    if (at && this.strip) this.strip.el.scrollTop = this.yOf(at);
    const now = mid && this.stages.get(this.frame);
    const b = now && now.boxes.find((x) => x.el.dataset.key === mid.key);
    if (now && b) now.el.scrollTo({ left: b.rect.x + b.rect.w * mid.fx - now.el.clientWidth / 2, top: b.rect.y + b.rect.h * mid.fy - now.el.clientHeight / 2, behavior: "instant" });
  }
  private clear() {
    this.stopGlide();
    this.finishFlip();
    for (const s of this.stages.values()) this.dropStage(s);
    this.stages.clear();
    this.dropStrip();
  }
  private measure() {
    this.size = { w: Math.max(1, this.el.clientWidth), h: Math.max(1, this.el.clientHeight) };
  }
  private resized() {
    const { w, h } = this.size;
    if (!this.el.clientWidth || (w === this.el.clientWidth && h === this.el.clientHeight)) return;
    this.relayout();
  }
  relayout() {
    if (!this.book) return;
    this.stopGlide();
    this.keepPlace(() => this.rebuild());
  }

  // ---------------------------------------------------------- pages and spreads

  private makeStage(i: number): Stage {
    const el = document.createElement("div"), inner = document.createElement("div");
    el.className = "stage";
    inner.className = "inner";
    el.append(inner);
    const boxes = this.frames[i].map((s) => new PageBox(this.renderer, s, this.view.dir, settings.look.quality, this.pages[s.page]));
    inner.append(...boxes.map((b) => b.el));
    const st = { index: i, el, inner, boxes };
    el.addEventListener("scroll", () => this.paintStage(st, 0), { passive: true });
    this.el.append(el);
    this.stages.set(i, st);
    this.placeStage(st);
    this.startScroll(st, "start");
    return st;
  }
  private placeStage(st: Stage) {
    const whole = this.pages.find((p) => p.w > 0) ?? { w: 2, h: 3 };
    const sizes = st.boxes.map((b) => {
      const p = this.pages[b.slice.page], s = p.w > 0 ? p : whole;
      return { w: b.slice.part ? s.w / 2 : s.w, h: s.h };
    });
    const v = settings.view;
    const r = fitFrame(sizes, this.size, this.view.dir, { fit: this.view.fit, zoom: this.zoom, gap: v.gap, pad: v.pad, upscale: v.upscale, dpr: devicePixelRatio });
    // Zoomed in or out, the page can be dragged anywhere until its edge reaches the middle.
    const mx = this.zoom === 1 ? 0 : Math.round(this.size.w / 2), my = this.zoom === 1 ? 0 : Math.round(this.size.h / 2);
    st.inner.style.width = r.content.w + 2 * mx + "px";
    st.inner.style.height = r.content.h + 2 * my + "px";
    st.boxes.forEach((b, i) => b.place({ ...r.boxes[i], x: r.boxes[i].x + mx, y: r.boxes[i].y + my }));
  }
  /** Show the corner where reading starts (or ends): top right in RTL, top left in LTR. */
  private startScroll(st: Stage, where: "start" | "end") {
    const l = this.limits(st.el);
    const right = (this.view.dir === "rtl") === (where === "start");
    st.el.scrollTo({ left: right ? l.x1 : l.x0, top: where === "start" ? l.y0 : l.y1, behavior: "instant" });
  }
  private paintStage(st: Stage, prio: number) {
    const m = 300, s = st.el;
    for (const b of st.boxes) b.show({ x: s.scrollLeft - b.rect.x - m, y: s.scrollTop - b.rect.y - m, w: this.size.w + 2 * m, h: this.size.h + 2 * m }, prio);
  }
  /** Current frame plus neighbours, already drawn, so that turning a page shows it at once. */
  private ensureStages() {
    const order = [0, 1, -1, 2];
    const want = new Set(order.map((d) => this.frame + d).filter((i) => i >= 0 && i < this.frames.length));
    for (const [i, s] of this.stages) if (!want.has(i)) this.dropStage(s), this.stages.delete(i);
    for (const i of want) {
      const fresh = !this.stages.has(i);
      const st = this.stages.get(i) ?? this.makeStage(i);
      if (!fresh) this.placeStage(st);
      st.el.classList.toggle("current", i === this.frame);
      st.el.inert = i !== this.frame;
      this.paintStage(st, i === this.frame ? 0 : 1 + Math.abs(i - this.frame));
    }
    const ahead: number[] = [];
    for (let k = 3; k < 3 + settings.flip.ahead; k++) this.frames[this.frame + k]?.forEach((s) => ahead.push(s.page));
    this.renderer.prefetch([...new Set(ahead)]);
  }
  private dropStage(s: Stage) {
    s.boxes.forEach((b) => b.destroy());
    s.el.remove();
  }
  private flipTo(i: number, animate: boolean, where: "start" | "end") {
    i = Math.min(Math.max(0, i), this.frames.length - 1);
    this.finishFlip();
    this.stopGlide();
    const from = this.frame, old = this.stages.get(from);
    const st = this.stages.get(i) ?? this.makeStage(i);
    this.startScroll(st, where);
    this.frame = i;
    this.at = { ...this.frames[i][0] };
    const { anim, ms } = settings.flip;
    if (animate && old && i !== from && anim !== "none" && ms > 0) {
      const forward = i > from;
      const k = forward === (this.view.dir === "rtl") ? 1 : -1; // where the new page comes from: -k side
      const o = { duration: ms, easing: "cubic-bezier(.2,.7,.2,1)" };
      st.el.classList.add("moving");
      old.el.classList.add("moving");
      this.running = anim === "slide"
        ? [st.el.animate([{ transform: `translateX(${-k * 100}%)` }, { transform: "none" }], o), old.el.animate([{ transform: "none" }, { transform: `translateX(${k * 100}%)` }], o)]
        : [st.el.animate([{ opacity: 0 }, { opacity: 1 }], o), old.el.animate([{ opacity: 1 }, { opacity: 1 }], o)];
      const mine = this.running;
      mine[0].finished.then(() => mine === this.running && this.finishFlip(), () => {});
    }
    this.ensureStages2(old);
    this.on.moved();
  }
  /** Like ensureStages, but the outgoing page stays until its animation ends. */
  private ensureStages2(old?: Stage) {
    if (this.running.length && old && Math.abs(old.index - this.frame) > 1) {
      this.stages.delete(old.index);
      this.ensureStages();
      this.leaving = old;
    } else this.ensureStages();
  }
  private leaving?: Stage;
  private finishFlip() {
    const a = this.running;
    this.running = [];
    a.forEach((x) => x.cancel());
    if (this.leaving) this.dropStage(this.leaving);
    this.leaving = undefined;
    for (const s of this.stages.values()) s.el.classList.remove("moving");
  }
  /** Move the pairing by one page starting from the current spread. */
  shiftSpread() {
    const first = this.frames[this.frame]?.[0].page ?? this.at.page;
    const f = this.frames[this.frame] ?? [];
    if (f.length === 2) this.alone.add(first);
    else if (!this.alone.delete(first)) this.alone.add(first);
    this.rebuild();
  }

  // ---------------------------------------------------------- strip

  /** `place` sets the scroll position itself; by default the same place stays in view. */
  private buildStrip(place?: () => void) {
    let s = this.strip;
    if (!s) {
      const el = document.createElement("div"), inner = document.createElement("div"), foot = document.createElement("div");
      el.className = "strip";
      inner.className = "inner";
      foot.className = "strip-foot";
      el.append(inner, foot);
      this.el.append(el);
      s = this.strip = { el, inner, rects: [], boxes: new Map(), foot, cw: 0 };
      el.addEventListener("scroll", () => this.stripScrolled(), { passive: true });
    }
    const first = !s.rects.length, anchor = first ? { page: this.at.page, f: 0 } : this.stripAnchor();
    const v = settings.view, cw = s.el.clientWidth;
    // Zoomed in or out, the strip can be dragged sideways until its edge reaches the middle.
    const margin = this.zoom === 1 ? 0 : Math.round(cw / 2);
    const r = layoutStrip(this.pages, { w: cw, h: this.size.h }, { percent: v.stripPercent, maxPx: 0, gap: v.stripGap, upscale: v.upscale, dpr: devicePixelRatio, zoom: this.zoom, margin });
    // Keep the same column in the middle when the strip changes width; a new strip starts centred.
    // The view may already be resized: its old middle is where the old width puts it.
    const cx = first ? 0.5 : (s.el.scrollLeft + (s.cw || cw) / 2) / Math.max(1, s.inner.offsetWidth);
    s.cw = cw;
    s.rects = r.boxes;
    s.inner.style.height = r.height + "px";
    s.inner.style.width = r.width + "px";
    for (const [i, b] of s.boxes) b.place(r.boxes[i]);
    this.restoring = true;
    if (place) place();
    else {
      s.el.scrollTop = this.yOf(anchor);
      s.el.scrollLeft = cx * r.width - cw / 2;
    }
    this.restoring = false;
    this.stripScrolled();
  }
  private stripAnchor() {
    const s = this.strip!, y = s.el.scrollTop, i = boxAt(s.rects, y), b = s.rects[i];
    return { page: i, f: b ? (y - b.y) / b.h : 0 };
  }
  private yOf(a: { page: number; f: number }) {
    const b = this.strip!.rects[a.page];
    return b ? b.y + b.h * a.f : 0;
  }
  private stripScrolled() {
    const s = this.strip;
    if (!s || !s.rects.length || this.restoring) return;
    const y = s.el.scrollTop, H = this.size.h;
    const from = boxAt(s.rects, y - H), to = boxAt(s.rects, y + 2.5 * H);
    for (const [i, b] of s.boxes) if (i < from - 1 || i > to + 1) b.destroy(), s.boxes.delete(i);
    for (let i = from; i <= to; i++) {
      let b = s.boxes.get(i);
      if (!b) {
        b = new PageBox(this.renderer, { page: i, part: 0 }, this.view.dir, settings.look.quality, this.pages[i]);
        b.place(s.rects[i]);
        s.inner.append(b.el);
        s.boxes.set(i, b);
      }
      const r = s.rects[i];
      const seen = r.y < y + H && r.y + r.h > y;
      // Only the visible columns: a strip zoomed far in is many tiles wide.
      b.show({ x: s.el.scrollLeft - r.x - 300, y: y - H * 0.7 - r.y, w: s.el.clientWidth + 600, h: H * 3 }, seen ? 0 : r.y > y ? 1 : 2);
    }
    this.renderer.prefetch([to + 1, to + 2].filter((i) => i < this.pages.length));
    const page = this.atEnd ? this.pages.length - 1 : boxAt(s.rects, y + H * 0.4);
    // The end of a tall last page comes long after its beginning, and is news too.
    if (page !== this.at.page || this.atEnd !== this.ended) {
      this.at = { page, part: 0 };
      this.ended = this.atEnd;
      this.on.moved();
    }
  }
  private dropStrip() {
    this.strip?.boxes.forEach((b) => b.destroy());
    this.strip?.el.remove();
    this.strip = undefined;
  }
  /** Place for the "next chapter" button under the last page. */
  get stripFoot() {
    return this.strip?.foot;
  }

  // ---------------------------------------------------------- zoom

  /** `at` is a client point that must stay under the cursor. */
  zoomBy(k: number, at?: { x: number; y: number }) {
    if (!this.book) return;
    this.setZoom(Math.min(this.maxZoom(), Math.max(0.1, this.zoom * k)), at);
  }
  /**
   * No fixed limit: up to 32 screen pixels for one pixel of the scan, which is far past any
   * detail the page has, and at least 8×.
   */
  maxZoom(): number {
    const k = devicePixelRatio;
    if (this.isStrip) {
      const i = this.at.page, b = this.strip?.rects[i], p = this.pages[i];
      return b?.w && p?.w ? Math.max(8, (32 * p.w * this.zoom) / (b.w * k)) : 8;
    }
    const b = this.stages.get(this.frame)?.boxes[0];
    const p = b && this.pages[b.slice.page];
    if (!b || !p?.h || !b.rect.h) return 8;
    return Math.max(8, (32 * p.h * this.zoom) / (b.rect.h * k));
  }
  setZoom(z: number, at?: { x: number; y: number }) {
    if (!this.book) return;
    if (Math.abs(z - 1) < 0.03) z = 1;
    if (this.isStrip) return this.zoomStrip(z, at);
    const st = this.stages.get(this.frame);
    if (!st) return;
    this.finishFlip();
    this.stopGlide();
    const r = this.el.getBoundingClientRect(), p = at ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const b = st.boxes.find((x) => inside(x.el.getBoundingClientRect(), p)) ?? st.boxes[0];
    const q = b.el.getBoundingClientRect(), fx = (p.x - q.left) / q.width, fy = (p.y - q.top) / q.height;
    this.zoom = z;
    this.placeStage(st);
    st.el.scrollTo({ left: b.rect.x + b.rect.w * fx - (p.x - r.left), top: b.rect.y + b.rect.h * fy - (p.y - r.top), behavior: "instant" });
    this.on.moved();
    // The neighbours follow a moment later, so that a fast wheel does not lay them out every step.
    clearTimeout(this.zoomTimer);
    this.zoomTimer = window.setTimeout(() => this.stages.size && this.ensureStages(), 110);
  }
  /** The same as for pages: the point under the cursor stays where it is. */
  private zoomStrip(z: number, at?: { x: number; y: number }) {
    const s = this.strip;
    if (!s?.rects.length) return;
    this.stopGlide();
    const r = s.el.getBoundingClientRect();
    const vx = (at ? at.x : r.left + s.el.clientWidth / 2) - r.left, vy = (at ? at.y : r.top + s.el.clientHeight / 2) - r.top;
    const X = s.el.scrollLeft + vx, Y = s.el.scrollTop + vy;
    const i = boxAt(s.rects, Y), b = s.rects[i];
    const fx = (X - b.x) / b.w, fy = (Y - b.y) / b.h;
    this.zoom = z;
    this.buildStrip(() => {
      const n = s.rects[i];
      s.el.scrollLeft = n.x + n.w * fx - vx;
      s.el.scrollTop = n.y + n.h * fy - vy;
    });
    this.on.moved();
  }

  // ---------------------------------------------------------- mouse

  /** The wheel over the page; also called for wheel events over the selection overlay. */
  wheel: (e: WheelEvent) => void = () => {};

  private bindMouse() {
    let wheelAt = 0, scrolledAt = 0, sum = 0, locked = false;
    this.wheel = (e) => {
      if (!this.book || e.ctrlKey) return; // Ctrl+wheel is zoom, handled by the window
      const f = settings.flip, now = performance.now(), quiet = now - wheelAt > 160;
      wheelAt = now;
      const s = this.scroller;
      if (!s) return;
      const line = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? s.clientHeight : 1;
      const dy = e.deltaY * line, dx = e.deltaX * line, d = dy > 0 ? 1 : -1;
      // Sideways pan: a tilted wheel or a touchpad, and Shift+wheel, are scrolled by the browser.
      if ((Math.abs(dx) > Math.abs(dy) || (e.shiftKey && !dx)) && s.scrollWidth > s.clientWidth + 1) return;
      const free = (this.isStrip || f.wheel !== "flip") && dy !== 0 && this.canScroll(s, d);
      if (free) {
        scrolledAt = now;
        sum = 0;
        if (f.wheelSpeed !== 1 || !this.isStrip) {
          e.preventDefault();
          this.glideBy(0, dy * f.wheelSpeed);
        } else this.stopGlide();
        return;
      }
      e.preventDefault();
      if (!dy || (!this.isStrip && f.wheel === "off")) return;
      // Reaching the edge must not flip the page by the same movement.
      if (now - scrolledAt < 220) return void (scrolledAt = quiet ? scrolledAt : now);
      const pad = Math.abs(dy) < 50; // touchpads send a long tail of small steps
      if (quiet) (sum = 0), (locked = false);
      if (pad && locked) return;
      if (Math.sign(sum) !== d) sum = 0;
      sum += dy;
      if (Math.abs(sum) < (pad ? 60 : 1)) return;
      sum = 0;
      locked = true;
      this.isStrip ? this.on.edge(d) : this.turn(d);
    };
    this.el.addEventListener("wheel", (e) => this.wheel(e), { passive: false });

    // Drag to pan, click to turn.
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.pointerType === "touch" || (e.target as Element).closest("button")) return;
      const s = this.scroller;
      if (!s) return;
      const r = this.el.getBoundingClientRect();
      const sr = s.getBoundingClientRect();
      if (e.clientX > r.left + this.size.w || (this.isStrip && (e.clientX > sr.left + s.clientWidth || e.clientY > sr.top + s.clientHeight))) return; // scrollbars
      const x0 = e.clientX, y0 = e.clientY, sx = s.scrollLeft, sy = s.scrollTop;
      const can = s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1;
      let moved = false;
      this.stopGlide();
      const move = (m: PointerEvent) => {
        if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
        if (!moved) {
          moved = true;
          if (can) this.el.classList.add("panning");
          this.el.setPointerCapture(e.pointerId);
        }
        if (can) s.scrollTo({ left: sx - (m.clientX - x0), top: sy - (m.clientY - y0), behavior: "instant" });
      };
      const up = (u: PointerEvent) => {
        this.el.removeEventListener("pointermove", move);
        this.el.removeEventListener("pointerup", up);
        this.el.removeEventListener("pointercancel", up);
        this.el.classList.remove("panning");
        if (!moved && u.type === "pointerup") this.click((x0 - r.left) / r.width);
      };
      this.el.addEventListener("pointermove", move);
      this.el.addEventListener("pointerup", up);
      this.el.addEventListener("pointercancel", up);
    });
  }
  private click(x: number) {
    const z = settings.flip.zones;
    if (z === "off" || (x > 0.35 && x < 0.65)) return this.on.tap();
    if (z === "forward") return this.turn(1);
    this.side(x < 0.5 ? "left" : "right");
  }

  // ---------------------------------------------------------- selection for OCR

  /** The part of a page around a point that most likely holds the whole bubble; null outside the pages. */
  around(p: { x: number; y: number }, k = 1): Rect | null {
    const b = this.boxes().map((x) => x.el.getBoundingClientRect()).find((r) => inside(r, p));
    if (!b) return null;
    const half = Math.min(b.width, b.height * 0.72) * 0.28 * k;
    const x = Math.max(b.left, p.x - half), y = Math.max(b.top, p.y - half);
    return { x, y, w: Math.min(b.right, p.x + half) - x, h: Math.min(b.bottom, p.y + half) - y };
  }
  private boxes() {
    return this.isStrip ? [...(this.strip?.boxes.values() ?? [])] : (this.stages.get(this.frame)?.boxes ?? []);
  }
  cropParts(sel: Rect): CropPart[] {
    return this.boxes().map((b) => b.cropPart(sel)).filter((p) => p !== null);
  }
}

/** The page point in the middle of a stage's view, as a fraction of its first page. */
function middleOf(st: Stage, view: Size) {
  const b = st.boxes[0], x = st.el.scrollLeft + view.w / 2, y = st.el.scrollTop + view.h / 2;
  return { key: b.el.dataset.key!, fx: (x - b.rect.x) / b.rect.w, fy: (y - b.rect.y) / b.rect.h };
}
const inside = (r: DOMRect, p: { x: number; y: number }) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
const sameSlices = (b: PageBox[], f: Frame) => b.length === f.length && b.every((x, i) => x.slice.page === f[i].page && x.slice.part === f[i].part);

function filterCss() {
  const l = settings.look;
  return [
    l.grayscale && "grayscale(1)", l.invert && "invert(1)", l.sepia > 0 && `sepia(${l.sepia / 100})`,
    l.brightness !== 100 && `brightness(${l.brightness / 100})`, l.contrast !== 100 && `contrast(${l.contrast / 100})`,
  ].filter(Boolean).join(" ") || "none";
}

function bounds(boxes: PageBox[]): Rect {
  const x = Math.min(...boxes.map((b) => b.rect.x)), y = Math.min(...boxes.map((b) => b.rect.y));
  const r = Math.max(...boxes.map((b) => b.rect.x + b.rect.w)), btm = Math.max(...boxes.map((b) => b.rect.y + b.rect.h));
  return { x, y, w: r - x, h: btm - y };
}
