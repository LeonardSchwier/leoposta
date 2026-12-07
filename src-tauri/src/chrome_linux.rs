//! The GNOME window chrome of the desktop app (docs/design/native-ui.md §5).
//!
//! The page draws the header bar and the window controls. GTK keeps drawing
//! what only it can: the window shadow and the resize area in the shadow
//! margin. That needs client-side decorations with an *empty* title bar:
//! `decorated` stays true (an undecorated GTK3 window has no shadow at all,
//! see the spike in §14), and `set_titlebar` with a hidden EventBox stops GTK
//! from drawing its own title bar. Without a compositor the window cannot
//! have a transparent shadow margin: it is then undecorated and the page
//! draws a 1 px frame (`data-window-state="solid"`).
//!
//! Everything here runs on the GTK main thread.

use std::cell::RefCell;

use gtk::gdk;
use gtk::glib;
use gtk::prelude::*;
use tauri::{Theme, WebviewWindow};

use crate::appearance::{window_state, Appearance};

/// libadwaita 1.7+ window radius and shadows on the GTK3 decoration node
/// (values from libadwaita's `_window.scss`, re-implemented, not copied).
/// The window background is transparent so the page's rounded `.window`
/// shows through at the corners.
pub const DECORATION_CSS: &str = "\
decoration { border-radius: 15px; \
  box-shadow: 0 0 14px 5px rgba(0,0,0,.15), 0 0 5px 2px rgba(0,0,0,.1), 0 0 0 1px rgba(0,0,0,.05); }\n\
decoration:backdrop { box-shadow: 0 0 14px 5px transparent, 0 0 10px 5px rgba(0,0,0,.08), 0 0 0 1px rgba(0,0,0,.05); }\n\
.maximized decoration, .fullscreen decoration { border-radius: 0; box-shadow: none; }\n\
.tiled decoration, .tiled-top decoration, .tiled-left decoration, .tiled-right decoration, \
.tiled-bottom decoration { border-radius: 0; box-shadow: 0 0 0 1px rgba(0,0,0,.15); }\n\
window.background, window.background.csd { background: transparent; }\n\
.titlebar { min-height: 0; padding: 0; }\n";

thread_local! {
    /// The last mouse press in the webview: the window menu and the move
    /// drag need its exact serial, time and position (Wayland checks them).
    static LAST_PRESS: RefCell<Option<gdk::Event>> = const { RefCell::new(None) };
    /// What the page was last told, and the window it lives in.
    static SHELL: RefCell<Option<(WebviewWindow, Appearance, String)>> = const { RefCell::new(None) };
}

/// Whether the screen has a compositor (transparent shadow margin possible).
pub fn composited() -> bool {
    gdk::Screen::default().map(|s| s.is_composited()).unwrap_or(false)
}

/// Turns the hidden, freshly built window into a CSD window without a GTK
/// title bar. Must run before the window is shown.
pub fn prepare(window: &WebviewWindow, composited: bool) {
    let Ok(gw) = window.gtk_window() else { return };
    if let Some(screen) = gtk::prelude::GtkWindowExt::screen(&gw) {
        let provider = gtk::CssProvider::new();
        if provider.load_from_data(DECORATION_CSS.as_bytes()).is_ok() {
            gtk::StyleContext::add_provider_for_screen(
                &screen,
                &provider,
                gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
            );
        }
    }
    if composited {
        // An RGBA visual (before the window is realized) and a transparent
        // webview: the page's rounded window body shows the shadow margin
        // and the corners through.
        if let Some(visual) = gtk::prelude::GtkWindowExt::screen(&gw).and_then(|s| s.rgba_visual()) {
            gw.set_visual(Some(&visual));
        }
        let _ = window.with_webview(|pw| {
            use webkit2gtk::WebViewExt;
            pw.inner().set_background_color(&gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
        });
        let titlebar = gtk::EventBox::new();
        titlebar.set_no_show_all(true);
        gw.set_titlebar(Some(&titlebar));
        gw.set_decorated(true);
    } else {
        gw.set_decorated(false);
    }
    // Remember every press in the webview (before WebKit handles it).
    let _ = window.with_webview(|pw| {
        let wv = pw.inner();
        wv.connect_button_press_event(|_, ev| {
            let e: &gdk::Event = ev;
            LAST_PRESS.with(|l| *l.borrow_mut() = Some(e.clone()));
            glib::Propagation::Proceed
        });
    });
}

/// Keeps `data-window-state` and the backdrop state in sync with GTK.
/// (WebKitGTK's own window focus/blur events do not follow the window
/// being active on Wayland, so the page gets it from here.)
pub fn watch_window_state(window: &WebviewWindow) {
    let Ok(gw) = window.gtk_window() else { return };
    gw.connect_is_active_notify(|w| {
        let active = w.is_active();
        update(|a| a.focused = active);
    });
    gw.connect_window_state_event(|w, ev| {
        let s = ev.new_window_state();
        let tiled = s.intersects(
            gdk::WindowState::TILED
                | gdk::WindowState::TOP_TILED
                | gdk::WindowState::BOTTOM_TILED
                | gdk::WindowState::LEFT_TILED
                | gdk::WindowState::RIGHT_TILED,
        );
        let composited = gtk::prelude::GtkWindowExt::screen(w).map(|s| s.is_composited()).unwrap_or(false);
        let state = window_state(
            s.contains(gdk::WindowState::FULLSCREEN),
            s.contains(gdk::WindowState::MAXIMIZED),
            tiled,
            composited,
        );
        update(|a| {
            if a.window_state != state {
                eprintln!("[leoposta] window state: {state}");
            }
            a.window_state = state;
        });
        glib::Propagation::Proceed
    });
}

/// Starts tracking the payload the page got in its initialization script.
pub fn remember(window: WebviewWindow, appearance: Appearance, origin: String) {
    let _ = window.set_theme(Some(theme(&appearance)));
    SHELL.with(|s| *s.borrow_mut() = Some((window, appearance, origin)));
}

fn theme(a: &Appearance) -> Theme {
    if a.color_scheme == "dark" { Theme::Dark } else { Theme::Light }
}

/// Changes the payload and, when it really changed, tells the page
/// (`eval` needs no IPC permission) and GTK (prefers-color-scheme,
/// native form controls and scrollbars follow `gtk-application-prefer-dark-theme`).
pub fn update(change: impl FnOnce(&mut Appearance)) {
    SHELL.with(|s| {
        let mut guard = s.borrow_mut();
        let Some((window, a, origin)) = guard.as_mut() else { return };
        let before = a.clone();
        change(a);
        if *a == before {
            return;
        }
        if a.color_scheme != before.color_scheme {
            let _ = window.set_theme(Some(theme(a)));
        }
        let js = format!(
            "if (location.origin === {origin:?} && window.__leopostaShellUpdate) window.__leopostaShellUpdate({});",
            a.to_json()
        );
        let _ = window.eval(js);
    });
}

/// Window actions the page may ask for (the `window_action` command).
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Action {
    /// Does nothing: the page asks it once to learn that the IPC is granted.
    Probe,
    Drag,
    Minimize,
    ToggleMaximize,
    Close,
    Menu,
    Lower,
}

impl Action {
    pub fn parse(s: &str) -> Option<Action> {
        Some(match s {
            "probe" => Action::Probe,
            "drag" => Action::Drag,
            "minimize" => Action::Minimize,
            "toggle-maximize" => Action::ToggleMaximize,
            "close" => Action::Close,
            "menu" => Action::Menu,
            "lower" => Action::Lower,
            _ => return None,
        })
    }
}

/// Runs an action on the GTK main thread. `Ok(false)` = not possible here
/// (e.g. no window menu: the page then shows its own).
pub fn run(window: &WebviewWindow, action: Action) -> Result<bool, String> {
    let gw = window.gtk_window().map_err(|e| e.to_string())?;
    let press = LAST_PRESS.with(|l| l.borrow().clone());
    match action {
        Action::Probe => Ok(true),
        Action::Drag => {
            match press.as_ref().and_then(|e| Some((e.button()?, e.root_coords()?, e.time()))) {
                Some((1, (x, y), time)) => gw.begin_move_drag(1, x as i32, y as i32, time),
                _ => window.start_dragging().map_err(|e| e.to_string())?,
            }
            Ok(true)
        }
        Action::Minimize => window.minimize().map(|_| true).map_err(|e| e.to_string()),
        Action::ToggleMaximize => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize().map_err(|e| e.to_string())?;
            } else {
                window.maximize().map_err(|e| e.to_string())?;
            }
            Ok(true)
        }
        Action::Close => window.close().map(|_| true).map_err(|e| e.to_string()),
        Action::Menu => {
            let (Some(gdk_window), Some(mut ev)) = (gw.window(), press) else { return Ok(false) };
            Ok(gdk_window.show_window_menu(&mut ev))
        }
        Action::Lower => {
            if let Some(gdk_window) = gw.window() {
                gdk_window.lower();
            }
            Ok(true)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_actions_are_accepted() {
        assert_eq!(Action::parse("drag"), Some(Action::Drag));
        assert_eq!(Action::parse("probe"), Some(Action::Probe));
        assert_eq!(Action::parse("toggle-maximize"), Some(Action::ToggleMaximize));
        assert_eq!(Action::parse("menu"), Some(Action::Menu));
        assert_eq!(Action::parse("close"), Some(Action::Close));
        assert_eq!(Action::parse("minimize"), Some(Action::Minimize));
        assert_eq!(Action::parse("lower"), Some(Action::Lower));
        assert_eq!(Action::parse("fullscreen"), None);
        assert_eq!(Action::parse(""), None);
        assert_eq!(Action::parse("Close"), None);
    }

    #[test]
    fn decoration_css_has_the_libadwaita_radius_and_states() {
        for needle in [
            "border-radius: 15px",
            "decoration:backdrop",
            ".maximized decoration",
            ".tiled decoration",
            "background: transparent",
        ] {
            assert!(DECORATION_CSS.contains(needle), "{needle}");
        }
    }
}
