//! Small JSON files (settings, history) and cover thumbnails in the app data folder.
use std::{fs, io, path::{Path, PathBuf}};

pub struct Store {
    dir: PathBuf,
}

fn ok_name(n: &str) -> bool {
    !n.is_empty() && n.len() < 80 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Write to a temp file first: a crash mid-write must not eat the reading history.
fn write_atomic(p: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = p.with_extension("tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, p)
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(dir.join("covers"));
        Store { dir }
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    pub fn load(&self, name: &str) -> Option<String> {
        ok_name(name).then(|| fs::read_to_string(self.dir.join(format!("{name}.json"))).ok()).flatten()
    }
    pub fn save(&self, name: &str, json: &str) -> Result<(), String> {
        if !ok_name(name) {
            return Err("bad name".into());
        }
        write_atomic(&self.dir.join(format!("{name}.json")), json.as_bytes()).map_err(|e| e.to_string())
    }
    fn cover_path(&self, key: &str) -> PathBuf {
        self.dir.join("covers").join(format!("{:016x}.webp", fnv(key)))
    }
    pub fn cover(&self, key: &str) -> Option<Vec<u8>> {
        fs::read(self.cover_path(key)).ok()
    }
    pub fn save_cover(&self, key: &str, data: &[u8]) -> Result<(), String> {
        write_atomic(&self.cover_path(key), data).map_err(|e| e.to_string())
    }
}

/// FNV-1a: stable across versions, unlike std's hasher.
fn fnv(s: &str) -> u64 {
    s.bytes().fold(0xcbf29ce484222325, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3))
}
