import { DEFAULT_KEYS, yieldKeys, type Action } from "./keys.ts";
import type { Dir, Fit } from "./layout.ts";
import { listOf, stored } from "./stored.ts";
import { parent } from "./ui.ts";

export type Mode = "single" | "double" | "auto" | "strip";

export interface ViewSettings { mode: Mode; dir: Dir; fit: Fit }
export interface Settings {
  view: ViewSettings & {
    coverAlone: boolean; splitWide: boolean; gap: number; pad: number; upscale: boolean;
    stripPercent: number; stripGap: number; autoStrip: boolean;
  };
  look: {
    bg: string; quality: "sharp" | "soft" | "pixel"; brightness: number; contrast: number; sepia: number;
    invert: boolean; grayscale: boolean; pageNumber: boolean;
  };
  flip: {
    anim: "none" | "slide" | "fade"; ms: number;
    zones: "sides" | "forward" | "off"; wheel: "scroll" | "flip" | "off";
    wheelSpeed: number; step: number; autoChapter: boolean; ahead: number; startAtEnd: boolean;
  };
  ocr: {
    engine: "auto" | "builtin" | "screenai"; rightDrag: boolean; fixCaps: boolean; joinLines: boolean; copy: boolean;
    show: "popup" | "dock" | "browser"; from: string; to: string; autoHide: boolean; dark: boolean; width: number; height: number; dockWidth: number; dockSide: "left" | "right";
    /** Show the recognized phrase; what a word picked from it opens; speed of reading aloud, %. */
    phrase: boolean; wordView: "translation" | "dictionary"; speed: number;
  };
  keys: Record<Action, string[]>;
}

export const DEFAULTS: Settings = {
  view: { mode: "auto", dir: "rtl", fit: "page", coverAlone: true, splitWide: false, gap: 0, pad: 0, upscale: true, stripPercent: 55, stripGap: 0, autoStrip: true },
  look: { bg: "#17181b", quality: "sharp", brightness: 100, contrast: 100, sepia: 0, invert: false, grayscale: false, pageNumber: true },
  flip: { anim: "slide", ms: 160, zones: "sides", wheel: "scroll", wheelSpeed: 1, step: 85, autoChapter: true, ahead: 3, startAtEnd: false },
  ocr: { engine: "auto", rightDrag: true, fixCaps: true, joinLines: true, copy: false, show: "popup", from: "en", to: "ru", autoHide: true, dark: true, width: 460, height: 400, dockWidth: 400, dockSide: "left", phrase: true, wordView: "translation", speed: 90 },
  keys: DEFAULT_KEYS,
};

/** Keep saved values only where the type still matches, so old files never break a new version. */
export function mergeInto<T>(base: T, saved: unknown): T {
  if (Array.isArray(base)) return (Array.isArray(saved) && saved.every((x) => typeof x === "string") ? saved : base) as T;
  if (base && typeof base === "object") {
    const s = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, mergeInto(v, s[k])])) as T;
  }
  return (typeof saved === typeof base ? saved : base) as T;
}

type Section = Exclude<keyof Settings, never>;
const listeners = new Set<(section: Section) => void>();

export const settings: Settings = structuredClone(DEFAULTS);

const settingsFile = stored("settings", 300, () => settings);
export const saveSettings = settingsFile.save;
export const loadSettings = () => settingsFile.load((v) => {
  Object.assign(settings, mergeInto(DEFAULTS, v));
  settings.keys = yieldKeys(settings.keys, (v as Partial<Settings>).keys ?? {});
});
export function onSettings(f: (section: Section) => void) {
  listeners.add(f);
}
export function setSetting<S extends Section, K extends keyof Settings[S]>(s: S, k: K, v: Settings[S][K]) {
  settings[s][k] = v;
  listeners.forEach((f) => f(s));
  saveSettings();
}
export function resetSettings() {
  Object.assign(settings, structuredClone(DEFAULTS));
  for (const s of Object.keys(DEFAULTS) as Section[]) listeners.forEach((f) => f(s));
  saveSettings();
}

// ------------------------------------------------------------ history

export interface HistoryItem {
  path: string; title: string; page: number; total: number; ts: number; done: boolean;
  view?: ViewSettings; alone?: number[];
}
export let history: HistoryItem[] = [];
/** Enough for years of reading. */
const HISTORY = 3000;
/** Every page turned changes it, so it is written less often; closing a book or the window does not wait. */
const historyFile = stored("history", 3000, () => history);
export const loadHistory = () => historyFile.load((v) => (history = listOf<HistoryItem>(v, (x) => typeof x?.path === "string" && typeof x?.page === "number")));
export const recall = (path: string) => history.find((h) => h.path === path);
/** A new chapter starts with the view chosen for its neighbours. */
export const recallView = (path: string) => recall(path)?.view ?? history.find((h) => h.view && parent(h.path) === parent(path))?.view;

export function remember(item: HistoryItem) {
  history = [item, ...history.filter((h) => h.path !== item.path)].slice(0, HISTORY);
  historyFile.save();
}
/** Removes the matching books and returns them, so that the removal can be undone. */
export function forgetWhere(match: (h: HistoryItem) => boolean): HistoryItem[] {
  const gone = history.filter(match);
  history = history.filter((h) => !match(h));
  historyFile.save();
  return gone;
}
/** Puts removed books back where their reading time places them. */
export function restore(items: HistoryItem[]) {
  const paths = new Set(items.map((x) => x.path));
  history = [...history.filter((h) => !paths.has(h.path)), ...items].sort((a, b) => b.ts - a.ts);
  historyFile.save();
}
/** Changes a book in place, without moving it to the top as reading does. */
export function patchItem(path: string, patch: Partial<HistoryItem>) {
  const x = recall(path);
  if (!x) return;
  Object.assign(x, patch);
  historyFile.save();
}

// ------------------------------------------------------------ library folders

/** Folders added to the library; the files in them are never touched. */
export let shelves: string[] = [];
const shelvesFile = stored("library", 300, () => shelves);
export const loadShelves = () => shelvesFile.load((v) => (shelves = listOf<string>(v, (x) => typeof x === "string")));
export function setShelves(list: string[]) {
  shelves = [...new Set(list)];
  shelvesFile.save();
}
