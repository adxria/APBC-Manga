// Settings drawer. Everything applies at once, with the page still visible next to it.
import { api, inTauri } from "./backend.ts";
import { ACTION_NAMES, comboLabel, comboOf, findAction, mouseCombo, type Action } from "./keys.ts";
import type { Dir, Fit } from "./layout.ts";
import { onSettings, resetSettings, settings, setSetting, type Mode, type Settings, type ViewSettings } from "./settings.ts";
import { speak } from "./speech.ts";
import { h, icon, iconButton, message, toast } from "./ui.ts";

/** Mode, direction and fit belong to the open book; the panel edits them through this. */
export interface ViewAccess { get(): ViewSettings; set(v: Partial<ViewSettings>): void }

export const MODE_NAMES: Record<Mode, string> = { single: "Single", double: "Spread", auto: "Auto", strip: "Strip" };
export const FIT_NAMES: Record<Fit, string> = { page: "Page", width: "Width", height: "Height", original: "1:1" };
const LANGS: [string, string][] = [["en", "English"], ["auto", "Detect"], ["ru", "Russian"], ["uk", "Ukrainian"], ["be", "Belarusian"], ["kk", "Kazakh"], ["es", "Spanish"], ["fr", "French"], ["de", "German"]];

type Tab = "view" | "flip" | "ocr" | "keys";

export class Panel {
  readonly el = h("aside", { class: "panel", "aria-label": "Settings", hidden: true });
  private body = h("div", { class: "panel-body" });
  private tab: Tab = "view";
  private tabs: Record<Tab, HTMLButtonElement>;

  constructor(private view: ViewAccess, private onToggle: () => void) {
    const t = (id: Tab, name: string) => h("button", { class: "tab", role: "tab", onclick: () => ((this.tab = id), this.render()) }, name);
    this.tabs = { view: t("view", "View"), flip: t("flip", "Turning"), ocr: t("ocr", "Translation"), keys: t("keys", "Keys") };
    this.el.append(
      h("header", {}, h("div", { role: "tablist", class: "tabs" }, ...Object.values(this.tabs)), iconButton("close", "Close", () => this.toggle(false))),
      this.body,
    );
    onSettings(() => !this.el.hidden && !this.el.contains(document.activeElement) && this.render());
  }
  get open() {
    return !this.el.hidden;
  }
  toggle(on = this.el.hidden, tab?: Tab) {
    if (tab) this.tab = tab;
    this.el.hidden = !on;
    if (on) this.render();
    this.onToggle();
  }
  refresh() {
    if (this.open) this.render();
  }
  private render() {
    for (const [k, b] of Object.entries(this.tabs)) b.setAttribute("aria-selected", String(k === this.tab));
    const top = this.body.scrollTop;
    this.body.replaceChildren(...this[this.tab === "view" ? "viewTab" : this.tab === "flip" ? "flipTab" : this.tab === "ocr" ? "ocrTab" : "keysTab"]());
    this.body.scrollTop = top;
  }

  // ------------------------------------------------------------ tabs

  private viewTab() {
    const v = this.view.get(), s = settings.view, l = settings.look;
    const strip = v.mode === "strip";
    return [
      group("Pages",
        choice("Mode", MODE_NAMES, v.mode, (mode) => (this.view.set({ mode }), this.render())),
        choice<Dir>("Direction", { rtl: "← right to left", ltr: "left to right →" }, v.dir, (dir) => (this.view.set({ dir }), this.render())),
        !strip && choice("Fit", FIT_NAMES, v.fit, (fit) => (this.view.set({ fit }), this.render())),
        h("p", { class: "hint" }, "Mode, direction and fit are remembered for each series."),
      ),
      strip
        ? group("Strip",
            slider("Strip width", s.stripPercent, 15, 300, 1, "%", (x) => set("view", "stripPercent", x)),
            slider("Gap", s.stripGap, 0, 80, 1, "px", (x) => set("view", "stripGap", x)),
          )
        : group("Spread",
            toggle("Cover on its own", s.coverAlone, (x) => set("view", "coverAlone", x)),
            toggle("Split double pages in half", s.splitWide, (x) => set("view", "splitWide", x), "In Single mode: one half first, then the other."),
            slider("Gap between pages", s.gap, 0, 60, 1, "px", (x) => set("view", "gap", x)),
            slider("Margin", s.pad, 0, 120, 2, "px", (x) => set("view", "pad", x)),
          ),
      group("Image",
        choice("Scaling", { sharp: "Sharp", soft: "Soft", pixel: "Pixels" }, l.quality, (x) => (set("look", "quality", x), this.render()), "Sharp removes moiré on screentone and keeps thin lines crisp."),
        toggle("Enlarge small pages", s.upscale, (x) => set("view", "upscale", x)),
        toggle("Open webtoons as a strip", s.autoStrip, (x) => set("view", "autoStrip", x)),
      ),
      group("Colours",
        this.background(),
        slider("Brightness", l.brightness, 30, 130, 1, "%", (x) => set("look", "brightness", x)),
        slider("Contrast", l.contrast, 60, 160, 1, "%", (x) => set("look", "contrast", x)),
        slider("Warm tone", l.sepia, 0, 100, 1, "%", (x) => set("look", "sepia", x)),
        toggle("Grayscale", l.grayscale, (x) => set("look", "grayscale", x)),
        toggle("Invert", l.invert, (x) => set("look", "invert", x)),
        toggle("Page number in the corner", l.pageNumber, (x) => set("look", "pageNumber", x)),
      ),
      h("button", { class: "link start reset", onclick: () => (resetSettings(), this.view.set({ ...settings.view }), this.render()) }, "Reset everything to defaults"),
    ];
  }
  private background() {
    const now = settings.look.bg;
    const c = (v: string, name: string) =>
      h("button", { class: "swatch", style: `background:${v}`, title: name, "aria-label": name, "aria-pressed": String(now === v), onclick: () => (set("look", "bg", v), this.render()) });
    const pick = h("input", { type: "color", value: now, title: "Custom colour", "aria-label": "Custom colour", oninput: () => set("look", "bg", pick.value) });
    return row("Background", h("div", { class: "swatches" }, c("#000000", "Black"), c("#17181b", "Ink"), c("#4a4c50", "Gray"), c("#e9e2d0", "Paper"), c("#ffffff", "White"), pick));
  }

  private flipTab() {
    const f = settings.flip;
    return [
      group("Transition",
        choice("Animation", { none: "None", slide: "Slide", fade: "Fade" }, f.anim, (x) => (set("flip", "anim", x), this.render())),
        f.anim !== "none" && slider("Duration", f.ms, 60, 500, 10, "ms", (x) => set("flip", "ms", x)),
        toggle("Going back: show the bottom of the page", f.startAtEnd, (x) => set("flip", "startAtEnd", x), "When the page is taller than the screen."),
      ),
      group("Mouse",
        choice("Click on page", { sides: "Sides", forward: "Always forward", off: "Doesn't turn" }, f.zones, (x) => (set("flip", "zones", x), this.render()), "A click in the middle shows and hides the bars."),
        choice("Wheel", { scroll: "Scroll, then turn", flip: "Turn at once", off: "Scroll only" }, f.wheel, (x) => (set("flip", "wheel", x), this.render())),
        slider("Wheel speed", f.wheelSpeed, 0.3, 4, 0.1, "×", (x) => set("flip", "wheelSpeed", x)),
      ),
      group("Keyboard and chapters",
        slider("Space step", f.step, 30, 100, 5, "% of screen", (x) => set("flip", "step", x)),
        toggle("Continue to the next chapter", f.autoChapter, (x) => set("flip", "autoChapter", x), "Turn once more at the end of a chapter to open the next file in the same folder."),
        slider("Pages to prepare ahead", f.ahead, 0, 10, 1, "", (x) => set("flip", "ahead", x)),
      ),
    ];
  }

  private ocrTab() {
    const o = settings.ocr;
    const status = h("p", { class: "hint" }, "Checking for Screen AI…");
    const download = h("button", { class: "btn", hidden: true, onclick: () => void this.download(download, status) }, "Download Screen AI from Google");
    api.ocrStatus().then((s) => {
      status.textContent = s.screenai
        ? "Screen AI found. In Auto mode it is used first, with the built-in engine as a fallback."
        : "Screen AI is not on this computer, so the built-in engine is used. Screen AI is a free download of about 100 MB.";
      download.hidden = !!s.screenai || !inTauri;
    }, (e) => (status.textContent = message(e)));
    return [
      group("What to translate",
        row("Key", keyButtons("ocr", () => this.render()), "Press it, then click a speech bubble or draw around the text."),
        toggle("Translate with the right mouse button", o.rightDrag, (x) => set("ocr", "rightDrag", x), "No key needed: right-click a bubble, or hold the button and draw."),
      ),
      group("Phrase and words",
        toggle("Show the recognized phrase", o.phrase, (x) => set("ocr", "phrase", x), "Above the translation. Click a word in it to look it up, drag over several for an expression."),
        choice("A single word opens", { translation: "Translation", dictionary: "Dictionary" }, o.wordView, (x) => (set("ocr", "wordView", x), this.render())),
        slider("Reading aloud, speed", o.speed, 50, 150, 5, "%", (x) => set("ocr", "speed", x)),
        h("button", { class: "link start", onclick: () => speak("Practice makes perfect.") }, "Listen to an example"),
      ),
      group("Google Translate",
        choice("Open in", { dock: "Sidebar", popup: "Window", browser: "Browser" }, o.show, (x) => (set("ocr", "show", x), this.render()), "T switches between the sidebar and the window. The window opens next to the first selection and then stays where you put it."),
        o.show === "popup" && toggle("Hide when I turn the page", o.autoHide, (x) => set("ocr", "autoHide", x)),
        o.show === "dock" && choice("Sidebar side", { left: "Left", right: "Right" }, o.dockSide, (x) => (set("ocr", "dockSide", x), this.render()), "Drag the sidebar's edge to change its width."),
        o.show !== "browser" && toggle("Dark theme", o.dark, (x) => set("ocr", "dark", x), "Google's own dark theme when the page has one, otherwise a light inverting filter."),
        select("From", LANGS, o.from, (x) => set("ocr", "from", x)),
        select("To", LANGS.filter((l) => l[0] !== "auto"), o.to, (x) => set("ocr", "to", x)),
      ),
      group("Recognition",
        choice("Engine", { auto: "Auto", builtin: "Built-in", screenai: "Screen AI" }, o.engine, (x) => (set("ocr", "engine", x), this.render())),
        status, download,
        toggle("Capitals to normal case", o.fixCaps, (x) => set("ocr", "fixCaps", x), "Manga is lettered in capitals; Google translates normal case better."),
        toggle("Join the lines of a bubble", o.joinLines, (x) => set("ocr", "joinLines", x)),
        toggle("Copy text to clipboard", o.copy, (x) => set("ocr", "copy", x)),
      ),
    ];
  }
  private async download(b: HTMLButtonElement, status: HTMLElement) {
    b.disabled = true;
    b.textContent = "Downloading…";
    try {
      await api.screenaiDownload();
      toast("Screen AI is ready");
    } catch (e) {
      toast(message(e), undefined, 8000);
    }
    if (status.isConnected) this.render();
  }

  private keysTab() {
    const rows = (Object.keys(ACTION_NAMES) as Action[]).map((a) => row(ACTION_NAMES[a], keyButtons(a, () => this.render())));
    return [
      h("p", { class: "hint" }, "Click a key to change it. Combinations with Ctrl, Alt and Shift work, and so do the wheel click and the side mouse buttons. Esc closes the translation and panels."),
      h("div", { class: "group keys" }, ...rows),
    ];
  }
}

const set = setSetting;

// ------------------------------------------------------------ controls

function group(title: string, ...kids: (Node | false)[]) {
  return h("section", { class: "group" }, h("h3", {}, title), ...kids);
}
function row(label: string, control: Node, hint?: string) {
  return h("div", { class: "row" }, h("div", { class: "row-label" }, label, hint ? h("small", {}, hint) : null), control);
}
function choice<T extends string>(label: string, options: Record<T, string>, value: T, onpick: (v: T) => void, hint?: string) {
  const buttons = (Object.entries(options) as [T, string][]).map(([k, name]) =>
    h("button", { role: "radio", "aria-checked": String(k === value), onclick: () => onpick(k) }, name));
  return h("div", { class: "row tall" }, h("div", { class: "row-label" }, label, hint ? h("small", {}, hint) : null), h("div", { class: "seg", role: "radiogroup", "aria-label": label }, ...buttons));
}
function toggle(label: string, value: boolean, on: (v: boolean) => void, hint?: string) {
  const i = h("input", { type: "checkbox", checked: value, onchange: () => on(i.checked) });
  return h("label", { class: "row" }, h("div", { class: "row-label" }, label, hint ? h("small", {}, hint) : null), i);
}
function slider(label: string, value: number, min: number, max: number, step: number, unit: string, on: (v: number) => void) {
  const show = (v: number) => `${String(v)}${unit && unit !== "×" && unit !== "%" ? " " : ""}${unit}`;
  const out = h("output", {}, show(value));
  const i = h("input", { type: "range", min: String(min), max: String(max), step: String(step), "aria-label": label, oninput: () => ((out.textContent = show(+i.value)), on(+i.value)) });
  i.value = String(value);
  return h("div", { class: "row tall" }, h("div", { class: "row-label line" }, label, out), i);
}
function select(label: string, options: [string, string][], value: string, on: (v: string) => void) {
  const s = h("select", { "aria-label": label, onchange: () => on(s.value) }, ...options.map(([v, n]) => h("option", { value: v, selected: v === value }, n)));
  return row(label, s);
}

/** True while a shortcut is being recorded: the rest of the app ignores input. */
export let recording = false;

function keyButtons(a: Action, done: () => void) {
  const list = settings.keys[a];
  const button = (i: number) => {
    const has = i < list.length;
    const b = h("button", { class: has ? "key" : "key add", title: has ? "Change" : "Add a key", "aria-label": has ? `${ACTION_NAMES[a]}: ${comboLabel(list[i])}. Change` : `Add a key: ${ACTION_NAMES[a]}` }, has ? comboLabel(list[i]) : "+");
    b.onclick = () => record(a, i, b, done);
    return b;
  };
  return h("div", { class: "keyset" }, ...list.map((_, i) => button(i)), list.length < 3 ? button(list.length) : null);
}

function record(a: Action, i: number, b: HTMLElement, done: () => void) {
  if (recording) return;
  recording = true;
  b.classList.add("rec");
  b.replaceChildren("press…");
  const list = settings.keys[a];
  const remove = h("button", { class: "key del", title: "Remove key", "aria-label": "Remove key" }, icon("close"));
  if (i < list.length) b.after(remove);
  const stop = () => {
    recording = false;
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("pointerdown", mouse, true);
    done();
  };
  const save = (c: string) => {
    const other = findAction(settings.keys, c);
    if (other && (other !== a || !list.includes(c))) {
      setSetting("keys", other, settings.keys[other].filter((x) => x !== c));
      toast(`${comboLabel(c)} no longer does "${ACTION_NAMES[other]}"`);
    }
    const next = settings.keys[a].filter((x) => x !== c);
    next.splice(i, 1, c);
    setSetting("keys", a, next);
    stop();
  };
  const key = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") return stop();
    const c = comboOf(e);
    if (c) save(c);
  };
  const mouse = (e: PointerEvent) => {
    if (remove.contains(e.target as Node)) {
      setSetting("keys", a, list.filter((_, n) => n !== i));
      e.preventDefault();
      return stop();
    }
    const c = mouseCombo(e);
    e.preventDefault();
    if (c) save(c);
    else stop();
  };
  window.addEventListener("keydown", key, true);
  window.addEventListener("pointerdown", mouse, true);
}

export type { Settings };
