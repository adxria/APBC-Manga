import { api } from "./backend.ts";
import { DEFAULT_KEYS, type Action } from "./keys.ts";
import type { Dir, Fit } from "./layout.ts";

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
  };
  keys: Record<Action, string[]>;
}

export const DEFAULTS: Settings = {
  view: { mode: "auto", dir: "rtl", fit: "page", coverAlone: true, splitWide: false, gap: 0, pad: 0, upscale: true, stripPercent: 55, stripGap: 0, autoStrip: true },
  look: { bg: "#17181b", quality: "sharp", brightness: 100, contrast: 100, sepia: 0, invert: false, grayscale: false, pageNumber: true },
  flip: { anim: "slide", ms: 160, zones: "sides", wheel: "scroll", wheelSpeed: 1, step: 85, autoChapter: true, ahead: 3, startAtEnd: false },
  ocr: { engine: "auto", rightDrag: true, fixCaps: true, joinLines: true, copy: false, show: "popup", from: "en", to: "ru", autoHide: true, dark: true, width: 460, height: 400, dockWidth: 400, dockSide: "left" },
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
let timer = 0;

export const settings: Settings = structuredClone(DEFAULTS);

export async function loadSettings() {
  try {
    const raw = await api.loadState("settings");
    if (raw) Object.assign(settings, mergeInto(DEFAULTS, JSON.parse(raw)));
  } catch (e) {
    console.error("settings", e);
  }
}
export function onSettings(f: (section: Section) => void) {
  listeners.add(f);
}
export function setSetting<S extends Section, K extends keyof Settings[S]>(s: S, k: K, v: Settings[S][K]) {
  settings[s][k] = v;
  listeners.forEach((f) => f(s));
  clearTimeout(timer);
  timer = window.setTimeout(flushSettings, 300);
}
export function resetSettings() {
  Object.assign(settings, structuredClone(DEFAULTS));
  for (const s of Object.keys(DEFAULTS) as Section[]) listeners.forEach((f) => f(s));
  flushSettings();
}
export function flushSettings() {
  clearTimeout(timer);
  return api.saveState("settings", JSON.stringify(settings)).catch(console.error);
}

// ------------------------------------------------------------ history

export interface HistoryItem {
  path: string; title: string; page: number; total: number; ts: number; done: boolean;
  view?: ViewSettings; alone?: number[];
}
export let history: HistoryItem[] = [];
let historyTimer = 0;

export async function loadHistory() {
  try {
    const v = JSON.parse((await api.loadState("history")) ?? "[]");
    history = Array.isArray(v) ? v.filter((x) => typeof x?.path === "string" && typeof x?.page === "number") : [];
  } catch (e) {
    console.error("history", e);
  }
}
const folder = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
export const recall = (path: string) => history.find((h) => h.path === path);
/** A new chapter starts with the view chosen for its neighbours. */
export const recallView = (path: string) => recall(path)?.view ?? history.find((h) => h.view && folder(h.path) === folder(path))?.view;

export function remember(item: HistoryItem) {
  history = [item, ...history.filter((h) => h.path !== item.path)].slice(0, 300);
  clearTimeout(historyTimer);
  historyTimer = window.setTimeout(flushHistory, 600);
}
export function forget(path: string) {
  forgetWhere((h) => h.path === path);
}
/** Removes the matching books and returns them, so that the removal can be undone. */
export function forgetWhere(match: (h: HistoryItem) => boolean): HistoryItem[] {
  const gone = history.filter(match);
  history = history.filter((h) => !match(h));
  void flushHistory();
  return gone;
}
/** Puts removed books back where their reading time places them. */
export function restore(items: HistoryItem[]) {
  const paths = new Set(items.map((x) => x.path));
  history = [...history.filter((h) => !paths.has(h.path)), ...items].sort((a, b) => b.ts - a.ts);
  void flushHistory();
}
/** Changes a book in place, without moving it to the top as reading does. */
export function patchItem(path: string, patch: Partial<HistoryItem>) {
  const x = recall(path);
  if (!x) return;
  Object.assign(x, patch);
  void flushHistory();
}

// ------------------------------------------------------------ library folders

/** Folders added to the library; the files in them are never touched. */
export let shelves: string[] = [];
export async function loadShelves() {
  try {
    const v = JSON.parse((await api.loadState("library")) ?? "[]");
    shelves = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch (e) {
    console.error("library", e);
  }
}
export function setShelves(list: string[]) {
  shelves = [...new Set(list)];
  void api.saveState("library", JSON.stringify(shelves)).catch(console.error);
}
export function flushHistory() {
  clearTimeout(historyTimer);
  return api.saveState("history", JSON.stringify(history)).catch(console.error);
}
