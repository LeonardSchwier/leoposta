use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Font {
    pub family: String,
    pub size_pt: f64,
    pub text_scale: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct ButtonLayout {
    pub start: Vec<String>,
    pub end: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct TitlebarActions {
    pub double: String,
    pub middle: String,
    pub right: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    pub platform: &'static str,
    pub desktop: &'static str,
    pub color_scheme: &'static str,
    pub accent_rgb: Option<[f64; 3]>,
    pub accent_name: &'static str,
    pub contrast: &'static str,
    pub reduced_motion: bool,
    pub font: Font,
    pub monospace_font: Font,
    pub button_layout: ButtonLayout,
    pub titlebar_actions: TitlebarActions,
    pub overlay_scrolling: bool,
    pub window_state: &'static str,
    pub window_controls: bool,
    pub focused: bool,
    #[serde(skip)]
    pub button_placement_seen: bool,
    #[serde(skip)]
    pub animations_disabled: bool,
}

impl Appearance {
    pub fn gnome_defaults(desktop: &'static str) -> Self {
        Appearance {
            platform: "linux",
            desktop,
            color_scheme: "light",
            accent_rgb: None,
            accent_name: "blue",
            contrast: "normal",
            reduced_motion: false,
            font: Font { family: "Adwaita Sans".into(), size_pt: 11.0, text_scale: 1.0 },
            monospace_font: Font { family: "Adwaita Mono".into(), size_pt: 11.0, text_scale: 1.0 },
            button_layout: parse_button_layout("appmenu:close"),
            titlebar_actions: TitlebarActions {
                double: "toggle-maximize".into(),
                middle: "none".into(),
                right: "menu".into(),
            },
            overlay_scrolling: true,
            window_state: "normal",
            window_controls: false,
            focused: true,
            button_placement_seen: false,
            animations_disabled: false,
        }
    }

    pub fn to_json(&self) -> String {
        let mut out = self.clone();
        out.reduced_motion |= self.animations_disabled;
        serde_json::to_string(&out).unwrap_or_else(|_| "null".into())
    }
}

pub fn desktop_from_env(value: Option<&str>) -> &'static str {
    let v = value.unwrap_or("").to_ascii_lowercase();
    let parts: Vec<&str> = v.split(':').collect();
    if parts.iter().any(|p| *p == "gnome" || *p == "gnome-classic" || *p == "unity") {
        "gnome"
    } else if parts.iter().any(|p| *p == "kde") {
        "kde"
    } else {
        "other"
    }
}

const BUTTONS: [&str; 3] = ["close", "minimize", "maximize"];

fn keep_buttons<'a>(items: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let item = item.trim();
        if BUTTONS.contains(&item) && !out.iter().any(|b| b == item) {
            out.push(item.to_string());
        }
    }
    out
}

pub fn parse_button_layout(layout: &str) -> ButtonLayout {
    let (start, end) = match layout.split_once(':') {
        Some((s, e)) => (s, e),
        None => ("", layout),
    };
    let end = end.split(':').next().unwrap_or("");
    ButtonLayout { start: keep_buttons(start.split(',')), end: keep_buttons(end.split(',')) }
}

pub fn button_layout_from_placement(start: &[String], end: &[String]) -> ButtonLayout {
    ButtonLayout {
        start: keep_buttons(start.iter().map(|s| s.as_str())),
        end: keep_buttons(end.iter().map(|s| s.as_str())),
    }
}

pub fn color_scheme_from_portal(v: u32) -> &'static str {
    if v == 1 { "dark" } else { "light" }
}

pub fn titlebar_action(v: &str) -> String {
    match v {
        "toggle-maximize" | "toggle-maximize-horizontally" | "toggle-maximize-vertically" => {
            "toggle-maximize".into()
        }
        "minimize" | "lower" | "menu" | "none" => v.into(),
        "toggle-shade" => "none".into(),
        _ => "none".into(),
    }
}

pub fn accent_rgb(r: f64, g: f64, b: f64) -> Option<[f64; 3]> {
    let ok = |c: f64| c.is_finite() && (0.0..=1.0).contains(&c);
    if ok(r) && ok(g) && ok(b) { Some([r, g, b]) } else { None }
}

fn srgb_to_linear(c: f64) -> f64 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

pub fn oklch(rgb: [f64; 3]) -> (f64, f64, f64) {
    let [r, g, b] = rgb.map(srgb_to_linear);
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    let ok_l = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    let ok_a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    let ok_b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    let c = (ok_a * ok_a + ok_b * ok_b).sqrt();
    let mut h = ok_b.atan2(ok_a).to_degrees();
    if h < 0.0 {
        h += 360.0;
    }
    (ok_l, c, h)
}

pub fn nearest_accent(rgb: [f64; 3]) -> &'static str {
    let (_, c, h) = oklch(rgb);
    if c < 0.04 {
        return "slate";
    }
    match h {
        h if h > 345.0 => "pink",
        h if h > 280.0 => "purple",
        h if h > 230.0 => "blue",
        h if h > 175.0 => "teal",
        h if h > 115.0 => "green",
        h if h > 75.5 => "yellow",
        h if h > 35.0 => "orange",
        h if h > 10.0 => "red",
        _ => "pink",
    }
}

pub fn window_state(fullscreen: bool, maximized: bool, tiled: bool, composited: bool) -> &'static str {
    if !composited {
        "solid"
    } else if fullscreen {
        "fullscreen"
    } else if maximized {
        "maximized"
    } else if tiled {
        "tiled"
    } else {
        "normal"
    }
}

pub fn text_scale(v: f64) -> f64 {
    if v.is_finite() { v.clamp(0.5, 3.0) } else { 1.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(s: &[&str], e: &[&str]) -> ButtonLayout {
        ButtonLayout {
            start: s.iter().map(|x| x.to_string()).collect(),
            end: e.iter().map(|x| x.to_string()).collect(),
        }
    }

    #[test]
    fn button_layout_keeps_only_window_buttons_in_order() {
        assert_eq!(parse_button_layout("appmenu:close"), layout(&[], &["close"]));
        assert_eq!(
            parse_button_layout("close,minimize,maximize:"),
            layout(&["close", "minimize", "maximize"], &[])
        );
        assert_eq!(
            parse_button_layout(":minimize,maximize,close"),
            layout(&[], &["minimize", "maximize", "close"])
        );
        assert_eq!(
            parse_button_layout("icon,menu:spacer,minimize,bogus,close"),
            layout(&[], &["minimize", "close"])
        );
        assert_eq!(parse_button_layout("close"), layout(&[], &["close"]));
        assert_eq!(parse_button_layout(""), layout(&[], &[]));
        assert_eq!(parse_button_layout(":"), layout(&[], &[]));
        assert_eq!(
            parse_button_layout(" close , close:maximize:minimize"),
            layout(&["close"], &["maximize"])
        );
    }

    #[test]
    fn button_placement_from_the_portal_is_filtered_the_same_way() {
        let s = vec!["close".to_string(), "icon".to_string()];
        let e = vec!["minimize".to_string(), "maximize".to_string(), "appmenu".to_string()];
        assert_eq!(button_layout_from_placement(&s, &e), layout(&["close"], &["minimize", "maximize"]));
    }

    #[test]
    fn color_scheme_no_preference_is_light() {
        assert_eq!(color_scheme_from_portal(0), "light");
        assert_eq!(color_scheme_from_portal(1), "dark");
        assert_eq!(color_scheme_from_portal(2), "light");
        assert_eq!(color_scheme_from_portal(77), "light");
    }

    #[test]
    fn accent_out_of_range_is_unset() {
        assert_eq!(accent_rgb(0.2, 0.5, 0.9), Some([0.2, 0.5, 0.9]));
        assert_eq!(accent_rgb(-1.0, -1.0, -1.0), None);
        assert_eq!(accent_rgb(0.2, 1.5, 0.9), None);
        assert_eq!(accent_rgb(f64::NAN, 0.0, 0.0), None);
    }

    fn hex(h: &str) -> [f64; 3] {
        let v = u32::from_str_radix(h.trim_start_matches('#'), 16).unwrap();
        [((v >> 16) & 255) as f64 / 255.0, ((v >> 8) & 255) as f64 / 255.0, (v & 255) as f64 / 255.0]
    }

    #[test]
    fn every_libadwaita_swatch_maps_to_its_own_name() {
        for (name, swatch) in [
            ("blue", "#3584e4"),
            ("teal", "#2190a4"),
            ("green", "#3a944a"),
            ("yellow", "#c88800"),
            ("orange", "#ed5b00"),
            ("red", "#e62d42"),
            ("pink", "#d56199"),
            ("purple", "#9141ac"),
            ("slate", "#6f8396"),
        ] {
            assert_eq!(nearest_accent(hex(swatch)), name, "{swatch}");
        }
        assert_eq!(nearest_accent([0.5, 0.5, 0.5]), "slate");
        assert_eq!(nearest_accent([1.0, 0.0, 0.0]), "red");
        assert_eq!(nearest_accent(hex("#ff00a0")), "pink");
    }

    #[test]
    fn oklch_of_white_is_achromatic() {
        let (l, c, _) = oklch([1.0, 1.0, 1.0]);
        assert!((l - 1.0).abs() < 1e-3, "{l}");
        assert!(c < 1e-3, "{c}");
    }

    #[test]
    fn titlebar_actions_are_normalised() {
        assert_eq!(titlebar_action("toggle-maximize"), "toggle-maximize");
        assert_eq!(titlebar_action("toggle-maximize-vertically"), "toggle-maximize");
        assert_eq!(titlebar_action("minimize"), "minimize");
        assert_eq!(titlebar_action("lower"), "lower");
        assert_eq!(titlebar_action("menu"), "menu");
        assert_eq!(titlebar_action("toggle-shade"), "none");
        assert_eq!(titlebar_action("<script>"), "none");
    }

    #[test]
    fn window_state_priority() {
        assert_eq!(window_state(false, false, false, true), "normal");
        assert_eq!(window_state(false, false, true, true), "tiled");
        assert_eq!(window_state(false, true, true, true), "maximized");
        assert_eq!(window_state(true, true, false, true), "fullscreen");
        assert_eq!(window_state(false, false, false, false), "solid");
    }

    #[test]
    fn desktop_from_xdg_current_desktop() {
        assert_eq!(desktop_from_env(Some("GNOME")), "gnome");
        assert_eq!(desktop_from_env(Some("ubuntu:GNOME")), "gnome");
        assert_eq!(desktop_from_env(Some("KDE")), "kde");
        assert_eq!(desktop_from_env(Some("sway")), "other");
        assert_eq!(desktop_from_env(None), "other");
    }

    #[test]
    fn text_scale_is_clamped() {
        assert_eq!(text_scale(1.25), 1.25);
        assert_eq!(text_scale(9.0), 3.0);
        assert_eq!(text_scale(0.1), 0.5);
        assert_eq!(text_scale(f64::NAN), 1.0);
    }

    #[test]
    fn payload_json_uses_the_documented_names_and_escapes_strings() {
        let mut a = Appearance::gnome_defaults("gnome");
        a.font.family = "Evil\"</script><b>".into();
        let json = a.to_json();
        for key in [
            "\"platform\":\"linux\"",
            "\"colorScheme\":\"light\"",
            "\"accentName\":\"blue\"",
            "\"buttonLayout\":{\"start\":[],\"end\":[\"close\"]}",
            "\"titlebarActions\":{\"double\":\"toggle-maximize\",\"middle\":\"none\",\"right\":\"menu\"}",
            "\"sizePt\":11.0",
            "\"windowState\":\"normal\"",
            "\"windowControls\":false",
            "\"focused\":true",
            "\"reducedMotion\":false",
            "\"overlayScrolling\":true",
        ] {
            assert!(json.contains(key), "{key} missing in {json}");
        }
        assert!(json.contains("Evil\\\"</script><b>"), "{json}");
        a.animations_disabled = true;
        assert!(a.to_json().contains("\"reducedMotion\":true"));
        let back: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(back["font"]["family"], "Evil\"</script><b>");
    }
}
