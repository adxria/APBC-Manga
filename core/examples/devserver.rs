//! Runs the UI in an ordinary browser against the real core, without Tauri (development only).
//! cargo run --release --example devserver -- <static dir> <port> [file to open]
use apbc_core::{book, ocr, shelf, store::{save_new, Store}};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Arc};
use tiny_http::{Header, Method, Response, Server};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (root, port) = (PathBuf::from(&a[1]), &a[2]);
    let start = a.get(3).cloned();
    let lib = Arc::new(book::Library::default());
    let store = Arc::new(Store::new(std::env::var("APBC_DATA").map(PathBuf::from).unwrap_or(std::env::temp_dir().join("apbc-dev"))));
    let server = Arc::new(Server::http(format!("127.0.0.1:{port}")).unwrap());
    let hs: Vec<_> = (0..8)
        .map(|_| {
            let (server, lib, store, root, start) = (server.clone(), lib.clone(), store.clone(), root.clone(), start.clone());
            std::thread::spawn(move || {
                for mut rq in server.incoming_requests() {
                    let url = rq.url().to_string();
                    let mut body = vec![];
                    let _ = std::io::Read::read_to_end(rq.as_reader(), &mut body);
                    let (code, ty, data) = handle(&url, rq.method(), &body, &lib, &store, &root, &start);
                    let r = Response::from_data(data).with_status_code(code).with_header(Header::from_bytes("Content-Type", ty).unwrap()).with_header(Header::from_bytes("Cache-Control", "no-store").unwrap());
                    let _ = rq.respond(r);
                }
            })
        })
        .collect();
    hs.into_iter().for_each(|h| drop(h.join()));
}

fn handle(url: &str, m: &Method, body: &[u8], lib: &book::Library, store: &Store, root: &Path, start: &Option<String>) -> (u16, String, Vec<u8>) {
    let js = |r: Result<Value, String>| match r {
        Ok(v) => (200, "application/json".to_string(), v.to_string().into_bytes()),
        Err(e) => (500, "text/plain; charset=utf-8".to_string(), e.into_bytes()),
    };
    if let Some(c) = url.strip_prefix("/cmd/") {
        if c == "ocr" {
            let n = |i: usize| u32::from_le_bytes(body[i..i + 4].try_into().unwrap()) as usize;
            let t = std::time::Instant::now();
            return js(ocr::Image::new(n(0), n(4), &body[8..]).and_then(|i| ocr::builtin::recognize(&i)).map(|f| json!({"fragments": f, "ms": t.elapsed().as_millis() as u64, "engine": "builtin"})));
        }
        if c == "read_range" {
            let v: Value = serde_json::from_slice(body).unwrap();
            return match lib.get(v["id"].as_u64().unwrap() as u32).and_then(|b| b.range(v["offset"].as_u64().unwrap(), v["len"].as_u64().unwrap() as usize)) {
                Ok(d) => (200, "application/octet-stream".into(), d),
                Err(e) => (500, "text/plain".into(), e.into_bytes()),
            };
        }
        let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        let id = v["id"].as_u64().unwrap_or(0) as u32;
        return js(match c {
            "startup_path" => Ok(json!(start)),
            "inspect" => shelf::inspect(Path::new(&s("path"))).map(|o| json!(o)),
            "open_book" => lib.open(Path::new(&s("path"))).map(|o| json!(o)),
            "close_book" => Ok(json!(lib.close(id))),
            "book_sizes" => lib.get(id).map(|b| json!(b.sizes())),
            "list_dir" => shelf::list(Path::new(&s("path"))).map(|o| json!(o)),
            "siblings" => Ok(json!(shelf::siblings(Path::new(&s("path"))))),
            "exists" => Ok(json!(v["paths"].as_array().map(|a| a.iter().map(|p| Path::new(p.as_str().unwrap_or("")).exists()).collect::<Vec<_>>()).unwrap_or_default())),
            "reveal" => Ok(Value::Null),
            "load_state" => store.load(&s("name")).map(|x| json!(x)),
            "save_state" => store.save(&s("name"), &s("json")).map(|_| Value::Null),
            "save_cover" => {
                let d: Vec<u8> = v["data"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect();
                store.save_cover(&s("key"), &d).map(|_| Value::Null)
            }
            "remove_cover" => Ok(json!(store.remove_cover(&s("key")))),
            "export_words" => save_new(store.dir(), "APBC Manga words", "txt", s("text").as_bytes()).map(|p| json!(p)),
            "ocr_status" => Ok(json!({"screenai": null})),
            _ => Ok(Value::Null),
        });
    }
    if let Some(p) = url.strip_prefix("/manga/") {
        let parts: Vec<&str> = p.splitn(2, '/').collect();
        let r = match parts[0] {
            "cover" => store.cover(&book::unpercent(parts[1])).ok_or("no cover".to_string()),
            "first" => book::first_image(Path::new(&book::unpercent(parts[1]))),
            id => lib.get(id.parse().unwrap_or(0)).and_then(|b| b.page(parts[1].parse().unwrap_or(usize::MAX))),
        };
        return match r {
            Ok(d) => (200, book::mime(&d).into(), d),
            Err(e) => (404, "text/plain; charset=utf-8".into(), e.into_bytes()),
        };
    }
    let _ = m;
    let p = url.split('?').next().unwrap().trim_start_matches('/');
    let f = root.join(if p.is_empty() { "index.html" } else { p });
    let ty = match book::ext(p).as_str() {
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        _ => "text/html; charset=utf-8",
    };
    std::fs::read(&f).map(|d| (200, ty.to_string(), d)).unwrap_or((404, "text/plain".into(), vec![]))
}
