//! Linux sources of the appearance payload (docs/design/native-ui.md §1.4):
//! the XDG Settings portal first, GtkSettings when there is no portal.
//! All of it runs on the GTK main thread.

use gtk::gio;
use gtk::glib::{Variant, VariantTy};
use gtk::prelude::*;

use crate::appearance::{
    accent_rgb, button_layout_from_placement, color_scheme_from_portal, nearest_accent,
    parse_button_layout, text_scale, titlebar_action, Appearance, Font,
};

pub const NAMESPACES: [&str; 3] =
    ["org.freedesktop.appearance", "org.gnome.desktop.interface", "org.gnome.desktop.wm.preferences"];

/// `"Adwaita Sans 11"` → family and size in points, with Pango like GTK
/// does (handles style words and `"Family, 10"`). A missing size keeps the
/// default.
pub fn parse_font(desc: &str, fallback: &Font) -> Font {
    let fd = gtk::pango::FontDescription::from_string(desc);
    let family = fd.family().map(|f| f.to_string()).filter(|f| !f.trim().is_empty());
    let size = fd.size();
    let size_pt = if size > 0 && !fd.is_size_absolute() {
        size as f64 / gtk::pango::SCALE as f64
    } else {
        fallback.size_pt
    };
    Font {
        family: family.unwrap_or_else(|| fallback.family.clone()),
        size_pt,
        text_scale: fallback.text_scale,
    }
}

/// Applies one portal setting. Returns true when it changed the payload.
/// Values arrive unboxed (`ReadAll` entries and `SettingChanged` both carry a
/// `v`; callers pass its content). Wrong types are ignored.
pub fn apply_setting(a: &mut Appearance, namespace: &str, key: &str, value: &Variant) -> bool {
    let before = a.clone();
    let v = unbox(value);
    match (namespace, key) {
        ("org.freedesktop.appearance", "color-scheme") => {
            if let Some(n) = v.get::<u32>() {
                a.color_scheme = color_scheme_from_portal(n);
            }
        }
        ("org.freedesktop.appearance", "accent-color") => {
            if let Some((r, g, b)) = v.get::<(f64, f64, f64)>() {
                a.accent_rgb = accent_rgb(r, g, b);
                a.accent_name = a.accent_rgb.map(nearest_accent).unwrap_or("blue");
            }
        }
        ("org.freedesktop.appearance", "contrast") => {
            if let Some(n) = v.get::<u32>() {
                a.contrast = if n == 1 { "high" } else { "normal" };
            }
        }
        ("org.freedesktop.appearance", "reduced-motion") => {
            if let Some(n) = v.get::<u32>() {
                a.reduced_motion = n == 1;
            }
        }
        ("org.freedesktop.appearance", "button-placement") => {
            if let Some((s, e)) = v.get::<(Vec<String>, Vec<String>)>() {
                a.button_layout = button_layout_from_placement(&s, &e);
                a.button_placement_seen = true;
            }
        }
        ("org.gnome.desktop.wm.preferences", "button-layout") => {
            // The newer portal key wins when the portal has it.
            if let Some(s) = v.get::<String>() {
                if !a.button_placement_seen {
                    a.button_layout = parse_button_layout(&s);
                }
            }
        }
        ("org.gnome.desktop.interface", "font-name") => {
            if let Some(s) = v.get::<String>() {
                a.font = parse_font(&s, &a.font);
            }
        }
        ("org.gnome.desktop.interface", "monospace-font-name") => {
            if let Some(s) = v.get::<String>() {
                a.monospace_font = parse_font(&s, &a.monospace_font);
            }
        }
        ("org.gnome.desktop.interface", "text-scaling-factor") => {
            if let Some(f) = v.get::<f64>() {
                a.font.text_scale = text_scale(f);
                a.monospace_font.text_scale = a.font.text_scale;
            }
        }
        ("org.gnome.desktop.interface", "overlay-scrolling") => {
            if let Some(b) = v.get::<bool>() {
                a.overlay_scrolling = b;
            }
        }
        ("org.gnome.desktop.interface", "enable-animations") => {
            // Animations off in GNOME Settings is reduced motion for us.
            if let Some(b) = v.get::<bool>() {
                a.animations_disabled = !b;
            }
        }
        ("org.gnome.desktop.wm.preferences", "action-double-click-titlebar") => {
            if let Some(s) = v.get::<String>() {
                a.titlebar_actions.double = titlebar_action(&s);
            }
        }
        ("org.gnome.desktop.wm.preferences", "action-middle-click-titlebar") => {
            if let Some(s) = v.get::<String>() {
                a.titlebar_actions.middle = titlebar_action(&s);
            }
        }
        ("org.gnome.desktop.wm.preferences", "action-right-click-titlebar") => {
            if let Some(s) = v.get::<String>() {
                a.titlebar_actions.right = titlebar_action(&s);
            }
        }
        _ => {}
    }
    *a != before
}

/// The content of a `v`, or the value itself.
fn unbox(value: &Variant) -> Variant {
    if value.is_type(VariantTy::VARIANT) {
        value.as_variant().unwrap_or_else(|| value.clone())
    } else {
        value.clone()
    }
}

/// Applies a `ReadAll` answer: `(a{sa{sv}})`.
pub fn apply_read_all(a: &mut Appearance, reply: &Variant) {
    if !reply.is_container() || reply.n_children() == 0 {
        return;
    }
    let dict = reply.child_value(0);
    if !dict.is_container() {
        return;
    }
    // button-placement must be seen before button-layout, whatever the order.
    let mut entries: Vec<(String, String, Variant)> = Vec::new();
    for ns_entry in dict.iter() {
        let ns: String = ns_entry.child_value(0).get().unwrap_or_default();
        let inner = unbox(&ns_entry.child_value(1));
        if !inner.is_container() {
            continue;
        }
        for kv in inner.iter() {
            let key: String = kv.child_value(0).get().unwrap_or_default();
            entries.push((ns.clone(), key, kv.child_value(1)));
        }
    }
    entries.sort_by_key(|(_, k, _)| if k == "button-placement" { 0 } else { 1 });
    for (ns, key, value) in entries {
        apply_setting(a, &ns, &key, &value);
    }
}

/// Connects to the portal and reads everything once. `None` when there is no
/// portal (or it does not answer within a second): use [`apply_gtk_settings`].
pub fn read_portal(a: &mut Appearance) -> Option<gio::DBusProxy> {
    let proxy = gio::DBusProxy::for_bus_sync(
        gio::BusType::Session,
        gio::DBusProxyFlags::DO_NOT_LOAD_PROPERTIES,
        None,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.Settings",
        gio::Cancellable::NONE,
    )
    .ok()?;
    let args = (NAMESPACES.to_vec(),).to_variant();
    let reply = proxy
        .call_sync("ReadAll", Some(&args), gio::DBusCallFlags::NONE, 1000, gio::Cancellable::NONE)
        .map_err(|e| eprintln!("[leoposta] settings portal not available: {e}"))
        .ok()?;
    apply_read_all(a, &reply);
    Some(proxy)
}

/// Fallback without a portal: what GTK itself knows.
pub fn apply_gtk_settings(a: &mut Appearance) {
    let Some(s) = gtk::Settings::default() else { return };
    if let Some(f) = s.gtk_font_name() {
        a.font = parse_font(&f, &a.font);
    }
    if let Some(l) = s.gtk_decoration_layout() {
        a.button_layout = parse_button_layout(&l);
    }
    a.animations_disabled = !s.is_gtk_enable_animations();
    if s.is_gtk_application_prefer_dark_theme() {
        a.color_scheme = "dark";
    }
}

/// Subscribes to `SettingChanged`; `on_change` gets the namespace, key and value.
pub fn watch_portal(proxy: &gio::DBusProxy, on_change: impl Fn(&str, &str, &Variant) + 'static) {
    proxy.connect_local("g-signal", false, move |args| {
        let signal: String = args.get(2).and_then(|v| v.get().ok()).unwrap_or_default();
        if signal != "SettingChanged" {
            return None;
        }
        let params: Option<Variant> = args.get(3).and_then(|v| v.get().ok());
        if let Some(p) = params {
            if p.n_children() == 3 {
                let ns: String = p.child_value(0).get().unwrap_or_default();
                let key: String = p.child_value(1).get().unwrap_or_default();
                on_change(&ns, &key, &p.child_value(2));
            }
        }
        None
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(v: Variant) -> Variant {
        Variant::from_variant(&v)
    }

    #[test]
    fn fonts_are_parsed_with_pango() {
        let def = Font { family: "Adwaita Sans".into(), size_pt: 11.0, text_scale: 1.25 };
        assert_eq!(parse_font("Cantarell 11", &def), Font { family: "Cantarell".into(), size_pt: 11.0, text_scale: 1.25 });
        assert_eq!(parse_font("Noto Sans Bold 10.5", &def).family, "Noto Sans");
        assert_eq!(parse_font("Noto Sans Bold 10.5", &def).size_pt, 10.5);
        assert_eq!(parse_font("Inter, 12", &def).family, "Inter");
        // No size: keep the default size.
        assert_eq!(parse_font("Inter", &def).size_pt, 11.0);
        // Nothing usable: keep everything.
        assert_eq!(parse_font("", &def).family, "Adwaita Sans");
    }

    #[test]
    fn portal_settings_change_the_payload() {
        let mut a = Appearance::gnome_defaults("gnome");
        assert!(apply_setting(&mut a, "org.freedesktop.appearance", "color-scheme", &boxed(1u32.to_variant())));
        assert_eq!(a.color_scheme, "dark");
        // Same value again: no change reported (no needless eval).
        assert!(!apply_setting(&mut a, "org.freedesktop.appearance", "color-scheme", &boxed(1u32.to_variant())));
        apply_setting(&mut a, "org.freedesktop.appearance", "accent-color", &(0.835, 0.38, 0.6).to_variant());
        assert_eq!(a.accent_name, "pink");
        apply_setting(&mut a, "org.freedesktop.appearance", "accent-color", &(-1.0, -1.0, -1.0).to_variant());
        assert_eq!((a.accent_rgb, a.accent_name), (None, "blue"));
        apply_setting(&mut a, "org.freedesktop.appearance", "contrast", &1u32.to_variant());
        assert_eq!(a.contrast, "high");
        apply_setting(&mut a, "org.freedesktop.appearance", "reduced-motion", &1u32.to_variant());
        assert!(a.reduced_motion);
        apply_setting(&mut a, "org.gnome.desktop.interface", "text-scaling-factor", &1.25f64.to_variant());
        assert_eq!(a.font.text_scale, 1.25);
        apply_setting(&mut a, "org.gnome.desktop.wm.preferences", "button-layout", &"close,minimize:".to_variant());
        assert_eq!(a.button_layout.start, vec!["close", "minimize"]);
        apply_setting(&mut a, "org.gnome.desktop.wm.preferences", "action-double-click-titlebar", &"minimize".to_variant());
        assert_eq!(a.titlebar_actions.double, "minimize");
        // A wrong type is ignored, not a panic.
        assert!(!apply_setting(&mut a, "org.freedesktop.appearance", "color-scheme", &"dark".to_variant()));
    }

    #[test]
    fn button_placement_wins_over_button_layout_in_read_all() {
        let mut a = Appearance::gnome_defaults("gnome");
        use std::collections::HashMap;
        let mut wm: HashMap<String, Variant> = HashMap::new();
        wm.insert("button-layout".into(), "close:".to_variant());
        let mut ap: HashMap<String, Variant> = HashMap::new();
        ap.insert(
            "button-placement".into(),
            (vec!["minimize".to_string()], vec!["close".to_string()]).to_variant(),
        );
        ap.insert("color-scheme".into(), 1u32.to_variant());
        let mut map: HashMap<String, HashMap<String, Variant>> = HashMap::new();
        map.insert("org.gnome.desktop.wm.preferences".to_string(), wm);
        map.insert("org.freedesktop.appearance".to_string(), ap);
        // a{sa{sv}} wrapped in a tuple, like the D-Bus reply.
        let reply = (map,).to_variant();
        assert_eq!(reply.type_().as_str(), "(a{sa{sv}})");
        apply_read_all(&mut a, &reply);
        // Garbage replies are ignored.
        apply_read_all(&mut a, &"x".to_variant());
        apply_read_all(&mut a, &(7u32,).to_variant());
        assert_eq!(a.button_layout.start, vec!["minimize"]);
        assert_eq!(a.button_layout.end, vec!["close"]);
        assert_eq!(a.color_scheme, "dark");
    }
}
