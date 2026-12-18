// Start screen: the library. Continue reading, the series read so far, folders added to the
// library, and browsing a folder chapter by chapter.
import { api, coverUrl, firstUrl, type Entry } from "./backend.ts";
import { forgetWhere, history, patchItem, recall, remember, restore, setShelves, shelves, type HistoryItem } from "./settings.ts";
import { h, icon, iconButton, message, plural, toast } from "./ui.ts";

export interface HomeActions { open(path: string): void; pickFile(): void; pickFolder(): void; settings(): void }

/** Books read in one folder: chapters of a series, or a single book on its own. */
interface Series { folder: string; name: string; items: HistoryItem[]; latest: HistoryItem }
type Filter = "all" | "reading" | "finished";
type Sort = "recent" | "title";

export class Home {
  readonly el = h("main", { class: "home" });
  /** Folder being browsed; empty string shows the library. */
  private dir = "";
  private trail: string[] = [];
  private query = "";
  private filter: Filter = "all";
  private sort: Sort = "recent";
  /** Paths found missing by the last check; checked again every time the library is shown. */
  private missing = new Set<string>();
  private checking = 0;

  constructor(private act: HomeActions) {
    // Ctrl+F or / searches the library. Caught first, so that F does not also go full screen.
    window.addEventListener("keydown", (e) => {
      if (this.el.hidden || this.dir || !((e.ctrlKey && !e.altKey && e.code === "KeyF") || (e.key === "/" && !(e.target as Element).matches("input")))) return;
      const s = this.el.querySelector<HTMLInputElement>(".search input");
      if (!s) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      s.focus();
      s.select();
    }, true);
  }

  // ---------------------------------------------------------- folder view

  async browse(path: string, deeper = true) {
    const list = await api.listDir(path);
    if (deeper && this.dir) this.trail.push(this.dir);
    this.dir = path;
    const books = list.filter((e) => e.kind === "book");
    const next = nextUp(books);
    const pinned = shelves.includes(path);
    this.el.replaceChildren(
      h("header", { class: "lib-head" },
        iconButton("back", "Back", () => this.up()),
        h("div", { class: "lib-title" },
          h("h1", {}, base(path)),
          h("span", { class: "mute", title: path }, folderSummary(list, books))),
        h("div", { class: "lib-actions" },
          next && h("button", { class: "btn primary", onclick: () => this.act.open(next.e.path) }, icon("play"), next.label),
          h("button", { class: "btn", "aria-pressed": String(pinned), onclick: () => this.pin(path, !pinned) }, icon(pinned ? "check" : "plus"), pinned ? "In library" : "Add to library"),
          iconButton("folder", "Show in Explorer", () => this.reveal(path)))),
      list.length
        ? h("div", { class: "shelf" }, ...list.map((e) => this.entry(e)))
        : h("p", { class: "empty-line" }, "Nothing to read in this folder."),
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

  private entry(e: Entry) {
    if (e.kind === "folder") {
      const pinned = shelves.includes(e.path);
      return this.card({
        label: e.name, title: e.path,
        art: folderArt(),
        lines: [h("span", { class: "card-name" }, e.name), pinned && h("span", { class: "card-meta" }, "In library")],
        open: () => void this.browse(e.path).catch((err) => toast(message(err))),
        menu: () => [
          ["Open", () => void this.browse(e.path).catch((err) => toast(message(err)))],
          [pinned ? "Remove from library" : "Add to library", () => this.pin(e.path, !pinned)],
          ["Show in Explorer", () => this.reveal(e.path)],
        ],
      });
    }
    const seen = recall(e.path);
    return this.card({
      label: e.name, title: e.path,
      art: cover(e.path, e.name, seen),
      lines: [h("span", { class: "card-name" }, !seen && h("i", { class: "new", title: "Not opened yet" }), e.name), h("span", { class: "card-meta" }, seen ? status(seen) : "")],
      open: () => this.act.open(e.path),
      remove: seen && (() => this.remove([seen], `“${seen.title}”`)),
      menu: () => this.bookMenu(e.path, seen),
    });
  }

  // ---------------------------------------------------------- library view

  recent() {
    this.dir = "";
    this.trail = [];
    const searching = this.query.trim() !== "";
    const reading = history.filter((x) => !x.done && !this.missing.has(x.path));
    const [hero, ...more] = reading.length ? reading : history.filter((x) => !this.missing.has(x.path));
    const series = this.series();
    const missing = history.filter((x) => this.missing.has(x.path));

    const search = h("input", {
      type: "search", placeholder: "Search the library", "aria-label": "Search the library", value: this.query,
      oninput: () => {
        this.query = search.value;
        this.recent();
        const s = this.el.querySelector<HTMLInputElement>(".search input");
        s?.focus();
        s?.setSelectionRange(s.value.length, s.value.length);
      },
    });
    const keepScroll = this.el.scrollTop;
    this.el.replaceChildren(
      h("header", { class: "lib-head top-head" },
        h("h1", { class: "lib-name" }, "Library"),
        history.length ? h("label", { class: "search" }, icon("search"), search) : h("span", { class: "grow" }),
        h("div", { class: "lib-actions" },
          // An empty library has these buttons in its welcome already.
          ...(history.length || shelves.length ? [
            h("button", { class: "btn", onclick: () => this.act.pickFile() }, icon("file"), "Open file"),
            h("button", { class: "btn", onclick: () => this.act.pickFolder() }, icon("folder"), "Open folder")] : []),
          iconButton("settings", "Settings", () => this.act.settings()))),
      ...(history.length || shelves.length ? [] : [this.welcome()]),
      ...(!searching && hero ? [this.hero(hero)] : []),
      ...(!searching && more.length ? [h("section", { class: "lib-section" },
        h("h2", {}, "Also reading"),
        h("div", { class: "row" }, ...more.slice(0, 12).map((x) => this.rowItem(x))))] : []),
      ...(history.length ? [h("section", { class: "lib-section" },
        h("div", { class: "section-head" },
          h("h2", {}, searching ? `Found ${plural(series.length, "title", "titles")}` : "Read so far"),
          segmented<Filter>("Show", { all: "All", reading: "Reading", finished: "Finished" }, this.filter, (v) => ((this.filter = v), this.recent())),
          segmented<Sort>("Sort", { recent: "Recent", title: "A–Z" }, this.sort, (v) => ((this.sort = v), this.recent())),
          missing.length ? h("button", { class: "link", onclick: () => this.remove(missing, plural(missing.length, "missing book", "missing books")) }, `Remove ${plural(missing.length, "missing book", "missing books")}`) : null),
        series.length
          ? h("div", { class: "shelf" }, ...series.map((s) => this.seriesCard(s)))
          : h("p", { class: "empty-line" }, searching ? `Nothing called “${this.query.trim()}”.` : this.filter === "reading" ? "Nothing in progress." : "Nothing finished yet."))] : []),
      ...(shelves.length && !searching ? [h("section", { class: "lib-section" },
        h("h2", {}, "Folders"),
        h("div", { class: "folders" }, ...shelves.map((f) => this.shelfItem(f))))] : []),
    );
    this.el.scrollTop = keepScroll;
    void this.check();
  }

  private welcome() {
    return h("section", { class: "welcome" },
      h("h2", {}, "Open a chapter or a manga folder"),
      h("p", { class: "mute" }, "Or drag it into this window. CBZ, CBR, CB7, CBT, ZIP, RAR, 7z, EPUB, PDF and folders of images."),
      h("p", { class: "mute" }, "Everything you read appears here, grouped by series, with your place in each."),
      h("div", { class: "lib-actions" },
        h("button", { class: "btn primary", onclick: () => this.act.pickFolder() }, icon("folder"), "Open folder"),
        h("button", { class: "btn", onclick: () => this.act.pickFile() }, icon("file"), "Open file")));
  }

  private hero(x: HistoryItem) {
    const folder = parent(x.path), name = base(folder);
    const art = cover(x.path, x.title, x);
    const backdrop = cover(x.path, "", undefined);
    backdrop.classList.add("backdrop");
    return h("section", { class: "hero", "aria-label": x.done ? "Last read" : "Continue reading" },
      backdrop,
      h("button", { class: "hero-cover", title: x.path, "aria-label": `${x.done ? "Open" : "Continue"} ${x.title}`, onclick: () => this.act.open(x.path) }, art),
      h("div", { class: "hero-text" },
        h("span", { class: "hero-series" }, name),
        h("h2", { class: "hero-title" }, x.title),
        h("span", { class: "mute" }, `${status(x)}, ${ago(x.ts)}`),
        bar(x, true),
        h("div", { class: "lib-actions" },
          h("button", { class: "btn primary", onclick: () => this.act.open(x.path) }, icon("play"), x.done ? "Read again" : "Continue"),
          h("button", { class: "btn", onclick: () => void this.browse(folder).catch((e) => toast(message(e))) }, "All chapters"),
          this.moreButton(() => this.bookMenu(x.path, x), x.title))));
  }

  private rowItem(x: HistoryItem) {
    return this.card({
      label: x.title, title: x.path, wide: true,
      art: cover(x.path, x.title, x),
      lines: [h("span", { class: "card-series" }, base(parent(x.path))), h("span", { class: "card-name" }, x.title), h("span", { class: "card-meta" }, `${status(x)}, ${ago(x.ts)}`)],
      open: () => this.act.open(x.path),
      remove: () => this.remove([x], `“${x.title}”`),
      menu: () => this.bookMenu(x.path, x),
    });
  }

  private seriesCard(s: Series) {
    const one = s.items.length === 1, x = s.latest;
    const gone = s.items.every((i) => this.missing.has(i.path));
    const done = s.items.filter((i) => i.done).length;
    const meta = one ? status(x) : done === s.items.length ? `${plural(done, "chapter", "chapters")}, all finished` : `${plural(s.items.length, "chapter", "chapters")}, ${done} finished`;
    const openFolder = () => void this.browse(s.folder).catch((e) => toast(message(e)));
    return this.card({
      label: one ? x.title : s.name, title: one ? x.path : s.folder, missing: gone,
      art: cover(x.path, one ? x.title : s.name, x, !one),
      lines: [
        h("span", { class: "card-name" }, one ? x.title : s.name),
        h("span", { class: "card-meta" }, gone ? "Not found" : meta),
        !one && h("span", { class: "card-meta" }, `Last: ${x.title}`),
      ],
      open: one ? () => (gone ? this.notFound(x) : this.act.open(x.path)) : gone ? () => this.notFound(x) : openFolder,
      remove: () => this.remove(s.items, one ? `“${x.title}”` : `“${s.name}”`),
      menu: () => gone
        ? [["Remove from library", () => this.remove(s.items, one ? `“${x.title}”` : `“${s.name}”`)]]
        : one
        ? this.bookMenu(x.path, x)
        : [
          ["Continue", () => this.act.open(x.path)],
          ["All chapters", openFolder],
          ["Show in Explorer", () => this.reveal(s.folder)],
          ["Remove from library", () => this.remove(s.items, `“${s.name}”`)],
        ],
    });
  }

  private shelfItem(f: string) {
    const gone = this.missing.has(f);
    return this.card({
      label: base(f), title: f, missing: gone, wide: true,
      art: folderArt(),
      lines: [h("span", { class: "card-name" }, base(f)), h("span", { class: "card-meta", title: f }, gone ? "Not found" : parent(f) || f)],
      open: () => void this.browse(f).catch((e) => toast(message(e))),
      remove: () => this.pin(f, false),
      menu: () => gone
        ? [["Remove from library", () => this.pin(f, false)]]
        : [
          ["Open", () => void this.browse(f).catch((e) => toast(message(e)))],
          ["Show in Explorer", () => this.reveal(f)],
          ["Remove from library", () => this.pin(f, false)],
        ],
    });
  }

  /** Books grouped by folder, filtered and sorted as chosen. */
  private series(): Series[] {
    const groups = new Map<string, HistoryItem[]>();
    for (const x of history) {
      const f = parent(x.path);
      groups.set(f, [...(groups.get(f) ?? []), x]);
    }
    const q = this.query.trim().toLowerCase();
    let list = [...groups].map(([folder, items]) => ({ folder, name: base(folder), items, latest: items[0] }));
    if (q) list = list.filter((s) => s.name.toLowerCase().includes(q) || s.items.some((x) => x.title.toLowerCase().includes(q)));
    if (this.filter !== "all") list = list.filter((s) => s.latest.done === (this.filter === "finished"));
    const name = (s: Series) => (s.items.length === 1 ? s.latest.title : s.name);
    return this.sort === "title" ? list.sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: "base" })) : list;
  }

  // ---------------------------------------------------------- actions

  private bookMenu(path: string, x?: HistoryItem): MenuItem[] {
    const items: MenuItem[] = [[x && !x.done ? "Continue" : "Open", () => this.act.open(path)]];
    if (x) {
      if (x.page > 0 || x.done) items.push(["Read from the start", () => (patchItem(path, { page: 0, done: false }), this.act.open(path))]);
      items.push(x.done
        ? ["Mark as unread", () => (patchItem(path, { page: 0, done: false }), this.refresh())]
        : ["Mark as read", () => (patchItem(path, { page: Math.max(0, x.total - 1), done: true }), this.refresh())]);
    } else {
      items.push(["Mark as read", () => this.markRead(path)]);
    }
    items.push(["All chapters", () => void this.browse(parent(path)).catch((e) => toast(message(e)))]);
    items.push(["Show in Explorer", () => this.reveal(path)]);
    if (x) items.push(["Remove from library", () => this.remove([x], `“${x.title}”`)]);
    return items;
  }
  /** A book never opened has no page count yet: it is opened first to find out. */
  private async markRead(path: string) {
    try {
      const b = await api.openBook(path);
      void api.closeBook(b.id);
      remember({ path: b.path, title: b.title, page: Math.max(0, b.pages.length - 1), total: b.pages.length, ts: Date.now(), done: true });
      this.refresh();
    } catch (e) {
      toast(message(e));
    }
  }
  /** Only the reading history is removed; the files stay where they are. */
  private remove(items: HistoryItem[], what: string) {
    const paths = new Set(items.map((x) => x.path));
    const gone = forgetWhere((x) => paths.has(x.path));
    this.refresh();
    toast(`Removed ${what} from the library. The files are not deleted.`, { label: "Undo", run: () => (restore(gone), this.refresh()) }, 7000);
  }
  private pin(path: string, on: boolean) {
    const before = shelves;
    setShelves(on ? [...shelves, path] : shelves.filter((f) => f !== path));
    this.refresh();
    if (!on) toast(`Removed “${base(path)}” from the library. The folder is not deleted.`, { label: "Undo", run: () => (setShelves(before), this.refresh()) }, 7000);
  }
  private reveal(path: string) {
    api.reveal(path).catch((e) => toast(message(e)));
  }
  private notFound(x: HistoryItem) {
    toast(`“${x.title}” is no longer at ${x.path}. It was moved or deleted.`, { label: "Remove", run: () => this.remove([x], `“${x.title}”`) }, 8000);
  }
  /** Marks books and folders that were moved or deleted since they were read. */
  private async check() {
    const mine = ++this.checking;
    const paths = [...history.map((x) => x.path), ...shelves];
    if (!paths.length) return;
    const found = await api.exists(paths).catch(() => null);
    if (!found || mine !== this.checking || this.dir) return;
    const missing = new Set(paths.filter((_, i) => !found[i]));
    if (missing.size === this.missing.size && [...missing].every((p) => this.missing.has(p))) return;
    this.missing = missing;
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-path]")?.dataset.path;
    this.recent();
    if (focus) this.el.querySelector<HTMLElement>(`[data-path="${CSS.escape(focus)}"] .card-open`)?.focus();
  }

  // ---------------------------------------------------------- pieces

  private card(o: {
    label: string; title: string; art: HTMLElement; lines: (Node | string | null | false | undefined)[];
    open(): void; menu(): MenuItem[]; remove?: false | (() => void); missing?: boolean; wide?: boolean;
  }) {
    const el = h("div", { class: `card${o.wide ? " wide" : ""}${o.missing ? " missing" : ""}` },
      h("button", { class: "card-open", title: o.title, onclick: o.open }, o.art, h("span", { class: "card-text" }, ...o.lines)),
      this.moreButton(o.menu, o.label));
    el.dataset.path = o.title;
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showMenu(o.menu(), { x: e.clientX, y: e.clientY });
    });
    el.addEventListener("keydown", (e) => {
      if (e.code === "Delete" && o.remove) {
        e.preventDefault();
        e.stopPropagation();
        // Keep the keyboard in the same list: the next card (or the one before) gets the focus.
        const near = (el.nextElementSibling ?? el.previousElementSibling) as HTMLElement | null;
        const list = el.parentElement?.className;
        o.remove();
        const sel = near?.dataset.path && `.${list} > [data-path="${CSS.escape(near.dataset.path)}"] .card-open`;
        (sel ? this.el.querySelector<HTMLElement>(sel) : null)?.focus();
      } else if (e.code === "ContextMenu" || (e.shiftKey && e.code === "F10")) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        showMenu(o.menu(), { x: r.left + 12, y: r.top + 12 });
      }
    });
    return el;
  }
  private moreButton(menu: () => MenuItem[], label: string) {
    const b = iconButton("more", `More for ${label}`, () => {
      const r = b.getBoundingClientRect();
      showMenu(menu(), { x: r.right, y: r.bottom + 4 }, b);
    }, { class: "ib more" });
    return b;
  }
}

// ------------------------------------------------------------ small helpers

const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const parent = (p: string) => p.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "");

function status(x: HistoryItem) {
  if (x.done) return "Finished";
  return x.page === 0 ? `Started, ${plural(x.total, "page", "pages")}` : `Page ${x.page + 1} of ${x.total}`;
}

function ago(ts: number) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const hours = Math.round(m / 60);
  if (hours < 24) return `${hours} h ago`;
  const d = Math.round(hours / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined });
}

function folderSummary(list: Entry[], books: Entry[]) {
  const folders = list.length - books.length;
  const read = books.filter((e) => recall(e.path)?.done).length;
  const parts = [folders && plural(folders, "folder", "folders"), books.length && plural(books.length, "chapter", "chapters"), read && `${read} read`];
  return parts.filter(Boolean).join(", ") || "Empty";
}

/** The chapter to read next in a folder: the one in progress, or the one after the last finished. */
function nextUp(books: Entry[]): { e: Entry; label: string } | undefined {
  if (!books.length) return;
  let last = -1;
  books.forEach((e, i) => {
    const x = recall(e.path);
    if (x && (last < 0 || x.ts > recall(books[last].path)!.ts)) last = i;
  });
  if (last < 0) return { e: books[0], label: "Start reading" };
  const x = recall(books[last].path)!;
  if (!x.done) return { e: books[last], label: `Continue ${books[last].name}` };
  const n = books[last + 1];
  return n && { e: n, label: `Next: ${n.name}` };
}

function bar(x: HistoryItem, big = false) {
  const part = x.done ? 1 : x.total > 1 ? x.page / (x.total - 1) : 0;
  return h("span", { class: `bar${big ? " big" : ""}`, role: "img", "aria-label": `Read ${Math.round(part * 100)}%` }, h("i", { style: `width:${Math.round(part * 100)}%` }));
}

function segmented<T extends string>(label: string, options: Record<T, string>, value: T, set: (v: T) => void) {
  return h("div", { class: "seg small", role: "radiogroup", "aria-label": label },
    ...(Object.entries(options) as [T, string][]).map(([k, v]) => h("button", { role: "radio", "aria-checked": String(k === value), onclick: () => set(k) }, v)));
}

const folderArt = () => h("span", { class: "cover folder" }, icon("folder"));

// ------------------------------------------------------------ menu

type MenuItem = [string, () => void];
let closeMenu: (() => void) | undefined;

function showMenu(items: MenuItem[], at: { x: number; y: number }, from?: HTMLElement) {
  closeMenu?.();
  const menu = h("div", { class: "menu", role: "menu" },
    ...items.map(([label, run]) => h("button", { role: "menuitem", onclick: () => (close(), run()) }, label)));
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(at.x - (from ? r.width : 0), innerWidth - r.width - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) + "px";
  const first = menu.querySelector("button");
  first?.focus();
  const away = (e: Event) => !menu.contains(e.target as Node) && close();
  const keys = (e: KeyboardEvent) => {
    const all = [...menu.querySelectorAll("button")], i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.code === "Escape" || e.code === "Tab") close();
    else if (e.code === "ArrowDown") all[(i + 1) % all.length].focus();
    else if (e.code === "ArrowUp") all[(i - 1 + all.length) % all.length].focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  function close() {
    if (closeMenu !== close) return;
    closeMenu = undefined;
    menu.remove();
    removeEventListener("pointerdown", away, true);
    removeEventListener("keydown", keys, true);
    removeEventListener("blur", close);
    removeEventListener("resize", close);
    document.removeEventListener("scroll", close, true);
    if (menu.contains(document.activeElement) || document.activeElement === document.body) from?.focus();
  }
  closeMenu = close;
  addEventListener("pointerdown", away, true);
  addEventListener("keydown", keys, true);
  addEventListener("blur", close);
  addEventListener("resize", close);
  document.addEventListener("scroll", close, true);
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

/** `stack`: a series of several chapters is drawn as a pile of volumes. */
function cover(path: string, name: string, x?: HistoryItem, stack = false) {
  const img = h("img", { alt: "", draggable: false });
  img.dataset.path = path;
  near.observe(img);
  // Until the picture comes (or when the file is gone and nothing was cached), the initial.
  return h("span", { class: `cover${stack ? " stack" : ""}` },
    h("b", { "aria-hidden": "true" }, name.trim().charAt(0).toUpperCase()),
    img,
    x && !x.done && bar(x),
    x?.done && h("span", { class: "done", title: "Finished" }, icon("check")));
}
