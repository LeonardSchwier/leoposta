use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_NAME_BYTES: usize = 200;

pub fn safe_file_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    let mut out = String::new();
    for c in trimmed.chars() {
        if out.len() + c.len_utf8() > MAX_NAME_BYTES {
            break;
        }
        out.push(c);
    }
    if out.is_empty() {
        "attachment".to_string()
    } else {
        out
    }
}

fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

pub fn save_into(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let name = safe_file_name(name);
    let (stem, ext) = split_ext(&name);
    for n in 0..1000 {
        let candidate = if n == 0 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let path = dir.join(&candidate);
        let part = dir.join(format!(".{candidate}.part"));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(placeholder) => {
                drop(placeholder);
                let written = OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&part)
                    .and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all()))
                    .and_then(|_| fs::rename(&part, &path));
                if let Err(e) = written {
                    let _ = fs::remove_file(&part);
                    let _ = fs::remove_file(&path);
                    return Err(e);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "too many files with this name"))
}

pub fn downloads_dir(xdg_download: Option<PathBuf>, home: Option<&str>) -> Option<PathBuf> {
    xdg_download
        .filter(|d| d.is_absolute())
        .or_else(|| home.filter(|h| Path::new(h).is_absolute()).map(|h| Path::new(h).join("Downloads")))
}

pub fn chosen_dir(dir: &str) -> Result<PathBuf, &'static str> {
    let path = Path::new(dir);
    if !path.is_absolute() {
        return Err("the folder must be an absolute path");
    }
    if path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("the folder must not contain ..");
    }
    match fs::metadata(path) {
        Ok(m) if m.is_dir() => Ok(path.to_path_buf()),
        Ok(_) => Err("that is not a folder"),
        Err(_) => Err("the folder does not exist"),
    }
}

#[derive(Default)]
pub struct Saved(Mutex<Vec<PathBuf>>);

impl Saved {
    pub fn remember(&self, path: PathBuf) -> usize {
        let mut list = self.0.lock().unwrap();
        list.push(path);
        list.len() - 1
    }

    pub fn path(&self, id: usize) -> Option<PathBuf> {
        self.0.lock().unwrap().get(id).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("leoposta-dl-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_chosen_folder_must_exist_and_be_absolute() {
        let dir = temp_dir("chosen");
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(chosen_dir(dir.to_str().unwrap()), Ok(dir.clone()));
        assert_eq!(chosen_dir("relative/dir"), Err("the folder must be an absolute path"));
        assert_eq!(chosen_dir(""), Err("the folder must be an absolute path"));
        assert_eq!(chosen_dir(dir.join("missing").to_str().unwrap()), Err("the folder does not exist"));
        assert_eq!(chosen_dir(dir.join("..").join("x").to_str().unwrap()), Err("the folder must not contain .."));
        let file = dir.join("plain.txt");
        fs::write(&file, b"x").unwrap();
        assert_eq!(chosen_dir(file.to_str().unwrap()), Err("that is not a folder"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_names_cannot_leave_the_folder_or_hide() {
        assert_eq!(safe_file_name("report.pdf"), "report.pdf");
        assert_eq!(safe_file_name("../../.bashrc"), "bashrc");
        assert_eq!(safe_file_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_file_name("/etc/passwd"), "passwd");
        assert_eq!(safe_file_name("a\u{0}b\nc.txt"), "abc.txt");
        assert_eq!(safe_file_name("invoice\u{202e}fdp.exe"), "invoicefdp.exe");
        assert_eq!(safe_file_name("   "), "attachment");
        assert_eq!(safe_file_name(".."), "attachment");
        assert_eq!(safe_file_name("Grüße aus Köln.txt"), "Grüße aus Köln.txt");
        let long = safe_file_name(&"ä".repeat(300));
        assert!(long.len() <= MAX_NAME_BYTES && long.chars().all(|c| c == 'ä'));
    }

    #[test]
    fn saving_never_overwrites_and_leaves_no_part_file() {
        let dir = temp_dir("unique");
        let a = save_into(&dir, "plan.pdf", b"one").unwrap();
        let b = save_into(&dir, "plan.pdf", b"two").unwrap();
        let c = save_into(&dir, "../plan.pdf", b"three").unwrap();
        assert_eq!(a, dir.join("plan.pdf"));
        assert_eq!(b, dir.join("plan (1).pdf"));
        assert_eq!(c, dir.join("plan (2).pdf"));
        assert_eq!(fs::read(&a).unwrap(), b"one");
        assert_eq!(fs::read(&b).unwrap(), b"two");
        let leftovers: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n.to_string_lossy().ends_with(".part")).collect();
        assert!(leftovers.is_empty());
        let none = save_into(&dir, "README", b"x").unwrap();
        assert_eq!(save_into(&dir, "README", b"y").unwrap(), dir.join("README (1)"));
        assert_eq!(none, dir.join("README"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_folder_is_created_when_missing() {
        let dir = temp_dir("create").join("Downloads");
        let p = save_into(&dir, "x.txt", b"hi").unwrap();
        assert_eq!(fs::read(p).unwrap(), b"hi");
        fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn downloads_dir_prefers_xdg_and_needs_absolute_paths() {
        assert_eq!(downloads_dir(Some(PathBuf::from("/home/e/Downloads")), Some("/home/e")), Some(PathBuf::from("/home/e/Downloads")));
        assert_eq!(downloads_dir(None, Some("/home/e")), Some(PathBuf::from("/home/e/Downloads")));
        assert_eq!(downloads_dir(Some(PathBuf::from("rel")), Some("rel-home")), None);
        assert_eq!(downloads_dir(None, None), None);
    }

    #[test]
    fn only_saved_files_can_be_opened_by_id() {
        let saved = Saved::default();
        let id = saved.remember(PathBuf::from("/tmp/a.pdf"));
        assert_eq!(saved.path(id), Some(PathBuf::from("/tmp/a.pdf")));
        assert_eq!(saved.path(id + 1), None);
    }
}
