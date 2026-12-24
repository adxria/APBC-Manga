import { api, inTauri, mangaBase, type BookInfo, type Entry } from "./backend.ts";
import { Dock } from "./dock.ts";
import type { Screen } from "./header.ts";
import { Home, makeCover } from "./home.ts";
import { comboLabel, comboOf, findAction, mouseCombo, type Action } from "./keys.ts";
import { looksLikeStrip, type Fit, type Rect } from "./layout.ts";
import { answer, loadNotebook, pictureKey, save, savedNote, translatedNow, type Place } from "./notebook.ts";
import { assemble, bubbleAt } from "./ocrtext.ts";
import { Overview } from "./overview.ts";
import { FIT_NAMES, MODE_NAMES, Panel, recording } from "./panel.ts";
import { Phrase } from "./phrase.ts";
import type { CropPart } from "./render.worker.ts";
import type { PageSource } from "./renderer.ts";
import { Reader } from "./reader.ts";
import { hush } from "./speech.ts";
import { Selector } from "./select.ts";
import { loadHistory, loadSettings, loadShelves, onSettings, recall, recallView, remember, saveSettings, setSetting, settings, type Mode, type ViewSettings } from "./settings.ts";
import { flushAll } from "./stored.ts";
import { h, icon, iconButton, message, toast } from "./ui.ts";
import { makePicture, removeNote, Words } from "./words.ts";

const app = document.getElementById("app")!;

// ------------------------------------------------------------ pieces of the window

const reader = new Reader({ moved, edge, tap: () => bars(!app.classList.contains("bars")) });
const selector = new Selector(reader.el, (r) => void translateArea(r), (p) => void translateBubble(p));
const phrase = new Phrase({ ask: () => void ask().catch((e) => toast(message(e), undefined, 7000)), save: savePhrase });
const overview = new Overview(reader);
const panel = new Panel({ get: () => (reader.book ? reader.view : settings.view), set: setView }, () => {
  app.classList.toggle("with-panel", panel.open);
  // In a narrow window the panel lies over the page, where the Google page would cover it.
  if (panel.open && dock.open && innerWidth <= 760) hideTranslation();
});
const screens = { go: showScreen, settings: () => panel.toggle() };
const home = new Home({ ...screens, open: (p) => void open(p), pickFile: () => void pick(false), pickFolder: () => void pick(true) });
const words = new Words({ ...screens, open: (p, page) => void open(p, page) });

const title = h("div", { class: "title" });
const modes = (["single", "double", "auto", "strip"] as Mode[]).map((m) => iconButton(m, MODE_NAMES[m], () => setView({ mode: m })));
const dirButton = h("button", { class: "ib", onclick: () => run("dir") });
const sidebarButton = iconButton("sidebar", "", () => run("sidebar"));
const prevCh = iconButton("prev", "", () => run("prevChapter")), nextCh = iconButton("next", "", () => run("nextChapter"));
const topBar = h("header", { class: "top" },
  iconButton("back", "Library", () => run("library")), title,
  h("div", { class: "cluster" }, ...modes), dirButton,
  h("button", { class: "ib accent", onclick: () => run("ocr"), "aria-label": "Translate" }, icon("select"), h("span", {}, "Translate")),
  sidebarButton,
  iconButton("settings", "Settings", () => run("settings")), iconButton("full", "Full screen", () => run("fullscreen")));
const pageInput = h("input", { class: "page-input", inputMode: "numeric", "aria-label": "Page number" });
const total = h("span", {});
const range = h("input", { type: "range", min: "0", step: "1", "aria-label": "Page" });
const bottomBar = h("footer", { class: "bottom" }, prevCh, iconButton("pages", "All pages", () => run("pages")), h("div", { class: "page-no" }, pageInput, total), range, nextCh);
const corner = h("div", { class: "corner", "aria-hidden": "true" });
const zoomChip = h("button", { class: "zoom-chip", hidden: true, onclick: () => (reader.setZoom(1), reader.el.focus()) });
const readerView = h("section", { class: "reading", hidden: true }, reader.el, selector.el, corner, zoomChip, topBar, bottomBar, overview.el);
const dock = new Dock(readerView, {
  popOut: () => switchView("popup"),
  close: () => hideTranslation(),
});
readerView.append(dock.el);
app.append(home.el, words.el, readerView, panel.el);

// ------------------------------------------------------------ opening

let siblings: Entry[] = [];
let chapter = -1;
let closePdf: (() => void) | undefined;
let opening = 0;
let edgeArmed: { dir: number; until: number } | undefined;

async function open(path: string, at?: "end" | number) {
  const mine = ++opening;
  app.classList.add("busy");
  document.querySelector(".toast")?.remove();
  try {
    if ((await api.inspect(path)).what === "shelf") {
      if (mine !== opening) return;
      closeReader("library");
      await home.browse(path);
      return;
    }
    const book = await api.openBook(path);
    let pages = book.pages, source: PageSource | undefined, close: (() => void) | undefined;
    if (book.kind === "pdf") {
      const { openPdf } = await import("./pdf.ts");
      ({ pages, source, close } = await openPdf(book));
    }
    if (mine !== opening) {
      close?.();
      return void api.closeBook(book.id);
    }
    leaveBook();
    closePdf = close;
    const known = recall(book.path);
    const view: ViewSettings = { ...pickView(settings.view), ...recallView(book.path) };
    if (!known?.view && settings.view.autoStrip && looksLikeStrip(pages)) view.mode = "strip";
    // A finished chapter is read again from the start, unless it was left in the middle since.
    const place = known && !(known.done && known.page >= known.total - 2) ? known.page : 0;
    wasDone = !!known?.done;
    const start = book.start ?? (at === "end" ? pages.length - 1 : at ?? place);
    home.el.hidden = words.el.hidden = true;
    readerView.hidden = false;
    reader.open(book, pages, start, view, known?.alone ?? [], source);
    reader.el.focus();
    document.title = `${book.title} — APBC Manga`;
    title.textContent = book.title;
    title.title = book.path;
    bars(true);
    barsTimer = window.setTimeout(() => bars(false), 1800);
    if (book.streaming) void followSizes(book);
    void cacheCover(book, source);
    void findSiblings(book);
    void api.ocrWarm(settings.ocr.engine);
    if (settings.ocr.show !== "browser") void api.translatorWarm(settings.ocr.from, settings.ocr.to, settings.ocr.dark);
  } catch (e) {
    if (mine === opening) toast(message(e), undefined, 7000);
  } finally {
    if (mine === opening) app.classList.remove("busy");
  }
}
const pickView = (v: ViewSettings): ViewSettings => ({ mode: v.mode, dir: v.dir, fit: v.fit });

async function followSizes(b: BookInfo) {
  while (reader.book === b) {
    const s = await api.bookSizes(b.id).catch(() => null);
    if (!s || reader.book !== b) return;
    reader.updateSizes(s.sizes);
    if (s.done) {
      if (s.error) toast(s.error, undefined, 7000);
      else if (!recall(b.path)?.view && settings.view.autoStrip && looksLikeStrip(reader.pages)) setView({ mode: "strip" });
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}
async function cacheCover(b: BookInfo, source?: PageSource) {
  try {
    if ((await fetch(`${mangaBase}cover/${encodeURIComponent(b.path)}`)).ok) return;
    const bmp = source ? await source.draw(0) : await (await fetch(`${mangaBase}${b.id}/0`)).blob();
    await api.saveCover(b.path, await makeCover(bmp));
  } catch (e) {
    console.warn("cover", e);
  }
}
async function findSiblings(b: BookInfo) {
  siblings = [];
  chapter = -1;
  const list = await api.siblings(b.path).catch(() => []);
  if (reader.book !== b) return;
  siblings = list;
  chapter = list.findIndex((e) => e.path === b.path);
  const label = (x: HTMLElement, e: Entry | undefined, none: string) => {
    x.title = e ? e.name : none;
    x.setAttribute("aria-label", x.title);
    (x as HTMLButtonElement).disabled = !e;
  };
  label(prevCh, siblings[chapter - 1], "This is the first chapter in the folder");
  label(nextCh, siblings[chapter + 1], "This is the last chapter in the folder");
  foot();
}
function foot() {
  const next = chapter >= 0 ? siblings[chapter + 1] : undefined;
  reader.stripFoot?.replaceChildren(next ? h("button", { class: "btn", onclick: () => void open(next.path) }, `Next: ${next.name}`) : h("span", { class: "mute" }, "The end"));
}
function leaveBook() {
  if (!reader.book) return;
  const id = reader.book.id;
  hideTranslation();
  overview.toggle(false);
  reader.close();
  closePdf?.();
  closePdf = undefined;
  void api.closeBook(id);
  void flushAll();
}
function closeReader(to: Screen) {
  leaveBook();
  readerView.hidden = true;
  home.el.hidden = to !== "library";
  words.el.hidden = to !== "words";
  document.title = "APBC Manga";
}
function showScreen(to: Screen) {
  closeReader(to);
  to === "words" ? words.show() : home.refresh();
}
function library() {
  if (home.el.hidden) showScreen("library");
  else home.up();
}
async function pick(directory: boolean) {
  if (!inTauri) return toast("File picking only works in the app");
  const { open: dialog } = await import("@tauri-apps/plugin-dialog");
  const p = await dialog({
    directory, multiple: false, title: directory ? "Manga folder" : "Chapter or page",
    filters: directory ? undefined : [
      { name: "Manga", extensions: ["cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar", "epub", "pdf", "jpg", "jpeg", "png", "webp", "gif", "avif", "bmp"] },
    ],
  });
  if (typeof p === "string") void open(p);
}

// ------------------------------------------------------------ position, bars, chapters

function moved() {
  const b = reader.book;
  if (!b) return;
  const n = reader.pages.length;
  range.max = String(n - 1);
  range.value = String(reader.page);
  range.dir = reader.rtl ? "rtl" : "ltr";
  range.style.setProperty("--at", `${n > 1 ? (reader.page / (n - 1)) * 100 : 100}%`);
  if (document.activeElement !== pageInput) pageInput.value = reader.label;
  total.textContent = ` / ${n}`;
  corner.textContent = `${reader.label} / ${n}`;
  const zoomed = reader.zoom !== 1;
  zoomChip.hidden = !zoomed;
  if (zoomed) zoomChip.textContent = `${Math.round(reader.zoom * 100)}%  ·  Reset`;
  zoomChip.title = "Back to the whole page" + (settings.keys.zoomReset[0] ? ` (${comboLabel(settings.keys.zoomReset[0])})` : "");
  modes.forEach((m, i) => m.setAttribute("aria-pressed", String(reader.view.mode === (["single", "double", "auto", "strip"] as Mode[])[i])));
  const rtl = reader.view.dir === "rtl";
  dirButton.replaceChildren(icon(rtl ? "rtl" : "ltr"));
  dirButton.title = rtl ? "Right to left" : "Left to right";
  dirButton.setAttribute("aria-label", "Reading direction: " + dirButton.title.toLowerCase());
  bottomBar.classList.toggle("rtl", reader.rtl);
  const key = b.id + ":" + reader.label;
  if (key !== lastPlace) {
    lastPlace = key;
    edgeArmed = undefined;
    // Scrolling the strip past a page is not turning it: there the outline stays on its page and
    // scrolls away with it, and a translation stays open.
    if (!reader.isStrip) {
      const armed = selector.active;
      if (settings.ocr.show === "browser" || (settings.ocr.autoHide && settings.ocr.show === "popup")) hideTranslation();
      else selector.clear();
      if (armed) selector.arm(); // E pressed before turning still means "select on this page"
    }
  }
  if (reader.isStrip && reader.stripFoot && !reader.stripFoot.childElementCount) foot();
  const old = recall(b.path);
  remember({ path: b.path, title: b.title, page: reader.atEnd ? n - 1 : reader.page, total: n, ts: Date.now(), done: reader.atEnd || wasDone || (!!old?.done && reader.page >= old.page), view: old?.view, alone: reader.alone.size ? [...reader.alone] : undefined });
}
let lastPlace = "";
/** Finished before it was opened this time: reading it again does not change that, while a look at
 *  the last page and back does not finish a chapter. */
let wasDone = false;

function edge(d: 1 | -1) {
  const e = chapter >= 0 ? siblings[chapter + d] : undefined;
  if (!e || !settings.flip.autoChapter) return toast(d > 0 ? (e ? "End of chapter" : "This is the last chapter in the folder") : "This is the start");
  const now = performance.now();
  // Ignore the tail of the same movement, then ask for one more.
  if (edgeArmed?.dir === d && now < edgeArmed.until) {
    if (now < edgeArmed.until - 3600) return;
    edgeArmed = undefined;
    document.querySelector(".toast")?.remove();
    return void open(e.path, d < 0 ? "end" : undefined);
  }
  edgeArmed = { dir: d, until: now + 4000 };
  toast(d > 0 ? `End of chapter. Turn once more to open "${e.name}"` : `Start of chapter. Turn once more to open "${e.name}"`, undefined, 4000);
}

let barsTimer = 0;
function bars(on: boolean) {
  clearTimeout(barsTimer);
  app.classList.toggle("bars", on);
}
window.addEventListener("pointermove", (e) => {
  app.classList.remove("idle");
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => app.classList.add("idle"), 1600);
  if (readerView.hidden || e.buttons) return;
  // Only over the pages: the sidebar has buttons of its own at the top, and the phrase at the
  // bottom would jump up from under the pointer. A bar that is open stays while the pointer is on it.
  const r = reader.el.getBoundingClientRect(), on = e.target as Node;
  const beside = e.clientX < r.left || e.clientX > r.right || phrase.el.contains(on);
  const near = (name: string, bar: HTMLElement, d: number, from: number) => app.classList.toggle(name, !beside && (d < from || (app.classList.contains(name) && bar.contains(on))));
  near("near-top", topBar, e.clientY - r.top, 36);
  near("near-bottom", bottomBar, r.bottom - e.clientY, 44);
});
let idleTimer = 0;
// Over the sidebar's Google page (a native view) this page gets no pointer events at all: leaving
// for it, or for another window, must not leave the bars stuck open.
const away = () => app.classList.remove("near-top", "near-bottom");
document.documentElement.addEventListener("mouseleave", away);
window.addEventListener("mouseout", (e) => !e.relatedTarget && away());
window.addEventListener("blur", away);

// A button clicked with the mouse gives the keyboard back to the page at once. Otherwise it keeps
// the focus: Space and Enter press it again instead of scrolling, and its bar stays open.
readerView.addEventListener("click", (e) => {
  if (e.detail > 0 && !overview.open && e.target instanceof Element && e.target.closest(".top button, .bottom button, .dock button, .phrase button")) reader.el.focus();
});
range.addEventListener("input", () => reader.goto(+range.value));
range.addEventListener("change", () => reader.el.focus());
pageInput.addEventListener("focus", () => pageInput.select());
pageInput.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") {
    const n = parseInt(pageInput.value, 10);
    if (n > 0) reader.goto(n - 1);
  }
  if (e.key === "Enter" || e.key === "Escape") reader.el.focus();
});
pageInput.addEventListener("blur", () => (pageInput.value = reader.label));

// ------------------------------------------------------------ view

function setView(v: Partial<ViewSettings>) {
  const b = reader.book;
  if (!b) {
    for (const [k, x] of Object.entries(v)) if (k === "mode" || k === "dir" || k === "fit") setSetting("view", k, x as never);
    return;
  }
  const { mode, dir, fit } = { ...reader.view, ...v };
  const dirChanged = dir !== reader.view.dir;
  // Zoom multiplies the fit of one mode; in another mode or fit it would mean something else.
  if (mode !== reader.view.mode || fit !== reader.view.fit) reader.zoom = 1;
  reader.view = { mode, dir, fit };
  const item = recall(b.path);
  if (item) remember({ ...item, view: { mode, dir, fit } });
  // The translation stays: the outline follows its page into the new layout, and a change of
  // the pages on screen is handled like a page turn by moved().
  dirChanged ? reader.redraw() : reader.relayout();
  panel.refresh();
}
onSettings((s) => {
  document.documentElement.style.setProperty("--bg", settings.look.bg);
  app.classList.toggle("no-corner", !settings.look.pageNumber);
  if (s === "look") quality !== settings.look.quality ? reader.redraw() : reader.rebuild();
  if (s === "view") reader.relayout();
  // Re-theme the translation window at once instead of at the next selection.
  if (s === "ocr" && inTauri && settings.ocr.dark !== warmDark && settings.ocr.show !== "browser") {
    warmDark = settings.ocr.dark;
    void api.translatorWarm(settings.ocr.from, settings.ocr.to, warmDark);
  }
  quality = settings.look.quality;
  hintKey();
  sidebarState();
  if (s === "ocr") {
    placeChanged();
    dock.layout();
    phrase.refresh();
  }
});
function sidebarState() {
  const on = settings.ocr.show === "dock";
  sidebarButton.setAttribute("aria-pressed", String(on));
  const k = settings.keys.sidebar[0];
  sidebarButton.title = (on ? "Translation in the sidebar" : "Translation in a window") + (k ? ` (${comboLabel(k)} switches)` : "");
  sidebarButton.setAttribute("aria-label", sidebarButton.title);
}
let quality = settings.look.quality;
let warmDark = settings.ocr.dark;
function hintKey() {
  const k = settings.keys.ocr[0];
  (topBar.querySelector(".accent") as HTMLElement).title = "Click a bubble or draw around the text" + (k ? ` (${comboLabel(k)})` : "");
}

// ------------------------------------------------------------ OCR and translation

let reading = 0;

type Crop = Awaited<ReturnType<typeof reader.renderer.crop>>;
/** Where the phrase shown now was read: the place, the picture that was recognized, the bubble in it. */
interface Origin { place: Place; img: Crop; box?: Rect }
let origin: Origin | undefined;

const textOpts = () => ({ dir: reader.view.dir, fixCaps: settings.ocr.fixCaps, joinLines: settings.ocr.joinLines });
/** Runs one reading at a time: a newer one, or closing the translation, silently ends the older. */
async function read(job: (current: () => boolean) => Promise<void>) {
  const mine = ++reading, current = () => mine === reading;
  try {
    await job(current);
  } catch (e) {
    if (!current()) return;
    selector.clear();
    toast(message(e), undefined, 7000);
  }
}
/** An area as it is on screen now: the page may be turned or scrolled while it is being read. */
function look(area: Rect) {
  const parts = reader.cropParts(area), b = reader.book;
  if (!parts.length || !b) return null;
  const { page } = parts.reduce((a, c) => (c.dw * c.dh > a.dw * a.dh ? c : a));
  return { area, parts, place: { path: b.path, title: b.title, page } };
}
async function recognize(parts: CropPart[]) {
  const img = await reader.renderer.crop(parts);
  const r = await api.ocr(img.w, img.h, img.data, settings.ocr.engine);
  console.info(`OCR ${r.engine} ${r.ms} ms, ${r.fragments.length} fragments`);
  return { img, ...r };
}
const translateArea = (sel: Rect) => read(async (current) => {
  const seen = look(sel);
  if (!seen) return selector.clear();
  const r = await recognize(seen.parts);
  if (!current()) return;
  if (r.note) toast(r.note, undefined, 6000);
  const text = assemble(r.fragments, textOpts());
  if (!text) {
    selector.clear();
    return toast("No text found. Draw around the whole bubble with a little margin");
  }
  selector.settle();
  await present(text, sel, { place: seen.place, img: r.img });
});
/** A click: the text around it is read, and the bubble under it is the one to translate. */
const translateBubble = (p: { x: number; y: number }) => read(async (current) => {
  let best: { text: string; found: Rect; origin: Origin } | undefined;
  const tries = [1, 1.8].map((k) => reader.around(p, k)).map((area) => area && look(area)).filter((t) => t !== null);
  if (!tries.length) return selector.clear();
  for (const { area, parts, place } of tries) {
    const r = await recognize(parts);
    if (!current()) return;
    if (r.note) toast(r.note, undefined, 6000);
    const s = area.w / r.img.w, hit = bubbleAt(r.fragments, { x: (p.x - area.x) / s, y: (p.y - area.y) / s }, textOpts());
    if (!hit) continue;
    const pad = 8 / s, m = r.img.w * 0.01, { x, y, w, h } = hit.box;
    const box = { x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad };
    best = { text: hit.text, found: { x: area.x + box.x * s, y: area.y + box.y * s, w: box.w * s, h: box.h * s }, origin: { place, img: r.img, box } };
    // Cut by the edge of the area: once more with a larger one.
    if (x >= m && y >= m && x + w <= r.img.w - m && y + h <= r.img.h - m) break;
  }
  if (!best) {
    selector.clear();
    return toast("No text here. Click on the letters of a bubble, or draw around them");
  }
  selector.settle(best.found);
  return present(best.text, best.found, best.origin);
});
function present(text: string, sel: Rect, from: Origin) {
  if (settings.ocr.copy) void navigator.clipboard.writeText(text).catch(() => {});
  origin = from;
  lastRect = sel;
  phrase.show(text);
  return ask();
}
/** Sends the phrase, or a word picked from it, to Google. */
function ask() {
  const { text, context } = phrase.question;
  translatedNow(text, origin?.place, context);
  return showTranslation();
}
/** The star: into the notebook, or out of it. */
function savePhrase() {
  if (!phrase.open) return toast("Translate a phrase first, then it can be saved");
  const { text } = phrase.question, old = savedNote(text);
  if (old) return removeNote(old);
  const note = save(text);
  if (origin) void makePicture(origin.img, origin.box).then((data) => api.saveCover(pictureKey(note), data)).catch((e) => console.warn("picture", e));
  toast("Saved to Words", { label: "Open Words", run: () => showScreen("words") });
}
/** A translation should be on screen: false from the moment it is closed, even mid-request. */
let wanted = false;
/** Counts requests to show, so that only the newest one decides the state. */
let showing = 0;
let lastRect: Rect = { x: 0, y: 0, w: 0, h: 0 };
/** Show (or move) the last translation in the mode chosen now. */
async function showTranslation() {
  const mine = ++showing, o = settings.ocr, { text, dictionary } = phrase.question;
  wanted = true;
  // The phrase goes with the translation: into the sidebar, or over the bottom of the page.
  phrase.el.classList.toggle("float", o.show !== "dock");
  // Moving it takes the keyboard focus away from its words, so only when it has to move.
  const spot = o.show === "dock" ? dock.top : readerView;
  if (phrase.el.parentElement !== spot) spot.append(phrase.el);
  if (o.show === "dock") {
    dock.show();
    await new Promise((r) => requestAnimationFrame(r)); // let the frame take its place first
    if (mine !== showing) return;
  } else dock.hide();
  try {
    await api.translate({ text, dictionary, from: o.from, to: o.to, mode: o.show, rect: lastRect, width: o.width, height: o.height, dark: o.dark, area: o.show === "dock" ? dock.area() : undefined });
  } catch (e) {
    // Nothing is left on screen (the Rust side hides the other place first). The caller reports
    // the error, so the reading counter stays as it is.
    if (mine === showing) {
      wanted = false;
      dock.hide();
      void api.translatorHide();
    }
    throw e;
  }
  // Closed while the page was being created: the Rust side may have shown it after the hide.
  if (!wanted) void api.translatorHide();
}
/** Sidebar or window: switch, and the open translation moves there (see placeChanged). */
function switchView(to: "dock" | "popup") {
  setSetting("ocr", "show", to);
}
/** T, the buttons and the Settings panel all change the same setting; this follows it. */
let place = settings.ocr.show;
function placeChanged() {
  if (settings.ocr.show === place) return;
  place = settings.ocr.show;
  if (!phrase.open) return;
  if (place === "browser") hideTranslation();
  else void showTranslation().catch((e) => toast(message(e)));
}
function hideTranslation() {
  closed(phrase.open || wanted);
}
/** The translation is gone: closed here (`hide` asks the Rust side too) or by the user there. */
function closed(hide: boolean) {
  reading++;
  showing++;
  wanted = false;
  selector.clear();
  if (hide) void api.translatorHide();
  dock.hide();
  phrase.clear();
  origin = undefined;
  hush();
}

// ------------------------------------------------------------ commands

async function fullscreen() {
  if (!inTauri) return void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  await w.setFullscreen(!(await w.isFullscreen()));
}

const FITS: Fit[] = ["page", "width", "height", "original"];
const inReader: Partial<Record<Action, () => void>> = {
  ocr: () => (selector.active ? selector.clear() : selector.arm()),
  sidebar: () => {
    switchView(settings.ocr.show === "dock" ? "popup" : "dock");
    if (!phrase.open) toast(settings.ocr.show === "dock" ? "Translations will open in the sidebar" : "Translations will open in a window", undefined, 1600);
  },
  left: () => reader.side("left"), right: () => reader.side("right"),
  next: () => reader.turn(1), prev: () => reader.turn(-1),
  down: () => reader.scrollLines(1), up: () => reader.scrollLines(-1),
  stepDown: () => reader.stepScreen(1), stepUp: () => reader.stepScreen(-1),
  first: () => reader.goto(0), last: () => reader.goto(reader.pages.length - 1),
  nextChapter: () => (siblings[chapter + 1] ? void open(siblings[chapter + 1].path) : toast("This is the last chapter in the folder")),
  prevChapter: () => (chapter > 0 ? void open(siblings[chapter - 1].path) : toast("This is the first chapter in the folder")),
  single: () => setView({ mode: "single" }), double: () => setView({ mode: "double" }), auto: () => setView({ mode: "auto" }), strip: () => setView({ mode: "strip" }),
  dir: () => {
    setView({ dir: reader.view.dir === "rtl" ? "ltr" : "rtl" });
    toast(reader.view.dir === "rtl" ? "Right to left" : "Left to right", undefined, 1200);
  },
  shift: () => reader.shiftSpread(),
  fit: () => {
    setView({ fit: FITS[(FITS.indexOf(reader.view.fit) + 1) % FITS.length] });
    toast(FIT_NAMES[reader.view.fit], undefined, 1200);
  },
  zoomIn: () => zoom(1.2), zoomOut: () => zoom(1 / 1.2),
  zoomReset: () => reader.setZoom(1),
  goto: () => (bars(true), pageInput.focus()),
  bars: () => bars(!app.classList.contains("bars")),
  pages: () => overview.toggle(),
  listen: () => phrase.listen(),
  save: savePhrase,
};
const anywhere: Partial<Record<Action, () => void>> = {
  settings: () => panel.toggle(), fullscreen: () => void fullscreen(), open: () => void pick(false), library,
  words: () => showScreen(words.el.hidden ? "words" : "library"),
};
function zoom(k: number, at?: { x: number; y: number }) {
  reader.zoomBy(k, at);
}
function run(a: Action) {
  (anywhere[a] ?? (reader.book ? inReader[a] : undefined))?.();
}

window.addEventListener("keydown", (e) => {
  if (recording) return;
  if (e.code === "Escape") {
    if (overview.open) overview.toggle(false);
    else if (selector.active) selector.clear();
    else if (phrase.open || !selector.el.hidden) hideTranslation();
    else if (panel.open) panel.toggle(false);
    return;
  }
  const t = e.target as HTMLElement;
  const typing = t.matches("input:not([type=range]):not([type=checkbox]), select, textarea");
  const control = t.closest("button, input, select, a") && (e.code === "Space" || e.code === "Enter" || (t.matches("input") && e.code.startsWith("Arrow")));
  if (typing || control) return;
  const a = findAction(settings.keys, comboOf(e));
  if (overview.open && (overview.move(e.code) || (a && !(a in anywhere) && a !== "pages"))) return e.preventDefault();
  if (!a) return;
  e.preventDefault();
  // Holding a key scrolls and turns pages, but must not flicker modes.
  if (e.repeat && !["left", "right", "next", "prev", "down", "up", "stepDown", "stepUp", "zoomIn", "zoomOut"].includes(a)) return;
  run(a);
});
window.addEventListener("mousedown", (e) => {
  const a = recording ? undefined : findAction(settings.keys, mouseCombo(e));
  if (!a) return;
  e.preventDefault();
  run(a);
});
// Side buttons would otherwise navigate the page away.
window.addEventListener("mouseup", (e) => e.button >= 3 && e.preventDefault());
// The right button selects. WebView2's own menu is switched off on the Rust side as well, and if
// only the menu event arrives (no pointerdown for the right button), a right click still arms.
// Windows sends the menu event after the release, which can come long after the press of a slow drag.
let rightDown = -1e9;
for (const t of ["pointerdown", "pointerup"] as const) window.addEventListener(t, (e) => e.button === 2 && (rightDown = performance.now()), true);
window.addEventListener("contextmenu", (e) => {
  const t = e.target;
  if (t instanceof Element && t.closest("input, textarea, select")) return;
  e.preventDefault();
  const onPage = t instanceof Node && (reader.el.contains(t) || selector.el.contains(t));
  if (onPage && performance.now() - rightDown > 1500 && settings.ocr.rightDrag && reader.book && !selector.active) selector.arm();
});
reader.el.addEventListener("pointerdown", (e) => {
  if (e.button !== 2 || !settings.ocr.rightDrag || !reader.book) return;
  selector.begin(e);
});
// While a selection is awaited its overlay lies over the page: scrolling and zooming still work.
selector.el.addEventListener("wheel", (e) => reader.wheel(e), { passive: false });
window.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (reader.book && (reader.el.contains(e.target as Node) || selector.el.contains(e.target as Node))) zoom(Math.exp(-Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 100) * 0.0016), { x: e.clientX, y: e.clientY });
}, { passive: false });

// ------------------------------------------------------------ start

async function start() {
  await Promise.all([loadSettings(), loadHistory(), loadShelves(), loadNotebook()]);
  document.documentElement.style.setProperty("--bg", settings.look.bg);
  app.classList.toggle("no-corner", !settings.look.pageNumber);
  quality = settings.look.quality;
  warmDark = settings.ocr.dark;
  place = settings.ocr.show;
  sidebarState();
  hintKey();
  home.recent();
  if (inTauri) {
    const [{ getCurrentWebview }, { listen }, { getCurrentWindow }] = await Promise.all([import("@tauri-apps/api/webview"), import("@tauri-apps/api/event"), import("@tauri-apps/api/window")]);
    await getCurrentWebview().onDragDropEvent(({ payload: p }) => {
      app.classList.toggle("drop", p.type === "enter" || p.type === "over");
      if (p.type === "drop" && p.paths[0]) void open(p.paths[0]);
    });
    await listen<string>("open-path", (e) => void open(e.payload));
    await listen("translator-closed", () => closed(false));
    await listen("translator-dock", () => switchView("dock"));
    await listen<[string, string]>("translated", (e) => answer(...e.payload));
    await listen<string>("remote-key", (e) => {
      if (recording) return;
      if (e.payload === "Escape") return hideTranslation();
      const a = findAction(settings.keys, e.payload);
      if (a) run(a);
    });
    await listen<[number, number]>("translator-size", (e) => {
      settings.ocr.width = e.payload[0];
      settings.ocr.height = e.payload[1];
      saveSettings();
    });
    const w = getCurrentWindow();
    await w.onCloseRequested(async () => {
      await Promise.race([flushAll(), new Promise((r) => setTimeout(r, 1500))]);
    });
    await w.show();
  }
  const p = await api.startupPath();
  if (p) await open(p);
}
void start();

if (!inTauri) Object.assign(window, { reader, settings, setSetting, openPath: open, selector, answer });
