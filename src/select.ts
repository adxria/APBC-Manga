// Choosing an area with the mouse. The result stays outlined while text is being read.
import type { Rect } from "./layout.ts";
import { h } from "./ui.ts";

export class Selector {
  readonly el = h("div", { class: "sel", hidden: true });
  private box = h("div", { class: "sel-box", hidden: true });
  private from?: { x: number; y: number };
  active = false;

  constructor(private host: HTMLElement, private done: (r: Rect) => void) {
    this.el.append(this.box);
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button === 0 || e.button === 2) this.begin(e);
    });
  }
  /** Waiting for a drag (crosshair). */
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
    this.el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => this.draw(this.rectTo(m));
    const up = (u: PointerEvent) => {
      this.el.removeEventListener("pointermove", move);
      this.el.removeEventListener("pointerup", up);
      this.el.removeEventListener("pointercancel", up);
      if (!this.from) return; // cancelled with Esc
      const r = this.rectTo(u);
      this.from = undefined;
      if (u.type !== "pointerup" || r.w < 8 || r.h < 8) return this.clear();
      this.active = false;
      this.el.className = "sel busy";
      this.done(r);
    };
    this.el.addEventListener("pointermove", move);
    this.el.addEventListener("pointerup", up);
    this.el.addEventListener("pointercancel", up);
  }
  private rectTo(e: PointerEvent): Rect {
    const b = this.host.getBoundingClientRect(), f = this.from!;
    const x = Math.min(Math.max(e.clientX, b.left), b.right), y = Math.min(Math.max(e.clientY, b.top), b.bottom);
    return { x: Math.min(x, f.x), y: Math.min(y, f.y), w: Math.abs(x - f.x), h: Math.abs(y - f.y) };
  }
  private draw(r: Rect) {
    const o = this.el.getBoundingClientRect();
    this.box.hidden = false;
    Object.assign(this.box.style, { left: r.x - o.left + "px", top: r.y - o.top + "px", width: r.w + "px", height: r.h + "px" });
  }
  /** Reading finished: leave a thin outline so it is clear what the translation belongs to. */
  settle() {
    if (!this.active) this.el.className = "sel done";
  }
  clear() {
    this.active = false;
    this.from = undefined;
    this.el.hidden = true;
    this.box.hidden = true;
  }
}
