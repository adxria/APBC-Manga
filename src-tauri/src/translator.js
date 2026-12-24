// Runs inside the Google Translate page (see translator.rs, which fills in the theme and
// the kind of window). The page has no access to the program; it tells the reader things through its title,
// which the Rust side watches. (Navigating to a made-up address and cancelling that works too,
// but Google then drops what it is still loading, the dictionary among it.)
(() => {
  if (window.top !== window) return;
  let told = 0; // a repeated title would go unnoticed
  const tell = (...what) => (document.title = "apbc:" + JSON.stringify([++told, ...what]));

  addEventListener("keydown", (e) => {
    if (!e.isTrusted) return; // our own Esc, see closeList
    if (e.key === "Escape") { e.preventDefault(); tell("close"); return; }
    // Keys pressed here belong to the reader, unless the user is typing into the page.
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (/^(Control|Shift|Alt|Meta)/.test(e.code) || !e.code || e.code === "Tab" || e.ctrlKey || e.metaKey) return; // Ctrl+C etc. stay with the page
    if ((e.code === "Space" || e.code === "Enter") && t && t.closest && t.closest("button, a, [role=button], [role=tab]")) return;
    e.preventDefault();
    tell("key", (e.altKey ? "Alt+" : "") + (e.shiftKey ? "Shift+" : "") + e.code);
  }, true);

  // ---------------------------------------------------------------- dark theme
  // Google Translate has a dark theme of its own behind a button; it is pressed when the page
  // is not in the theme we want, and Google remembers it. Until that works, and on any other
  // page, the whole page is inverted with one filter and pictures are inverted back.
  const KEY = "apbc-dark";
  const store = (v) => { try { return v === undefined ? sessionStorage.getItem(KEY) : sessionStorage.setItem(KEY, v); } catch { return null; } };
  const want = () => (store() ?? "__APBC_DARK__") === "1";
  const FILTER = "html { filter: invert(1) hue-rotate(180deg) contrast(.82) !important; background: #fff !important }" +
    " img, video, picture, canvas, [style*='background-image'] { filter: invert(1) hue-rotate(180deg) !important }";
  let filter = null, presses = 0, pressedAt = 0;
  const light = () => {
    for (const el of [document.body, document.documentElement]) {
      const c = el && getComputedStyle(el).backgroundColor.match(/[\d.]+/g);
      if (c && (c[3] === undefined || +c[3] > 0.1)) return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 128;
    }
    return true; // nothing painted yet: the default canvas is white
  };
  const theme = () => {
    if (document.readyState === "complete" && light() === want() && presses < 3 && Date.now() - pressedAt > 1500) {
      const own = document.querySelector("button[jsname=jerT5]"); // "Switch between light and dark theme"
      if (own) {
        presses++;
        pressedAt = Date.now();
        own.click();
        setTimeout(theme, 100);
        setTimeout(theme, 1600);
      }
    }
    // Before the body exists a page with its own dark scheme cannot be told apart: wait for it.
    const on = want() && (document.body || !matchMedia("(prefers-color-scheme: dark)").matches) && light();
    const root = document.head || document.documentElement;
    if (on && !filter && root) {
      filter = document.createElement("style");
      filter.textContent = FILTER;
      root.append(filter);
    } else if (!on && filter) {
      filter.remove();
      filter = null;
    }
  };
  window.__apbcDark = (v) => {
    store(v ? "1" : "0");
    presses = pressedAt = 0;
    theme();
  };
  theme();
  if (!document.documentElement) new MutationObserver((_, o) => document.documentElement && (o.disconnect(), theme())).observe(document, { childList: true });
  document.addEventListener("DOMContentLoaded", theme);
  addEventListener("load", theme);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);
  for (const t of [300, 1000, 2500]) setTimeout(theme, t);

  if (location.host !== "translate.google.com") return;

  // ---------------------------------------------------------------- layout
  // Only the languages, the text and the translation stay. Google's class names change all the
  // time, so everything here is found by role and position.
  const CSS =
    "header, [role=banner], nav, [data-apbc-gone] { display: none !important }" +
    // The dictionary beside the translation in a wide window leaves room for the hidden header.
    "[data-apbc-panel] { top: 8px !important; height: calc(100% - 16px) !important }" +
    "* { scrollbar-width: thin; scrollbar-color: #8887 transparent }" +
    "#apbc-dock { position: absolute; top: 8px; right: 6px; z-index: 9; width: 32px; height: 32px; padding: 7px; border: 0; border-radius: 50%; background: none; color: #1a73e8; cursor: pointer }" +
    "#apbc-dock:hover { background: #8883 } #apbc-dock svg { display: block; fill: none; stroke: currentColor; stroke-width: 1.4 }";
  try {
    const css = new CSSStyleSheet();
    css.replaceSync(CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  } catch {}

  const shownMain = () => [...document.querySelectorAll("[role=main]")].find((m) => m.offsetHeight);
  const mark = (el, name, on) => el.hasAttribute(name) !== on && el.toggleAttribute(name, on);
  /** Hiding the header and the tabs leaves their empty places above the text: hide those too. */
  const tidy = () => {
    const main = shownMain(); // none while the dictionary fills a narrow window: it keeps its own header
    for (let e = main; e && e !== document.body; e = e.parentElement)
      for (const s of e.parentElement?.children ?? []) {
        if (s === e) continue;
        const pos = getComputedStyle(s).position;
        if (pos === "fixed") mark(s, "data-apbc-panel", s.offsetHeight > 200 && s.getAttribute("role") !== "dialog");
        else if (pos !== "absolute" && s.offsetHeight > 0 && s.offsetHeight < 120 && s.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) mark(s, "data-apbc-gone", true);
      }
    // In the floating window: a button that puts the translation back into the sidebar.
    const button = document.getElementById("apbc-dock");
    if ("__APBC_KIND__" === "popup" && document.body && !button) document.body.append(dockButton());
    else if (button) button.hidden = location.pathname !== "/";
  };
  const dockButton = () => {
    const b = document.createElement("button");
    b.id = "apbc-dock";
    b.title = "Move the translation into the sidebar (T)";
    b.setAttribute("aria-label", b.title);
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS(s.namespaceURI, "path");
    s.setAttribute("viewBox", "0 0 16 16");
    p.setAttribute("d", "M1.5 3h13v10h-13zM6 3v10M12 8H8.500m1.500-1.500L8.500 8 10 9.500");
    s.append(p);
    b.append(s);
    b.onclick = () => tell("dock");
    return b;
  };

  // ---------------------------------------------------------------- text in, translation out
  const squash = (s) => (s || "").replace(/\s+/g, " ").trim();
  const address = () => new URL(location.href);
  let turn = 0;
  // Google puts the caret into its text box by itself, and then drops suggestions down over the
  // translation and hides the dictionary link. The box gets the focus only when it is clicked.
  let clicked = false;
  const isBox = (e) => e.target instanceof HTMLTextAreaElement;
  addEventListener("pointerdown", (e) => (clicked = isBox(e)), true);
  addEventListener("focusin", (e) => isBox(e) && !clicked && e.target.blur(), true);
  /** The suggestions may arrive when the focus is already gone: Esc puts them away. */
  const closeList = () => {
    const box = clicked ? null : document.querySelector("textarea[aria-expanded=true]");
    if (box?.offsetHeight) box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
  };

  window.__apbc = (text, url) => {
    const mine = ++turn, to = new URL(url), now = address();
    const box = shownMain()?.querySelector("textarea");
    // The dictionary is another page: it neither shows a translation nor takes a new text. Nor
    // does a page that is still loading.
    if (!box || document.readyState !== "complete" || to.pathname !== "/" || now.pathname !== "/" || ["sl", "tl"].some((k) => to.searchParams.get(k) !== now.searchParams.get(k))) return location.replace(url);
    clicked = false;
    box.blur();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    scrollTo(0, 0);
    // The page reflects accepted text in its address; if it did not, open it the long way.
    setTimeout(() => {
      if (mine === turn && squash(address().searchParams.get("text")) !== squash(text)) location.replace(url);
    }, 1200);
  };

  /** Tells the reader the finished translation, for the notebook. It is in a hidden text box. */
  let source = "", since = 0, before = "", said = "";
  const report = () => {
    // The dictionary keeps the same two boxes, out of sight.
    const [from, to] = (shownMain() ?? document).querySelectorAll("textarea");
    if (!from?.value) return;
    if (from.value !== source) {
      source = from.value;
      since = Date.now();
      before = to?.value ?? "";
      setTimeout(report, 3100); // the same translation as before is believed only after a while
    }
    if (!to?.value || (to.value === before && Date.now() - since < 3000) || source + "\n" + to.value === said) return;
    if (squash(address().searchParams.get("text")) !== squash(source)) return;
    said = source + "\n" + to.value;
    tell("said", source, to.value);
  };

  let soon = 0;
  const changed = () => (soon ||= setTimeout(() => ((soon = 0), tidy(), closeList(), report(), theme()), 80));
  const watch = () => new MutationObserver(changed).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-expanded"] });
  document.documentElement ? watch() : document.addEventListener("DOMContentLoaded", watch);
  for (const t of ["DOMContentLoaded", "load", "resize", "popstate"]) addEventListener(t, changed);
})()
