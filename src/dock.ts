// The sidebar frame for the translation. The Google page itself is a separate webview that
// the Rust side lays exactly over `.dock-body`; this file draws the rest so that it looks like
// part of the reader, and tells the Rust side where the body is whenever it moves.
import { api, inTauri } from "./backend.ts";
import type { Rect } from "./layout.ts";
import { settings, setSetting } from "./settings.ts";
import { h, iconButton } from "./ui.ts";

export class Dock {
  readonly el = h("aside", { class: "dock", hidden: true, "aria-label": "Translation" });
  private body = h("div", { class: "dock-body" }, h("span", { class: "mute" }, "Opening Google Translate…"));
  /** The recognized phrase goes here, above the Google page. */
  readonly top = h("div", { class: "dock-top" });
  private grip = h("div", { class: "dock-grip", role: "separator", "aria-orientation": "vertical", title: "Drag to resize" });
  open = false;
  private raf = 0;

  constructor(private host: HTMLElement, act: { popOut(): void; close(): void }) {
    this.el.append(
      h("header", {},
        h("span", { class: "dock-title" }, "Translation"),
        iconButton("popout", "Open in a separate window", () => act.popOut()),
        iconButton("close", "Close (Esc)", () => act.close())),
      this.top, this.body, this.grip);
    // A sidebar on the right moves when the window or the reading area changes width while its
    // own size stays the same, so the area is watched as well as the frame.
    const watch = new ResizeObserver(() => this.sync());
    watch.observe(this.body);
    watch.observe(host);
    this.grip.addEventListener("pointerdown", (e) => this.drag(e));
  }
  show() {
    this.open = true;
    this.el.hidden = false;
    this.layout();
  }
  hide() {
    this.open = false;
    this.el.hidden = true;
    this.host.style.setProperty("--dock-l", "0px");
    this.host.style.setProperty("--dock-r", "0px");
  }
  /** Side and width from the settings, kept within the window. */
  layout() {
    if (!this.open) return;
    const left = settings.ocr.dockSide === "left";
    const w = Math.round(Math.min(Math.max(settings.ocr.dockWidth, 260), Math.max(260, this.host.clientWidth * 0.7)));
    this.el.classList.toggle("right", !left);
    this.el.style.width = w + "px";
    this.host.style.setProperty("--dock-l", left ? w + "px" : "0px");
    this.host.style.setProperty("--dock-r", left ? "0px" : w + "px");
    this.sync(); // switching sides keeps the size, so no observer would notice
  }
  /** The Google page's place, in CSS pixels of the window. */
  area(): Rect {
    const r = this.body.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  }
  private sync() {
    if (!this.open || !inTauri) return;
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => void api.translatorArea(this.area()));
  }
  private drag(e: PointerEvent) {
    e.preventDefault();
    this.grip.setPointerCapture(e.pointerId);
    this.el.classList.add("resizing");
    const box = this.host.getBoundingClientRect();
    const move = (m: PointerEvent) => {
      settings.ocr.dockWidth = settings.ocr.dockSide === "left" ? m.clientX - box.left : box.right - m.clientX;
      this.layout();
    };
    const up = () => {
      this.grip.removeEventListener("pointermove", move);
      this.grip.removeEventListener("pointerup", up);
      this.grip.removeEventListener("pointercancel", up);
      this.el.classList.remove("resizing");
      setSetting("ocr", "dockWidth", Math.round(parseFloat(this.el.style.width)));
    };
    this.grip.addEventListener("pointermove", move);
    this.grip.addEventListener("pointerup", up);
    this.grip.addEventListener("pointercancel", up);
  }
}
