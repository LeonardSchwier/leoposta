use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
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

fn private_options(name: &str) -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let key_file = name.to_ascii_lowercase().ends_with(".asc");
        options.mode(if key_file { 0o600 } else { 0o644 });
    }
    options
}

pub fn save_into(dir: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let name = safe_file_name(name);
    let (stem, ext) = split_ext(&name);
    for n in 0..1000 {
        let candidate = if n == 0 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let path = dir.join(&candidate);
        let part = dir.join(format!(".{candidate}.part"));
        match private_options(&name).write(true).create_new(true).open(&path) {
            Ok(placeholder) => {
                drop(placeholder);
                let written = private_options(&name)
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

const RUNS_AS_PROGRAM: &[&str] = &[
    "desktop", "sh", "bash", "zsh", "fish", "csh", "ksh", "command", "run", "bin", "appimage", "app", "elf", "so",
    "exe", "com", "scr", "bat", "cmd", "msi", "msp", "dll", "lnk", "pif", "cpl", "hta", "reg", "inf", "gadget",
    "js", "jse", "mjs", "cjs", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1", "py", "pyw", "pl", "rb", "php", "jar", "jnlp", "class",
    "deb", "rpm", "apk", "pkg", "dmg", "flatpakref", "flatpakrepo", "flatpak", "snap", "mobileconfig", "terminal",
    "service", "timer", "socket", "docm", "xlsm", "pptm", "dotm", "xlam", "ppam",
];

pub fn opens_a_program(name: &str) -> bool {
    let lower = name.to_lowercase();
    let mut parts = lower.rsplit('.');
    let last = parts.next().unwrap_or("");
    if !lower.contains('.') {
        return false;
    }
    RUNS_AS_PROGRAM.contains(&last)
}

const PROGRAM_MAGIC: &[&[u8]] = &[
    b"MZ", b"\x7fELF", b"#!",
    b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe", b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf", b"\xbe\xba\xfe\xca",
];
const SNIFF_BYTES: u64 = 4096;

pub fn content_starts_a_program(head: &[u8]) -> bool {
    if PROGRAM_MAGIC.iter().any(|m| head.starts_with(m)) {
        return true;
    }
    let text = head.strip_prefix(b"\xef\xbb\xbf").unwrap_or(head);
    text.split(|&b| b == b'\n')
        .map(<[u8]>::trim_ascii)
        .find(|line| !line.is_empty() && !line.starts_with(b"#"))
        .is_some_and(|line| line.starts_with(b"[Desktop Entry]"))
}

pub fn holds_a_program(path: &Path) -> io::Result<bool> {
    let mut head = Vec::new();
    fs::File::open(path)?.take(SNIFF_BYTES).read_to_end(&mut head)?;
    Ok(content_starts_a_program(&head))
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
    fn files_that_start_a_program_are_never_opened_from_the_app() {
        for name in ["setup.exe", "run.SH", "x.desktop", "tool.AppImage", "a.b.c.jar", "evil.ps1", "macro.docm", "link.lnk", "unit.service", "p.py", "x.JS"] {
            assert!(opens_a_program(name), "{name}");
        }
        for name in ["report.pdf", "photo.jpg", "notes.txt", "archive.zip", "sheet.xlsx", "letter.docx", "noextension", "shell", ".bashrc", "my.shell.txt"] {
            assert!(!opens_a_program(name), "{name}");
        }
    }

    #[test]
    fn a_program_is_recognised_by_its_content_whatever_its_name() {
        let programs: &[&[u8]] = &[
            b"MZ\x90\x00", b"\x7fELF\x02\x01", b"#!/bin/sh\necho hi\n", b"[Desktop Entry]\nExec=x\n",
            b"\xef\xbb\xbf# comment\n\n[Desktop Entry]\n",
            b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe", b"\xcf\xfa\xed\xfe",
            b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf", b"\xbe\xba\xfe\xca",
        ];
        for head in programs {
            assert!(content_starts_a_program(head), "{head:?}");
        }
        let harmless: &[&[u8]] = &[b"%PDF-1.7", b"\x89PNG\r\n", b"PK\x03\x04", b"hello [Desktop Entry]", b"# notes\ntext", b"M", b""];
        for head in harmless {
            assert!(!content_starts_a_program(head), "{head:?}");
        }
    }

    #[test]
    fn a_saved_program_is_found_by_reading_the_file() {
        let dir = temp_dir("sniff");
        let bad = save_into(&dir, "invoice.pdf_", b"MZ\x90\x00rest").unwrap();
        let good = save_into(&dir, "invoice", b"%PDF-1.7\n").unwrap();
        assert!(holds_a_program(&bad).unwrap());
        assert!(!holds_a_program(&good).unwrap());
        assert!(holds_a_program(&dir.join("missing")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_saved_file_never_gets_the_execute_permission() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("mode");
        let path = save_into(&dir, "script.sh", b"#!/bin/sh\necho hi\n").unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o111, 0, "mode is {mode:o}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_key_file_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("keyfile");
        let saved = save_into(&dir, "private-key-ABC.asc", b"x").unwrap();
        assert_eq!(fs::metadata(&saved).unwrap().permissions().mode() & 0o077, 0);
        fs::remove_dir_all(&dir).unwrap();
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
