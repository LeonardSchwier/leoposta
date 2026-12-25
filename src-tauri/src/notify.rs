const MAX_TITLE: usize = 120;
const MAX_BODY: usize = 300;

fn clip(text: &str, max: usize) -> String {
    let flat: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if flat.chars().count() <= max {
        return flat;
    }
    let mut cut: String = flat.chars().take(max - 1).collect();
    cut.push('…');
    cut
}

fn escape_markup(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(target_os = "linux")]
pub fn send(title: &str, body: &str) -> Result<(), String> {
    use gtk::gio;
    use gtk::glib::{self, prelude::*};
    use std::collections::HashMap;

    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).map_err(|e| e.to_string())?;
    let arguments = (
        "Leoposta",
        0u32,
        "org.schwier.leoposta",
        clip(title, MAX_TITLE),
        escape_markup(&clip(body, MAX_BODY)),
        Vec::<String>::new(),
        HashMap::<String, glib::Variant>::new(),
        -1i32,
    )
        .to_variant();
    bus.call_sync(
        Some("org.freedesktop.Notifications"),
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "Notify",
        Some(&arguments),
        None,
        gio::DBusCallFlags::NONE,
        5000,
        gio::Cancellable::NONE,
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
pub fn send(title: &str, body: &str) -> Result<(), String> {
    let _ = (clip(title, MAX_TITLE), escape_markup(&clip(body, MAX_BODY)));
    Err("notifications are not available on this system".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_text_cannot_add_markup_or_lines() {
        assert_eq!(escape_markup(&clip("<a href=x>&\nnext", 100)), "&lt;a href=x&gt;&amp; next");
    }

    #[test]
    fn long_text_is_cut_at_a_character_boundary() {
        assert_eq!(clip("äöüäöü", 4), "äöü…");
        assert_eq!(clip("äöü", 4), "äöü");
    }
}
