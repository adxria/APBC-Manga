// The top of the two start screens, Library and Words: tabs, search, buttons.
import { dueNotes } from "./notebook.ts";
import { recording } from "./panel.ts";
import { h, icon, iconButton } from "./ui.ts";

export type Screen = "library" | "words";
export interface HeaderActions { go(s: Screen): void; settings(): void }

export function screenHeader(now: Screen, act: HeaderActions, search: Node | null, ...buttons: (Node | null)[]) {
  const due = dueNotes().length;
  const tab = (s: Screen, name: string, ...more: (Node | false)[]) =>
    h("button", { class: "screen-tab", "aria-current": s === now ? "page" : undefined, onclick: () => s !== now && act.go(s) }, name, ...more);
  return h("header", { class: "lib-head top-head" },
    h("nav", { class: "screen-tabs", "aria-label": "Screens" },
      tab("library", "Library"),
      tab("words", "Words", due > 0 && h("span", { class: "badge", title: `${due} to review` }, String(due)))),
    search ?? h("span", { class: "grow" }),
    h("div", { class: "lib-actions" }, ...buttons, iconButton("settings", "Settings", () => act.settings())));
}

export function searchBox(label: string, value: string, set: (v: string) => void) {
  const input = h("input", { type: "search", placeholder: label, "aria-label": label, value, oninput: () => set(input.value) });
  return h("label", { class: "search" }, icon("search"), input);
}
/** Draws the screen anew at the same scroll. Someone typing in its search box goes on where they were. */
export function redraw(screen: HTMLElement, draw: () => void) {
  const box = () => screen.querySelector<HTMLInputElement>(".search input"), old = box();
  const at = old && old === document.activeElement ? [old.selectionStart, old.selectionEnd] : null;
  const top = screen.scrollTop;
  draw();
  screen.scrollTop = top;
  const next = at && box();
  next?.focus();
  next?.setSelectionRange(at![0], at![1]);
}

// Ctrl+F or / searches the screen that is shown. Caught first, so that F does not also go full screen.
window.addEventListener("keydown", (e) => {
  if (recording || !((e.ctrlKey && !e.altKey && e.code === "KeyF") || (e.key === "/" && !(e.target as Element).matches("input")))) return;
  const s = document.querySelector<HTMLInputElement>(".home:not([hidden]) .search input");
  if (!s) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  s.focus();
  s.select();
}, true);
