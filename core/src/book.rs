//! Opening a "book": a folder of images, ZIP/RAR/7z/TAR (any comic extension), EPUB or PDF.
//!
//! ZIP and folders are read page by page straight from the source. RAR, 7z and TAR have no cheap
//! random access, so a background thread unpacks them in order into a temp folder and page
//! requests wait only for their own file.
use crate::natural;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};

type Res<T> = Result<T, String>;
type Zip = zip::ZipArchive<File>;

/// One page never legitimately gets near this; guards against zip bombs.
const MAX_PAGE: u64 = 512 << 20;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PageMeta {
    pub name: String,
    /// 0 when not known yet (archive is still being unpacked).
    pub w: u32,
    pub h: u32,
}

#[derive(Serialize, Clone, Debug)]
pub struct BookInfo {
    pub id: u32,
    pub path: String,
    pub title: String,
    pub kind: &'static str,
    pub pages: Vec<PageMeta>,
    /// Page to show when a single image was opened.
    pub start: Option<usize>,
    /// Page sizes will keep arriving through `sizes`.
    pub streaming: bool,
    pub bytes: u64,
}

enum Source {
    Folder(Vec<PathBuf>),
    Zip { path: PathBuf, entries: Vec<String>, pool: Mutex<Vec<Zip>> },
    Unpacked(Arc<Unpack>),
    Pdf(Mutex<File>),
}

struct Unpack {
    dir: PathBuf,
    state: Mutex<UnpackState>,
    ready: Condvar,
    cancel: AtomicBool,
}
struct UnpackState {
    sizes: Vec<Option<(u32, u32)>>,
    finished: bool,
    error: Option<String>,
}

pub struct Book {
    pub info: BookInfo,
    source: Source,
}

impl Drop for Book {
    fn drop(&mut self) {
        if let Source::Unpacked(u) = &self.source {
            u.cancel.store(true, Ordering::Relaxed);
            // The unpacking thread removes the folder itself if it is still running.
            if u.state.lock().unwrap().finished {
                let _ = fs::remove_dir_all(&u.dir);
            }
        }
    }
}

#[derive(Default)]
pub struct Library {
    books: Mutex<HashMap<u32, Arc<Book>>>,
    next: AtomicU32,
}

impl Library {
    pub fn open(&self, path: &Path) -> Res<BookInfo> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let book = open(path, id)?;
        let info = book.info.clone();
        self.books.lock().unwrap().insert(id, Arc::new(book));
        Ok(info)
    }
    pub fn get(&self, id: u32) -> Res<Arc<Book>> {
        self.books.lock().unwrap().get(&id).cloned().ok_or_else(|| "This book is already closed".into())
    }
    pub fn close(&self, id: u32) {
        self.books.lock().unwrap().remove(&id);
    }
    /// Drop everything (called on exit so temp folders do not pile up).
    pub fn clear(&self) {
        self.books.lock().unwrap().clear();
    }
}

#[derive(Serialize)]
pub struct Sizes {
    pub sizes: Vec<(u32, u32)>,
    pub done: bool,
    pub error: Option<String>,
}

impl Book {
    pub fn page(&self, i: usize) -> Res<Vec<u8>> {
        let n = self.info.pages.len();
        if i >= n {
            return Err(format!("No page {}", i + 1));
        }
        match &self.source {
            Source::Folder(files) => fs::read(&files[i]).map_err(|e| format!("{}: {e}", files[i].display())),
            Source::Zip { path, entries, pool } => {
                let pooled = pool.lock().unwrap().pop();
                let mut z = match pooled {
                    Some(z) => z,
                    None => open_zip(path)?,
                };
                let r = zip_read(&mut z, &entries[i], MAX_PAGE);
                let mut p = pool.lock().unwrap();
                if p.len() < 6 {
                    p.push(z);
                }
                r
            }
            Source::Unpacked(u) => {
                let deadline = Instant::now() + Duration::from_secs(180);
                let mut st = u.state.lock().unwrap();
                while st.sizes[i].is_none() {
                    if let Some(e) = &st.error {
                        return Err(e.clone());
                    }
                    if st.finished {
                        return Err("The page did not unpack: the archive is damaged".into());
                    }
                    if Instant::now() > deadline {
                        return Err("The archive is taking too long to unpack".into());
                    }
                    st = u.ready.wait_timeout(st, Duration::from_millis(500)).unwrap().0;
                }
                drop(st);
                fs::read(u.dir.join(i.to_string())).map_err(|e| e.to_string())
            }
            Source::Pdf(_) => Err("PDF pages are drawn differently".into()),
        }
    }

    pub fn range(&self, off: u64, len: usize) -> Res<Vec<u8>> {
        let Source::Pdf(f) = &self.source else { return Err("Not a PDF".into()) };
        let len = len.min(self.info.bytes.saturating_sub(off) as usize);
        let mut f = f.lock().unwrap();
        let mut buf = vec![0; len];
        f.seek(SeekFrom::Start(off)).and_then(|_| f.read_exact(&mut buf)).map_err(|e| e.to_string())?;
        Ok(buf)
    }

    pub fn sizes(&self) -> Sizes {
        match &self.source {
            Source::Unpacked(u) => {
                let st = u.state.lock().unwrap();
                Sizes {
                    sizes: st.sizes.iter().map(|s| s.unwrap_or((0, 0))).collect(),
                    done: st.finished,
                    error: st.error.clone(),
                }
            }
            _ => Sizes { sizes: self.info.pages.iter().map(|p| (p.w, p.h)).collect(), done: true, error: None },
        }
    }
}

// ---------------------------------------------------------------- formats

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Format {
    Zip,
    Rar,
    SevenZ,
    Tar,
    Pdf,
}

/// By content, not by extension: plenty of ".cbr" files are really ZIPs.
pub fn sniff(path: &Path) -> Option<Format> {
    let mut f = File::open(path).ok()?;
    let mut b = Vec::with_capacity(1024);
    f.by_ref().take(1024).read_to_end(&mut b).ok()?;
    Some(match &b[..] {
        b if b.starts_with(b"PK\x03\x04") || b.starts_with(b"PK\x05\x06") => Format::Zip,
        b if b.starts_with(b"Rar!\x1a\x07") => Format::Rar,
        b if b.starts_with(b"7z\xbc\xaf\x27\x1c") => Format::SevenZ,
        b if b.windows(5).any(|w| w == b"%PDF-") => Format::Pdf,
        b if b.len() >= 262 && &b[257..262] == b"ustar" => Format::Tar,
        _ => return None,
    })
}

pub fn ext(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    base.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}
pub fn is_book_ext(name: &str) -> bool {
    matches!(ext(name).as_str(), "cbz" | "zip" | "cbr" | "rar" | "cb7" | "7z" | "cbt" | "tar" | "epub" | "pdf")
}
pub fn is_image(name: &str) -> bool {
    let hidden = name.split(['/', '\\']).any(|p| p == "__MACOSX" || p.starts_with("._"));
    !hidden && matches!(ext(name).as_str(), "jpg" | "jpeg" | "jfif" | "png" | "webp" | "gif" | "avif" | "bmp")
}

pub fn mime(data: &[u8]) -> &'static str {
    match data {
        d if d.starts_with(&[0xff, 0xd8]) => "image/jpeg",
        d if d.starts_with(b"\x89PNG") => "image/png",
        d if d.starts_with(b"GIF8") => "image/gif",
        d if d.starts_with(b"BM") => "image/bmp",
        d if d.len() > 12 && &d[..4] == b"RIFF" && &d[8..12] == b"WEBP" => "image/webp",
        d if d.len() > 12 && &d[4..8] == b"ftyp" => "image/avif",
        _ => "application/octet-stream",
    }
}

fn size_of(data: &[u8]) -> (u32, u32) {
    imagesize::blob_size(data).map(|s| (s.width as u32, s.height as u32)).unwrap_or((0, 0))
}

fn title(path: &Path, is_dir: bool) -> String {
    let n = if is_dir { path.file_name() } else { path.file_stem() };
    n.map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string())
}

pub fn images_in(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<(String, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
        .filter(|(n, p)| is_image(n) && p.is_file())
        .collect();
    v.sort_by(|a, b| natural::cmp(&a.0, &b.0));
    v.into_iter().map(|x| x.1).collect()
}

fn open(path: &Path, id: u32) -> Res<Book> {
    let meta = fs::metadata(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "File or folder not found: it may have been moved".to_string(),
        _ => format!("Could not open: {e}"),
    })?;
    let mk = |p: &Path, kind, pages, start, streaming, source| Book {
        info: BookInfo {
            id,
            path: p.to_string_lossy().into_owned(),
            title: title(p, p.is_dir()),
            kind,
            pages,
            start,
            streaming,
            bytes: meta.len(),
        },
        source,
    };
    let folder = |dir: &Path, picked: Option<&Path>| -> Res<Book> {
        let files = images_in(dir);
        if files.is_empty() {
            return Err("No images in this folder".into());
        }
        let start = picked.and_then(|p| files.iter().position(|f| f.file_name() == p.file_name()));
        let pages = sizes_parallel(&files, |f| file_size(f), |f| f.file_name().unwrap_or_default().to_string_lossy().into_owned());
        Ok(mk(dir, "images", pages, start, false, Source::Folder(files)))
    };

    if meta.is_dir() {
        return folder(path, None);
    }
    if is_image(&path.to_string_lossy()) {
        return folder(path.parent().ok_or("No folder")?, Some(path));
    }
    match sniff(path).ok_or("This format is not supported. Use CBZ, CBR, CB7, CBT, ZIP, RAR, 7z, EPUB, PDF or a folder of images")? {
        Format::Pdf => {
            let f = File::open(path).map_err(|e| e.to_string())?;
            Ok(mk(path, "pdf", vec![], None, false, Source::Pdf(Mutex::new(f))))
        }
        Format::Zip => {
            let mut z = open_zip(path)?;
            let entries = zip_pages(&mut z);
            if entries.is_empty() {
                return Err("No images in this archive".into());
            }
            let pages = zip_sizes(path, &entries);
            let pool = Mutex::new(vec![z]);
            Ok(mk(path, "images", pages, None, false, Source::Zip { path: path.into(), entries, pool }))
        }
        f => {
            let names = list_solid(path, f)?;
            if names.is_empty() {
                return Err("No images in this archive".into());
            }
            let pages = names.iter().map(|n| PageMeta { name: n.clone(), w: 0, h: 0 }).collect();
            let u = start_unpack(path, f, names)?;
            Ok(mk(path, "images", pages, None, true, Source::Unpacked(u)))
        }
    }
}

/// Raw bytes of the first page, for covers.
pub fn first_image(path: &Path) -> Res<Vec<u8>> {
    if path.is_dir() {
        let f = images_in(path).into_iter().next().ok_or("No images")?;
        return fs::read(f).map_err(|e| e.to_string());
    }
    match sniff(path).ok_or("Unknown format")? {
        Format::Zip => {
            let mut z = open_zip(path)?;
            let first = zip_pages(&mut z).into_iter().next().ok_or("No images")?;
            zip_read(&mut z, &first, MAX_PAGE)
        }
        Format::Pdf => Err("PDF covers are drawn when the PDF is opened".into()),
        f => {
            let first = list_solid(path, f)?.into_iter().next().ok_or("No images")?;
            let mut out = None;
            walk_solid(path, f, &mut |name, read| {
                if name == first {
                    out = Some(read()?);
                    return Ok(false);
                }
                Ok(true)
            })?;
            out.ok_or_else(|| "First page not found".into())
        }
    }
}

// ---------------------------------------------------------------- page sizes

fn file_size(f: &Path) -> (u32, u32) {
    imagesize::size(f).map(|s| (s.width as u32, s.height as u32)).unwrap_or((0, 0))
}

fn sizes_parallel<T: Sync>(items: &[T], size: impl Fn(&T) -> (u32, u32) + Sync, name: impl Fn(&T) -> String + Sync) -> Vec<PageMeta> {
    let threads = 6.min(items.len().max(1));
    let chunk = items.len().div_ceil(threads).max(1);
    std::thread::scope(|s| {
        let hs: Vec<_> = items
            .chunks(chunk)
            .map(|c| {
                let (size, name) = (&size, &name);
                s.spawn(move || {
                    c.iter()
                        .map(|i| {
                            let (w, h) = size(i);
                            PageMeta { name: name(i), w, h }
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        hs.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    })
}

fn zip_sizes(path: &Path, entries: &[String]) -> Vec<PageMeta> {
    thread_local!(static Z: std::cell::RefCell<Option<Zip>> = const { std::cell::RefCell::new(None) });
    sizes_parallel(
        entries,
        |e| {
            Z.with_borrow_mut(|z| {
                if z.is_none() {
                    *z = open_zip(path).ok();
                }
                let Some(z) = z else { return (0, 0) };
                // The header is almost always in the first 64 KB; big EXIF/ICC blocks are rare.
                let head = zip_read(z, e, 64 << 10).map(|d| size_of(&d)).unwrap_or((0, 0));
                if head.0 > 0 {
                    return head;
                }
                zip_read(z, e, MAX_PAGE).map(|d| size_of(&d)).unwrap_or((0, 0))
            })
        },
        |e| e.clone(),
    )
}

// ---------------------------------------------------------------- zip / epub

fn open_zip(path: &Path) -> Res<Zip> {
    let f = File::open(path).map_err(|e| e.to_string())?;
    zip::ZipArchive::new(f).map_err(|e| format!("The archive is damaged: {e}"))
}

fn zip_read(z: &mut Zip, name: &str, limit: u64) -> Res<Vec<u8>> {
    let f = z.by_name(name).map_err(|e| match e {
        zip::result::ZipError::UnsupportedArchive(m) if m.contains("assword") => "This archive is password-protected".to_string(),
        e => format!("{name}: {e}"),
    })?;
    let mut v = Vec::with_capacity(f.size().min(limit).min(64 << 20) as usize);
    f.take(limit).read_to_end(&mut v).map_err(|e| format!("{name}: {e}"))?;
    Ok(v)
}

fn zip_pages(z: &mut Zip) -> Vec<String> {
    if let Some(p) = epub_pages(z) {
        return p;
    }
    let mut v: Vec<String> = z.file_names().flatten().map(|n| n.into_owned()).filter(|n| is_image(n)).collect();
    v.sort_by(|a, b| natural::cmp(a, b));
    v
}

/// EPUB page order comes from the spine, not from file names.
fn epub_pages(z: &mut Zip) -> Option<Vec<String>> {
    let text = |z: &mut Zip, n: &str| zip_read(z, n, 16 << 20).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
    let container = text(z, "META-INF/container.xml")?;
    let opf = tags(&container).find(|t| t.is("rootfile"))?.attr("full-path")?;
    let pkg = text(z, &opf)?;
    let mut items: HashMap<String, (String, String)> = HashMap::new();
    let mut spine = vec![];
    for t in tags(&pkg) {
        if t.is("item") {
            if let (Some(id), Some(href)) = (t.attr("id"), t.attr("href")) {
                items.insert(id, (join(&opf, &href), t.attr("media-type").unwrap_or_default()));
            }
        } else if t.is("itemref") {
            spine.extend(t.attr("idref"));
        }
    }
    let mut out: Vec<String> = vec![];
    for id in spine {
        let Some((href, kind)) = items.get(&id).cloned() else { continue };
        if kind.starts_with("image/") {
            out.push(href);
            continue;
        }
        let Some(doc) = text(z, &href) else { continue };
        for t in tags(&doc) {
            let src = if t.is("img") {
                t.attr("src")
            } else if t.is("image") {
                t.attr("href")
            } else {
                None
            };
            if let Some(p) = src.map(|s| join(&href, &s)) {
                if is_image(&p) && out.last() != Some(&p) && z.index_for_name(&p).is_some() {
                    out.push(p);
                }
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

struct Tag<'a>(&'a str);
fn tags(s: &str) -> impl Iterator<Item = Tag<'_>> {
    s.split('<').skip(1).filter_map(|p| p.split_once('>').map(|x| Tag(x.0)))
}
impl Tag<'_> {
    fn is(&self, name: &str) -> bool {
        let n = self.0.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        n.rsplit(':').next().unwrap_or("").eq_ignore_ascii_case(name)
    }
    fn attr(&self, name: &str) -> Option<String> {
        let mut rest = self.0;
        while let Some(eq) = rest.find('=') {
            let key = rest[..eq].trim_end().rsplit(|c: char| c.is_whitespace()).next().unwrap_or("");
            let after = rest[eq + 1..].trim_start();
            let q = after.chars().next()?;
            if q != '"' && q != '\'' {
                return None;
            }
            let end = after[1..].find(q)?;
            let val = &after[1..1 + end];
            if key.rsplit(':').next() == Some(name) {
                return Some(val.replace("&amp;", "&").replace("&quot;", "\"").replace("&apos;", "'"));
            }
            rest = &after[end + 2..];
        }
        None
    }
}

fn join(base: &str, href: &str) -> String {
    let href = unpercent(href.split('#').next().unwrap_or(""));
    let mut parts: Vec<&str> = if href.starts_with('/') { vec![] } else { base.split('/').collect() };
    parts.pop();
    for p in href.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    parts.join("/")
}

pub fn unpercent(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        match (b[i], b.get(i + 1).copied().and_then(hex), b.get(i + 2).copied().and_then(hex)) {
            (b'%', Some(h), Some(l)) => {
                out.push((h * 16 + l) as u8);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------------------------------------------------------------- rar / 7z / tar

fn rar_err(e: unrar::error::UnrarError) -> String {
    use unrar::error::Code;
    match e.code {
        Code::MissingPassword | Code::BadPassword => "This archive is password-protected".into(),
        Code::EOpen => "Other parts of this multi-volume RAR are missing".into(),
        _ => format!("RAR archive is damaged: {e}"),
    }
}

fn list_solid(path: &Path, f: Format) -> Res<Vec<String>> {
    let mut v = vec![];
    match f {
        Format::Rar => {
            for e in unrar::Archive::new(path).open_for_listing().map_err(rar_err)? {
                let e = e.map_err(rar_err)?;
                if e.is_encrypted() {
                    return Err("This archive is password-protected".into());
                }
                v.push(e.filename.to_string_lossy().into_owned());
            }
        }
        Format::SevenZ => {
            let a = sevenz_rust2::Archive::open(path).map_err(|e| format!("7z: {e}"))?;
            v.extend(a.files.iter().filter(|f| f.has_stream()).map(|f| f.name().to_string()));
        }
        Format::Tar => {
            let mut t = tar::Archive::new(File::open(path).map_err(|e| e.to_string())?);
            for e in t.entries().map_err(|e| e.to_string())? {
                let e = e.map_err(|e| format!("TAR archive is damaged: {e}"))?;
                v.push(e.path().map_err(|e| e.to_string())?.to_string_lossy().into_owned());
            }
        }
        _ => unreachable!(),
    }
    v.retain(|n| is_image(n));
    v.sort_by(|a, b| natural::cmp(a, b));
    v.dedup();
    Ok(v)
}

/// Calls `cb(name, read)` for every image in archive order; `cb` returns false to stop.
fn walk_solid(path: &Path, f: Format, cb: &mut dyn FnMut(&str, &mut dyn FnMut() -> Res<Vec<u8>>) -> Res<bool>) -> Res<()> {
    let slurp = |r: &mut dyn Read| -> Res<Vec<u8>> {
        let mut v = vec![];
        r.take(MAX_PAGE).read_to_end(&mut v).map_err(|e| e.to_string())?;
        Ok(v)
    };
    match f {
        Format::Rar => {
            let mut a = unrar::Archive::new(path).open_for_processing().map_err(rar_err)?;
            while let Some(h) = a.read_header().map_err(rar_err)? {
                let name = h.entry().filename.to_string_lossy().into_owned();
                if !h.entry().is_file() || !is_image(&name) || h.entry().unpacked_size > MAX_PAGE {
                    a = h.skip().map_err(rar_err)?;
                    continue;
                }
                let (data, next) = h.read().map_err(rar_err)?;
                a = next;
                let mut data = Some(data);
                if !cb(&name, &mut || Ok(data.take().unwrap_or_default()))? {
                    break;
                }
            }
        }
        Format::SevenZ => {
            let mut z = sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty()).map_err(|e| format!("7z: {e}"))?;
            let mut err = None;
            let r = z.for_each_entries(|e, r| {
                if !e.has_stream() || !is_image(e.name()) {
                    std::io::copy(r, &mut std::io::sink())?;
                    return Ok(true);
                }
                let mut data = Some(slurp(r));
                match cb(e.name(), &mut || data.take().unwrap_or_else(|| Ok(vec![]))) {
                    Ok(go) => Ok(go),
                    Err(e) => {
                        err = Some(e);
                        Ok(false)
                    }
                }
            });
            if let Some(e) = err {
                return Err(e);
            }
            r.map_err(|e| format!("7z archive is damaged: {e}"))?;
        }
        Format::Tar => {
            let mut t = tar::Archive::new(File::open(path).map_err(|e| e.to_string())?);
            for e in t.entries().map_err(|e| e.to_string())? {
                let mut e = e.map_err(|e| format!("TAR archive is damaged: {e}"))?;
                let name = e.path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
                if is_image(&name) && !cb(&name, &mut || slurp(&mut e))? {
                    break;
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

pub fn temp_root() -> PathBuf {
    std::env::temp_dir().join("apbcmanga")
}

/// Leftovers of sessions that did not exit cleanly.
pub fn clean_temp() {
    for e in fs::read_dir(temp_root()).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if old.is_some_and(|a| a > Duration::from_secs(24 * 3600)) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

fn start_unpack(path: &Path, f: Format, names: Vec<String>) -> Res<Arc<Unpack>> {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = temp_root().join(format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create a temporary folder: {e}"))?;
    let u = Arc::new(Unpack {
        dir,
        state: Mutex::new(UnpackState { sizes: vec![None; names.len()], finished: false, error: None }),
        ready: Condvar::new(),
        cancel: AtomicBool::new(false),
    });
    let (u2, path) = (u.clone(), path.to_path_buf());
    std::thread::spawn(move || {
        let index: HashMap<String, usize> = names.into_iter().enumerate().map(|(i, n)| (n, i)).collect();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            walk_solid(&path, f, &mut |name, read| {
                if u2.cancel.load(Ordering::Relaxed) {
                    return Ok(false);
                }
                if let Some(&i) = index.get(name) {
                    let data = read()?;
                    fs::write(u2.dir.join(i.to_string()), &data).map_err(|e| format!("Out of disk space? {e}"))?;
                    u2.state.lock().unwrap().sizes[i] = Some(size_of(&data));
                    u2.ready.notify_all();
                }
                Ok(true)
            })
        }))
        .unwrap_or_else(|_| Err("The archive is damaged".into()));
        let mut st = u2.state.lock().unwrap();
        st.finished = true;
        st.error = r.err();
        drop(st);
        u2.ready.notify_all();
        if u2.cancel.load(Ordering::Relaxed) {
            let _ = fs::remove_dir_all(&u2.dir);
        }
    });
    Ok(u)
}
