// The Words screen: everything saved while reading, short reviews, and what was translated lately.
import { api, coverUrl } from "./backend.ts";
import { ankiText, dueNotes, notebook, onNotebook, pictureKey, review, save, savedNote, unsave, type Note } from "./notebook.ts";
import { comboLabel, comboOf, findAction } from "./keys.ts";
import type { Rect } from "./layout.ts";
import { recording } from "./panel.ts";
import { settings } from "./settings.ts";
import { speak } from "./speech.ts";
import { redraw, screenHeader, searchBox, type HeaderActions } from "./header.ts";
import { ago, base, h, icon, iconButton, message, parent, plural, toast, toWebp } from "./ui.ts";

export interface WordsActions extends HeaderActions { open(path: string, page: number): void }

/** Notes drawn at once; more are added when the end of the list comes near. */
const PART = 60;

export class Words {
  readonly el = h("main", { class: "home words", hidden: true });
  private query = "";
  private shown = PART;
  /** Notes found to have no picture: drawn anew without its empty place, or the list would jump. */
  private bare = new Set<string>();
  private end = new IntersectionObserver((e) => e[0].isIntersecting && this.more(), { root: this.el, rootMargin: "600px" });
  private more = () => {};
  /** Notes left in the running review, the shown one first. */
  private queue?: Note[];
  private total = 0;
  private revealed = false;

  constructor(private act: WordsActions) {
    onNotebook(() => !this.el.hidden && !this.queue && this.render());
    window.addEventListener("keydown", (e) => this.key(e), true);
  }
  show() {
    this.queue = undefined;
    this.bare.clear(); // it may have been saved since
    this.shown = PART;
    this.render();
    this.el.scrollTop = 0;
  }

  private render() {
    redraw(this.el, () => this.draw());
  }
  private draw() {
    const due = dueNotes(), { saved, recent } = notebook;
    const q = this.query.trim().toLowerCase();
    const match = (n: Note) => !q || [n.text, n.translation, n.context ?? ""].some((s) => s.toLowerCase().includes(q));
    const found = saved.filter(match), lately = recent.filter((n) => match(n) && !savedNote(n.text));
    this.el.replaceChildren(
      screenHeader("words", this.act,
        saved.length + recent.length ? searchBox("Search words", this.query, (v) => ((this.query = v), (this.shown = PART), this.render())) : null,
        saved.length ? h("button", { class: "btn", onclick: () => void this.export() }, icon("export"), "Export to Anki") : null),
      ...(q ? [] : [this.banner(due.length)]),
      ...(found.length ? [h("section", { class: "lib-section" }, h("h2", {}, q ? `Found ${plural(found.length, "note", "notes")}` : `Saved, ${saved.length}`), ...this.list(found))] : []),
      ...(lately.length ? [h("section", { class: "lib-section" }, h("h2", {}, "Translated lately"), h("div", {}, ...lately.map((n) => this.late(n))))] : []),
      ...(q && !found.length && !lately.length ? [h("p", { class: "empty-line" }, `Nothing with “${this.query.trim()}”.`)] : []),
    );
  }
  /** The saved notes: thousands of them are not drawn all at once. */
  private list(found: Note[]) {
    const list = h("div", { class: "notes" }, ...found.slice(0, this.shown).map((n) => this.note(n))), end = h("div");
    this.more = () => {
      list.append(...found.slice(this.shown, (this.shown += PART)).map((n) => this.note(n)));
      this.end.disconnect();
      if (found.length > this.shown) this.end.observe(end); // tells at once if it is still near
    };
    this.end.disconnect();
    if (found.length > this.shown) this.end.observe(end);
    return [list, end];
  }
  private banner(due: number) {
    if (!notebook.saved.length) return h("section", { class: "welcome" },
      h("h2", {}, "Save words while you read"),
      h("p", { class: "mute" }, "Translate a speech bubble, click a word in it to look it up, and press the star. The word lands here with the sentence, the picture and the page it came from."),
      h("p", { class: "mute" }, "Saved words come back for review after 1, 3, 7, 14 days and later, so that they stay in memory."));
    const next = Math.min(...notebook.saved.map((n) => n.due));
    return h("section", { class: "due" },
      h("div", {}, h("h2", {}, due ? `${plural(due, "note", "notes")} to review` : "Nothing to review now"),
        h("p", {}, due ? "Look at the picture, remember the meaning, then check yourself." : `The next review is ${new Date(next).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}.`)),
      due ? h("button", { class: "btn primary", onclick: () => this.start() }, icon("play"), "Review") : null);
  }
  private source(n: Note) {
    const { from } = n;
    if (!from) return null;
    const label = `${base(parent(from.path))}, ${from.title}, page ${from.page + 1}`;
    return h("button", { class: "source", title: `Open ${label}`, onclick: () => this.act.open(from.path, from.page) }, label);
  }
  private picture(n: Note) {
    if (this.bare.has(n.id)) return null;
    const img = h("img", { alt: "", draggable: false, loading: "lazy", onerror: () => (this.bare.add(n.id), img.remove()) });
    img.src = coverUrl(pictureKey(n));
    return img;
  }
  private note(n: Note) {
    return h("article", { class: "note" },
      this.picture(n),
      h("div", { class: "bubble" }, n.text),
      h("p", { class: "note-tr" }, n.translation || h("span", { class: "mute" }, "No translation yet")),
      n.context ? h("p", { class: "note-ctx" }, n.context) : null,
      h("footer", {}, this.source(n), h("span", { class: "grow" }),
        iconButton("listen", "Read aloud", () => speak(n.text)),
        iconButton("trash", "Remove", () => removeNote(n))));
  }
  private late(n: Note) {
    return h("div", { class: "late" },
      h("div", {}, h("span", { class: "late-text" }, n.text), h("span", { class: "mute" }, n.translation)),
      h("span", { class: "mute late-when" }, ago(n.ts)),
      iconButton("listen", "Read aloud", () => speak(n.text)),
      iconButton("star", "Save to Words", () => void save(n.text)));
  }
  private async export() {
    try {
      const path = await api.exportWords(ankiText(notebook.saved));
      toast(`Saved to Downloads as ${base(path)}. In Anki: File, Import`, { label: "Show file", run: () => void api.reveal(path).catch((e) => toast(message(e))) }, 9000);
    } catch (e) {
      toast(message(e), undefined, 6000);
    }
  }

  // ---------------------------------------------------------- review

  private start() {
    this.queue = dueNotes();
    this.total = this.queue.length;
    this.revealed = false;
    this.card();
  }
  private stop() {
    this.queue = undefined;
    this.render();
  }
  private card() {
    const n = this.queue?.[0];
    if (!n) {
      this.stop();
      return toast(`Done: ${plural(this.total, "note", "notes")} reviewed`);
    }
    const done = this.total - this.queue!.length, key = settings.keys.listen[0];
    this.el.replaceChildren(h("section", { class: "review", "aria-label": "Review" },
      h("header", {}, iconButton("close", "Stop the review (Esc)", () => this.stop()),
        h("span", { class: "bar big", role: "img", "aria-label": `${done} of ${this.total} done` }, h("i", { style: `width:${(done / this.total) * 100}%` })),
        h("span", { class: "mute" }, `${done + 1} of ${this.total}`)),
      h("div", { class: "review-card" },
        this.picture(n),
        h("div", { class: "review-word" }, h("div", { class: "bubble" }, n.text), iconButton("listen", "Read aloud" + (key ? ` (${comboLabel(key)})` : ""), () => speak(n.text))),
        n.context ? h("p", { class: "note-ctx" }, n.context) : null,
        this.revealed ? h("p", { class: "review-tr" }, n.translation || "No translation was saved") : null),
      this.revealed
        ? h("footer", {}, h("button", { class: "btn", onclick: () => this.grade(false) }, "Again", h("kbd", {}, "1")), h("button", { class: "btn primary", onclick: () => this.grade(true) }, "I remember", h("kbd", {}, "2")))
        : h("footer", {}, h("button", { class: "btn primary", onclick: () => this.reveal() }, "Show translation", h("kbd", {}, "Space")))));
  }
  private reveal() {
    this.revealed = true;
    this.card();
  }
  private grade(good: boolean) {
    const n = this.queue!.shift()!;
    review(n, good);
    if (!good) this.queue!.push(n); // once more before the end
    this.revealed = false;
    this.card();
  }
  private key(e: KeyboardEvent) {
    if (this.el.hidden || !this.queue || recording) return;
    // Keys meant for the settings, or for the button that has the focus.
    const t = e.target instanceof Element ? e.target : null, press = e.code === "Space" || e.code === "Enter";
    if (t?.closest(".panel") || (press && t?.closest("button"))) return;
    const plain = !e.ctrlKey && !e.altKey;
    if (e.code === "Escape") this.stop();
    else if (plain && !this.revealed && press) this.reveal();
    else if (plain && this.revealed && /^(Digit|Numpad)[12]$/.test(e.code)) this.grade(e.code.endsWith("2"));
    else if (findAction(settings.keys, comboOf(e)) === "listen") speak(this.queue[0].text);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}

/** Takes a note out of the notebook; it can be brought back while the message is shown. */
export function removeNote(n: Note) {
  const undo = unsave(n), ms = 7000;
  // The picture goes when it is too late to change one's mind.
  const gone = setTimeout(() => void api.removeCover(pictureKey(n)).catch(() => {}), ms + 500);
  toast(`Removed “${n.text.length > 40 ? n.text.slice(0, 40) + "…" : n.text}” from Words`, { label: "Undo", run: () => (clearTimeout(gone), undo()) }, ms);
}

/** The part of the page a note was read from (`box` in `img`, or all of it), as a small WebP. */
export async function makePicture(img: { w: number; h: number; data: Uint8Array }, box: Rect = { x: 0, y: 0, w: img.w, h: img.h }): Promise<Uint8Array> {
  const x = Math.max(0, Math.floor(box.x)), y = Math.max(0, Math.floor(box.y));
  const w = Math.min(img.w, Math.ceil(box.x + box.w)) - x, h = Math.min(img.h, Math.ceil(box.y + box.h)) - y;
  const k = Math.min(1, 520 / w, 420 / h);
  const all = new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.data.length), img.w, img.h);
  const bmp = await createImageBitmap(all, x, y, w, h, { resizeWidth: Math.max(1, Math.round(w * k)), resizeQuality: "high" });
  return toWebp(bmp, 0.85);
}
