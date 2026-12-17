//! Browsing folders and finding the neighbouring chapters of an open book.
use crate::{book, natural};
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Serialize, Debug, Clone)]
pub struct Entry {
    pub name: String,
    pub path: String,
    /// "book": opens in the reader, "folder": has something to read deeper inside.
    pub kind: &'static str,
}

fn entry(p: &Path, kind: &'static str) -> Entry {
    let n = if p.is_dir() { p.file_name() } else { p.file_stem() };
    Entry { name: n.unwrap_or_default().to_string_lossy().into_owned(), path: p.to_string_lossy().into_owned(), kind }
}

/// What a directory is, looking at no more than a few hundred names so that huge disks stay fast.
fn classify(dir: &Path) -> Option<&'static str> {
    let mut nested = false;
    for e in fs::read_dir(dir).ok()?.flatten().take(400) {
        let n = e.file_name().to_string_lossy().into_owned();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if !is_dir && book::is_image(&n) {
            return Some("book");
        }
        nested |= is_dir && !n.starts_with('.') || !is_dir && book::is_book_ext(&n);
    }
    nested.then_some("folder")
}

pub fn list(dir: &Path) -> Result<Vec<Entry>, String> {
    let mut v: Vec<(String, Entry)> = vec![];
    for e in fs::read_dir(dir).map_err(|e| format!("Cannot open the folder: {e}"))?.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with('.') || n.starts_with('$') {
            continue;
        }
        let p = e.path();
        if p.is_dir() {
            v.extend(classify(&p).map(|k| (n, entry(&p, k))));
        } else if book::is_book_ext(&n) {
            v.push((n, entry(&p, "book")));
        }
    }
    v.sort_by(|a, b| natural::cmp(&a.0, &b.0));
    Ok(v.into_iter().map(|x| x.1).collect())
}

#[derive(Serialize, Debug)]
pub struct Opened {
    /// "book" | "shelf"
    pub what: &'static str,
}

/// Decide what the user meant by a path: something to read or a folder to look through.
pub fn inspect(p: &Path) -> Result<Opened, String> {
    if p.is_dir() && book::images_in(p).is_empty() {
        return if list(p)?.is_empty() { Err("This folder has no images and no manga".into()) } else { Ok(Opened { what: "shelf" }) };
    }
    Ok(Opened { what: "book" })
}

/// Neighbouring chapters: everything readable in the same folder, in natural order.
pub fn siblings(p: &Path) -> Vec<Entry> {
    let Some(dir) = p.parent() else { return vec![] };
    list(dir).unwrap_or_default().into_iter().filter(|e| e.kind == "book").collect()
}
