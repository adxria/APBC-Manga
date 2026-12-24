// The recognized text in a speech bubble: click a word to look it up, drag over several for an
// expression, listen, and save to the notebook. It sits in the sidebar above the Google page, or
// at the bottom of the page when the translation opens somewhere else.
import { onNotebook, savedNote } from "./notebook.ts";
import { words, type Piece } from "./ocrtext.ts";
import { settings, setSetting } from "./settings.ts";
import { speak } from "./speech.ts";
import { h, iconButton, toast } from "./ui.ts";

interface Question { text: string; /** The phrase a word was picked from. */ context?: string; dictionary: boolean }

export class Phrase {
  readonly el = h("section", { class: "phrase", "aria-label": "Recognized text", hidden: true });
  private bubble = h("div", { class: "bubble" });
  private saveButton = iconButton("star", "", () => this.act.save());
  private whole = h("button", { class: "link", onclick: () => this.pick(-1, -1) }, "Whole phrase");
  private kinds = (["translation", "dictionary"] as const).map((k) => ({
    k, el: h("button", { role: "radio", onclick: () => (setSetting("ocr", "wordView", k), this.pick(this.a, this.b)) }, k === "translation" ? "Translation" : "Dictionary"),
  }));
  private kind = h("div", { class: "seg small", role: "radiogroup", "aria-label": "Show for a word" }, ...this.kinds.map((x) => x.el));
  private pieces: Piece[] = [];
  private text = "";
  /** The first and last picked piece; -1 for the whole phrase. */
  private a = -1;
  private b = -1;

  constructor(private act: { ask(): void; save(): void }) {
    this.el.append(this.bubble, h("div", { class: "phrase-tools" },
      iconButton("listen", "Read aloud", () => this.listen()), this.saveButton,
      iconButton("copy", "Copy", () => void navigator.clipboard.writeText(this.question.text).then(() => toast("Copied", undefined, 1200), () => toast("Could not copy"))),
      h("span", { class: "grow" }), this.whole, this.kind));
    this.bubble.addEventListener("pointerdown", (e) => this.drag(e));
    // Enter and Space on a focused word; clicks of the mouse are handled by the drag.
    this.bubble.addEventListener("click", (e) => {
      const i = this.at(e.target);
      if (!e.detail && i >= 0) this.pick(i, i);
    });
    onNotebook(() => this.refresh());
  }
  get open() {
    return this.text !== "";
  }
  /** What is being asked now: the phrase, or the words picked from it. */
  get question(): Question {
    if (this.a < 0) return { text: this.text, dictionary: false };
    const text = this.pieces.slice(this.a, this.b + 1).map((p) => p.word ?? p.text).join("").replace(/\s+/g, " ");
    return { text, context: this.text, dictionary: this.a === this.b && settings.ocr.wordView === "dictionary" };
  }
  show(text: string) {
    this.text = text;
    this.a = this.b = -1;
    this.pieces = words(text);
    // Commas, quotes and the like stay on the line of the word they touch.
    const out: (string | Node)[] = [];
    let last: HTMLElement | undefined, lead = "";
    this.pieces.forEach((p, i) => {
      if (p.word) {
        const w = h("button", { class: "w" }, p.text);
        w.dataset.i = String(i);
        out.push((last = h("span", { class: "keep" }, lead, w)));
        lead = "";
        return;
      }
      const [, end, gap, start] = p.text.match(/^(\S*)([\s\S]*?)(\S*)$/)!;
      if (last) last.append(end);
      else if (gap) out.push(end);
      out.push(gap);
      lead = last || gap ? start : end;
    });
    this.bubble.replaceChildren(...out, lead);
    this.refresh();
  }
  clear() {
    this.text = "";
    this.refresh();
  }
  listen() {
    if (this.open) speak(this.question.text);
  }
  refresh() {
    this.el.hidden = !this.open || !settings.ocr.phrase;
    if (!this.open) return;
    const { a, b } = this;
    this.mark(a, b);
    this.whole.hidden = a < 0;
    this.kind.hidden = a < 0 || a !== b;
    for (const { k, el } of this.kinds) el.setAttribute("aria-checked", String(settings.ocr.wordView === k));
    const saved = !!savedNote(this.question.text), name = saved ? "Remove from Words" : a < 0 ? "Save the phrase to Words" : "Save to Words";
    this.saveButton.setAttribute("aria-pressed", String(saved));
    this.saveButton.title = name;
    this.saveButton.setAttribute("aria-label", name);
  }

  private pick(a: number, b: number) {
    this.a = Math.min(a, b);
    this.b = Math.max(a, b);
    this.refresh();
    this.act.ask();
  }
  private mark(a: number, b: number) {
    for (const w of this.bubble.querySelectorAll<HTMLElement>(".w")) {
      const i = Number(w.dataset.i), on = i >= Math.min(a, b) && i <= Math.max(a, b);
      w.classList.toggle("on", on);
      w.setAttribute("aria-pressed", String(on));
    }
  }
  private at = (t: EventTarget | null) => Number((t instanceof Element ? t.closest<HTMLElement>(".w") : null)?.dataset.i ?? -1);
  private drag(e: PointerEvent) {
    const from = this.at(e.target);
    if (e.button !== 0 || from < 0) return;
    e.preventDefault();
    const { text } = this;
    let to = from;
    this.mark(from, to);
    const move = (m: PointerEvent) => {
      const i = this.at(document.elementFromPoint(m.clientX, m.clientY));
      if (i >= 0) this.mark(from, (to = i));
    };
    const end = (u: PointerEvent) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      if (this.text !== text) return; // closed, or another phrase came, while dragging
      if (u.type === "pointerup") this.pick(from, to);
      else this.refresh();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }
}
