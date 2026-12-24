// Choosing a bubble with a click, or an area by drawing around it. After that the outline stays on the page it was drawn on,
// following it through scrolling, zooming and window resizing.
import { moveRect, type Rect } from "./layout.ts";
import { h } from "./ui.ts";

/** Where a finished selection lives: a page box and a rectangle in fractions of it. */
interface Anchor { key: string; x: number; y: number; w: number; h: number }

export class Selector {
  readonly el = h("div", { class: "sel", hidden: true });
  private box = h("div", { class: "sel-box", hidden: true });
  /** The corner that stays put while the other one follows the pointer. */
  private from?: { x: number; y: number };
  /** The corner that follows the pointer, and how far it sits from the pointer itself. */
  private to = { x: 0, y: 0 };
  private grip = { x: 0, y: 0 };
  private anchor?: Anchor;
  /** The selection in window coordinates, as it was when it was made. */
  private made: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private raf = 0;
  active = false;

  constructor(private host: HTMLElement, private done: (r: Rect) => void, private poked: (p: { x: number; y: number }) => void) {
    this.el.append(this.box);
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button === 0 || e.button === 2) this.begin(e);
    });
    // While a box is being drawn, Ctrl shows that it can be carried (the cursor changes).
    const carrying = (e: KeyboardEvent) => this.el.classList.toggle("carrying", e.ctrlKey && !!this.from);
    window.addEventListener("keydown", carrying, true);
    window.addEventListener("keyup", carrying, true);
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
    this.from = { x: e.clientX, y: e.clientY };
    this.to = { ...this.from };
    this.grip = { x: 0, y: 0 };
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone: the drag ends with the next event.
    }
    this.el.classList.add("dragging");
    let last = e;
    const move = (m: PointerEvent) => {
      if (!this.from) return;
      this.aim(m, last);
      last = m;
      this.draw(this.rect());
    };
    // `u` is null when the capture was taken away without a button release (a menu, another
    // window): the drag then ends where the pointer was last seen instead of hanging forever.
    const end = (u: PointerEvent | null) => {
      this.el.removeEventListener("pointermove", move);
      this.el.removeEventListener("pointerup", up);
      this.el.removeEventListener("pointercancel", up);
      this.el.removeEventListener("lostpointercapture", lost);
      this.el.classList.remove("dragging");
      this.el.classList.remove("carrying");
      if (!this.from) return; // cancelled with Esc
      if (u) this.aim(u, last);
      const r = this.rect(), p = this.from;
      this.from = undefined;
      const click = !!u && r.w < 8 && r.h < 8;
      if (u?.type === "pointercancel" || (!click && (r.w < 8 || r.h < 8))) return this.clear();
      this.active = false;
      this.el.className = click ? "sel busy poke" : "sel busy";
      this.pin(click ? { x: p.x - 18, y: p.y - 18, w: 36, h: 36 } : r);
      click ? this.poked(p) : this.done(r);
    };
    const up = (u: PointerEvent) => end(u);
    const lost = () => end(null);
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", up);
    this.el.addEventListener("pointercancel", up);
    this.el.addEventListener("lostpointercapture", lost);
  }
  /**
   * Follow the pointer. Normally the free corner goes where the pointer goes and the box is
   * resized. With Ctrl held the whole box moves with the pointer instead, keeping its size, so
   * a box that is a little off can be put onto the bubble without starting over. Letting go of
   * Ctrl carries on resizing from the new place.
   */
  private aim(m: PointerEvent, prev: PointerEvent) {
    const b = this.host.getBoundingClientRect(), f = this.from!, t = this.to;
    this.el.classList.toggle("carrying", m.ctrlKey);
    if (m.ctrlKey) {
      const r = this.rect();
      const moved = moveRect(r, m.clientX - prev.clientX, m.clientY - prev.clientY, b);
      const dx = moved.x - r.x, dy = moved.y - r.y;
      f.x += dx; f.y += dy; t.x += dx; t.y += dy;
      this.grip = { x: t.x - m.clientX, y: t.y - m.clientY };
    } else {
      t.x = Math.min(Math.max(m.clientX + this.grip.x, b.left), b.right);
      t.y = Math.min(Math.max(m.clientY + this.grip.y, b.top), b.bottom);
    }
  }
  private rect(): Rect {
    const f = this.from!, t = this.to;
    return { x: Math.min(f.x, t.x), y: Math.min(f.y, t.y), w: Math.abs(t.x - f.x), h: Math.abs(t.y - f.y) };
  }
  private draw(r: Rect) {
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
    this.made = r;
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
  /**
   * Reading finished: leave a thin outline, around the bubble that was found if one was clicked.
   * `found` is where the bubble was at the click; the page may have been scrolled or zoomed since.
   */
  settle(found?: Rect) {
    const a = this.anchor, m = this.made;
    if (this.active || !a) return;
    if (found) {
      const kx = a.w / m.w, ky = a.h / m.h;
      this.anchor = { key: a.key, x: a.x + (found.x - m.x) * kx, y: a.y + (found.y - m.y) * ky, w: found.w * kx, h: found.h * ky };
    }
    this.el.className = "sel done";
  }
  clear() {
    cancelAnimationFrame(this.raf);
    this.anchor = undefined;
    this.active = false;
    this.from = undefined;
    this.el.hidden = true;
    // The class too: a hidden but still "armed" overlay keeps the bars hidden (styles.css).
    this.el.className = "sel";
    this.box.hidden = true;
  }
}
