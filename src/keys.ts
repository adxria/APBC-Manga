// Keyboard and mouse-button shortcuts. Uses physical keys, so a Russian layout works the same.

export type Action =
  | "ocr" | "sidebar" | "left" | "right" | "next" | "prev" | "down" | "up" | "stepDown" | "stepUp" | "first" | "last"
  | "nextChapter" | "prevChapter" | "single" | "double" | "auto" | "strip" | "dir" | "shift" | "fit"
  | "zoomIn" | "zoomOut" | "zoomReset" | "goto" | "bars" | "fullscreen" | "settings" | "open" | "library";

export const ACTION_NAMES: Record<Action, string> = {
  ocr: "Select and translate", sidebar: "Translation: next to selection / sidebar", left: "Turn left", right: "Turn right", next: "Next page", prev: "Previous page",
  down: "Scroll down", up: "Scroll up", stepDown: "Down a screen, then next page", stepUp: "Up a screen, then previous page",
  first: "Go to start", last: "Go to end", nextChapter: "Next chapter", prevChapter: "Previous chapter",
  single: "Single page", double: "Spread", auto: "Auto: single or spread", strip: "Strip", dir: "Switch reading direction",
  shift: "Shift spread by one page", fit: "Fit: page → width → height → 1:1",
  zoomIn: "Zoom in", zoomOut: "Zoom out", zoomReset: "Reset zoom", goto: "Go to page", bars: "Show or hide bars",
  fullscreen: "Full screen", settings: "Settings", open: "Open file", library: "Back to library",
};

export const DEFAULT_KEYS: Record<Action, string[]> = {
  ocr: ["KeyE"], sidebar: ["KeyT"], left: ["ArrowLeft", "KeyA"], right: ["ArrowRight", "KeyD"], next: ["PageDown"], prev: ["PageUp"],
  down: ["ArrowDown", "KeyS"], up: ["ArrowUp", "KeyW"], stepDown: ["Space"], stepUp: ["Shift+Space"],
  first: ["Home"], last: ["End"], nextChapter: ["BracketRight"], prevChapter: ["BracketLeft"],
  single: ["Digit1"], double: ["Digit2"], auto: ["Digit3"], strip: ["Digit4"], dir: ["KeyR"], shift: ["KeyX"], fit: ["KeyZ"],
  zoomIn: ["Equal", "NumpadAdd"], zoomOut: ["Minus", "NumpadSubtract"], zoomReset: ["Digit0"], goto: ["KeyG"], bars: ["KeyH"],
  fullscreen: ["F11", "KeyF"], settings: ["KeyO"], open: ["Ctrl+KeyO"], library: ["Backspace"],
};

const MODS = new Set(["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"]);
const prefix = (e: KeyboardEvent | MouseEvent) => (e.ctrlKey ? "Ctrl+" : "") + (e.altKey ? "Alt+" : "") + (e.shiftKey ? "Shift+" : "");

/** null for a lone modifier; Escape is reserved for "close / cancel". */
export function comboOf(e: KeyboardEvent): string | null {
  return MODS.has(e.code) || !e.code || e.code === "Escape" ? null : prefix(e) + e.code;
}
/** Left and right buttons are reserved for page turning and selection. */
export function mouseCombo(e: MouseEvent): string | null {
  return e.button === 1 || e.button >= 3 ? prefix(e) + "Mouse" + e.button : null;
}

export function findAction(keys: Record<Action, string[]>, combo: string | null): Action | undefined {
  if (!combo) return;
  return (Object.keys(keys) as Action[]).find((a) => keys[a].includes(combo));
}

const NAMES: Record<string, string> = {
  ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Space: "Space", PageDown: "Page Down", PageUp: "Page Up",
  BracketLeft: "[", BracketRight: "]", Equal: "+", Minus: "−", NumpadAdd: "Num +", NumpadSubtract: "Num −", Backspace: "Backspace",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Backquote: "`",
  Mouse1: "Wheel click", Mouse3: "Mouse Back", Mouse4: "Mouse Forward",
};
export const comboLabel = (c: string) =>
  c.split("+").map((p) => NAMES[p] ?? p.replace(/^Key|^Digit/, "").replace(/^Numpad/, "Num ")).join(" + ");
