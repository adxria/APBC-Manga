// The only file that knows where the Rust core is: inside Tauri, or behind the dev server.
import { convertFileSrc, invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { Fragment } from "./ocrtext.ts";

export const inTauri = "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args: Record<string, unknown> | Uint8Array = {}): Promise<T> {
  if (inTauri) return tauriInvoke<T>(cmd, args as Record<string, unknown>);
  const r = await fetch(`/cmd/${cmd}`, { method: "POST", body: args instanceof Uint8Array ? (args as BodyInit) : JSON.stringify(args) });
  if (!r.ok) throw await r.text();
  return r.headers.get("content-type") === "application/json" ? r.json() : ((await r.arrayBuffer()) as T);
}

/** Base address of page images; they bypass JSON and come as plain bytes. */
export const mangaBase = inTauri ? convertFileSrc("", "manga") : new URL("/manga/", location.href).href;

export interface PageMeta { name: string; w: number; h: number }
export interface BookInfo {
  id: number; path: string; title: string; kind: "images" | "pdf"; pages: PageMeta[];
  start: number | null; streaming: boolean; bytes: number;
}
export interface Entry { name: string; path: string; kind: "book" | "folder" }
export interface OcrResult { fragments: Fragment[]; ms: number; engine: "builtin" | "screenai"; note?: string }
export interface OcrStatus { screenai: string | null }
export interface TranslateRequest {
  text: string; from: string; to: string; mode: "popup" | "dock" | "browser";
  /** Selection in CSS pixels of the reader window. */
  rect: { x: number; y: number; w: number; h: number };
  width: number; height: number; dark: boolean;
  /** The dictionary entry of a word instead of its translation. */
  dictionary: boolean;
  /** Sidebar area in CSS pixels of the window. */
  area?: { x: number; y: number; w: number; h: number };
}

export const api = {
  startupPath: () => call<string | null>("startup_path"),
  inspect: (path: string) => call<{ what: "book" | "shelf" }>("inspect", { path }),
  openBook: (path: string) => call<BookInfo>("open_book", { path }),
  closeBook: (id: number) => call<void>("close_book", { id }),
  bookSizes: (id: number) => call<{ sizes: [number, number][]; done: boolean; error: string | null }>("book_sizes", { id }),
  readRange: (id: number, offset: number, len: number) => call<ArrayBuffer>("read_range", { id, offset, len }),
  listDir: (path: string) => call<Entry[]>("list_dir", { path }),
  siblings: (path: string) => call<Entry[]>("siblings", { path }),
  loadState: (name: string) => call<string | null>("load_state", { name }),
  saveState: (name: string, json: string) => call<void>("save_state", { name, json }),
  saveCover: (key: string, data: Uint8Array) => call<void>("save_cover", { key, data: Array.from(data) }),
  removeCover: (key: string) => call<void>("remove_cover", { key }),
  /** Writes a new text file to Downloads and returns its path. */
  exportWords: (text: string) => call<string>("export_words", { text }),
  /** Which of these files and folders are still there. */
  exists: (paths: string[]) => call<boolean[]>("exists", { paths }),
  /** Shows the file or folder selected in Explorer. */
  reveal: (path: string) => call<void>("reveal", { path }),
  ocrStatus: () => call<OcrStatus>("ocr_status"),
  ocrWarm: (engine: string) => call<void>("ocr_warm", { engine }),
  screenaiDownload: () => call<string>("screenai_download"),
  /** Body: width and height (u32 LE), then RGBA. The engine goes in a header. */
  ocr(w: number, h: number, rgba: Uint8Array, engine: string) {
    const body = new Uint8Array(8 + rgba.length);
    new DataView(body.buffer).setUint32(0, w, true);
    new DataView(body.buffer).setUint32(4, h, true);
    body.set(rgba, 8);
    if (inTauri) return tauriInvoke<OcrResult>("ocr", body, { headers: { engine } });
    return call<OcrResult>("ocr", body);
  },
  translate: (r: TranslateRequest) => call<void>("translate", { r }),
  translatorWarm: (from: string, to: string, dark: boolean) => call<void>("translator_warm", { from, to, dark }),
  translatorHide: () => call<void>("translator_hide"),
  translatorArea: (area: { x: number; y: number; w: number; h: number }) => call<void>("translator_area", { area }),
};

export const coverUrl = (path: string) => `${mangaBase}cover/${encodeURIComponent(path)}`;
export const firstUrl = (path: string) => `${mangaBase}first/${encodeURIComponent(path)}`;
