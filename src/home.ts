// Start screen: continue reading, open something new, look through a folder.
import { api, coverUrl, firstUrl, type Entry } from "./backend.ts";
import { forget, history, type HistoryItem } from "./settings.ts";
import { h, icon, iconButton, message, plural } from "./ui.ts";

export interface HomeActions { open(path: string, page?: number): void; pickFile(): void; pickFolder(): void; settings(): void }

export class Home {
  readonly el = h("main", { class: "home" });
  /** Folder being browsed; empty string shows the recent books. */
  private dir = "";
  private trail: string[] = [];

  constructor(private act: HomeActions) {}

  async browse(path: string, deeper = true) {
    const list = await api.listDir(path);
    if (deeper && this.dir) this.trail.push(this.dir);
    this.dir = path;
    this.el.replaceChildren(
      h("header", { class: "shelf-head" },
        iconButton("back", "Back", () => this.up()),
        h("h1", {}, base(path)),
        h("span", { class: "mute" }, plural(list.length, "item", "items"))),
      h("div", { class: "grid" }, ...list.map((e) => this.entry(e))),
    );
    this.el.scrollTop = 0;
  }
  /** Returns false when there is nowhere to go up. */
  up(): boolean {
    if (!this.dir) return false;
    const prev = this.trail.pop();
    if (prev) void this.browse(prev, false).catch(() => this.recent());
    else this.recent();
    return true;
  }
  refresh() {
    if (!this.dir) this.recent();
    else void this.browse(this.dir, false).catch(() => this.recent());
  }
  recent() {
    this.dir = "";
    this.trail = [];
    const [last, ...rest] = history;
    this.el.replaceChildren(
      h("header", { class: "home-head" }, h("h1", {}, "APBCmanga"), iconButton("settings", "Settings", () => this.act.settings())),
      h("div", { class: "panels" },
        last
          ? h("button", { class: "tile-last", onclick: () => this.act.open(last.path) },
              cover(last.path),
              h("div", { class: "last-text" },
                h("span", { class: "mute" }, last.done ? "Finished" : "Continue"),
                h("strong", {}, last.title),
                h("span", { class: "mute" }, `${last.page + 1} of ${last.total}`),
                bar(last)))
          : h("div", { class: "tile-last empty" },
              h("p", {}, "Open a chapter or a manga folder. You can also drag it into this window."),
              h("p", { class: "mute" }, "CBZ, CBR, CB7, CBT, ZIP, RAR, 7z, EPUB, PDF and folders of images.")),
        h("button", { class: "tile-open", onclick: () => this.act.pickFile() }, icon("file"), "Open file"),
        h("button", { class: "tile-open", onclick: () => this.act.pickFolder() }, icon("folder"), "Open folder")),
      ...(rest.length ? [h("h2", {}, "Recent"), h("div", { class: "grid" }, ...rest.map((x) => this.item(x)))] : []),
    );
  }
  private item(x: HistoryItem) {
    return h("div", { class: "book" },
      h("button", { class: "book-open", title: x.path, onclick: () => this.act.open(x.path) }, cover(x.path), h("span", { class: "book-name" }, x.title), bar(x)),
      h("button", { class: "book-x", title: "Remove from list", "aria-label": `Remove from list: ${x.title}`, onclick: () => (forget(x.path), this.recent()) }, icon("close")));
  }
  private entry(e: Entry) {
    const seen = history.find((x) => x.path === e.path);
    const open = () => (e.kind === "book" ? this.act.open(e.path) : void this.browse(e.path).catch((err) => alert(message(err))));
    return h("div", { class: "book" },
      h("button", { class: "book-open", title: e.name, onclick: open },
        e.kind === "book" ? cover(e.path) : h("span", { class: "cover folder" }, icon("folder")),
        h("span", { class: "book-name" }, e.name), seen ? bar(seen) : null));
  }
}

const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

function bar(x: HistoryItem) {
  const part = x.total > 1 ? x.page / (x.total - 1) : 1;
  return h("span", { class: "bar", role: "img", "aria-label": `Read ${Math.round(part * 100)}%` }, h("i", { style: `width:${Math.round(part * 100)}%` }));
}

// ------------------------------------------------------------ covers

const COVER_W = 320;

export async function makeCover(bmp: ImageBitmapSource): Promise<Uint8Array> {
  const b = await createImageBitmap(bmp, { resizeWidth: COVER_W, resizeQuality: "high" });
  const c = new OffscreenCanvas(b.width, Math.min(b.height, COVER_W * 1.6));
  c.getContext("2d")!.drawImage(b, 0, 0);
  b.close();
  return new Uint8Array(await (await c.convertToBlob({ type: "image/webp", quality: 0.82 })).arrayBuffer());
}

let jobs = Promise.resolve();
const near = new IntersectionObserver((list) => {
  for (const e of list) {
    if (!e.isIntersecting) continue;
    near.unobserve(e.target);
    const img = e.target as HTMLImageElement, path = img.dataset.path!;
    img.onload = () => img.classList.add("ok");
    img.onerror = () => {
      img.onerror = null;
      // Not cached yet: make it from the first page, one at a time.
      jobs = jobs.then(async () => {
        if (!img.isConnected) return;
        const r = await fetch(firstUrl(path));
        if (!r.ok) return;
        const data = await makeCover(await r.blob());
        img.src = URL.createObjectURL(new Blob([data as BlobPart], { type: "image/webp" }));
        await api.saveCover(path, data);
      }).catch((err) => console.warn("cover", path, err));
    };
    img.src = coverUrl(path);
  }
}, { rootMargin: "300px" });

function cover(path: string) {
  const img = h("img", { alt: "", draggable: false });
  img.dataset.path = path;
  near.observe(img);
  return h("span", { class: "cover" }, img);
}
