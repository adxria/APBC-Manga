//! The Google Translate window: the ordinary public page, kept loaded and hidden between uses,
//! so a new phrase appears without reloading anything. No API and no keys.
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    utils::config::Color, Theme, webview::NewWindowResponse, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const LABEL: &str = "translator";
/// The page "navigates" here when Esc is pressed inside it; we cancel that and hide the window.
const CLOSE: &str = "apbcmanga.invalid";

#[derive(Default)]
pub struct Translator {
    /// Held while the window is being created: the warm-up and the first request may race.
    create: Mutex<()>,
    dock: AtomicBool,
    /// Theme the window was last given.
    dark: Mutex<Option<bool>>,
    main_at: Mutex<Option<PhysicalPosition<i32>>>,
    /// Our own resizing must not be taken for the user's.
    quiet: Mutex<Option<PhysicalSize<u32>>>,
}

#[derive(Deserialize)]
pub struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}
#[derive(Deserialize)]
pub struct Request {
    text: String,
    from: String,
    to: String,
    mode: String,
    rect: Rect,
    width: f64,
    height: f64,
    dark: bool,
}

/// Runs inside the Google page.
const SCRIPT: &str = r#"(() => {
  if (window.top !== window) return;
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); location.href = "https://apbcmanga.invalid/"; return; }
    // Keys pressed here belong to the reader, unless the user is typing into the page.
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (/^(Control|Shift|Alt|Meta)/.test(e.code) || !e.code || e.code === "Tab" || e.ctrlKey || e.metaKey) return; // Ctrl+C etc. stay with the page
    if ((e.code === "Space" || e.code === "Enter") && t && t.closest && t.closest("button, a, [role=button], [role=tab]")) return;
    const combo = (e.ctrlKey ? "Ctrl+" : "") + (e.altKey ? "Alt+" : "") + (e.shiftKey ? "Shift+" : "") + e.code;
    e.preventDefault();
    location.href = "https://apbcmanga.invalid/key/" + encodeURIComponent(combo);
  }, true);

  // Dark theme, a very small cousin of Dark Reader. The window first asks the page for its own
  // dark scheme (prefers-color-scheme). If the page still has a light background, the whole page
  // is inverted with one filter and pictures are inverted back, as Dark Reader's "filter" mode does.
  const KEY = "apbc-dark";
  const store = (v) => { try { return v === undefined ? sessionStorage.getItem(KEY) : sessionStorage.setItem(KEY, v); } catch { return null; } };
  const want = () => (store() ?? "__APBC_DARK__") === "1";
  const FILTER = "html { filter: invert(1) hue-rotate(180deg) contrast(.82) !important; background: #fff !important }" +
    " img, video, picture, canvas, [style*='background-image'] { filter: invert(1) hue-rotate(180deg) !important }";
  let filter = null;
  const light = () => {
    for (const el of [document.body, document.documentElement]) {
      const c = el && getComputedStyle(el).backgroundColor.match(/[\d.]+/g);
      if (c && (c[3] === undefined || +c[3] > 0.1)) return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 128;
    }
    return true; // nothing painted yet: the default canvas is white
  };
  const theme = () => {
    // Before the body exists a page with its own dark scheme cannot be told apart: wait for it.
    const on = want() && (document.body || !matchMedia("(prefers-color-scheme: dark)").matches) && light();
    const root = document.head || document.documentElement;
    if (on && !filter && root) {
      const el = document.createElement("style");
      el.textContent = FILTER;
      root.append(el);
      filter = el;
    } else if (!on && filter) {
      filter.remove();
      filter = null;
    }
  };
  window.__apbcDark = (v) => {
    store(v ? "1" : "0");
    theme();
  };
  theme();
  if (!document.documentElement) new MutationObserver((_, o) => document.documentElement && (o.disconnect(), theme())).observe(document, { childList: true });
  document.addEventListener("DOMContentLoaded", theme);
  addEventListener("load", theme);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);
  for (const t of [300, 1000, 2500]) setTimeout(theme, t);

  if (location.host !== "translate.google.com") return;
  // Leave only the languages, the text and the translation.
  try {
    const css = new CSSStyleSheet();
    css.replaceSync("header, [role=banner], nav { display: none !important }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  } catch {}
  // Hiding the header leaves its empty space: lift the page up to the row of languages.
  // Found by the swap button (its label carries the shortcut in every language), not by class names.
  const fit = () => {
    const swap = [...document.querySelectorAll("button[aria-label]")].find((b) => /Ctrl\+Shift\+S/i.test(b.getAttribute("aria-label")));
    const anchor = swap || document.querySelector("textarea");
    if (!anchor || !document.body) return;
    document.body.style.marginTop = "0px";
    const top = anchor.getBoundingClientRect().top + scrollY - (swap ? 10 : 60);
    if (top > 4 && top < 400) document.body.style.marginTop = -Math.round(top) + "px";
  };
  addEventListener("resize", () => requestAnimationFrame(fit));
  addEventListener("load", fit);
  for (const t of [100, 400, 1000, 2500]) setTimeout(fit, t);
  const squash = (s) => (s || "").replace(/\s+/g, " ").trim();
  let turn = 0;
  window.__apbc = (text, url) => {
    const mine = ++turn, want = new URL(url).searchParams, now = new URL(location.href).searchParams;
    const box = document.querySelector("textarea");
    if (!box || want.get("sl") !== now.get("sl") || want.get("tl") !== now.get("tl")) return location.replace(url);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    fit();
    scrollTo(0, 0);
    // The page reflects accepted text in its address; if it did not, open it the long way.
    setTimeout(() => {
      if (mine === turn && squash(new URL(location.href).searchParams.get("text")) !== squash(text)) location.replace(url);
    }, 1200);
  };
})()"#;

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn address(from: &str, to: &str, text: &str) -> String {
    format!("https://translate.google.com/?sl={}&tl={}&text={}&op=translate", encode(from), encode(to), encode(text))
}

/// Never call this from the UI thread: on Windows creating a window there deadlocks.
fn window(app: &AppHandle, url: &str, dark: bool) -> Result<(WebviewWindow, bool), String> {
    let st = app.state::<Translator>();
    let _one = st.create.lock().unwrap();
    if let Some(w) = app.get_webview_window(LABEL) {
        return Ok((w, false));
    }
    let main = app.get_webview_window("main").ok_or("No main window")?;
    let nav = app.clone();
    let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url.parse().map_err(|_| "Bad address")?))
        .title("Translation")
        .inner_size(460.0, 400.0)
        .min_inner_size(320.0, 240.0)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .minimizable(false)
        .maximizable(false)
        .theme(Some(if dark { Theme::Dark } else { Theme::Light }))
        .background_color(paper(dark))
        .initialization_script(SCRIPT.replace("__APBC_DARK__", if dark { "1" } else { "0" }))
        .on_navigation(move |u| {
            if u.host_str() == Some(CLOSE) {
                match u.path().strip_prefix("/key/") {
                    Some(combo) => {
                        if let Some(m) = nav.get_webview_window("main") {
                            let _ = m.set_focus();
                        }
                        let _ = nav.emit_to("main", "remote-key", apbc_core::book::unpercent(combo));
                    }
                    None => closed_by_user(&nav),
                }
                return false;
            }
            true
        })
        .on_new_window(|u, _| {
            crate::open_url(u.as_str());
            NewWindowResponse::Deny
        })
        .parent(&main)
        .and_then(|b| b.build())
        .map_err(|e| format!("The translation window did not open: {e}"))?;
    *st.dark.lock().unwrap() = Some(dark);
    Ok((w, true))
}

/// Shown while the page loads, so that there is no white flash in the dark theme.
fn paper(dark: bool) -> Color {
    if dark {
        Color(32, 33, 36, 255)
    } else {
        Color(255, 255, 255, 255)
    }
}

fn set_dark(app: &AppHandle, w: &WebviewWindow, dark: bool) {
    let st = app.state::<Translator>();
    let mut now = st.dark.lock().unwrap();
    if *now == Some(dark) {
        return;
    }
    *now = Some(dark);
    let _ = w.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
    let _ = w.set_background_color(Some(paper(dark)));
    let _ = w.eval(format!("window.__apbcDark && __apbcDark({dark})"));
}

#[tauri::command]
pub async fn translator_warm(app: AppHandle, from: String, to: String, dark: bool) -> Result<(), String> {
    let (w, fresh) = window(&app, &address(&from, &to, ""), dark)?;
    if !fresh {
        set_dark(&app, &w, dark);
    }
    Ok(())
}

#[tauri::command]
pub async fn translate(app: AppHandle, r: Request) -> Result<(), String> {
    // The page itself accepts up to 5000 characters.
    let text: String = r.text.chars().take(4900).collect();
    let url = address(&r.from, &r.to, &text);
    if r.mode == "browser" {
        crate::open_url(&url);
        return Ok(());
    }
    let (w, fresh) = window(&app, &url, r.dark)?;
    set_dark(&app, &w, r.dark);
    if !fresh {
        let js = |s: &str| serde_json::to_string(s).unwrap();
        w.eval(format!("window.__apbc ? __apbc({}, {}) : location.replace({})", js(&text), js(&url), js(&url))).map_err(|e| e.to_string())?;
    }
    let st = app.state::<Translator>();
    let dock = r.mode == "dock";
    let was_dock = st.dock.swap(dock, Ordering::Relaxed);
    if was_dock != dock || fresh {
        let _ = w.set_decorations(!dock);
        let _ = w.set_min_size((!dock).then_some(LogicalSize::new(320.0, 240.0)));
    }
    if dock {
        place_docked(&app, &w, r.width);
    } else {
        place_popup(&app, &w, &r);
    }
    show(&app, &w);
    Ok(())
}

/// Show without taking the focus: the keyboard must go on turning pages and selecting.
fn show(app: &AppHandle, w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        unsafe { ShowWindow(h.0 as _, SW_SHOWNOACTIVATE) };
        return;
    }
    let _ = w.show();
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.set_focus();
    }
}

fn resize(app: &AppHandle, w: &WebviewWindow, s: PhysicalSize<u32>) {
    *app.state::<Translator>().quiet.lock().unwrap() = Some(s);
    let _ = w.set_size(s);
}

/// Beside the selection: right of it, else left, else wherever it covers the least.
fn place_popup(app: &AppHandle, w: &WebviewWindow, r: &Request) {
    let Some(main) = app.get_webview_window("main") else { return };
    let (Ok(k), Ok(at)) = (main.scale_factor(), main.inner_position()) else { return };
    resize(app, w, PhysicalSize::new((r.width * k) as u32, (r.height * k) as u32));
    // Title bar and borders.
    let (ow, oh) = match (w.outer_size(), w.inner_size()) {
        (Ok(o), Ok(i)) => ((o.width - i.width.min(o.width)) as f64, (o.height - i.height.min(o.height)) as f64),
        _ => (0.0, 0.0),
    };
    let size = (r.width * k + ow, r.height * k + oh);
    let sel = (at.x as f64 + r.rect.x * k, at.y as f64 + r.rect.y * k, r.rect.w * k, r.rect.h * k);
    let screen = main.current_monitor().ok().flatten().map(|m| {
        let a = m.work_area();
        (a.position.x as f64, a.position.y as f64, a.size.width as f64, a.size.height as f64)
    });
    let (x, y) = beside(sel, size, screen.unwrap_or((at.x as f64, at.y as f64, 1e6, 1e6)), 12.0 * k);
    let _ = w.set_position(PhysicalPosition::new(x as i32, y as i32));
    *app.state::<Translator>().main_at.lock().unwrap() = main.outer_position().ok();
}

type Area = (f64, f64, f64, f64);
fn beside(sel: Area, size: (f64, f64), scr: Area, gap: f64) -> (f64, f64) {
    let clamp = |v: f64, lo: f64, hi: f64| v.min(hi).max(lo);
    let y = clamp(sel.1 + sel.3 / 2.0 - size.1 / 2.0, scr.1, scr.1 + scr.3 - size.1);
    let x = clamp(sel.0 + sel.2 / 2.0 - size.0 / 2.0, scr.0, scr.0 + scr.2 - size.0);
    let right = sel.0 + sel.2 + gap;
    let left = sel.0 - gap - size.0;
    let below = sel.1 + sel.3 + gap;
    let above = sel.1 - gap - size.1;
    if right + size.0 <= scr.0 + scr.2 {
        (right, y)
    } else if left >= scr.0 {
        (left, y)
    } else if below + size.1 <= scr.1 + scr.3 {
        (x, below)
    } else if above >= scr.1 {
        (x, above)
    } else {
        // A huge selection: take the side with more room.
        let more_right = scr.0 + scr.2 - (sel.0 + sel.2) >= sel.0 - scr.0;
        (if more_right { scr.0 + scr.2 - size.0 } else { scr.0 }, y)
    }
}

/// A column along the right edge of the reader, which makes room for it.
fn place_docked(app: &AppHandle, w: &WebviewWindow, width: f64) {
    let Some(main) = app.get_webview_window("main") else { return };
    let (Ok(k), Ok(at), Ok(size)) = (main.scale_factor(), main.inner_position(), main.inner_size()) else { return };
    let css = width.min(size.width as f64 / k * 0.6).max(280.0).round();
    let px = (css * k).round() as u32;
    resize(app, w, PhysicalSize::new(px, size.height));
    let _ = w.set_position(PhysicalPosition::new(at.x + size.width as i32 - px as i32, at.y));
    let _ = app.emit_to("main", "dock", css);
}

/// The reader window moved or changed size: the translation goes with it.
pub fn follow(app: &AppHandle) {
    let (Some(w), Some(main)) = (app.get_webview_window(LABEL), app.get_webview_window("main")) else { return };
    if !w.is_visible().unwrap_or(false) || main.is_minimized().unwrap_or(false) {
        return;
    }
    let st = app.state::<Translator>();
    if st.dock.load(Ordering::Relaxed) {
        if let (Ok(s), Ok(k)) = (w.inner_size(), main.scale_factor()) {
            place_docked(app, &w, s.width as f64 / k);
        }
        return;
    }
    let mut last = st.main_at.lock().unwrap();
    if let (Some(a), Ok(b), Ok(p)) = (*last, main.outer_position(), w.outer_position()) {
        if a != b {
            let _ = w.set_position(PhysicalPosition::new(p.x + b.x - a.x, p.y + b.y - a.y));
        }
        *last = Some(b);
    }
}

/// The user dragged the border of the popup: remember the size for next time.
pub fn resized(app: &AppHandle) {
    let Some(w) = app.get_webview_window(LABEL) else { return };
    let st = app.state::<Translator>();
    if st.dock.load(Ordering::Relaxed) || !w.is_visible().unwrap_or(false) {
        return;
    }
    let (Ok(s), Ok(k)) = (w.inner_size(), w.scale_factor()) else { return };
    let ours = st.quiet.lock().unwrap().is_some_and(|q| q.width.abs_diff(s.width) < 3 && q.height.abs_diff(s.height) < 3);
    if !ours && s.width > 0 {
        let _ = app.emit_to("main", "translator-size", ((s.width as f64 / k).round(), (s.height as f64 / k).round()));
    }
}

fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.hide();
    }
    let _ = app.emit_to("main", "dock", 0.0);
}

#[tauri::command]
pub async fn translator_hide(app: AppHandle) {
    hide(&app);
}

pub fn closed_by_user(app: &AppHandle) {
    hide(app);
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.set_focus();
    }
    let _ = app.emit_to("main", "translator-closed", ());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn popup_avoids_the_selection() {
        let scr = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(beside((200.0, 300.0, 200.0, 100.0), (460.0, 430.0), scr, 12.0), (412.0, 135.0));
        assert_eq!(beside((1500.0, 300.0, 200.0, 100.0), (460.0, 430.0), scr, 12.0), (1028.0, 135.0));
        // Near the bottom it slides up instead of leaving the screen.
        assert_eq!(beside((200.0, 1000.0, 200.0, 30.0), (460.0, 430.0), scr, 12.0).1, 610.0);
        // Full-width selection: below it.
        assert_eq!(beside((10.0, 10.0, 1900.0, 300.0), (460.0, 430.0), scr, 12.0).1, 322.0);
        // Second monitor to the left has negative coordinates.
        assert_eq!(beside((-500.0, 0.0, 400.0, 100.0), (460.0, 430.0), (-1920.0, 0.0, 1920.0, 1040.0), 12.0).0, -972.0);
    }
    #[test]
    fn address_is_encoded() {
        assert_eq!(address("en", "ru", "A&B?\n100%"), "https://translate.google.com/?sl=en&tl=ru&text=A%26B%3F%0A100%25&op=translate");
    }
}
