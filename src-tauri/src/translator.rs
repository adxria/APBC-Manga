//! Google Translate next to the reader: the ordinary public page, kept loaded between uses so a
//! new phrase appears without reloading anything. No API and no keys.
//!
//! Two places for it:
//! * the sidebar, a webview inside the reader window (`DOCK`); the UI draws its frame and tells
//!   us the area to fill;
//! * a floating window (`POPUP`) that the user can move and resize freely. It is placed next to
//!   the first selection only; after that it stays wherever the user puts it.
//!
//! Neither ever takes the keyboard from the reader: keys pressed there are passed back.
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    utils::config::Color, webview::NewWindowResponse, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    Theme, Url, Webview, WebviewBuilder, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const POPUP: &str = "translator";
pub const DOCK: &str = "translator-dock";
/// Pages "navigate" here to talk to us; the navigation is always cancelled.
const SIGNAL: &str = "apbcmanga.invalid";

#[derive(Default)]
pub struct Translator {
    /// Held while a webview is being created: the warm-up and the first request may race.
    create: Mutex<()>,
    /// Theme last given to the pages.
    dark: Mutex<Option<bool>>,
    /// The floating window has been placed once: from then on only the user moves it.
    placed: AtomicBool,
    /// Where we last put the floating window ourselves, to tell our moves from the user's.
    ours: Mutex<(Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>)>,
    main_at: Mutex<Option<PhysicalPosition<i32>>>,
}

#[derive(Deserialize, Clone, Copy)]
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
    /// The selection, in CSS pixels of the reader window.
    rect: Rect,
    /// Size of the floating window the first time it opens.
    width: f64,
    height: f64,
    /// Sidebar area, in CSS pixels of the reader window.
    area: Option<Rect>,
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

  // In the floating window: a button that puts the translation back into the sidebar.
  if ("__APBC_KIND__" === "popup") {
    const add = () => {
      if (!document.body || document.getElementById("apbc-dock")) return;
      const b = document.createElement("button");
      b.id = "apbc-dock";
      b.textContent = "⇤ Sidebar";
      b.title = "Move the translation into the sidebar (T)";
      b.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;font:12px/1 system-ui,sans-serif;" +
        "padding:6px 9px;border-radius:6px;border:1px solid #8886;background:#fff;color:#1a73e8;cursor:pointer;opacity:.85";
      b.onclick = () => (location.href = "https://apbcmanga.invalid/dock");
      document.body.append(b);
    };
    document.addEventListener("DOMContentLoaded", add);
    setTimeout(add, 1500);
  }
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

fn script(dark: bool, kind: &str) -> String {
    SCRIPT.replace("__APBC_DARK__", if dark { "1" } else { "0" }).replace("__APBC_KIND__", kind)
}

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

/// Shown while the page loads, so that there is no white flash in the dark theme.
fn paper(dark: bool) -> Color {
    if dark {
        Color(32, 33, 36, 255)
    } else {
        Color(255, 255, 255, 255)
    }
}

fn theme(dark: bool) -> Theme {
    if dark {
        Theme::Dark
    } else {
        Theme::Light
    }
}

/// What the pages ask for by navigating to SIGNAL.
fn signal(app: &AppHandle, u: &Url) -> bool {
    if u.host_str() != Some(SIGNAL) {
        return true;
    }
    match u.path() {
        "/dock" => {
            let _ = app.emit_to("main", "translator-dock", ());
        }
        p if p.starts_with("/key/") => {
            focus_reader(app);
            let _ = app.emit_to("main", "remote-key", apbc_core::book::unpercent(&p[5..]));
        }
        _ => closed_by_user(app),
    }
    false
}

fn focus_reader(app: &AppHandle) {
    if let Some(m) = app.get_webview_window("main") {
        let _ = m.set_focus();
    }
    if let Some(v) = app.get_webview("main") {
        let _ = v.set_focus();
    }
}

/// WebView2 gives a page the keyboard whenever it navigates, and Google then puts the caret in
/// its text box, so the reader's keys (H, T, E…) would be typed into Google. Only a click may
/// move the keyboard there: when the page gets the focus with no mouse button down, the focus
/// goes straight back to the reader.
#[cfg(windows)]
fn keep_keyboard(app: &AppHandle, pw: tauri::webview::PlatformWebview) {
    use windows_sys::Win32::{
        System::Threading::GetCurrentProcessId,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
        },
    };
    let app = app.clone();
    let handler = webview2_com::FocusChangedEventHandler::create(Box::new(move |_, _| {
        // SAFETY: plain Win32 queries without pointers kept beyond the call.
        let clicked = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].iter().any(|&k| unsafe { GetAsyncKeyState(k as i32) } < 0);
        let ours = unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
            pid == GetCurrentProcessId()
        };
        // Another program in front: the user is elsewhere, nothing to give back.
        if !clicked && ours {
            let app = app.clone();
            // Not from inside WebView2's callback: let it finish moving the focus first.
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(15));
                focus_reader(&app);
            });
        }
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: the controller is alive for the duration of the call; WebView2 keeps the handler.
    let _ = unsafe { pw.controller().add_GotFocus(&handler, &mut token) };
}

// ---------------------------------------------------------------- creating the pages

/// Never call these from the UI thread: on Windows creating a webview there deadlocks.
fn popup(app: &AppHandle, url: &str, dark: bool) -> Result<(WebviewWindow, bool), String> {
    let st = app.state::<Translator>();
    let _one = st.create.lock().unwrap();
    if let Some(w) = app.get_webview_window(POPUP) {
        return Ok((w, false));
    }
    let main = app.get_webview_window("main").ok_or("No main window")?;
    let nav = app.clone();
    let w = WebviewWindowBuilder::new(app, POPUP, WebviewUrl::External(url.parse().map_err(|_| "Bad address")?))
        .title("Translation")
        .inner_size(460.0, 400.0)
        .min_inner_size(300.0, 220.0)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .minimizable(false)
        .maximizable(false)
        .theme(Some(theme(dark)))
        .background_color(paper(dark))
        .initialization_script(script(dark, "popup"))
        .on_navigation(move |u| signal(&nav, u))
        .on_new_window(|u, _| {
            crate::open_url(u.as_str());
            NewWindowResponse::Deny
        })
        .parent(&main)
        .and_then(|b| b.build())
        .map_err(|e| format!("The translation window did not open: {e}"))?;
    #[cfg(windows)]
    {
        let app = app.clone();
        let _ = w.with_webview(move |pw| keep_keyboard(&app, pw));
    }
    Ok((w, true))
}

fn dock(app: &AppHandle, url: &str, dark: bool, a: Rect) -> Result<(Webview, bool), String> {
    let st = app.state::<Translator>();
    let _one = st.create.lock().unwrap();
    if let Some(v) = app.get_webview(DOCK) {
        return Ok((v, false));
    }
    let win = app.get_window("main").ok_or("No main window")?;
    let nav = app.clone();
    let b = WebviewBuilder::new(DOCK, WebviewUrl::External(url.parse().map_err(|_| "Bad address")?))
        .focused(false)
        .background_color(paper(dark))
        .initialization_script(script(dark, "dock"))
        .on_navigation(move |u| signal(&nav, u))
        .on_new_window(|u, _| {
            crate::open_url(u.as_str());
            NewWindowResponse::Deny
        });
    let v = win
        .add_child(b, LogicalPosition::new(a.x, a.y), LogicalSize::new(a.w.max(1.0), a.h.max(1.0)))
        .map_err(|e| format!("The sidebar did not open: {e}"))?;
    #[cfg(windows)]
    {
        let app = app.clone();
        let _ = v.with_webview(move |pw| keep_keyboard(&app, pw));
    }
    Ok((v, true))
}

/// The theme lives in the WebView2 profile shared by all pages, and follows the window theme.
fn set_dark(app: &AppHandle, dark: bool) {
    let st = app.state::<Translator>();
    let mut now = st.dark.lock().unwrap();
    if *now == Some(dark) {
        return;
    }
    *now = Some(dark);
    let js = format!("window.__apbcDark && __apbcDark({dark})");
    if let Some(m) = app.get_window("main") {
        let _ = m.set_theme(Some(theme(dark)));
    }
    if let Some(w) = app.get_webview_window(POPUP) {
        let _ = w.set_theme(Some(theme(dark)));
        let _ = w.set_background_color(Some(paper(dark)));
        let _ = w.eval(&js);
    }
    if let Some(v) = app.get_webview(DOCK) {
        let _ = v.set_background_color(Some(paper(dark)));
        let _ = v.eval(&js);
    }
}

/// Put new text into a page that is already open, or load it the long way.
fn load_js(text: &str, url: &str) -> String {
    let js = |s: &str| serde_json::to_string(s).unwrap();
    format!("window.__apbc ? __apbc({}, {}) : location.replace({})", js(text), js(url), js(url))
}

// ---------------------------------------------------------------- commands

#[tauri::command]
pub async fn translator_warm(app: AppHandle, from: String, to: String, dark: bool) -> Result<(), String> {
    set_dark(&app, dark);
    popup(&app, &address(&from, &to, ""), dark).map(|_| ())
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
    set_dark(&app, r.dark);
    if r.mode == "dock" {
        let a = r.area.ok_or("No sidebar area")?;
        hide_popup(&app);
        let (v, fresh) = dock(&app, &url, r.dark, a)?;
        if !fresh {
            v.eval(load_js(&text, &url)).map_err(|e| e.to_string())?;
        }
        place_dock(&v, a);
        let _ = v.show();
        return Ok(());
    }
    if let Some(v) = app.get_webview(DOCK) {
        let _ = v.hide();
    }
    let (w, fresh) = popup(&app, &url, r.dark)?;
    if !fresh {
        w.eval(load_js(&text, &url)).map_err(|e| e.to_string())?;
    }
    // It goes next to the selection the first time only; after that it stays where it is.
    let st = app.state::<Translator>();
    if !st.placed.swap(true, Ordering::Relaxed) {
        place_popup(&app, &w, &r);
    }
    show_quiet(&w);
    *st.main_at.lock().unwrap() = app.get_webview_window("main").and_then(|m| m.outer_position().ok());
    Ok(())
}

/// The sidebar frame moved or changed size.
#[tauri::command]
pub async fn translator_area(app: AppHandle, area: Rect) {
    if let Some(v) = app.get_webview(DOCK) {
        place_dock(&v, area);
    }
}

#[tauri::command]
pub async fn translator_hide(app: AppHandle) {
    hide_all(&app);
}

fn place_dock(v: &Webview, a: Rect) {
    let _ = v.set_position(LogicalPosition::new(a.x, a.y));
    let _ = v.set_size(LogicalSize::new(a.w.max(1.0), a.h.max(1.0)));
}

fn hide_all(app: &AppHandle) {
    hide_popup(app);
    if let Some(v) = app.get_webview(DOCK) {
        let _ = v.hide();
    }
}

pub fn closed_by_user(app: &AppHandle) {
    hide_all(app);
    focus_reader(app);
    let _ = app.emit_to("main", "translator-closed", ());
}

// ---------------------------------------------------------------- the floating window

/// Windows shows it without taking the focus. Tauri must not be asked for visibility afterwards:
/// it does not know about the native call, so visibility is always asked of the OS.
fn show_quiet(w: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        unsafe { ShowWindow(h.0 as _, SW_SHOWNOACTIVATE) };
        return;
    }
    let _ = w.show();
}
fn hide_popup(app: &AppHandle) {
    let Some(w) = app.get_webview_window(POPUP) else { return };
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        unsafe { ShowWindow(h.0 as _, SW_HIDE) };
        return;
    }
    let _ = w.hide();
}
fn visible(w: &WebviewWindow) -> bool {
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        return unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(h.0 as _) } != 0;
    }
    w.is_visible().unwrap_or(false)
}

fn move_to(app: &AppHandle, w: &WebviewWindow, p: PhysicalPosition<i32>) {
    let _ = w.set_position(p);
    app.state::<Translator>().ours.lock().unwrap().0 = w.outer_position().ok().or(Some(p));
}

/// Beside the selection: right of it, else left, else wherever it covers the least.
fn place_popup(app: &AppHandle, w: &WebviewWindow, r: &Request) {
    let Some(main) = app.get_webview_window("main") else { return };
    let (Ok(k), Ok(at)) = (main.scale_factor(), main.inner_position()) else { return };
    let size = PhysicalSize::new((r.width * k) as u32, (r.height * k) as u32);
    app.state::<Translator>().ours.lock().unwrap().1 = Some(size);
    let _ = w.set_size(size);
    // Title bar and borders.
    let (ow, oh) = match (w.outer_size(), w.inner_size()) {
        (Ok(o), Ok(i)) => ((o.width - i.width.min(o.width)) as f64, (o.height - i.height.min(o.height)) as f64),
        _ => (0.0, 0.0),
    };
    let outer = (r.width * k + ow, r.height * k + oh);
    let sel = (at.x as f64 + r.rect.x * k, at.y as f64 + r.rect.y * k, r.rect.w * k, r.rect.h * k);
    let screen = main.current_monitor().ok().flatten().map(|m| {
        let a = m.work_area();
        (a.position.x as f64, a.position.y as f64, a.size.width as f64, a.size.height as f64)
    });
    let (x, y) = beside(sel, outer, screen.unwrap_or((at.x as f64, at.y as f64, 1e6, 1e6)), 12.0 * k);
    move_to(app, w, PhysicalPosition::new(x as i32, y as i32));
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

/// The reader window moved: a visible floating window goes with it.
pub fn follow(app: &AppHandle) {
    let (Some(w), Some(main)) = (app.get_webview_window(POPUP), app.get_webview_window("main")) else { return };
    let st = app.state::<Translator>();
    let mut last = st.main_at.lock().unwrap();
    let Ok(now) = main.outer_position() else { return };
    if let (Some(a), true, Ok(p)) = (*last, visible(&w) && !main.is_minimized().unwrap_or(false), w.outer_position()) {
        if a != now {
            move_to(app, &w, PhysicalPosition::new(p.x + now.x - a.x, p.y + now.y - a.y));
        }
    }
    *last = Some(now);
}

/// The floating window changed size: if it was the user, keep it and remember it for next time.
pub fn resized(app: &AppHandle, s: PhysicalSize<u32>) {
    let Some(w) = app.get_webview_window(POPUP) else { return };
    let st = app.state::<Translator>();
    let ours = st.ours.lock().unwrap().1;
    if !visible(&w) || s.width == 0 || ours.is_some_and(|q| q.width.abs_diff(s.width) < 3 && q.height.abs_diff(s.height) < 3) {
        return;
    }
    if let Ok(k) = w.scale_factor() {
        let _ = app.emit_to("main", "translator-size", ((s.width as f64 / k).round(), (s.height as f64 / k).round()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn popup_avoids_the_selection() {
        let scr = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(beside((200.0, 300.0, 200.0, 100.0), (460.0, 430.0), scr, 12.0), (412.0, 135.0));
        assert_eq!(beside((1500.0, 300.0, 200.0, 100.0), (460.0, 430.0), scr, 12.0), (1028.0, 135.0));
        assert_eq!(beside((200.0, 1000.0, 200.0, 30.0), (460.0, 430.0), scr, 12.0).1, 610.0);
        assert_eq!(beside((10.0, 10.0, 1900.0, 300.0), (460.0, 430.0), scr, 12.0).1, 322.0);
        assert_eq!(beside((-500.0, 0.0, 400.0, 100.0), (460.0, 430.0), (-1920.0, 0.0, 1920.0, 1040.0), 12.0).0, -972.0);
    }
    #[test]
    fn address_is_encoded() {
        assert_eq!(address("en", "ru", "A&B?\n100%"), "https://translate.google.com/?sl=en&tl=ru&text=A%26B%3F%0A100%25&op=translate");
    }
    #[test]
    fn script_has_no_placeholders_left() {
        let s = script(true, "popup");
        assert!(!s.contains("__APBC_"));
    }
}
