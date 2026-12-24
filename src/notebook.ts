// The notebook: phrases and words saved while reading, with their translations and the place they
// came from, and the schedule on which they come back for review.
import { listOf, stored } from "./stored.ts";

export interface Place { path: string; title: string; page: number }
export interface Note {
  id: string; text: string; translation: string;
  /** The phrase a single word was taken from. */
  context?: string;
  from?: Place;
  ts: number;
  /** How many times in a row it was remembered, and when it is shown next. */
  step: number; due: number;
}

const DAY = 86_400_000;
/** Days until the next review after 1, 2, 3… good answers. */
const REST = [1, 3, 7, 14, 30, 90, 180];
const RECENT = 60;

/** Newest first. `recent` is everything translated lately, saved or not. */
export const notebook: { saved: Note[]; recent: Note[] } = { saved: [], recent: [] };
const listeners = new Set<() => void>();
export const onNotebook = (f: () => void) => void listeners.add(f);

// Apart, because every translation changes the short list, and the long one hardly ever changes.
const files = { saved: stored("notebook", 400, () => notebook.saved), recent: stored("recent", 400, () => notebook.recent) };
const isNote = (x: Note) => typeof x?.id === "string" && typeof x.text === "string" && typeof x.translation === "string" && typeof x.due === "number" && typeof x.step === "number" && typeof x.ts === "number";
const lists = ["saved", "recent"] as const;
export const loadNotebook = () => Promise.all(lists.map((k) => files[k].load((v) => (notebook[k] = listOf(v, isNote)))));
function changed(...which: (typeof lists)[number][]) {
  if (which.includes("saved")) byText = undefined;
  which.forEach((k) => files[k].save());
  listeners.forEach((f) => f());
}

const plain = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const recentNote = (text: string) => notebook.recent.find((n) => plain(n.text) === plain(text));
let byText: Map<string, Note> | undefined;
export const savedNote = (text: string) => (byText ??= new Map(notebook.saved.map((n) => [plain(n.text), n]))).get(plain(text));

/** Something was sent to Google Translate. */
export function translatedNow(text: string, from?: Place, context?: string) {
  const old = recentNote(text);
  const note = { id: crypto.randomUUID(), text, translation: old?.translation ?? "", context, from, ts: Date.now(), step: 0, due: 0 };
  notebook.recent = [note, ...notebook.recent.filter((n) => n !== old)].slice(0, RECENT);
  changed("recent");
}
/** Google's answer: it arrives a moment later, and only for texts asked before. */
export function answer(text: string, translation: string) {
  const notes = { saved: savedNote(text), recent: recentNote(text) };
  const hit = lists.filter((k) => notes[k] && notes[k].translation !== translation);
  for (const k of hit) notes[k]!.translation = translation;
  if (hit.length) changed(...hit);
}
/** With the translation, the phrase and the place known from when it was translated. */
export function save(text: string): Note {
  const note: Note = { translation: "", ...recentNote(text), id: crypto.randomUUID(), text, ts: Date.now(), step: 0, due: Date.now() };
  notebook.saved = [note, ...notebook.saved];
  changed("saved");
  return note;
}
/** Takes a note out and returns a way to put it back. */
export function unsave(note: Note): () => void {
  notebook.saved = notebook.saved.filter((n) => n.id !== note.id);
  changed("saved");
  return () => {
    notebook.saved = [...notebook.saved, note].sort((a, b) => b.ts - a.ts);
    changed("saved");
  };
}

export function dueNotes() {
  const now = Date.now();
  return notebook.saved.filter((n) => n.due <= now).sort((a, b) => a.due - b.due);
}
/** The next review after an answer: later and later while it is remembered, from the beginning when not. */
export function schedule(step: number, good: boolean, now: number): { step: number; due: number } {
  if (!good) return { step: 0, due: now };
  return { step: step + 1, due: now + REST[Math.min(step, REST.length - 1)] * DAY };
}
export function review(note: Note, good: boolean) {
  Object.assign(note, schedule(note.step, good, Date.now()));
  changed("saved");
}

/** Tab-separated text that Anki imports as it is: front, back, where it is from. */
export function ankiText(notes: readonly Note[]): string {
  // A quote at the start of a cell and # at the start of a line have a meaning of their own there.
  const cell = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/#/g, "&#35;").replace(/</g, "&lt;").replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
  const rows = notes.map((n) => [cell(n.text) + (n.context ? `<br><i>${cell(n.context)}</i>` : ""), cell(n.translation), n.from ? cell(`${n.from.title}, page ${n.from.page + 1}`) : ""].join("\t"));
  return ["#separator:tab", "#html:true", "#columns:Front\tBack\tSource", ...rows].join("\n") + "\n";
}

/** The picture a note was cut from is kept with the book covers, under this name. */
export const pictureKey = (n: Note) => `note:${n.id}`;
