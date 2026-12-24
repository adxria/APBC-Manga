// Main-thread side of page drawing: asks the worker for tiles and puts them on the page.
import type { PageMeta } from "./backend.ts";
import { mangaBase, type BookInfo } from "./backend.ts";
import { sliceRegion, type Dir, type Rect, type Slice } from "./layout.ts";
import type { CropPart, FromWorker, TileJob, ToWorker } from "./render.worker.ts";

/** `width`: a smaller picture is enough, if that is quicker to draw. */
export interface PageSource { draw(page: number, width?: number): Promise<ImageBitmap> }
type Waiter = { ok(v: never): void; no(e: Error): void };

export class Renderer {
  private worker = new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" });
  private ids = 0;
  private waiting = new Map<number, Waiter>();
  private external?: PageSource;
  private bookId = 0;
  onSize: (page: number, w: number, h: number) => void = () => {};

  constructor() {
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      if (m.t === "size") return this.onSize(m.page, m.w, m.h);
      if (m.t === "need") {
        const id = this.bookId;
        this.picture(m.page).then(
          (bitmap) => (id === this.bookId ? this.send({ t: "bitmap", page: m.page, bitmap }, [bitmap]) : bitmap.close()),
          (err) => id === this.bookId && this.send({ t: "bitmap", page: m.page, bitmap: null, error: String(err?.message ?? err) }),
        );
        return;
      }
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.t === "tile") w ? w.ok(m.bitmap as never) : m.bitmap.close();
      else if (m.t === "crop") w?.ok(m as never);
      else w?.no(new Error(m.error));
    };
  }
  private send(m: ToWorker, tr: Transferable[] = []) {
    this.worker.postMessage(m, tr);
  }
  /** The whole page as it is in the file; a PDF page can be drawn small. */
  async picture(page: number, width?: number): Promise<ImageBitmap> {
    if (this.external) return this.external.draw(page, width);
    const r = await fetch(`${mangaBase}${this.bookId}/${page}`);
    if (!r.ok) throw new Error(await r.text());
    return createImageBitmap(await r.blob());
  }
  setBook(b: BookInfo, external?: PageSource) {
    this.external = external;
    this.bookId = b.id;
    // Tiles and crops of the old book will not be answered: settle them instead of leaving them hanging.
    for (const w of this.waiting.values()) w.no(new Error("The book was closed"));
    this.waiting.clear();
    this.send({ t: "book", base: mangaBase, id: b.id, external: !!external });
  }
  tile(j: Omit<TileJob, "t" | "id">): { id: number; done: Promise<ImageBitmap> } {
    const id = ++this.ids;
    const done = new Promise<ImageBitmap>((ok, no) => this.waiting.set(id, { ok: ok as never, no }));
    this.send({ t: "tile", id, ...j });
    return { id, done };
  }
  cancel(ids: number[]) {
    if (!ids.length) return;
    ids.forEach((i) => this.waiting.delete(i));
    this.send({ t: "cancel", ids });
  }
  prefetch(pages: number[]) {
    this.send({ t: "prefetch", pages });
  }
  crop(parts: CropPart[]): Promise<{ w: number; h: number; data: Uint8Array }> {
    const id = ++this.ids;
    this.send({ t: "crop", id, parts, maxSide: 2400 });
    return new Promise((ok, no) => this.waiting.set(id, { ok: ok as never, no }));
  }
}

const TILE = 2048; // device pixels

interface Tile { canvas: HTMLCanvasElement; job?: number; ready: boolean }

/** One page (or half of a wide one) on screen: a white sheet covered with exact-size tiles. */
export class PageBox {
  readonly el = document.createElement("div");
  private layer = this.newLayer();
  private stale?: HTMLElement;
  private tiles = new Map<string, Tile>();
  private W = 0;
  private H = 0;
  private region: Rect;
  rect: Rect = { x: 0, y: 0, w: 0, h: 0 };
  onReady: () => void = () => {};

  constructor(private r: Renderer, readonly slice: Slice, dir: Dir, private quality: TileJob["quality"], meta: PageMeta | undefined) {
    this.el.className = "page loading";
    this.el.dataset.key = `${slice.page}:${slice.part}`;
    this.el.setAttribute("role", "img");
    this.el.setAttribute("aria-label", `Page ${slice.page + 1}${meta ? ", " + meta.name : ""}`);
    this.region = sliceRegion(slice.part, dir);
    this.el.append(this.layer);
  }
  private newLayer() {
    const l = document.createElement("div");
    l.className = "layer";
    return l;
  }

  place(b: Rect) {
    this.rect = b;
    Object.assign(this.el.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
    const W = Math.max(1, Math.round(b.w * devicePixelRatio)), H = Math.max(1, Math.round(b.h * devicePixelRatio));
    if (W === this.W && H === this.H) return;
    // Keep showing the old picture, stretched, until the new one is drawn.
    const painted = [...this.tiles.values()].some((t) => t.ready);
    this.drop();
    if (painted && this.W) {
      this.stale?.remove();
      this.stale = this.layer;
      this.layer = this.newLayer();
      this.el.append(this.layer);
    } else this.layer.replaceChildren();
    if (this.stale) {
      const s = this.stale;
      s.dataset.w ??= String(this.W);
      s.dataset.h ??= String(this.H);
      s.style.transform = `scale(${W / +s.dataset.w!}, ${H / +s.dataset.h!})`;
    }
    this.W = W;
    this.H = H;
  }

  /** Draw what is visible. `v` is in CSS pixels relative to this box. */
  show(v: Rect, prio: number) {
    const k = devicePixelRatio;
    const x0 = Math.max(0, Math.floor((v.x * k) / TILE)), x1 = Math.min(Math.ceil(this.W / TILE), Math.ceil(((v.x + v.w) * k) / TILE));
    const y0 = Math.max(0, Math.floor((v.y * k) / TILE)), y1 = Math.min(Math.ceil(this.H / TILE), Math.ceil(((v.y + v.h) * k) / TILE));
    const want = new Set<string>();
    for (let ty = y0; ty < y1; ty++)
      for (let tx = x0; tx < x1; tx++) {
        const key = tx + "," + ty;
        want.add(key);
        if (!this.tiles.has(key)) this.request(key, tx, ty, prio);
      }
    // Far tiles give their memory back.
    const gone: number[] = [];
    for (const [key, t] of this.tiles) {
      const [tx, ty] = key.split(",").map(Number);
      if (want.has(key) || (tx >= x0 - 1 && tx <= x1 && ty >= y0 - 1 && ty <= y1)) continue;
      if (t.job) gone.push(t.job);
      t.canvas.remove();
      this.tiles.delete(key);
    }
    this.r.cancel(gone);
  }

  private request(key: string, tx: number, ty: number, prio: number) {
    const x = tx * TILE, y = ty * TILE, w = Math.min(TILE, this.W - x), h = Math.min(TILE, this.H - y);
    const canvas = document.createElement("canvas");
    const k = devicePixelRatio;
    canvas.width = w;
    canvas.height = h;
    Object.assign(canvas.style, { left: x / k + "px", top: y / k + "px", width: w / k + "px", height: h / k + "px" });
    const g = this.region;
    const { id, done } = this.r.tile({ prio, page: this.slice.page, fx: g.x, fy: g.y, fw: g.w, fh: g.h, W: this.W, H: this.H, x, y, w, h, quality: this.quality });
    const tile: Tile = { canvas, job: id, ready: false };
    this.tiles.set(key, tile);
    done.then(
      (bmp) => {
        if (this.tiles.get(key) !== tile) return bmp.close();
        canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(bmp);
        this.layer.append(canvas);
        tile.ready = true;
        tile.job = undefined;
        this.el.classList.remove("loading", "failed");
        if ([...this.tiles.values()].every((t) => t.ready)) {
          const s = this.stale;
          this.stale = undefined;
          if (s) requestAnimationFrame(() => s.remove());
          this.onReady();
        }
      },
      (e: Error) => {
        if (this.tiles.get(key) !== tile) return;
        this.el.classList.remove("loading");
        this.el.classList.add("failed");
        this.el.dataset.error = `Page ${this.slice.page + 1} did not open: ${e.message}`;
        this.onReady();
      },
    );
  }
  get ready() {
    return this.tiles.size > 0 && [...this.tiles.values()].every((t) => t.ready);
  }
  private drop() {
    this.r.cancel([...this.tiles.values()].flatMap((t) => (t.job ? [t.job] : [])));
    this.tiles.clear();
  }
  destroy() {
    this.drop();
    this.el.remove();
  }

  /** Part of this page under a client rectangle, ready for `Renderer.crop`. */
  cropPart(sel: Rect): CropPart | null {
    const b = this.el.getBoundingClientRect();
    const x0 = Math.max(sel.x, b.left), y0 = Math.max(sel.y, b.top), x1 = Math.min(sel.x + sel.w, b.right), y1 = Math.min(sel.y + sel.h, b.bottom);
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;
    const g = this.region, f = (v: number, o: number, n: number, s: number, l: number) => s + ((v - o) / n) * l;
    return {
      page: this.slice.page,
      fx: f(x0, b.left, b.width, g.x, g.w), fy: f(y0, b.top, b.height, g.y, g.h),
      fw: ((x1 - x0) / b.width) * g.w, fh: ((y1 - y0) / b.height) * g.h,
      dx: x0 - sel.x, dy: y0 - sel.y, dw: x1 - x0, dh: y1 - y0,
    };
  }
}
