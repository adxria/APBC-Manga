// All pages of the open book as thumbnails, to jump around without turning one by one.
import { notebook } from "./notebook.ts";
import type { Reader } from "./reader.ts";
import { h, iconButton } from "./ui.ts";

const THUMB_W = 220;

export class Overview {
  readonly el = h("section", { class: "overview", hidden: true, "aria-label": "All pages" });
  private queue: HTMLElement[] = [];
  private busy = 0;
  private near = new IntersectionObserver((list) => {
    for (const { target, isIntersecting } of list) {
      const at = this.queue.indexOf(target as HTMLElement);
      if (isIntersecting && at < 0) this.queue.push(target as HTMLElement);
      else if (!isIntersecting && at >= 0) this.queue.splice(at, 1); // scrolled past before its turn came
    }
    this.pump();
  }, { root: this.el, rootMargin: "400px" });

  constructor(private reader: Reader) {}

  get open() {
    return !this.el.hidden;
  }
  toggle(on = !this.open) {
    if (on === this.open) return;
    this.near.disconnect();
    this.queue = [];
    this.el.hidden = !on;
    if (!on) {
      this.el.replaceChildren();
      return this.reader.el.focus();
    }
    const { pages, page, book, rtl } = this.reader;
    const saved = new Set(notebook.saved.flatMap((n) => (n.from?.path === book?.path ? [n.from!.page] : [])));
    const cells = pages.map((p, i) => {
      const b = h("button", { class: "thumb", "aria-label": `Page ${i + 1}${saved.has(i) ? ", has saved words" : ""}`, "aria-current": i === page ? "page" : undefined, onclick: () => (this.toggle(false), this.reader.goto(i)) },
        h("span", { class: "thumb-pic", style: `aspect-ratio:${p.w || 2}/${Math.min(p.h || 3, (p.w || 2) * 2)}` }), h("span", {}, String(i + 1)), saved.has(i) && h("i", { class: "dot", title: "Has saved words" }));
      b.dataset.page = String(i);
      this.near.observe(b);
      return b;
    });
    this.el.replaceChildren(
      h("header", {}, h("h2", {}, "All pages"), iconButton("close", "Close (Esc)", () => this.toggle(false))),
      h("div", { class: "thumbs", dir: rtl ? "rtl" : "ltr" }, ...cells));
    cells[page]?.scrollIntoView({ block: "center" });
    cells[page]?.focus({ preventScroll: true });
  }
  /** Arrow keys walk over the thumbnails. */
  move(code: string) {
    const all = [...this.el.querySelectorAll<HTMLElement>(".thumb")];
    const at = Math.max(0, all.indexOf(document.activeElement as HTMLElement));
    const row = Math.max(1, all.findIndex((c) => c.offsetTop > all[0].offsetTop));
    const side = this.reader.rtl ? -1 : 1;
    const step = { ArrowLeft: -side, ArrowRight: side, ArrowUp: -row, ArrowDown: row, Home: -at, End: all.length }[code];
    if (step) all[Math.min(all.length - 1, Math.max(0, at + step))]?.focus();
    return step !== undefined;
  }
  private pump() {
    while (this.busy < 3 && this.queue.length) {
      const cell = this.queue.shift()!;
      this.near.unobserve(cell);
      this.busy++;
      this.draw(cell).catch((e) => console.warn("thumbnail", e)).finally(() => (this.busy--, this.pump()));
    }
  }
  private async draw(cell: HTMLElement) {
    const page = await this.reader.renderer.picture(Number(cell.dataset.page), THUMB_W);
    const small = await createImageBitmap(page, { resizeWidth: THUMB_W, resizeQuality: "medium" });
    page.close();
    if (!cell.isConnected) return small.close();
    const c = h("canvas", { width: small.width, height: small.height });
    c.getContext("bitmaprenderer")!.transferFromImageBitmap(small);
    cell.querySelector(".thumb-pic")!.append(c);
  }
}
