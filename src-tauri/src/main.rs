#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! The window, the commands available to the UI, and the translation window.
//! Opening files and OCR live in `core`, which knows nothing about windows.
mod translator;

use apbc_core::{book, ocr, shelf, store::{save_new, Store}};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{ipc, AppHandle, Emitter, Manager, State, WindowEvent};

type Res<T> = Result<T, String>;

struct App {
    lib: Arc<book::Library>,
    store: Store,
    screenai: Arc<ocr::screenai::ScreenAi>,
    /// Screen AI failed in this session: "auto" stops trying it.
    screenai_bad: Arc<AtomicBool>,
    downloading: Mutex<()>,
}

/// Run blocking work off the UI thread.
async fn bg<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("Internal error: {e}"))?
}

// ---------------------------------------------------------------- books

#[tauri::command]
fn startup_path() -> Option<String> {
    path_arg(std::env::args().skip(1), None)
}
/// The first argument that exists: how Explorer passes "Open with".
fn path_arg(args: impl Iterator<Item = String>, cwd: Option<&Path>) -> Option<String> {
    args.map(|a| cwd.map(|c| c.join(&a)).unwrap_or_else(|| PathBuf::from(&a)))
        .find(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned())
}
#[tauri::command]
async fn inspect(path: String) -> Res<shelf::Opened> {
    bg(move || shelf::inspect(Path::new(&path))).await
}
#[tauri::command]
async fn open_book(path: String, app: State<'_, App>) -> Res<book::BookInfo> {
    let lib = app.lib.clone();
    bg(move || lib.open(Path::new(&path))).await
}
#[tauri::command]
async fn close_book(id: u32, app: State<'_, App>) -> Res<()> {
    let lib = app.lib.clone();
    bg(move || {
        lib.close(id);
        Ok(())
    })
    .await
}
#[tauri::command]
fn book_sizes(id: u32, app: State<App>) -> Res<book::Sizes> {
    Ok(app.lib.get(id)?.sizes())
}
#[tauri::command]
async fn read_range(id: u32, offset: u64, len: usize, app: State<'_, App>) -> Res<ipc::Response> {
    let b = app.lib.get(id)?;
    bg(move || b.range(offset, len).map(ipc::Response::new)).await
}
#[tauri::command]
async fn list_dir(path: String) -> Res<Vec<shelf::Entry>> {
    bg(move || shelf::list(Path::new(&path))).await
}
#[tauri::command]
async fn siblings(path: String) -> Res<Vec<shelf::Entry>> {
    bg(move || Ok(shelf::siblings(Path::new(&path)))).await
}
/// The library marks books whose file has been moved or deleted.
#[tauri::command]
async fn exists(paths: Vec<String>) -> Res<Vec<bool>> {
    bg(move || Ok(paths.iter().map(|p| Path::new(p).exists()).collect())).await
}
/// Explorer with the file or folder selected.
#[tauri::command]
fn reveal(path: String) -> Res<()> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("This file or folder is no longer there".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Explorer wants the quotes around the path only, after "/select,".
        Command::new("explorer").raw_arg(format!("/select,\"{}\"", p.display())).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    Command::new("xdg-open").arg(p.parent().unwrap_or(p)).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------- small files

#[tauri::command]
fn load_state(name: String, app: State<App>) -> Res<Option<String>> {
    app.store.load(&name)
}
#[tauri::command]
fn save_state(name: String, json: String, app: State<App>) -> Res<()> {
    app.store.save(&name, &json)
}
#[tauri::command]
fn save_cover(key: String, data: Vec<u8>, app: State<App>) -> Res<()> {
    app.store.save_cover(&key, &data)
}
#[tauri::command]
fn remove_cover(key: String, app: State<App>) {
    app.store.remove_cover(&key)
}
/// The saved words as a text file in Downloads.
#[tauri::command]
fn export_words(text: String, app: AppHandle) -> Res<PathBuf> {
    save_new(&app.path().download_dir().map_err(|e| e.to_string())?, "APBC Manga words", "txt", text.as_bytes())
}

/// Page images: manga://localhost/<book>/<page>, .../cover/<path>, .../first/<path>.
fn serve(app: &AppHandle, path: &str) -> Res<Vec<u8>> {
    let st = app.state::<App>();
    let (kind, rest) = path.trim_start_matches('/').split_once('/').ok_or("Bad address")?;
    match kind {
        "cover" => st.store.cover(&book::unpercent(rest)).ok_or_else(|| "No cover yet".into()),
        "first" => book::first_image(Path::new(&book::unpercent(rest))),
        id => {
            let id = id.parse().map_err(|_| "Bad address")?;
            let page = rest.parse().map_err(|_| "Bad address")?;
            let b = st.lib.get(id)?;
            b.page(page)
        }
    }
}

// ---------------------------------------------------------------- OCR

#[derive(Serialize)]
struct OcrResult {
    fragments: Vec<ocr::Fragment>,
    ms: u64,
    engine: &'static str,
    note: Option<String>,
}
#[derive(Serialize)]
struct OcrStatus {
    screenai: Option<String>,
}

fn screenai_dir(app: &AppHandle) -> Option<PathBuf> {
    ocr::screenai::find(&app.state::<App>().store.dir().join("screen_ai"))
}

#[tauri::command]
async fn ocr(app: AppHandle, request: ipc::Request<'_>) -> Res<OcrResult> {
    let ipc::InvokeBody::Raw(body) = request.body() else { return Err("Pixels expected".into()) };
    let engine = request.headers().get("engine").and_then(|v| v.to_str().ok()).unwrap_or("auto").to_string();
    let body = body.clone();
    bg(move || {
        let t = Instant::now();
        let n = |i: usize| body.get(i..i + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize).ok_or("Empty fragment");
        let img = ocr::Image::new(n(0)?, n(4)?, &body[8..])?;
        let st = app.state::<App>();
        let mut note = None;
        let try_ai = engine == "screenai" || (engine == "auto" && !st.screenai_bad.load(Ordering::Relaxed));
        if try_ai {
            let r = match screenai_dir(&app) {
                Some(dir) => std::env::current_exe().map_err(|e| e.to_string()).and_then(|exe| st.screenai.recognize(&exe, &dir, &img)),
                None if engine == "screenai" => Err("Screen AI not found. You can download it in Settings".into()),
                None => Ok(vec![]),
            };
            match r {
                Ok(f) if !f.is_empty() => return Ok(OcrResult { fragments: f, ms: t.elapsed().as_millis() as u64, engine: "screenai", note }),
                Ok(_) => {}
                Err(e) => {
                    st.screenai_bad.store(true, Ordering::Relaxed);
                    note = Some(format!("{e}. Using the built-in engine"));
                }
            }
        }
        // Screen AI sometimes finds nothing in heavy lettering, so its empty answer gets a second opinion.
        let f = ocr::builtin::recognize(&img)?;
        Ok(OcrResult { fragments: f, ms: t.elapsed().as_millis() as u64, engine: "builtin", note })
    })
    .await
}

#[tauri::command]
async fn ocr_status(app: AppHandle) -> Res<OcrStatus> {
    bg(move || Ok(OcrStatus { screenai: screenai_dir(&app).map(|d| d.to_string_lossy().into_owned()) })).await
}

/// Load models while the first page is being looked at.
#[tauri::command]
async fn ocr_warm(engine: String, app: AppHandle) -> Res<()> {
    bg(move || {
        let st = app.state::<App>();
        if engine != "builtin" && !st.screenai_bad.load(Ordering::Relaxed) {
            if let (Some(dir), Ok(exe)) = (screenai_dir(&app), std::env::current_exe()) {
                if st.screenai.warm_up(&exe, &dir).is_ok() {
                    return Ok(());
                }
                st.screenai_bad.store(true, Ordering::Relaxed);
            }
        }
        ocr::builtin::warm_up();
        Ok(())
    })
    .await
}

#[tauri::command]
async fn screenai_download(app: AppHandle) -> Res<String> {
    bg(move || {
        let st = app.state::<App>();
        let Ok(_one) = st.downloading.try_lock() else { return Err("Already downloading".into()) };
        let zip = st.store.dir().join("screen_ai.zip");
        // curl is part of Windows 10 and 11 and uses the system proxy certificates.
        let mut c = Command::new("curl");
        c.args(["--location", "--fail", "--silent", "--show-error", "--retry", "2", "--output"]).arg(&zip).arg(ocr::screenai::PACKAGE_URL);
        hide_console(&mut c);
        let out = c.output().map_err(|e| format!("Could not start the download: {e}"))?;
        if !out.status.success() {
            let _ = std::fs::remove_file(&zip);
            return Err(format!("Screen AI download failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        st.screenai.stop();
        let r = ocr::screenai::install(&zip, &st.store.dir().join("screen_ai"));
        let _ = std::fs::remove_file(&zip);
        let dir = r?;
        st.screenai.warm_up(&std::env::current_exe().map_err(|e| e.to_string())?, &dir)?;
        st.screenai_bad.store(false, Ordering::Relaxed);
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
}

fn hide_console(_c: &mut Command) {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(_c, 0x0800_0000);
}

// ---------------------------------------------------------------- start

fn main() {
    // The same program is also the Screen AI helper (see core/src/ocr/screenai.rs).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == ocr::screenai::WORKER_ARG) {
        std::process::exit(ocr::screenai::worker_main(args.get(2).map(String::as_str).unwrap_or("")));
    }
    std::panic::set_hook(Box::new(|i| {
        use std::io::Write;
        let p = std::env::temp_dir().join("apbcmanga.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
            let _ = writeln!(f, "{i}");
        }
    }));
    #[cfg(windows)]
    if tauri::webview_version().is_err() {
        return no_webview();
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            if let Some(p) = path_arg(args.into_iter().skip(1), Some(Path::new(&cwd))) {
                let _ = app.emit_to("main", "open-path", p);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags({
                    use tauri_plugin_window_state::StateFlags as F;
                    F::SIZE | F::POSITION | F::MAXIMIZED
                })
                .with_denylist(&[translator::POPUP])
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("manga", |ctx, rq, respond| {
            // The Google page lives in the same program but must not see local files.
            let allowed = ctx.webview_label() == "main";
            let app = ctx.app_handle().clone();
            let path = rq.uri().path().to_string();
            std::thread::spawn(move || {
                let r = if allowed { serve(&app, &path) } else { Err("Access denied".into()) };
                let (code, ty, data) = match r {
                    Ok(d) => (200, book::mime(&d), d),
                    Err(e) => (404, "text/plain; charset=utf-8", e.into_bytes()),
                };
                let resp = tauri::http::Response::builder()
                    .status(code)
                    .header("Content-Type", ty)
                    .header("Cache-Control", "no-store")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(data)
                    .unwrap();
                respond.respond(resp);
            });
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(App {
                lib: Default::default(),
                store: Store::new(dir),
                screenai: Default::default(),
                screenai_bad: Default::default(),
                downloading: Mutex::new(()),
            });
            app.manage(translator::Translator::default());
            // The UI shows the window when it is ready; never leave it invisible if that fails.
            let w = app.get_webview_window("main").ok_or("no window")?;
            #[cfg(windows)]
            no_context_menu(&w);
            std::thread::spawn(move || {
                book::clean_temp();
                std::thread::sleep(Duration::from_secs(4));
                let _ = w.show();
            });
            Ok(())
        })
        .on_window_event(|w, e| match (w.label(), e) {
            ("main", WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) => translator::follow(w.app_handle()),
            ("main", WindowEvent::Destroyed) => {
                let st = w.state::<App>();
                st.screenai.stop();
                st.lib.clear();
                w.app_handle().exit(0);
            }
            (translator::POPUP, WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                translator::closed_by_user(w.app_handle());
            }
            (translator::POPUP, WindowEvent::Resized(s)) => translator::resized(w.app_handle(), *s),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            startup_path, inspect, open_book, close_book, book_sizes, read_range, list_dir, siblings, exists, reveal, load_state, save_state, save_cover, remove_cover, export_words,
            ocr, ocr_status, ocr_warm, screenai_download, translator::translate, translator::translator_warm, translator::translator_hide, translator::translator_area
        ])
        .run(tauri::generate_context!());
    if let Err(e) = app {
        alert(&format!("APBC Manga failed to start: {e}"));
    }
}

/// The right button selects text on the page, so WebView2's own menu (Back, Refresh, Print…)
/// must never open in the reader, even if the page does not cancel the event in time.
#[cfg(windows)]
fn no_context_menu(w: &tauri::WebviewWindow) {
    let w = w.clone();
    // From another thread the call waits in the event loop's queue instead of running inside setup.
    std::thread::spawn(move || {
        let _ = w.with_webview(|pw| unsafe {
            if let Ok(s) = pw.controller().CoreWebView2().and_then(|c| c.Settings()) {
                let _ = s.SetAreDefaultContextMenusEnabled(false);
            }
        });
    });
}

#[cfg(windows)]
fn no_webview() {
    alert("APBC Manga needs the free Windows component WebView2. Microsoft's download page will open now: install it and start APBC Manga again.");
    open_url("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn alert(_text: &str) {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION};
        MessageBoxW(std::ptr::null_mut(), wide(_text).as_ptr(), wide("APBC Manga").as_ptr(), MB_ICONINFORMATION);
    }
    #[cfg(not(windows))]
    eprintln!("{_text}");
}
/// Open a web page in the default browser.
fn open_url(url: &str) {
    if !url.starts_with("https://") {
        return;
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        ShellExecuteW(std::ptr::null_mut(), wide("open").as_ptr(), wide(url).as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL);
    }
    #[cfg(not(windows))]
    let _ = Command::new("xdg-open").arg(url).spawn();
}
