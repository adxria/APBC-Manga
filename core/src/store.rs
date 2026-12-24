//! Small JSON files (settings, history) and cover thumbnails in the app data folder.
use std::{fs, io::{self, Write}, path::{Path, PathBuf}};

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
    /// None if there is no such file. Another trouble is an error: the caller must not take the
    /// file for a missing one and write over it.
    pub fn load(&self, name: &str) -> Result<Option<String>, String> {
        if !ok_name(name) {
            return Err("bad name".into());
        }
        match fs::read(self.dir.join(format!("{name}.json"))) {
            Ok(data) => Ok(Some(String::from_utf8_lossy(&data).into_owned())),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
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
    pub fn remove_cover(&self, key: &str) {
        let _ = fs::remove_file(self.cover_path(key));
    }
}

/// Saves under the first free name, "words.txt", "words 2.txt"…: nothing is ever overwritten.
pub fn save_new(dir: &Path, stem: &str, ext: &str, data: &[u8]) -> Result<PathBuf, String> {
    for n in 1..1000 {
        let p = dir.join(if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} {n}.{ext}") });
        match fs::File::create_new(&p) {
            Ok(mut f) => return f.write_all(data).map(|_| p).map_err(|e| e.to_string()),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Could not save to {}: {e}", dir.display())),
        }
    }
    Err(format!("Too many files named {stem} in {}", dir.display()))
}

/// FNV-1a: stable across versions, unlike std's hasher.
fn fnv(s: &str) -> u64 {
    s.bytes().fold(0xcbf29ce484222325, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("apbc-export-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let a = save_new(&dir, "words", "txt", b"one").unwrap();
        let b = save_new(&dir, "words", "txt", b"two").unwrap();
        assert_eq!((a.file_name().unwrap(), b.file_name().unwrap()), ("words.txt".as_ref(), "words 2.txt".as_ref()));
        assert_eq!((fs::read(&a).unwrap(), fs::read(&b).unwrap()), (b"one".to_vec(), b"two".to_vec()));
        fs::remove_dir_all(&dir).unwrap();
        assert!(save_new(&dir, "words", "txt", b"").is_err());
    }
}
