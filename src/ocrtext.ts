// Turns OCR fragments into clean sentences that Google Translate handles well. No DOM here.
import type { Dir, Rect } from "./layout.ts";

export interface Fragment { text: string; cx: number; cy: number; w: number; h: number; angle: number; conf: number }
export interface TextOpts { dir: Dir; fixCaps: boolean; joinLines: boolean }

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Line extends Box { text: string; size: number }

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0;

/** Fragments grouped into bubbles. Shouted text is often tilted: everything is turned level first. */
function bubbles(fragments: readonly Fragment[]) {
  const fr = fragments.filter((f) => f.text.trim());
  const a = median(fr.filter((f) => f.w > f.h * 1.5).map((f) => f.angle));
  const [c, s] = Math.abs(a) > 0.03 ? [Math.cos(a), Math.sin(a)] : [1, 0];
  const level = (x: number, y: number) => ({ x: x * c + y * s, y: y * c - x * s });
  const back = (x: number, y: number) => ({ x: x * c - y * s, y: y * c + x * s });
  const lines = toLines(fr.map((f) => {
    const { x, y } = level(f.cx, f.cy);
    return { text: f.text.trim(), size: f.h, x0: x - f.w / 2, x1: x + f.w / 2, y0: y - f.h / 2, y1: y + f.h / 2 };
  }));
  return { list: toBubbles(lines), level, back };
}

export function assemble(fragments: readonly Fragment[], o: TextOpts): string {
  return order(bubbles(fragments).list, o.dir)
    .map((b) => clean(b, o))
    .filter(Boolean)
    .join("\n");
}

/** The bubble at a point (or right next to it): its text and its box in the same pixels. */
export function bubbleAt(fragments: readonly Fragment[], at: { x: number; y: number }, o: TextOpts): { text: string; box: Rect } | null {
  const { list, level, back } = bubbles(fragments), p = level(at.x, at.y);
  const away = (b: Box) => Math.hypot(Math.max(b.x0 - p.x, 0, p.x - b.x1), Math.max(b.y0 - p.y, 0, p.y - b.y1));
  const b = list.sort((m, n) => away(m) - away(n))[0];
  // A click on the white of a bubble is up to a couple of lines away from its letters.
  if (!b || away(b) > 2.5 * Math.max(...b.lines.map((l) => l.size))) return null;
  const text = clean(b, o);
  const c = [back(b.x0, b.y0), back(b.x1, b.y0), back(b.x0, b.y1), back(b.x1, b.y1)];
  const x = Math.min(...c.map((q) => q.x)), y = Math.min(...c.map((q) => q.y));
  return text ? { text, box: { x, y, w: Math.max(...c.map((q) => q.x)) - x, h: Math.max(...c.map((q) => q.y)) - y } } : null;
}

export interface Piece { text: string; /** The form to look up; absent for spaces and punctuation. */ word?: string }

/** A phrase cut into words that can be looked up and everything between them. */
export function words(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    out.push({ text: m[0], word: lookup(m[0], text.slice(0, m.index)) });
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
/** Capitals of the first word of a sentence and of shouting mean nothing; those of names do. */
function lookup(w: string, before: string) {
  const starts = /(^|[.!?…\n]["'”’)]*)\s*["'“‘(]*$/.test(before);
  if (/^I(?:['’]|$)/.test(w)) return w;
  return starts || (w.length > 1 && w === w.toUpperCase()) ? w.toLowerCase() : w;
}

const merge = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/**
 * Pieces of one line, which an engine sometimes cuts in two, touch or overlap: the boxes have a
 * margin around the letters. Anything with a gap between is the bubble next door, a name tag or a
 * sound effect (checked on 37 pages of a chapter anthology).
 */
function toLines(f: Line[]): Line[] {
  const out: Line[] = [];
  for (const q of [...f].sort((a, b) => a.x0 - b.x0)) {
    const mate = out.find((l) => {
      const overlap = Math.min(l.y1, q.y1) - Math.max(l.y0, q.y0);
      const gap = q.x0 - l.x1;
      return overlap > 0.55 * Math.min(l.y1 - l.y0, q.y1 - q.y0) && Math.min(l.size, q.size) > 0.5 * Math.max(l.size, q.size) && gap < 0.1 * q.size && gap > -0.8 * q.size;
    });
    if (mate) Object.assign(mate, merge(mate, q), { text: `${mate.text} ${q.text}`, size: Math.max(mate.size, q.size) });
    else out.push({ ...q });
  }
  return out.sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
}

type Bubble = Box & { lines: Line[] };

/** Lines stacked closely and sharing a column belong to one bubble. */
function toBubbles(lines: Line[]): Bubble[] {
  const out: Bubble[] = [];
  for (const l of lines) {
    const home = out
      .map((b) => {
        const last = b.lines[b.lines.length - 1];
        const gap = l.y0 - last.y1;
        const share = Math.min(b.x1, l.x1) - Math.max(b.x0, l.x0);
        const size = Math.min(last.size, l.size), big = Math.max(last.size, l.size);
        const ok = gap < 0.8 * size && gap > -0.7 * big && share > 0.3 * Math.min(b.x1 - b.x0, l.x1 - l.x0) && big < size * 2.2;
        return { b, ok, share };
      })
      .filter((x) => x.ok)
      .sort((p, q) => q.share - p.share)[0]?.b;
    if (home) {
      home.lines.push(l);
      Object.assign(home, merge(home, l));
    } else out.push({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, lines: [l] });
  }
  return out;
}

/** Manga order: rows top to bottom, inside a row by reading direction. */
function order(b: Bubble[], dir: Dir): Bubble[] {
  const rows: Bubble[][] = [];
  for (const q of [...b].sort((p, r) => p.y0 - r.y0)) {
    const row = rows.find((r) => r.some((p) => Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.5 * Math.min(p.y1 - p.y0, q.y1 - q.y0)));
    if (row) row.push(q);
    else rows.push([q]);
  }
  return rows.flatMap((r) => r.sort((p, q) => (dir === "rtl" ? q.x1 - p.x1 : p.x0 - q.x0)));
}

function clean(b: Bubble, o: TextOpts): string {
  const lines = b.lines.map((l) => tidy(l.text));
  let t = lines[0];
  for (const l of lines.slice(1)) {
    if (!o.joinLines) t += "\n" + l;
    // "EVERY-/THING" is one word; "KENJI-/KUN" and "WELL--/YES" are not.
    else if (/[A-Za-z]{2}-$/.test(t) && /^[A-Za-z]{2}/.test(l) && !HONORIFIC.test(l)) t = t.slice(0, -1) + l;
    else if (/[A-Za-z]-$/.test(t) && HONORIFIC.test(l)) t += l;
    else t += " " + l;
  }
  t = t.replace(/[ \t]+/g, " ").trim();
  return o.fixCaps ? sentenceCase(t) : t;
}

const HONORIFIC = /^(san|kun|chan|sama|sensei|senpai|dono|tan|nii|nee)\b/i;

function tidy(s: string): string {
  return s
    .replace(/[“”„]/g, '"')
    .replace(/[‘’´`]/g, "'")
    .replace(/…/g, "...")
    .replace(/\.{2,}/g, "...")
    .replace(/(^|\s)[|l1](?='(?:m|ll|ve|d)\b)/gi, "$1I")
    .replace(/(^|\s)\|(?=\s|$)/g, "$1I")
    .replace(/\s+([,.!?])/g, "$1")
    .trim();
}

/** Comics are lettered in capitals; Google translates normal case noticeably better. */
export function sentenceCase(t: string): string {
  const letters = t.replace(/[^A-Za-z]/g, "");
  const upper = letters.replace(/[^A-Z]/g, "").length;
  if (letters.length < 4 || upper / letters.length < 0.8) return t;
  return t
    .toLowerCase()
    .replace(/(^|[.!?]["')]*\s+|\n\s*)(["'(]*)([a-z])/g, (_, a, q, c) => a + q + c.toUpperCase())
    .replace(/^(\W*)([a-z])/, (_, a, c) => a + c.toUpperCase())
    .replace(/\bi\b(?!-)/g, "I")
    .replace(/\b([a-z])([a-z]+)(?=-(?:san|kun|chan|sama|sensei|senpai|dono)\b)/g, (_, c, r) => c.toUpperCase() + r)
    .replace(/\b(mr|mrs|ms|dr)\./g, (m) => m[0].toUpperCase() + m.slice(1));
}
