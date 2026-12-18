// Choosing an area with the mouse. After that the outline stays on the page it was drawn on,
// following it through scrolling, zooming and window resizing.
import { moveRect, type Rect } from "./layout.ts";
import { h } from "./ui.ts";

/** Where a finished selection lives: a page box and a rectangle in fractions of it. */
interface Anchor { key: string; x: number; y: number; w: number; h: number }

export class Selector {
  readonly el = h("div", { class: "sel", hidden: true });
  private box = h("div", { class: "sel-box", hidden: true });
  private from?: { x: number; y: number };
  private anchor?: Anchor;
  private raf = 0;
  /** The rectangle the outline is drawn at now (client pixels). */
  private shown?: Rect;
  /** Set while the outline is being carried to another place with Ctrl held. */
  private moving = false;
  private ctrl = false;
  active = false;

  constructor(private host: HTMLElement, private done: (r: Rect) => void) {
    this.el.append(this.box);
    this.el.addEventListener("pointerdown", (e) => {
      // With Ctrl held the outline itself is the only thing that takes the pointer (see `movable`).
      if (e.target === this.box && !this.active) return e.button === 0 && this.ctrl ? this.carry(e) : undefined;
      if (e.button === 0 || e.button === 2) this.begin(e);
    });
    // Holding Ctrl lets the finished outline be dragged. The modifier is read from every event
    // that carries it, so a Ctrl pressed while another window had the focus is not missed.
    const sync = (e: KeyboardEvent | PointerEvent) => this.holdCtrl(e.ctrlKey);
    window.addEventListener("keydown", sync, true);
    window.addEventListener("keyup", sync, true);
    window.addEventListener("pointermove", sync, true);
    window.addEventListener("blur", () => this.holdCtrl(false));
  }
  private holdCtrl(on: boolean) {
    if (on === this.ctrl) return;
    this.ctrl = on;
    this.syncMovable();
  }
  /** The outline can be grabbed: there is one on a page, nothing is being drawn, and Ctrl is down. */
  private syncMovable() {
    this.el.classList.toggle("movable", this.ctrl && !!this.anchor && !this.active && !this.el.hidden);
  }
  /** Ctrl + drag on the outline: move it and read the text at the new place. */
  private carry(e: PointerEvent) {
    const start = this.shown;
    if (!start) return;
    e.preventDefault();
    const bounds = this.host.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY };
    let r = start;
    this.moving = true;
    this.el.classList.add("moving");
    try {
      this.box.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone: the drag ends with the next event.
    }
    const move = (m: PointerEvent) => {
      r = moveRect(start, m.clientX - from.x, m.clientY - from.y, bounds);
      this.draw(r);
      this.pin(r); // the page under the outline can change, in a spread or a strip
    };
    const end = (u: PointerEvent | null) => {
      this.box.removeEventListener("pointermove", move);
      this.box.removeEventListener("pointerup", up);
      this.box.removeEventListener("pointercancel", up);
      this.box.removeEventListener("lostpointercapture", lost);
      this.el.classList.remove("moving");
      if (!this.moving) return; // cleared with Esc: nothing to read
      this.moving = false;
      if (u?.type === "pointercancel" || (r.x === start.x && r.y === start.y)) {
        // Cancelled, or put back where it was: keep the translation that is already there.
        this.draw(start);
        this.pin(start);
        return this.syncMovable();
      }
      this.el.className = "sel busy";
      this.syncMovable();
      this.done(r);
    };
    const up = (u: PointerEvent) => end(u);
    const lost = () => end(null);
    this.box.addEventListener("pointermove", move);
    this.box.addEventListener("pointerup", up);
    this.box.addEventListener("pointercancel", up);
    this.box.addEventListener("lostpointercapture", lost);
  }
  /** Waiting for a drag (crosshair). The previous outline goes away, its translation stays. */
  arm() {
    this.clear();
    this.active = true;
    this.el.hidden = false;
    this.el.className = "sel armed";
  }
  /** Start dragging right away, e.g. with the right button. */
  begin(e: PointerEvent) {
    if (!this.active) this.arm();
    e.preventDefault();
    const button = e.button;
    this.from = { x: e.clientX, y: e.clientY };
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone: the drag ends with the next event.
    }
    this.el.classList.add("dragging");
    let last = e;
    const move = (m: PointerEvent) => this.draw(this.rectTo((last = m)));
    // `u` is null when the capture was taken away without a button release (a menu, another
    // window): the drag then ends where the pointer was last seen instead of hanging forever.
    const end = (u: PointerEvent | null) => {
      this.el.removeEventListener("pointermove", move);
      this.el.removeEventListener("pointerup", up);
      this.el.removeEventListener("pointercancel", up);
      this.el.removeEventListener("lostpointercapture", lost);
      this.el.classList.remove("dragging");
      if (!this.from) return; // cancelled with Esc
      const r = this.rectTo(u ?? last);
      this.from = undefined;
      const ok = u?.type !== "pointercancel";
      // A right click without dragging works like the key: the next left drag selects.
      if (ok && button === 2 && r.w < 8 && r.h < 8) return this.arm();
      if (!ok || r.w < 8 || r.h < 8) return this.clear();
      this.active = false;
      this.el.className = "sel busy";
      this.pin(r);
      this.syncMovable();
      this.done(r);
    };
    const up = (u: PointerEvent) => end(u);
    const lost = () => end(null);
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", up);
    this.el.addEventListener("pointercancel", up);
    this.el.addEventListener("lostpointercapture", lost);
  }
  private rectTo(e: PointerEvent): Rect {
    const b = this.host.getBoundingClientRect(), f = this.from!;
    const x = Math.min(Math.max(e.clientX, b.left), b.right), y = Math.min(Math.max(e.clientY, b.top), b.bottom);
    return { x: Math.min(x, f.x), y: Math.min(y, f.y), w: Math.abs(x - f.x), h: Math.abs(y - f.y) };
  }
  private draw(r: Rect) {
    this.shown = r;
    const o = this.el.getBoundingClientRect();
    this.box.hidden = false;
    Object.assign(this.box.style, { left: r.x - o.left + "px", top: r.y - o.top + "px", width: r.w + "px", height: r.h + "px" });
  }
  /** Remember the selection relative to the page under most of it. */
  private pin(r: Rect) {
    let best: { el: HTMLElement; area: number } | undefined;
    for (const el of this.pages()) {
      const b = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.x + r.w, b.right) - Math.max(r.x, b.left)) * Math.max(0, Math.min(r.y + r.h, b.bottom) - Math.max(r.y, b.top));
      if (area > (best?.area ?? 0)) best = { el, area };
    }
    if (!best) return (this.anchor = undefined);
    const b = best.el.getBoundingClientRect();
    this.anchor = { key: best.el.dataset.key!, x: (r.x - b.left) / b.width, y: (r.y - b.top) / b.height, w: r.w / b.width, h: r.h / b.height };
    this.follow();
  }
  private pages() {
    return this.host.querySelectorAll<HTMLElement>(".stage.current .page, .strip .page");
  }
  /** Keep the outline on its page every frame; costs one layout read. */
  private follow() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      const a = this.anchor;
      if (!a || this.el.hidden) return;
      const el = [...this.pages()].find((p) => p.dataset.key === a.key);
      if (!el) this.box.hidden = true;
      else {
        const b = el.getBoundingClientRect();
        this.draw({ x: b.left + a.x * b.width, y: b.top + a.y * b.height, w: a.w * b.width, h: a.h * b.height });
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  /** Reading finished: leave a thin outline so it is clear what the translation belongs to. */
  settle() {
    if (!this.active) this.el.className = "sel done";
    this.syncMovable();
  }
  clear() {
    cancelAnimationFrame(this.raf);
    this.anchor = undefined;
    this.shown = undefined;
    this.moving = false;
    this.active = false;
    this.from = undefined;
    this.el.hidden = true;
    // The class too: a hidden but still "armed" overlay keeps the bars hidden (styles.css).
    this.el.className = "sel";
    this.box.hidden = true;
  }
}
