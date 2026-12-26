use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub mod appearance;
mod downloads;
mod notify;
mod relaunch;
mod spell;
#[cfg(target_os = "linux")]
mod appearance_linux;
#[cfg(target_os = "linux")]
mod chrome_linux;

pub struct Backend {
    pub child: Option<Child>,
    pub port: Option<u16>,
    pub pid: Option<u32>,
}

impl Backend {
    pub fn kill(&mut self) {
        if let Some(c) = self.child.as_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
        self.child = None;
    }
}

fn resource_resource_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().resource_dir().map_err(|e| format!("resource_dir failed: {e}"))
}

fn find_free_port() -> Option<u16> {
    let listener = std::net::TcpListener::bind((IpAddr::V4(Ipv4Addr::LOCALHOST), 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    drop(listener);
    Some(port)
}

fn spawn_node(
    base: &Path,
    data_dir: &Path,
    port: u16,
    token: &str,
) -> Result<Backend, String> {
    let node = base.join("node");
    let server = base.join("server").join("index.js");
    if !node.exists() {
        return Err(format!("missing bundled node: {:?}", node));
    }
    if !server.exists() {
        return Err(format!("missing bundled server: {:?}", server));
    }

    let libs = base.join("libs");
    let existing = std::env::var("LD_LIBRARY_PATH").unwrap_or_default();
    let merged = if existing.is_empty() {
        libs.to_string_lossy().into_owned()
    } else {
        format!("{}:{}", libs.display(), existing)
    };

    let mut cmd = Command::new(&node);
    #[cfg(target_os = "linux")]
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd
        .arg(&server)
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1")
        .env("LD_LIBRARY_PATH", merged)
        .env("LEOPOSTA_DATA_DIR", data_dir)
        .env("LEOPOSTA_TOKEN", token)
        .env("ALLOWED_ORIGINS", format!("http://127.0.0.1:{port}"))
        .current_dir(base.join("server"))
        .stdout(std::process::Stdio::inherit())
        .stderr(std::process::Stdio::inherit())
        .spawn()
        .map_err(|e| format!("failed to spawn bundled node: {e}"))?;
    let pid = child.id();
    eprintln!("[leoposta] spawned bundled node pid={pid} on 127.0.0.1:{port}");
    Ok(Backend {
        child: Some(child),
        port: Some(port),
        pid: Some(pid),
    })
}

fn wait_for_port(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        use std::io::{Read, Write};
        if let Ok(mut stream) =
            TcpStream::connect_timeout(
                &SocketAddr::from((IpAddr::V4(Ipv4Addr::LOCALHOST), port)),
                Duration::from_millis(300),
            )
        {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
            if stream
                .write_all(
                    b"GET /api/pgp/status HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
                )
                .is_ok()
            {
                let mut buf = [0u8; 1];
                let _ = stream.read(&mut buf);
                drop(stream);
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

#[cfg(target_os = "linux")]
fn listener_owned_by(pid: u32, port: u16) -> bool {
    let p = format!(":{port:04X}");
    let serves_loopback = |addr: &str| {
        matches!(
            addr.strip_suffix(p.as_str()),
            Some("0100007F")
                | Some("00000000")
                | Some("00000000000000000000000000000000")
                | Some("0000000000000000FFFF00000100007F")
        )
    };
    let mut inodes = Vec::new();
    for table in ["/proc/net/tcp", "/proc/net/tcp6"] {
        let Ok(text) = std::fs::read_to_string(table) else { continue };
        for line in text.lines().skip(1) {
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() > 9 && f[3] == "0A" && serves_loopback(f[1]) {
                inodes.push(format!("socket:[{}]", f[9]));
            }
        }
    }
    if inodes.is_empty() {
        return false;
    }
    let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
        return false;
    };
    let owned: Vec<String> = fds
        .flatten()
        .filter_map(|e| std::fs::read_link(e.path()).ok())
        .map(|l| l.to_string_lossy().into_owned())
        .collect();
    inodes.iter().all(|i| owned.contains(i))
}

#[cfg(not(target_os = "linux"))]
fn listener_owned_by(_pid: u32, _port: u16) -> bool {
    true
}

fn random_token() -> Result<String, String> {
    use std::io::Read;
    let mut buf = [0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut buf))
        .map_err(|e| format!("could not read /dev/urandom: {e}"))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn navigation_allowed(url: &Url, app_origin: &str) -> bool {
    url.origin().ascii_serialization() == app_origin
}

fn external_link(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn open_external(url: &Url) {
    if !external_link(url) {
        eprintln!("[leoposta] blocked navigation to a {} URL", url.scheme());
        return;
    }
    match Command::new("xdg-open").arg(url.as_str()).spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(e) => eprintln!("[leoposta] could not open link: {e}"),
    }
}

fn build_main_window(
    app: &tauri::App,
    url: WebviewUrl,
    init_script: Option<String>,
    app_origin: Option<String>,
    own_chrome: bool,
) -> tauri::Result<WebviewWindow> {
    let mut b = WebviewWindowBuilder::new(app, "main", url)
        .title("Leoposta")
        .inner_size(1180.0, 780.0)
        .min_inner_size(760.0, 480.0)
        .center()
        .resizable(true);
    if own_chrome {
        b = b.visible(false).decorations(true);
    }
    if let Some(js) = init_script {
        b = b.initialization_script(&js);
    }
    if let Some(origin) = app_origin {
        b = b
            .on_navigation(move |url| {
                if navigation_allowed(url, &origin) {
                    return true;
                }
                open_external(url);
                false
            })
            .on_new_window(|url, _features| {
                open_external(&url);
                NewWindowResponse::Deny
            });
    }
    b.build()
}

fn crash_log_path(xdg_data_home: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    let base = match xdg_data_home.filter(|d| Path::new(d).is_absolute()) {
        Some(d) => PathBuf::from(d),
        None => PathBuf::from(home.filter(|h| !h.is_empty())?).join(".local/share"),
    };
    Some(base.join("org.schwier.leoposta").join("crash.log"))
}

fn install_panic_log(path: PathBuf) {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let thread = std::thread::current();
        let report = format!(
            "--- panic at unix time {secs} (leoposta {}), thread '{}'\n{info}\n{}\n",
            env!("CARGO_PKG_VERSION"),
            thread.name().unwrap_or("<unnamed>"),
            std::backtrace::Backtrace::force_capture()
        );
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::OpenOptions::new().create(true).append(true).open(&path))
            .and_then(|mut f| f.write_all(report.as_bytes()));
        match written {
            Ok(()) => eprintln!("[leoposta] panic report appended to {:?}", path),
            Err(e) => eprintln!("[leoposta] could not write panic report to {:?}: {e}", path),
        }
        default_hook(info);
    }));
}

fn window_capability(origin: &str) -> tauri::ipc::CapabilityBuilder {
    tauri::ipc::CapabilityBuilder::new("shell-window")
        .remote(format!("{origin}/*"))
        .local(false)
        .window("main")
        .permission("allow-window-action")
        .permission("allow-save-download")
        .permission("allow-open-download")
        .permission("allow-pick-folder")
        .permission("allow-relaunch")
        .permission("allow-set-spellcheck")
        .permission("allow-notify")
}

#[cfg(target_os = "linux")]
struct LinuxShell {
    appearance: appearance::Appearance,
    portal: Option<gtk::gio::DBusProxy>,
    composited: bool,
}

#[cfg(target_os = "linux")]
fn linux_shell(app: &tauri::App, origin: &str) -> LinuxShell {
    let desktop = appearance::desktop_from_env(std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref());
    let mut a = appearance::Appearance::gnome_defaults(desktop);
    let portal = appearance_linux::read_portal(&mut a);
    if portal.is_none() {
        appearance_linux::apply_gtk_settings(&mut a);
    }
    let composited = chrome_linux::composited();
    a.window_state = appearance::window_state(false, false, false, composited);
    a.window_controls = match app.add_capability(window_capability(origin)) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("[leoposta] window controls unavailable: {e}");
            false
        }
    };
    eprintln!(
        "[leoposta] appearance: portal={} scheme={} accent={} composited={composited}",
        portal.is_some(),
        a.color_scheme,
        a.accent_name
    );
    LinuxShell { appearance: a, portal, composited }
}

#[tauri::command]
async fn window_action(window: WebviewWindow, action: String) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    #[cfg(target_os = "linux")]
    {
        let action = chrome_linux::Action::parse(&action).ok_or("unknown action")?;
        let (tx, rx) = std::sync::mpsc::channel();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(chrome_linux::run(&w, action));
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = action;
        Ok(false)
    }
}

#[derive(serde::Serialize)]
struct SavedFile {
    id: usize,
    name: String,
    folder: String,
}

const MAX_DOWNLOAD_BASE64: usize = 64 * 1024 * 1024;

#[tauri::command]
fn save_download(
    window: WebviewWindow,
    saved: tauri::State<'_, downloads::Saved>,
    name: String,
    data: String,
    dir: Option<String>,
) -> Result<SavedFile, String> {
    use base64::Engine as _;
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    if data.len() > MAX_DOWNLOAD_BASE64 {
        return Err("the file is too large".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| "the file data is not valid base64")?;
    let chosen = dir.as_deref().filter(|d| !d.is_empty());
    let dir = match chosen {
        Some(d) => downloads::chosen_dir(d)?,
        None => downloads::downloads_dir(
            window.app_handle().path().download_dir().ok(),
            std::env::var("HOME").ok().as_deref(),
        )
        .ok_or("no Downloads folder")?,
    };
    let path = downloads::save_into(&dir, &name, &bytes).map_err(|e| e.to_string())?;
    let shown = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    eprintln!("[leoposta] saved a download to {}", if chosen.is_some() { "the chosen folder" } else { "the Downloads folder" });
    Ok(SavedFile { id: saved.remember(path), name: shown, folder: dir.to_string_lossy().into_owned() })
}

#[tauri::command]
async fn pick_folder(window: WebviewWindow, start: Option<String>) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                use gtk::prelude::*;
                let parent = w.gtk_window().ok();
                let dialog = gtk::FileChooserNative::new(
                    Some("Choose a Folder"),
                    parent.as_ref(),
                    gtk::FileChooserAction::SelectFolder,
                    Some("Select"),
                    Some("Cancel"),
                );
                dialog.set_modal(true);
                if let Some(s) = start.as_deref().filter(|s| Path::new(s).is_absolute()) {
                    let _ = dialog.set_current_folder(s);
                }
                let chosen = if dialog.run() == gtk::ResponseType::Accept {
                    dialog.filename().map(|p| p.to_string_lossy().into_owned())
                } else {
                    None
                };
                dialog.destroy();
                let _ = tx.send(chosen);
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = start;
        Err("choosing a folder is not available on this system yet".into())
    }
}

#[tauri::command]
fn relaunch(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let target = relaunch::installed_launcher(&exe)
        .ok_or("Leoposta is not installed in the usual place. Close it and start it again.")?;
    let mut cmd = Command::new(&target);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
    }
    cmd.spawn().map_err(|e| e.to_string())?;
    eprintln!("[leoposta] restarting into the installed update");
    window.app_handle().exit(0);
    Ok(())
}

#[tauri::command]
async fn notify(window: WebviewWindow, title: String, body: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    notify::send(&title, &body)
}

#[tauri::command]
fn set_spellcheck(window: WebviewWindow, enabled: bool, language: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let langs = spell::languages(&language).ok_or("unknown language")?;
    #[cfg(target_os = "linux")]
    {
        window
            .with_webview(move |pw| {
                use webkit2gtk::{WebContextExt, WebViewExt};
                if let Some(ctx) = pw.inner().context() {
                    ctx.set_spell_checking_enabled(enabled);
                    if enabled {
                        let refs: Vec<&str> = langs.iter().copied().collect();
                        ctx.set_spell_checking_languages(&refs);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (enabled, langs);
    }
    Ok(())
}

#[tauri::command]
fn open_download(window: WebviewWindow, saved: tauri::State<'_, downloads::Saved>, id: usize) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let path = saved.path(id).ok_or("unknown download")?;
    let shown = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if downloads::opens_a_program(&shown) || downloads::holds_a_program(&path).map_err(|e| e.to_string())? {
        return Err(format!("\"{shown}\" can start a program, so Leoposta does not open it. It is saved in your folder; open it from there only if you trust the sender."));
    }
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    let mut child = Command::new(opener).arg(&path).spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(path) = crash_log_path(
        std::env::var("XDG_DATA_HOME").ok().as_deref(),
        std::env::var("HOME").ok().as_deref(),
    ) {
        install_panic_log(path);
    }
    let app = tauri::Builder::default()
        .manage(Mutex::new(Option::<Backend>::None))
        .manage(downloads::Saved::default())
        .invoke_handler(tauri::generate_handler![window_action, save_download, open_download, pick_folder, relaunch, set_spellcheck, notify])
        .setup(move |app| {
            let handle = app.handle().clone();

            if cfg!(dev) {
                eprintln!("[leoposta] dev mode: using devUrl, not spawning bundled backend");
                build_main_window(app, WebviewUrl::default(), None, None, false)?;
                return Ok(());
            }

            let rd = resource_resource_dir(&handle)?;
            let base = rd.join("backend");
            eprintln!("[leoposta] resource dir = {:?}", rd);
            let data_dir = handle
                .path()
                .app_data_dir()
                .map_err(|e| format!("app_data_dir failed: {e}"))?;
            std::fs::create_dir_all(&data_dir)
                .map_err(|e| format!("could not create {:?}: {e}", data_dir))?;
            eprintln!("[leoposta] data dir = {:?}", data_dir);
            let port = find_free_port().ok_or("could not pick a free loopback port")?;
            let token = random_token()?;
            let mut backend = spawn_node(&base, &data_dir, port, &token)
                .map_err(|e| format!("backend spawn failed: {e}"))?;

            if !wait_for_port(port, Duration::from_secs(30)) {
                backend.kill();
                return Err("bundled backend on port did not come up within 30s".into());
            }
            if !backend.pid.is_some_and(|pid| listener_owned_by(pid, port)) {
                backend.kill();
                return Err(format!("127.0.0.1:{port} is not served by the bundled backend; not opening the window").into());
            }
            eprintln!("[leoposta] backend up on 127.0.0.1:{port}");

            {
                let slot = handle.state::<Mutex<Option<Backend>>>();
                let mut g = slot.lock().unwrap();
                *g = Some(backend);
            }

            let origin = format!("http://127.0.0.1:{port}");
            #[cfg(target_os = "linux")]
            let shell = linux_shell(app, &origin);
            #[cfg(target_os = "linux")]
            let shell_js = format!("window.__LEOPOSTA_SHELL__ = {};", shell.appearance.to_json());
            #[cfg(not(target_os = "linux"))]
            let shell_js = String::new();
            let init = format!(
                "if (location.origin === {origin:?}) {{ window.__LEOPOSTA_DESKTOP_TOKEN__ = {token:?}; {shell_js} }}"
            );
            let url = WebviewUrl::External(origin.parse().expect("loopback url"));
            #[cfg(target_os = "linux")]
            {
                let window = build_main_window(app, url, Some(init), Some(origin.clone()), true)?;
                chrome_linux::prepare(&window, shell.composited);
                chrome_linux::watch_window_state(&window);
                chrome_linux::remember(window.clone(), shell.appearance, origin.clone());
                if let Some(proxy) = shell.portal {
                    appearance_linux::watch_portal(&proxy, |ns, key, value| {
                        chrome_linux::update(|a| {
                            appearance_linux::apply_setting(a, ns, key, value);
                        });
                    });
                    std::mem::forget(proxy);
                }
                window.show()?;
                window.set_focus()?;
            }
            #[cfg(not(target_os = "linux"))]
            build_main_window(app, url, Some(init), Some(origin.clone()), false)?;
            eprintln!("[leoposta] window opened on {origin}");

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Leoposta");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(b) = handle.state::<Mutex<Option<Backend>>>().lock().unwrap().as_mut() {
                b.kill();
                eprintln!("[leoposta] backend stopped");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::RuntimeCapability;

    #[test]
    fn only_the_app_origin_may_be_shown_in_the_window() {
        let app = "http://127.0.0.1:43123";
        let ok = |u: &str| navigation_allowed(&Url::parse(u).unwrap(), app);
        assert!(ok("http://127.0.0.1:43123/"));
        assert!(ok("http://127.0.0.1:43123/inbox?x=1#y"));
        assert!(!ok("http://127.0.0.1:43124/"));
        assert!(!ok("http://localhost:43123/"));
        assert!(!ok("https://phish.example/"));
        assert!(!ok("file:///etc/passwd"));
    }

    #[test]
    fn the_window_capability_is_scoped_to_this_origin_and_window() {
        let tauri::utils::acl::capability::CapabilityFile::Capability(cap) =
            window_capability("http://127.0.0.1:43123").build()
        else {
            panic!("expected one capability")
        };
        let cap = serde_json::to_value(cap).unwrap();
        assert_eq!(cap["identifier"], "shell-window");
        assert_eq!(cap["local"], false);
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert_eq!(cap["remote"]["urls"], serde_json::json!(["http://127.0.0.1:43123/*"]));
        assert_eq!(cap["permissions"], serde_json::json!(["allow-window-action", "allow-save-download", "allow-open-download", "allow-pick-folder", "allow-relaunch", "allow-set-spellcheck", "allow-notify"]));
    }

    #[test]
    fn no_other_origin_matches_the_window_capability() {
        let tauri::utils::acl::capability::CapabilityFile::Capability(cap) =
            window_capability("http://127.0.0.1:43123").build()
        else {
            panic!("expected one capability")
        };
        let remote = cap.remote.expect("remote urls");
        let patterns: Vec<tauri::utils::acl::RemoteUrlPattern> =
            remote.urls.iter().map(|u| u.parse().expect("valid pattern")).collect();
        let allowed = |u: &str| patterns.iter().any(|p| p.test(&Url::parse(u).unwrap()));
        assert!(allowed("http://127.0.0.1:43123/"));
        assert!(allowed("http://127.0.0.1:43123/index.html?x=1#y"));
        for other in [
            "http://127.0.0.1:43124/",
            "http://localhost:43123/",
            "https://127.0.0.1:43123/",
            "http://127.0.0.2:43123/",
            "http://127.0.0.1.evil.example:43123/",
            "https://phish.example/",
            "file:///etc/passwd",
        ] {
            assert!(!allowed(other), "{other} must not get the window IPC");
        }
    }

    #[test]
    fn only_web_links_leave_the_app_and_mail_links_stay_in_it() {
        let ext = |u: &str| external_link(&Url::parse(u).unwrap());
        assert!(ext("https://example.test/a"));
        assert!(ext("http://example.test/a"));
        assert!(!ext("mailto:a@example.test?attach=/home/user/.ssh/id_rsa"));
        assert!(!ext("file:///home/user/.ssh/id_rsa"));
        assert!(!ext("javascript:alert(1)"));
        assert!(!ext("smb://host/share"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_window_opens_only_on_a_listener_owned_by_the_backend() {
        let l = std::net::TcpListener::bind((IpAddr::V4(Ipv4Addr::LOCALHOST), 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(listener_owned_by(std::process::id(), port));
        assert!(!listener_owned_by(1, port));
        drop(l);
        assert!(!listener_owned_by(std::process::id(), port));
    }

    #[test]
    fn the_crash_log_sits_in_the_app_data_dir() {
        assert_eq!(
            crash_log_path(Some("/x/data"), Some("/home/u")),
            Some(PathBuf::from("/x/data/org.schwier.leoposta/crash.log"))
        );
        for xdg in [None, Some(""), Some("rel/data")] {
            assert_eq!(
                crash_log_path(xdg, Some("/home/u")),
                Some(PathBuf::from("/home/u/.local/share/org.schwier.leoposta/crash.log"))
            );
        }
        assert_eq!(crash_log_path(None, None), None);
        assert_eq!(crash_log_path(None, Some("")), None);
    }

    #[test]
    fn a_panic_is_appended_to_the_crash_log() {
        let dir = std::env::temp_dir().join(format!("leoposta-panic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let log = dir.join("nested/crash.log");
        install_panic_log(log.clone());
        for n in 1..=2 {
            let r = std::thread::Builder::new()
                .name(format!("doomed-{n}"))
                .spawn(move || panic!("test panic number {n}"))
                .unwrap()
                .join();
            assert!(r.is_err());
        }
        let _ = std::panic::take_hook();
        let text = std::fs::read_to_string(&log).expect("crash.log written");
        let _ = std::fs::remove_dir_all(&dir);
        for n in 1..=2 {
            assert!(text.contains(&format!("thread 'doomed-{n}'")), "{text}");
            assert!(text.contains(&format!("test panic number {n}")), "{text}");
        }
        assert!(text.contains("src/lib.rs"), "location missing: {text}");
        assert_eq!(text.matches("--- panic at unix time").count(), 2, "{text}");
    }
}
