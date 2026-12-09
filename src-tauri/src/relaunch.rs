use std::path::{Path, PathBuf};

pub fn installed_launcher(exe: &Path) -> Option<PathBuf> {
    let name = exe.file_name()?;
    let bin = exe.parent()?;
    if bin.file_name()? != "bin" {
        return None;
    }
    let lib = bin.parent()?.parent()?;
    let target = lib.join("current").join("bin").join(name);
    target.is_file().then_some(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("leoposta-relaunch-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn the_new_version_is_started_through_the_current_link() {
        let lib = temp_dir("installed");
        for rev in ["0596f49837a8", "b64fa4e6bf32"] {
            fs::create_dir_all(lib.join(rev).join("bin")).unwrap();
            fs::write(lib.join(rev).join("bin").join("leoposta"), b"").unwrap();
        }
        std::os::unix::fs::symlink("b64fa4e6bf32", lib.join("current")).unwrap();
        let old = lib.join("0596f49837a8").join("bin").join("leoposta");
        assert_eq!(installed_launcher(&old), Some(lib.join("current").join("bin").join("leoposta")));
        let _ = fs::remove_dir_all(&lib);
    }

    #[test]
    fn outside_the_installed_layout_there_is_nothing_to_start() {
        let lib = temp_dir("checkout");
        fs::create_dir_all(lib.join("target").join("release")).unwrap();
        assert_eq!(installed_launcher(&lib.join("target").join("release").join("leoposta")), None);
        fs::create_dir_all(lib.join("0596f49837a8").join("bin")).unwrap();
        assert_eq!(installed_launcher(&lib.join("0596f49837a8").join("bin").join("leoposta")), None);
        assert_eq!(installed_launcher(Path::new("/")), None);
        let _ = fs::remove_dir_all(&lib);
    }
}
