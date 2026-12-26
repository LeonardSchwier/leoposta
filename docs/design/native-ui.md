# Native UI: GNOME (libadwaita) and macOS look for Leoposta

Status: design spec. Phase 1 (GNOME) is partly built on `feat/native-ui`:
platform plumbing, tokens, icons, header bars, window controls and the Linux
window chrome. The spike results in §14.1 change D4, §1.6 and §5.4; where
this text and §14.1 disagree, §14.1 is what was built.
Scope: the chrome and controls of the app shell. Mail HTML rendering, data flow
and features stay as they are.

## 0. Decisions (summary)

| # | Decision |
|---|----------|
| D1 | One code base, two skins: `data-platform="gnome"` and `data-platform="macos"` on `<html>`. Every other platform (Windows, ChromeOS, Android, unknown) gets `gnome`. |
| D2 | GNOME target is **libadwaita 1.7–1.10 (GNOME 48–51)**: the values below are identical in these releases. GNOME 47 (libadwaita 1.6) differs only in radii and greys (§2.9); we do not ship a separate 47 skin. |
| D3 | macOS target is **Sonoma/Sequoia** (owner decision), not the macOS 26 "Liquid Glass" look. WKWebView cannot reproduce Liquid Glass anyway. |
| D4 | Desktop (Tauri) on Linux: GTK client-side decorations with an **empty, hidden GTK title bar** (`decorations: true` + `set_titlebar(EventBox)`, not `decorations: false`, see §14.1), RGBA visual and a transparent webview; the app draws a GNOME header bar with window controls. GTK3 draws only the shadow and the resize margin, restyled to libadwaita values with a `GtkCssProvider`. |
| D5 | Desktop on macOS: keep native decorations, `titleBarStyle: Overlay`, `hiddenTitle: true`, traffic lights moved into a 52 pt unified toolbar, sidebar vibrancy through Tauri `windowEffects`. The system draws corners, shadow and traffic lights. |
| D6 | Browser/PWA keeps the browser window. Same skins, no window controls, no drag regions. |
| D7 | System settings (accent, color scheme, contrast, reduced motion, fonts, button layout, title-bar click actions) come from the **Rust shell**, read from the XDG Settings portal (Linux) or NSColor/NSUserDefaults (macOS). Delivered once with the existing `initialization_script` (no flash) and live with `WebviewWindow::eval()` (no IPC permission needed). |
| D8 | Window actions (drag, minimize, maximize, close, window menu) need Tauri IPC. The page is served from `http://127.0.0.1:<random port>`, so we add a **runtime capability** for exactly that origin and window `main`. Built as **one app command** `window_action(action)` with a fixed action set and the single permission `allow-window-action` (no `core:window:*` permission at all, §14.1). |
| D9 | Icons: Linux uses Adwaita symbolic SVGs (LGPL-3.0 / CC-BY-SA-3.0-US) plus GNOME Icon Development Kit SVGs (CC0-1.0). macOS uses our own SF-style SVGs. No SF Symbols, no SF Pro files in the repo. |
| D10 | Linux context menus are HTML popovers in libadwaita style. macOS context menus are native `NSMenu`s through the Tauri menu API (desktop) and HTML menus in Safari/PWA. |

---

## 1. Platform detection and system-settings plumbing

### 1.1 Matrix

| Runtime | `data-platform` | `data-shell` | Source of settings |
|---|---|---|---|
| Tauri, Linux | `gnome` | `desktop` | Rust: portal + GtkSettings |
| Tauri, macOS (future target, today only `appimage`/`rpm` are built) | `macos` | `desktop` | Rust: NSColor, NSUserDefaults |
| Browser/PWA on macOS or iPadOS | `macos` | `browser` | CSS media queries only |
| Browser/PWA anywhere else | `gnome` | `browser` | CSS media queries only |

Browser detection (`src/lib/platform.ts`): `navigator.userAgentData?.platform`
(`"macOS"`), else `/Macintosh|Mac OS X/.test(navigator.userAgent)`. A test-only
override (`?platform=macos|gnome` honored only when `import.meta.env.DEV` or the
e2e flag is set) lets Playwright render both skins.

### 1.2 Attributes on `<html>`

| Attribute | Values | Set by |
|---|---|---|
| `data-platform` | `gnome` \| `macos` | `platform.ts` before mount |
| `data-shell` | `desktop` \| `browser` | presence of `window.__LEOPOSTA_SHELL__` |
| `data-theme` | `light` \| `dark` | shell payload, else `prefers-color-scheme` |
| `data-accent` | `blue` … `slate` (GNOME), `multicolor` … `graphite` (macOS) | shell payload, else `blue` |
| `data-contrast` | `normal` \| `high` | shell payload, else `prefers-contrast` |
| `data-backdrop` | present when the window is not focused | `window` `blur`/`focus` events (no IPC) |
| `data-window-state` | `normal` \| `maximized` \| `tiled` \| `fullscreen` \| `solid` | shell payload (`solid` = no compositor, §5.5) |
| `data-layout` | `wide` \| `medium` \| `narrow` | `ResizeObserver` on the window, §4.6 |

All tokens are CSS custom properties scoped by these attributes
(`:root[data-platform="gnome"][data-theme="dark"] { … }`). Do not use
`@media (prefers-color-scheme)` for the token switch itself in the desktop
shell: the shell payload is the truth, the media query is only the browser
fallback.

### 1.3 Payload from the shell

```ts
// src/lib/shell.ts — the only place that reads it
interface ShellAppearance {
  platform: 'linux' | 'macos'
  desktop: 'gnome' | 'kde' | 'other'          // from $XDG_CURRENT_DESKTOP
  colorScheme: 'light' | 'dark'               // resolved (portal 0 = light)
  accentRgb: [number, number, number] | null  // sRGB 0..1, null = unset
  accentName: string                          // nearest named accent, §2.2
  contrast: 'normal' | 'high'
  reducedMotion: boolean
  font: { family: string; sizePt: number; textScale: number }
  monospaceFont: { family: string; sizePt: number }
  buttonLayout: { start: string[]; end: string[] } // 'close'|'minimize'|'maximize'|'icon'
  titlebarActions: { double: string; middle: string; right: string } // GNOME enum strings
  overlayScrolling: boolean
  windowState: 'normal' | 'maximized' | 'tiled' | 'fullscreen' | 'solid'
  focused: boolean
  macColors?: Record<string, string>          // macOS: resolved NSColors, §6.1
}
```

Delivery:

1. **Initial**: `src-tauri/src/lib.rs` already builds an `initialization_script`
   for the token. Extend it with
   `window.__LEOPOSTA_SHELL__ = {...}` (same origin guard). It runs before any
   page script, so `main.ts` can set the attributes before the first paint.
2. **Live**: on a settings change, Rust calls
   `window.eval("window.__leopostaShellUpdate?.(<json>)")`. `eval` needs no ACL
   permission. `shell.ts` registers `__leopostaShellUpdate` and re-applies the
   attributes. Do not use Tauri events for this: listening needs
   `core:event:allow-listen` for the remote origin.

### 1.4 Linux sources (Rust, `src-tauri/src/appearance_linux.rs`)

Use `gtk::gio::DBusProxy` (the `gtk` 0.18 crate that Tauri already links,
`Cargo.lock` has `gtk 0.18.2`; add `gtk = "0.18"` under
`[target.'cfg(target_os = "linux")'.dependencies]`, no new D-Bus crate).

- Portal: bus name `org.freedesktop.portal.Desktop`, path
  `/org/freedesktop/portal/desktop`, interface `org.freedesktop.portal.Settings`.
  Call `ReadAll(["org.freedesktop.appearance", "org.gnome.desktop.interface",
  "org.gnome.desktop.wm.preferences"])` once, then subscribe to
  `SettingChanged(s namespace, s key, v value)` (connect to the proxy's
  `g-signal`). Source:
  https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Settings.html
- Keys:

| Namespace / key | Type | Meaning |
|---|---|---|
| `org.freedesktop.appearance` `color-scheme` | `u` | 0 no preference (= light), 1 dark, 2 light |
| `org.freedesktop.appearance` `accent-color` | `(ddd)` | sRGB 0..1; out of range = unset |
| `org.freedesktop.appearance` `contrast` | `u` | 0 normal, 1 high |
| `org.freedesktop.appearance` `reduced-motion` | `u` | 0 / 1 |
| `org.freedesktop.appearance` `button-placement` | `(asas)` | new key; use it when present, else `button-layout` |
| `org.gnome.desktop.interface` `font-name` | `s` | default `'Adwaita Sans 11'` |
| `org.gnome.desktop.interface` `monospace-font-name` | `s` | default `'Adwaita Mono 11'` |
| `org.gnome.desktop.interface` `text-scaling-factor` | `d` | 0.5–3.0, default 1.0 |
| `org.gnome.desktop.interface` `overlay-scrolling`, `enable-animations` | `b` | |
| `org.gnome.desktop.wm.preferences` `button-layout` | `s` | schema default `'appmenu:close'` |
| `org.gnome.desktop.wm.preferences` `action-double-click-titlebar` / `-middle-click-` / `-right-click-` | enum | defaults `toggle-maximize` / `none` / `menu` |

  Defaults: https://github.com/GNOME/gsettings-desktop-schemas/blob/master/schemas/org.gnome.desktop.interface.gschema.xml.in
  and `…/org.gnome.desktop.wm.preferences.gschema.xml.in`.
- Fallback when the portal is missing: `gtk::Settings::default()` properties
  `gtk-font-name`, `gtk-decoration-layout`, `gtk-enable-animations`,
  `gtk-application-prefer-dark-theme`, with `connect_notify_local`.
- Parse `font-name` with Pango (`pango::FontDescription::from_string`) to get
  family and size; never hard-code "Cantarell".
- Color scheme to the webview: also call `window.set_theme(Some(Dark|Light))`
  so tao sets `gtk-application-prefer-dark-theme`; WebKitGTK uses it for
  `prefers-color-scheme`, native form controls and scrollbars. The locked tao
  0.37.2 only sets this on request; it does not follow the portal itself
  (https://github.com/tauri-apps/tao/blob/tao-v0.37.2/src/platform_impl/linux/event_loop.rs).
- Window state: connect `window-state-event` on `window.gtk_window()`, map
  `GDK_WINDOW_STATE_MAXIMIZED`, `FULLSCREEN`, `TILED` / `TOP_TILED` …, `FOCUSED`.
  `screen.is_composited() == false` gives `solid`.
- The bundled Node backend could read the same keys with `gdbus call`, but the
  backend may run in a container without a session bus (Docker image). Keep it in
  Rust.

### 1.5 macOS sources (Rust, `src-tauri/src/appearance_macos.rs`, phase 2)

Resolve these `NSColor`s in the window's effective appearance and send them as
hex/rgba in `macColors`: `controlAccentColor`, `selectedContentBackgroundColor`,
`unemphasizedSelectedContentBackgroundColor`, `selectedTextBackgroundColor`,
`keyboardFocusIndicatorColor`, `linkColor`, `labelColor`,
`secondaryLabelColor`, `tertiaryLabelColor`, `quaternaryLabelColor`,
`separatorColor`, `windowBackgroundColor`, `controlBackgroundColor`,
`textBackgroundColor`, `controlColor`, `placeholderTextColor`.
Re-send on `NSSystemColorsDidChangeNotification` and on
`effectiveAppearance` changes. This gives exact values for every accent and
highlight color, so the tables in §6 are only the browser fallback.
Accent setting codes (`AppleAccentColor` in NSGlobalDomain): absent =
multicolor, -1 graphite, 0 red, 1 orange, 2 yellow, 3 green, 4 blue, 5 purple,
6 pink (https://github.com/lucasaym/macos-accent-colors).

### 1.6 IPC for window actions (desktop only)

The window loads `WebviewUrl::External("http://127.0.0.1:<port>")`. Tauri
blocks IPC for remote origins unless a capability has a matching `remote` URL
(https://v2.tauri.app/security/capabilities/). The port is random, so add the
capability at runtime in `setup`:

```rust
use tauri::ipc::CapabilityBuilder;
app.add_capability(
    CapabilityBuilder::new("shell-window")
        .remote(format!("{origin}/*"))       // exact port of this launch
        .window("main")
        .permission("core:window:allow-start-dragging")
        .permission("core:window:allow-internal-toggle-maximize")
        .permission("core:window:allow-toggle-maximize")
        .permission("core:window:allow-minimize")
        .permission("core:window:allow-close")
        .permission("core:window:allow-is-maximized")
        .permission("allow-show-window-menu"),  // own command, §5.7
)?;
```

Own commands need an app manifest entry in `build.rs`
(`tauri_build::Attributes::new().app_manifest(AppManifest::new().commands(&["show_window_menu"]))`).
Security: no fs/shell/http permissions for this origin; the existing
`on_navigation` guard keeps the webview on the origin; the CSP keeps
`frame-src 'none'` (Tauri cannot tell an iframe from the window on Linux).
This is a token/header-adjacent change: run `tests/desktop/run-desktop-smoke.sh`
and the security review from `skills/security-review.md`.

### 1.7 WebKitGTK facts that drive the design

| Topic | Fact | Consequence |
|---|---|---|
| `system-ui` | WebKitGTK maps `system-ui` / `-webkit-system-font` to the GTK font (`gtk-font-name`) (https://bugs.webkit.org/show_bug.cgi?id=177755, https://trac.webkit.org/changeset/222800/webkit). Reports exist where it fell back to fontconfig. | Put the injected family first: `"<family>", system-ui, sans-serif`. |
| `AccentColor` | WebKit's Adwaita theme does not map the CSS `AccentColor` keyword; `Highlight` is hard-coded `rgb(52,132,228)` (https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/adwaita/RenderThemeAdwaita.cpp). Chrome has it behind a flag (https://caniuse.com/mdn-css_types_color_system-color_accentcolor_accentcolortext). | Never rely on `AccentColor`; use the injected accent, else blue. |
| Overlay scrollbars | WebKitGTK draws Adwaita scrollbars and makes them overlay when `overlay-scrolling` is on (`ScrollbarThemeAdwaita::usesOverlayScrollbars`, https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/adwaita/ScrollbarThemeAdwaita.cpp). Any `::-webkit-scrollbar` or `scrollbar-color` rule replaces them. | Delete the custom scrollbar CSS in `src/app.css` for `data-shell="desktop"`. Keep a libadwaita-like custom bar only for the browser skin (§2.8). |
| Reduced motion / contrast | `ThemeAdwaita::refreshSettings` reads reduced motion and contrast from system settings. | `prefers-reduced-motion` and `prefers-contrast` work; still mirror them in attributes. |
| `backdrop-filter` | Not needed on GNOME (no translucency in Adwaita). | Do not use blur on Linux. |
| `linear()` easing | Needed for spring curves (§2.10). | Feature-test with `CSS.supports('transition-timing-function','linear(0,1)')`, fall back to `cubic-bezier`. |

---

## 2. GNOME tokens (libadwaita 1.7–1.10)

Sources: `src/stylesheet/_colors.scss`, `_common.scss`, `_palette.scss`,
`widgets/*.scss` in https://gitlab.gnome.org/GNOME/libadwaita (mirror:
https://github.com/GNOME/libadwaita/tree/main/src/stylesheet). Values checked
against tags 1.7.0, 1.8.0 and main.

### 2.1 Colors

`RGB(0 0 6 / 80%)` = `rgb(0 0 6 / 0.8)`.

| Token (CSS var, same names as libadwaita) | Light | Dark |
|---|---|---|
| `--window-bg-color` | `#fafafb` | `#222226` |
| `--window-fg-color` | `rgb(0 0 6 / .8)` | `#ffffff` |
| `--view-bg-color` / `--view-fg-color` | `#ffffff` / `rgb(0 0 6 / .8)` | `#1d1d20` / `#ffffff` |
| `--headerbar-bg-color` | `#ffffff` | `#2e2e32` |
| `--headerbar-fg-color` | `rgb(0 0 6 / .8)` | `#ffffff` |
| `--headerbar-border-color` | `rgb(0 0 6 / .8)` | `#ffffff` |
| `--headerbar-backdrop-color` | `= window-bg` (`#fafafb`) | `= window-bg` (`#222226`) |
| `--headerbar-shade-color` | `rgb(0 0 6 / .12)` | `rgb(0 0 6 / .36)` |
| `--headerbar-darker-shade-color` | `rgb(0 0 6 / .12)` | `rgb(0 0 12 / .9)` |
| `--sidebar-bg-color` | `#ebebed` | `#2e2e32` |
| `--sidebar-backdrop-color` | `#f2f2f4` | `#28282c` |
| `--sidebar-shade-color` / `--sidebar-border-color` | `rgb(0 0 6 / .07)` / `.07` | `rgb(0 0 6 / .25)` / `.36` |
| `--secondary-sidebar-bg-color` (middle pane) | `#f3f3f5` | `#28282c` |
| `--secondary-sidebar-backdrop-color` | `#f6f6fa` | `#252529` |
| `--card-bg-color` | `#ffffff` | `rgb(255 255 255 / .08)` |
| `--card-shade-color` | `rgb(0 0 6 / .07)` | `rgb(0 0 6 / .36)` |
| `--dialog-bg-color` | `#fafafb` | `#36363a` |
| `--popover-bg-color` | `#ffffff` | `#36363a` |
| `--popover-shade-color` | `rgb(0 0 6 / .07)` | `rgb(0 0 6 / .25)` |
| `--thumbnail-bg-color` | `#ffffff` | `#39393d` |
| `--shade-color` | `rgb(0 0 6 / .07)` | `rgb(0 0 6 / .25)` |
| `--scrollbar-outline-color` | `#ffffff` | `rgb(0 0 12 / .95)` |
| `--destructive-bg-color` / `--error-bg-color` | `#e01b24` (red 3) | `#c01c28` (red 4) |
| `--success-bg-color` | `#2ec27e` (green 4) | `#26a269` (green 5) |
| `--warning-bg-color` | `#e5a50a` (yellow 5) | `#cd9309` |
| `--warning-fg-color` | `rgb(0 0 0 / .8)` | same |
| `--accent-fg-color`, `--destructive-fg-color`, `--success-fg-color`, `--error-fg-color` | `#ffffff` | `#ffffff` |
| `--active-toggle-bg-color` | `#ffffff` | `rgb(255 255 255 / .2)` |
| Toast bg / fg | `#505053` / `#ffffff` | same |
| Tooltip bg | `rgb(0 0 6 / .8)` + 1px `rgb(255 255 255 / .1)` border | same |
| OSD bg / fg | `rgb(0 0 0 / .7)` / `rgb(255 255 255 / .9)` | same |
| Banner tint | `color-mix(#7d7d83 30%, <pane bg>)`; backdrop 15% | same |
| Window outline (inner highlight) | `rgb(255 255 255 / .07)` | same |

Derived (all `color-mix(in srgb, …)`):

| Name | Formula |
|---|---|
| `--border-color` | `currentColor` 15% (high contrast 50%) |
| headerbar border | `--headerbar-border-color` 15% |
| hover / active (flat, sidebar) | `currentColor` 7% / 16% |
| selected / selected-hover / selected-active (sidebar, menus) | `currentColor` 10% / 13% / 19% |
| view hover / active | `currentColor` 4% / 8% |
| view selected / hover / active | `--accent-bg-color` 25% / 32% / 39% |
| trough (switch off, check border) | `currentColor` 15% / hover 20% / active 25% |
| link / visited | `--accent-color` / `accent-color 80% + view-fg` |
| `--dim-opacity` | 55% (high contrast 90%) |
| `--disabled-opacity` | 50% (high contrast 40%); flat buttons disabled 30% |
| dimmer (menu arrows, entry indicators) | 30% |

### 2.2 Accent colors

`accent-bg` = the swatch; `accent-fg` = white; `accent-color` (text, icons,
focus ring on light/dark backgrounds) = OKLab with L clamped to ≤ 0.5 (light) or
≥ 0.85 (dark), then RGB clamped (`adw_rgba_to_standalone`,
https://github.com/GNOME/libadwaita/blob/main/src/adw-accent-color.c).
Standalone values below were computed with that algorithm (verify ±1 per
channel against a GTK Inspector reading).

| Name | `accent-bg` | standalone light | standalone dark |
|---|---|---|---|
| blue (default) | `#3584e4` | `#0461be` | `#81d0ff` |
| teal | `#2190a4` | `#007184` | `#7bdff4` |
| green | `#3a944a` | `#15772e` | `#8de698` |
| yellow | `#c88800` | `#905300` | `#ffc057` |
| orange | `#ed5b00` | `#b62200` | `#ff9c5b` |
| red | `#e62d42` | `#c00023` | `#ff888c` |
| pink | `#d56199` | `#a2326c` | `#ffa0d8` |
| purple | `#9141ac` | `#8939a4` | `#fba7ff` |
| slate | `#6f8396` | `#526678` | `#bbd1e5` |
| destructive (red 3 / red 4) | `#e01b24` / `#c01c28` | `#c30000` | `#ff938c` |
| success | `#2ec27e` / `#26a269` | `#007c3d` | `#78e9ab` |
| warning | `#e5a50a` / `#cd9309` | `#905400` | `#ffc252` |

Mapping an arbitrary portal RGB to a name (same as libadwaita's
`adw_accent_color_nearest_from_rgba`): convert to OKLCh; chroma < 0.04 → slate;
hue > 345 pink, > 280 purple, > 230 blue, > 175 teal, > 115 green, > 75.5
yellow, > 35 orange, > 10 red, else pink. libadwaita apps then use the named
swatch, not the raw RGB; do the same so we match them exactly.

Palette (for avatars, star, charts): blue 1–5 `#99c1f1 #62a0ea #3584e4 #1c71d8 #1a5fb4`,
green `#8ff0a4 #57e389 #33d17a #2ec27e #26a269`, yellow `#f9f06b #f8e45c #f6d32d #f5c211 #e5a50a`,
orange `#ffbe6f #ffa348 #ff7800 #e66100 #c64600`, red `#f66151 #ed333b #e01b24 #c01c28 #a51d2d`,
purple `#dc8add #c061cb #9141ac #813d9c #613583`, brown `#cdab8f #b5835a #986a44 #865e3c #63452c`,
light `#ffffff #f6f5f4 #deddda #c0bfbc #9a9996`, dark `#77767b #5e5c64 #3d3846 #241f31 #000000`
(`_palette.scss`).

### 2.3 Typography

- Family: injected `font.family` (GNOME 48+ default **Adwaita Sans**; GNOME ≤ 47
  default Cantarell), then `system-ui, sans-serif`. Monospace: injected, default
  **Adwaita Mono**, then `monospace`. Browser fallback stack:
  `"Adwaita Sans", Cantarell, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`.
- Base size: `font.sizePt × textScale` pt (default 11 pt = 14.667 px). Set it on
  `:root` and size everything else in `em`/`%` like libadwaita does.
- UI labels use `line-height: normal`; running text uses 140%.

| libadwaita class | Size | Weight | Line height | Leoposta use |
|---|---|---|---|---|
| `.title-1` | 181% (≈26.6 px) | 800 | normal | status page title |
| `.title-2` | 136% (≈20 px) | 800 | normal | alert dialog heading, compact status page |
| `.title-3` | 136% | 700 | normal | message subject in reading pane |
| `.title-4` | 118% (≈17.3 px) | 700 | normal | section titles in large views |
| `.heading` | 100% | 700 | normal | header bar title, unread sender, group titles |
| `.body` | 100% | 400 | 140% | message preview text, descriptions |
| `.caption-heading` | 82% (≈12 px) | 700 | normal | list sub-headers |
| `.caption` | 82% | 400 | 140% | dates, addresses, row subtitles |
| `.numeric` | — | — | — | `font-variant-numeric: tabular-nums` for dates, counts |
| buttons | 100% | 700 | — | all buttons are bold |
| row subtitle | smaller (≈83%) | 400, dimmed | — | |

### 2.4 Spacing, radii, sizes

- Spacing scale used by libadwaita: **3, 6, 9, 12, 18, 24, 36** px (header bar
  padding 6/7, menu margin 6, menu padding 12, page margins 24×12, status page 36).
- Radii (1.7+): buttons, entries, menu items, sidebar rows, tooltips **9 px**;
  cards, boxed lists **12 px**; popovers **15 px**; dialogs/sheets **15 px**;
  window **15 px** (`--window-radius`); alert dialog **18 px**; switch 14 px;
  check 6 px; pill/circular/avatars/toasts fully round.
- Sizes: controls 34 px tall (24 + 2×5); circular button 34×34; header bar 47 px
  (46 + 1 px shade); sidebar row min 36 px; boxed-list row min 50 px; menu item
  min 32 px; switch 46×26 (slider 20 + 3 padding); check/radio 14 px + 3 px
  padding = 20 px; icons 16 px (`.normal-icons`), 32 px (`.large-icons`).

### 2.5 Shadows

| Element | `box-shadow` |
|---|---|
| Card / boxed list | `0 0 0 1px rgb(0 0 6/.03), 0 1px 3px 1px rgb(0 0 6/.07), 0 2px 6px 2px rgb(0 0 6/.03)` |
| Popover | `0 0 0 1px rgb(0 0 0/.05), 0 1px 5px 1px rgb(0 0 0/.09), 0 2px 14px 3px rgb(0 0 0/.05)` |
| Dialog sheet | `0 0 14px 2px rgb(0 0 6/.03), 0 0 5px 2px rgb(0 0 6/.1), 0 0 0 1px rgb(0 0 0/.05)` + `outline: 1px solid rgb(255 255 255/.07); outline-offset: -1px` |
| Toast | `0 1px 3px 1px rgb(0 0 6/.07), 0 2px 6px 2px rgb(0 0 6/.03)` |
| Window (focused) | `0 0 14px 5px rgb(0 0 0/.15), 0 0 5px 2px rgb(0 0 0/.1), 0 0 0 1px rgb(0 0 0/.05)` |
| Window (backdrop) | `0 0 14px 5px transparent, 0 0 10px 5px rgb(0 0 0/.08), 0 0 0 1px rgb(0 0 0/.05)` |
| Window tiled | `0 0 0 1px var(--border-color)`; maximized/fullscreen: none, radius 0 |
| Raised top bar | `0 1px color-mix(headerbar-shade 50%), 0 2px 4px color-mix(headerbar-shade 50%)` |
| Scroll undershoot (flat bar over scrolled content) | `inset 0 1px color-mix(shade 75%)` + `linear-gradient(to bottom, color-mix(shade 75%), transparent 4px)` |
| Switch slider | `0 2px 4px rgb(0 0 6/.2)` |
| Dialog dimming layer | `--shade-color` with alpha × 2 (light 14 %, dark 50 %) |

### 2.6 Focus ring

`outline: 2px solid color-mix(in srgb, var(--accent-color) 50%, transparent)`
(high contrast 80%). Offset **−2 px** (inside) for buttons, entries, rows,
checks; **+1 px** (outside) for suggested/opaque buttons, OSD buttons and
switches; −1 px for boxed-list rows and cards. Only on `:focus-visible`.
Animation: unfocused state is `outline: 0 solid transparent;
outline-offset: <offset + 6px>` (inner) or `<offset + 4px>` (outer); transition
`outline-color, outline-width, outline-offset 200ms cubic-bezier(.25,.46,.45,.94)`,
so the ring contracts into place (`_drawing.scss` `focus-ring` mixin).

### 2.7 Selection and caret

- Text selection: `::selection { background: color-mix(in srgb, var(--accent-bg-color) 30%, transparent); }`
  text color unchanged. In backdrop: `color-mix(var(--view-fg-color) 10%)`
  (`widgets/_text-selection.scss`).
- `caret-color: currentColor` (not accent).
- List selection: sidebar rows and menu items neutral (`currentColor` 10%);
  content views (grids, `.view` lists) accent 25%. The mail list follows the
  sidebar rule (§4.3).
- Rubberband: 1px `--accent-color` border, fill accent 20%.

### 2.8 Scrollbars

Desktop: native WebKitGTK overlay scrollbars (§1.7). Browser skin imitation of
`widgets/_scrolling.scss`: slider `currentColor` 20% (hover 40%, active 60%),
fully round, 8 px wide when hovered, 3 px indicator when idle, 4 px from the
edge idle, 1 px outline `--scrollbar-outline-color` 35% (60% hovered), min
length 40 px, trough on hover `currentColor` 10%, `all 200ms linear`.

### 2.9 GNOME 47 (libadwaita 1.6) deltas

Buttons/entries/menu items radius 6 px; window, popover, dialog radius 12 px;
neutral greys: window `#fafafa`/`#242424`, view `#ffffff`/`#1e1e1e`, header bar
`#ffffff`/`#303030`, sidebar `#ebebeb`/`#303030`, secondary sidebar
`#f3f3f3`/`#2a2a2a`, dialog/popover dark `#383838`; shades use `rgb(0 0 0 / …)`.
Sources: tags 1.6.0 vs 1.7.0 of `_common.scss`/`_defaults.scss`. Optional later:
read `org.gnome.Shell` `ShellVersion` over D-Bus and set `data-adw="1.6"`.

### 2.10 Motion

| Use | libadwaita | CSS |
|---|---|---|
| Hover/press, focus ring, rows | 200 ms ease-out-quad | `cubic-bezier(.25,.46,.45,.94)` |
| Backdrop (focus loss) | 200 ms ease-out | `ease-out` |
| Scrollbar | 200 ms linear | `linear` |
| Navigation push/pop, split-view sidebar | spring ζ = 1, stiffness 1000 (≈ 290 ms) | `linear(0, .058, .18, .321, .455, .573, .671, .75, .812, .86, .897, .924, .944, .96, .971, .979, .985, .989, .992, .994, .996, .997, .998, .999, 1)` over 290 ms; fallback `cubic-bezier(.2,.8,.2,1)` 250 ms |
| Dialog open | scale 0.8→1 + fade, spring ζ = 0.62, stiffness 500 (≈ 460 ms, small overshoot) | `linear(0, .076, .25, .457, .655, .82, .942, 1.022, 1.066, 1.082, 1.081, 1.068, 1.052, 1.035, 1.02, 1.008, 1, .996, .993, .993, .994, .995, .997, .998, 1)` 460 ms |
| Bottom sheet | spring ζ = 0.8, stiffness 400 (≈ 420 ms) | similar `linear()` |
| Toast show / hide / replace | 300 / 300 / 500 ms, show ease-out-cubic | `cubic-bezier(.33,1,.68,1)` |
| `ADW_EASE` | `cubic-bezier(.25,.1,.25,1)` | CSS `ease` |

Springs: `adw-navigation-view.c`, `adw-floating-sheet.c`, `adw-bottom-sheet.c`,
`adw-toast-overlay.c`; curves sampled with the closed-form spring solution.
All motion off when `reducedMotion` or `prefers-reduced-motion`.

---

## 3. GNOME components

### 3.1 Buttons (`widgets/_buttons.scss`)

| Kind | Geometry | Colors |
|---|---|---|
| Default (raised) | min 24 px + padding 5×10 → 34 px; radius 9; bold | bg `currentColor` 10%, hover 15%, active 30%; checked 30/35/40% |
| Text button | padding 0 17 px | |
| Icon button | 34×34 (min-width 24 + 5+5) | |
| Icon + text | padding 0 9 px, gap 4 px, label padding 0 2 px | |
| Flat (all icon buttons in header bars, toolbars) | same size | transparent; hover 7%, active 16%; checked 10/13/19%; disabled 30% |
| Suggested action | | bg `--accent-bg-color`, fg white; hover adds `currentColor` 10% overlay, active `rgb(0 0 6/.2)` overlay; focus ring outside (+1) |
| Destructive action | | **tinted, not filled**: text `--destructive-color`, bg `currentColor` 15%, hover 20%, active 35% |
| Opaque | | bg `color-mix(window-bg 85%, window-fg)` |
| Pill | padding 10×32, radius 9999 | used for the single main action on status pages |
| Circular | 34×34, radius 9999 | |
| Disabled | `filter: opacity(.5)` | |

Header bars: never text-only buttons, avoid suggested/destructive in the main
window header bar; group with spacing, not linked buttons
(https://developer.gnome.org/hig/patterns/containers/header-bars.html).

### 3.2 Inputs

- Entry (`_entries.scss`): min-height 34, padding 0 9, radius 9, bg
  `currentColor` 10%, no border; icons inside at 70% opacity (hover 100%),
  6 px from text; placeholder dimmed 55%; focus ring inside (−2 px) on
  `:focus-within`. Search entry: `system-search-symbolic` at start, clear icon
  at end.
- Switch: 46×26, radius 14, trough 15%/20%/25%, checked `--accent-bg-color`;
  slider 20 px round, `color-mix(white 80%, view-bg)`, white on hover/checked,
  shadow `0 2px 4px rgb(0 0 6/.2)`.
- Check: 14 px + 3 px padding, radius 6, `inset 0 0 0 2px` trough color;
  checked: accent bg, white check glyph. Radio: round, bullet glyph. Hover
  border 20%, active fill 25%. Selection-mode check (list multi-select): fully
  round, padding 7 px.
- Dropdown (`GtkDropDown`): raised button with label + `pan-down-symbolic`, gap
  6 px; opens a popover list with a check mark on the current item.
- Spin button: one entry-like box (bg 10%, radius 9) containing the value and
  two flat buttons `list-remove-symbolic`/`list-add-symbolic`, 28 px min width
  each.
- Preference rows: `AdwSwitchRow`, `AdwComboRow`, `AdwEntryRow`
  (min-height 50, title as floating label), `AdwSpinRow` (circular 30 px
  ±buttons) inside boxed lists.

### 3.3 Lists and cards

- Boxed list: card bg, radius 12, card shadow (§2.5), rows separated by
  `1px solid --card-shade-color`, row hover `currentColor` 3%, active 8%.
- Action row: content margin 0 12 px, header min-height 50, gap 6; title/subtitle
  gap 3 px, subtitle `smaller` dimmed; prefix/suffix gap 6, icon 6 px from title.
- Preferences page: clamp max 600 px (tightening 400), margins 24×12, group
  spacing 24; group header: `.heading` title + dimmed description, 6 px gap.

### 3.4 Popovers and menus

- Popover: radius 15, padding 8 (menus: 0, inner box 6), bg `--popover-bg-color`,
  popover shadow, arrow present for menu buttons; context menus without arrow,
  anchored at the pointer.
- Menu item: min-height 32, padding 0 12, radius 9, hover/selected
  `currentColor` 10%, active 19%; separators 1 px border color with 6 px
  vertical margin; accelerators dimmed, 12 px left margin; submenu arrow
  `go-next-symbolic` at 30%; checks/radios 14 px without background
  (radio has a 1 px 30% border); min width 120 px.
- Primary menu: `open-menu-symbolic` at the end of the sidebar header bar:
  Preferences, Keyboard Shortcuts, About Leoposta.

### 3.5 Feedback

- Toast (`widgets/_misc.scss`, `adw-toast.c`): bottom centre of the window,
  12 px side margin, 24 px from the bottom; pill radius; bg `#505053`, white
  text; padding 6 px (12 px at the start); gap 6 px; optional one flat button
  (e.g. "Undo") and a circular flat close button (`window-close-symbolic`).
  Default timeout 5 s, one toast at a time (queue), show/hide 300 ms.
  Use for events (sent, moved, deleted + Undo). Replace the current
  `.toast` in `App.svelte`.
- Banner (`AdwBanner`, `widgets/_toolbars.scss`): full width under the header
  bar of the pane it belongs to, bg `color-mix(#7d7d83 30%, pane bg)`, padding
  6 px, centred title, optional button at the end. Use for ongoing states:
  "Offline — showing saved mail", "Account needs a password", damaged-files
  notice (`DamagedFilesNotice.svelte`).
- Errors from background work: toast; errors that block a task: inline in the
  dialog (entry `.error` style, `--error-color`) or an alert dialog.

### 3.6 Dialogs

- `AdwDialog` floating sheet: radius 15, dialog shadow + inner 1 px white 7%
  outline, dimming layer behind (§2.5), opens with scale 0.8 → 1 spring.
  Becomes a **bottom sheet** when the window is `max-width: 450px` or
  `max-height: 360px` (`adw-dialog.c`): full width, top corners 15 px, drag
  handle 54×6 px pill, 15 px margin.
- Alert dialog (`widgets/_message-dialog.scss`, `adw-alert-dialog.c`): width
  300–372 sp (wide 600), radius 18, bg `--dialog-bg-color`; message area top
  padding 32, sides 24; heading `.title-2`; body below with 10 px gap;
  responses: 24 px padding (12 top), 12 px gap, buttons padding 10×20,
  radius 12, min width 60, side by side, stacked when they do not fit.
  Destructive response uses the destructive style; default response suggested.
- Preferences dialog (Settings): `AdwPreferencesDialog`, content width 640,
  pages as a view switcher in the header bar when > 1 page, search button at
  the start, rows in boxed lists. Replaces the current `Settings.svelte` modal.
- Compose: floating dialog ~720 px wide (bottom sheet when narrow), header bar
  with "Cancel" (start, text button allowed in dialogs) and "Send"
  (end, suggested-action, `mail-send-symbolic` + label), "Save Draft" in a
  menu. Behaviour unchanged.

### 3.7 Status page (empty states)

`AdwStatusPage` (`widgets/_misc.scss`): icon 128 px at 55% opacity, title
`.title-1`, description `.body`, gaps 36 px, margins 36×12; **compact**
variant (in sidebars and narrow panes): icon 96 px, title `.title-2`, gaps
24 px. Uses: "No Messages" (`mail-unread-symbolic` … or folder icon), "No
Message Selected" (compact, in the reading pane), "No Results", first-run
"Welcome" with a pill "Add Account" suggested button.

### 3.8 Misc

- Avatar: circle, initials bold, 14 gradient colors (`widgets/_avatar.scss`),
  e.g. blue `#cfe1f5` on `linear-gradient(#83b6ec, #337fdc)`; color index =
  stable hash of the address mod 14. Sizes 32 (list, optional), 40 (reading
  pane).
- Badge/count: in the sidebar, unread count as dimmed `.numeric` suffix label.
  Attention badge (pill, min 1.6em, bold smaller, bg `currentColor` 40% or
  accent, white label, padding 0 6) only for "needs attention" (e.g. outbox
  error).
- Tooltip: radius 9, padding 6×10, bg `rgb(0 0 6/.8)`, white text, 1 px
  `rgb(255 255 255/.1)` border. Every icon-only button has one.
- Separator: 1 px `--border-color`.

---

## 4. GNOME mail layout

Model: libadwaita "triple pane" example: outer `AdwOverlaySplitView`
(folders) + inner `AdwNavigationSplitView` (list | message)
(https://gnome.pages.gitlab.gnome.org/libadwaita/doc/main/adaptive-layouts.html).
Each pane is an `AdwToolbarView` with its own flat header bar. Reference apps
for screenshots: Newsflash (three panes, article list), Fractal (sidebar list),
Files and Settings (sidebar rows, header bars), Text Editor (dialogs).

### 4.1 Panes

| Pane | Background | Width |
|---|---|---|
| Folder sidebar (`.sidebar-pane`) | `--sidebar-bg-color`, backdrop `--sidebar-backdrop-color`, right edge `inset -1px 0 --sidebar-border-color` | fraction 0.179 of window, max 260 sp, min 180 sp |
| Message list (middle, secondary sidebar) | `--secondary-sidebar-bg-color` / backdrop color, right edge 1 px secondary border | fraction 0.355, min 290 sp, max 520 sp |
| Reading pane (content) | `--view-bg-color` (white / `#1d1d20`) | rest |

Header bars are flat and take the pane color; the 1 px separation appears only
when content scrolls under the bar (undershoot, §2.5). The existing drag
handles (`split-handle`) go away: libadwaita split views are not
user-resizable. (If the owner wants to keep resizing, keep the handle
invisible and 5 px wide with `col-resize` cursor.)

### 4.2 Header bars per pane (wide layout)

Header bar: 46 px + flat; padding 6 px 7 px; start/end boxes gap 6 px; 6 px
between boxes and title; title `.heading`, subtitle `smaller` dimmed, both
centred in the pane; all buttons flat icon buttons with tooltips.

| Pane | Start | Title | End |
|---|---|---|---|
| Folders | window controls if layout puts them at the start; **New Message** (`mail-message-new-symbolic`) | account switcher (flat menu button: account name + `pan-down-symbolic`; hidden when one account) | **primary menu** (`open-menu-symbolic`) |
| List | **Show sidebar** toggle (`sidebar-show-symbolic`, only when the folder pane is collapsed) | folder name + subtitle ("12 unread" or account) | **Search** toggle (`system-search-symbolic`, Ctrl+F) reveals a search bar under the header; **Select** (`selection-mode-symbolic` or `object-select-symbolic`) |
| Message | **Reply** (`mail-reply-sender-symbolic`), **Reply All** (`mail-reply-all-symbolic`), **Forward** (`mail-forward-symbolic`) | empty | **Archive**, **Junk** (`mail-mark-junk-symbolic`), **Delete** (`user-trash-symbolic`), **Star** toggle (`starred-symbolic`/`non-starred-symbolic`), **More** (`view-more-symbolic`: Mark Unread, Move to…, Print, View Source, Open in New Window); window controls if layout puts them at the end |

Window controls appear only at the outer edges of the window (start side in the
first visible pane, end side in the last), like `AdwHeaderBar` inside split
views. Keep blank space in every header bar so it can be dragged.

### 4.3 Message list row

Rows use `.navigation-sidebar` geometry (neutral selection), no separators.

```
┌ 6px ─────────────────────────────────────────────────────────── 6px ┐
│ ● Erika Muster                          📎 ★   14:32               │  line 1
│   Quarterly figures for the review                                 │  line 2
│   Hi all, the numbers for the last quarter are in the attached…    │  line 3-4
└────────────────────────────────────────────────────────────────────┘
```

- Row: margin 0 6 px 2 px, radius 9, padding 9 px 12 px 9 px 6 px, hover 7%,
  active 16%, selected 10% (13% hover). Focus ring inside.
- Unread dot column 14 px: 8 px circle `--accent-bg-color`, centred on line 1.
- Line 1: sender (`.heading` 700 when unread, 400 when read), ellipsis; then
  attachment icon (`mail-attachment-symbolic`, 16 px, dimmed), star (16 px,
  `starred-symbolic` in yellow 4 `#f5c211` when starred, `non-starred-symbolic`
  dimmed on row hover only, click target 24×24), date (`.caption`,
  `.numeric`, dimmed, right aligned, baseline aligned with the sender), gap 6.
- Line 2: subject, regular, ellipsis.
- Lines 3–4: preview, `.caption`, dimmed, line-height 140%, clamp 2 lines
  (setting: 0/1/2 lines).
- Line gap 3 px. Heights at 11 pt: ≈ 64 px (no preview), ≈ 80 px (1 line),
  ≈ 97 px (2 lines). Use fixed heights per setting for the virtual list.
- Thread count: dimmed `.numeric` pill-less number after the sender.
- Section headers ("Today", "Yesterday"): `.caption-heading` dimmed, padding
  18 px 18 px 6 px.
- Multi-select mode: selection-mode check (round) replaces the unread dot
  column; bottom action bar appears with Archive/Delete/Move/Mark.

### 4.4 Folder sidebar

AdwSidebar geometry (`widgets/_sidebars.scss`): list padding 6 px top, 4 px
bottom; row min-height 36, margin 0 6 px 2 px, radius 9; row content padding
3 px 14 px, gap 12 px between 16 px icon and label; selection neutral
`currentColor` 10%; section header `.heading` dimmed, margin 6 + 6 px, no top
margin on the first; unread count dimmed `.numeric` at the end. Icons: inbox,
drafts (`document-edit-symbolic`), sent (`mail-send-symbolic`), junk
(`mail-mark-junk-symbolic`), trash (`user-trash-symbolic`), archive, outbox,
scheduled, folder (`folder-symbolic`). Context menu per folder: Rename, New
Subfolder, Mark All Read, Delete (destructive in an alert).

### 4.5 Reading pane

- Content max width: clamp 800 px centred, side margins 12–24 px.
- Header block (on view bg, padding 18 px 24 px): subject `.title-3`
  selectable; row below: avatar 40 px, sender name `.heading` + address
  `.caption` dimmed, "to …" `.caption` dimmed, date `.caption` dimmed right
  aligned; 12 px gaps.
- Attachments: horizontal wrap of cards (radius 12, card shadow), 16 px
  mimetype icon + name + size dimmed, click previews.
- Remote-content / PGP notices: inline banner style inside the pane.
- Body: plain text uses `--view-fg-color`; HTML mail keeps the current
  rendering surface.

### 4.6 Adaptive layout

Breakpoints are in sp = px × textScale (libadwaita `AdwLengthUnit`), so compute
them in JS (`ResizeObserver` → `data-layout`):

| Window width | Layout |
|---|---|
| > 860 sp | three panes (`wide`) |
| 500–860 sp | folder pane becomes an overlay sidebar (slides over the list with dimming, closes on selection); list + message side by side (`medium`) |
| < 500 sp | single navigation stack: folders → list → message, back button `go-previous-symbolic` at the start; message actions move to a bottom bar (reply, archive, delete, more) (`narrow`) |

Minimum window size 360 × 294 (libadwaita guidance for mobile-ready apps);
today `lib.rs` uses 760 × 480; lower it when `narrow` works.

---

## 5. GNOME window chrome (desktop)

### 5.1 Header bar metrics (GNOME 48+, `widgets/_header-bar.scss`)

| Item | Value |
|---|---|
| Height | 46 px flat (+1 px shade line when raised/scrolled) |
| Padding | 6 px top, 7 px sides, 6–7 px bottom |
| Window control button | 34×34 hit box (min-width 24 + padding 5); visible 24 px circle with `currentColor` 10% (hover 15%, active 30%); 16 px symbolic icon in it (padding 4) |
| Control spacing | 3 px; 6 px to neighbouring header-bar buttons |
| Icons | `window-minimize-symbolic`, `window-maximize-symbolic` / `window-restore-symbolic` when maximized, `window-close-symbolic`; close has no red hover |
| `icon` token | app icon 16 px with 9 px margin; we omit it (libadwaita apps do not show it) |
| Title | `.heading`, padding 0 12 px; subtitle smaller, dimmed |
| Backdrop | top-bar content `filter: opacity(.5)` 200 ms ease-out; sidebar backgrounds switch to backdrop colors; banners fade to 15% tint |

### 5.2 Button layout

Parse `buttonLayout` from `button-placement` (portal) or `button-layout`
(`"left:right"`, comma separated, e.g. `appmenu:close`,
`close,minimize,maximize:`, `:minimize,maximize,close`). Keep only
`close|minimize|maximize`; ignore `appmenu`, `menu`, `icon`, `spacer` and
unknown tokens; keep order. Browser and non-GNOME default: `:close`. Hide the
start/end control boxes when empty. Mirror for RTL.

### 5.3 Pointer actions on the header bar

- Drag: `mousedown` (button 0) on empty header-bar space → `startDragging()`.
  Tauri's `data-tauri-drag-region="deep"` (Tauri ≥ 2.11) does this for whole
  subtrees and skips buttons, inputs, links and interactive roles
  (https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/window/scripts/drag.js).
  But its double-click always toggles maximize; GNOME lets the user choose. So
  use our own handler `src/lib/windowDrag.ts`: single press → drag; `detail === 2`
  → `titlebarActions.double` (`toggle-maximize` default, `minimize`, `lower`,
  `none`, `menu`, `toggle-maximize-horizontally`/`-vertically` → treat as
  toggle-maximize); middle click → `titlebarActions.middle`; right click /
  `contextmenu` → `titlebarActions.right` (`menu` = window menu, §5.7).
  Restore focus after drag: the handler must not steal focus from the list.
- Never put drag on scrollable content, rows or the search entry.

### 5.4 Undecorated window, corners and shadow (Linux)

1. `WebviewWindowBuilder`: `.decorations(false).transparent(true)`. On Wayland
   tao then sets an empty `GtkEventBox` as title bar, which keeps GTK3 in CSD
   mode: GTK3 draws the shadow and handles resize in the shadow margin; tao adds
   a 5 px inner resize border for undecorated windows
   (https://github.com/tauri-apps/tao/blob/tao-v0.37.2/src/platform_impl/linux/window.rs).
2. Load a `gtk::CssProvider` (priority `APPLICATION`) that restyles the GTK3
   frame to libadwaita values:

   ```css
   decoration { border-radius: 15px;
     box-shadow: 0 0 14px 5px rgba(0,0,0,.15), 0 0 5px 2px rgba(0,0,0,.1), 0 0 0 1px rgba(0,0,0,.05); }
   decoration:backdrop { box-shadow: 0 0 14px 5px transparent, 0 0 10px 5px rgba(0,0,0,.08), 0 0 0 1px rgba(0,0,0,.05); }
   .maximized decoration, .fullscreen decoration { border-radius: 0; box-shadow: none; }
   .tiled decoration, .tiled-top decoration, .tiled-left decoration,
   .tiled-right decoration, .tiled-bottom decoration { border-radius: 0; box-shadow: 0 0 0 1px rgba(0,0,0,.15); }
   ```
3. The page draws the window body: `html, body { background: transparent }`;
   `.window { border-radius: var(--window-radius); overflow: hidden;
   background: var(--window-bg-color);
   box-shadow: inset 0 0 0 1px rgb(255 255 255 / .07) }` (libadwaita's inner
   outline). `data-window-state` `maximized|tiled|fullscreen|solid` → radius 0.
4. No compositor (`solid`, e.g. Xvfb in CI): no transparency, radius 0, 1 px
   `--border-color` frame, like libadwaita's `.solid-csd`.
5. X11 sessions: tao sets the empty title bar only on Wayland. Spike: set it
   from Rust before the window is shown (`visible(false)` → `set_titlebar` →
   `show`). If GTK refuses after realize, accept the `solid` look on X11
   (GNOME 49+ ships Wayland only).

### 5.5 Window states

| State | Corners | Shadow | Controls |
|---|---|---|---|
| normal, focused | 15 px | focused | maximize icon |
| normal, backdrop | 15 px | backdrop | header content 50% |
| maximized | 0 | none | restore icon |
| tiled (half screen) | 0 | 1 px border | maximize icon |
| fullscreen | 0 | none | header bar hidden; reveal on pointer at top edge (optional) |

### 5.6 Resize handles

Handled by GTK (shadow margin) and tao (5 px inner border). The page must not
put interactive elements in the outer 5 px of the window. Cursor changes come
from tao.

### 5.7 Window menu (right click)

Spike: in Rust, connect `button-press-event` on the WebKit widget and keep the
last right-button `GdkEvent`; the `show_window_menu` command calls
`gdk_window_show_window_menu(window, &event)` (GTK3 ≥ 3.14; Mutter shows its own
menu: Take Screenshot, Hide, Maximize, Move, Resize, Always on Top, Move to
Monitor…, Close). If it returns `false`, show an HTML popover with Minimize,
Maximize/Restore, Close (all working). Test on Wayland and X11.

### 5.8 Focus/backdrop

Use `window` `focus`/`blur` plus `document.hasFocus()` on load to set
`data-backdrop`. Backdrop changes (200 ms ease-out): sidebar and secondary
sidebar to backdrop colors, top-bar contents to 50% opacity, banner tint to
15%, text selection to neutral, window shadow to backdrop shadow (GTK).

---

## 6. macOS tokens (Sonoma/Sequoia)

### 6.1 Colors

Semantic colors measured from `NSColor` on macOS 14.4
(https://gist.github.com/martinhoeller/38509f37d42814526a9aecbb24928f46).
In the desktop app these come live from Rust (§1.5).

| Token | Light | Dark |
|---|---|---|
| `labelColor` | `rgb(0 0 0 / .847)` | `rgb(255 255 255 / .847)` |
| `secondaryLabelColor` | `rgb(0 0 0 / .498)` | `rgb(255 255 255 / .549)` |
| `tertiaryLabelColor` | `rgb(0 0 0 / .259)` | `rgb(255 255 255 / .247)` |
| `quaternaryLabelColor` | `rgb(0 0 0 / .098)` | `rgb(255 255 255 / .098)` |
| `placeholderTextColor`, `disabledControlTextColor` | `rgb(0 0 0 / .247)` | `rgb(255 255 255 / .247)` |
| `separatorColor` | `rgb(0 0 0 / .098)` | `rgb(255 255 255 / .098)` |
| `gridColor` | `#e6e6e6` | `#1a1a1a` |
| `windowBackgroundColor` | `#ececec` | `#323232` |
| `controlBackgroundColor`, `textBackgroundColor` (list, reading pane) | `#ffffff` | `#1e1e1e` |
| `controlColor` (button face) | `#ffffff` | `rgb(255 255 255 / .247)` |
| `underPageBackgroundColor` | `rgb(150 150 150 / .9)` | `#282828` |
| `selectedContentBackgroundColor` (blue accent) | `#0064e1` | `#0059d1` |
| `unemphasizedSelectedContentBackgroundColor` | `#dcdcdc` | `#464646` |
| `selectedTextBackgroundColor` (blue highlight) | `#b3d7ff` | `#3f638b` |
| `keyboardFocusIndicatorColor` | `rgb(0 103 244 / .5)` | `rgb(26 169 255 / .5)` |
| `linkColor` | `#0068da` | `#419cff` |
| `controlAccentColor` (blue) | `#007aff` | `#007aff` |
| `findHighlightColor` | `#ffff00` | `#ffff00` |
| Sidebar (no vibrancy, browser fallback; measure) | `#e8e8e8` | `#2b2b2b` |

System colors (HIG 2024, macOS default;
https://web.archive.org/web/2024/https://developer.apple.com/design/human-interface-guidelines/color):

| Color | Light | Dark |
|---|---|---|
| red | `#ff3b30` | `#ff453a` |
| orange | `#ff9500` | `#ff9f0a` |
| yellow | `#ffcc00` | `#ffd60a` |
| green | `#28cd41` | `#32d74b` |
| mint | `#00c7be` | `#66d4cf` |
| teal | `#59adc4` | `#6ac4dc` |
| cyan | `#55bef0` | `#5ac8f5` |
| blue | `#007aff` | `#0a84ff` |
| indigo | `#5856d6` | `#5e5ce6` |
| purple | `#af52de` | `#bf5af2` |
| pink | `#ff2d55` | `#ff375f` |
| brown | `#a2845e` | `#ac8e68` |
| gray | `#8e8e93` | `#98989d` |

Accent colors (user setting; commonly quoted light values, **unverified —
measure `controlAccentColor` per setting**): multicolor = app accent (blue),
blue `#007aff`, purple `#953d96`, pink `#f74f9e`, red `#e0383e`, orange
`#f7821b`, yellow `#ffc600`, green `#62ba46`, graphite `#8c8c8c`. Sidebar icons
use the accent; VIP-like meaning icons may keep a fixed color.

### 6.2 Typography

Stack: `-apple-system, BlinkMacSystemFont, system-ui, "Helvetica Neue", sans-serif`
(resolves to SF Pro locally; never ship the font). 1 pt = 1 CSS px. macOS text
styles (HIG typography):

| Style | Size / line height | Weight (emphasized) |
|---|---|---|
| Large Title | 26 / 32 | Regular (Bold) |
| Title 1 | 22 / 26 | Regular (Bold) |
| Title 2 | 17 / 22 | Regular (Bold) |
| Title 3 | 15 / 20 | Regular (Semibold) |
| Headline | 13 / 16 | Bold (Heavy) |
| Body | 13 / 16 | Regular (Semibold) |
| Callout | 12 / 15 | Regular (Semibold) |
| Subheadline | 11 / 14 | Regular (Semibold) |
| Footnote | 10 / 13 | Regular (Semibold) |
| Caption 1 / 2 | 10 / 13 | Regular (Medium) / Medium (Semibold) |

WebKit applies SF's optical sizes; do not add manual tracking. Buttons and
labels use Body (13). `-webkit-font-smoothing: antialiased` stays (grayscale
AA, as AppKit since Mojave).

### 6.3 Geometry (approximate; Apple does not publish most numbers — verify by screenshot)

| Item | Value |
|---|---|
| Window corner radius | ≈ 10 pt (system-drawn) |
| Unified toolbar height | 52 pt; traffic lights centred at y = 26, first circle edge at x = 20; leave ≈ 78 pt before the first toolbar item |
| Traffic lights | 3 circles ≈ 12 pt, ≈ 20 pt centre spacing (system-drawn) |
| Toolbar buttons | borderless, ≈ 28 pt tall, ≈ 32–40 pt wide, glyph ≈ 16 pt, hover/pressed rounded rect radius ≈ 6 with `quaternaryLabelColor`/≈ .15 black fill |
| Push button (regular) | ≈ 22 pt tall incl. shadow, radius ≈ 5–6, `controlColor` face, 0.5 pt shadow; default button accent fill, white text |
| Text field / search field | ≈ 22 pt (toolbar search ≈ 28 pt, fully round ends in Big Sur+ style ≈ radius 6–8), 1 px border `rgb(0 0 0/.1)`, white bg |
| Checkbox | 14 pt, radius ≈ 3.5, accent fill + white check when on |
| Switch (`NSSwitch` regular) | ≈ 38 × 22 pt, accent fill when on |
| Pop-up button | push-button shape with up/down chevrons in an accent square at the trailing end |
| Sidebar row | small 24 / **medium 28** / large 32 pt; icon 16/20/24 px; text 11/13/15 pt (HIG 2024 sidebars table) |
| Sidebar selection | rounded rect ≈ radius 5, inset ≈ 10 pt from both sidebar edges |
| Popover | radius ≈ 10, popover material, arrow ≈ 18×9 |
| Menu | radius ≈ 6, item ≈ 22 pt tall, 13 pt text, selection = accent rounded rect inset ≈ 5 pt, white text |
| Sheet / alert | sheet radius ≈ 10–12; alert ≈ 260 pt wide, 64 pt app icon, bold 13 title, 11 pt message, full-width buttons |

### 6.4 Focus, selection, scrollbars, motion

- Focus ring: `outline: auto` — WebKit on macOS draws the native animated ring
  in `keyboardFocusIndicatorColor` (verify in WKWebView). Fallback
  `outline: 3px solid <focus color>; outline-offset: 0`.
- Text selection: leave `::selection` unstyled (WebKit uses the system highlight
  color, inactive = grey).
- List selection: accent (`selectedContentBackgroundColor`, white text) when
  the list has focus and the window is key; else
  `unemphasizedSelectedContentBackgroundColor` with normal text.
- Scrollbars: native overlay scrollbars (no custom CSS).
- Motion: 250 ms `cubic-bezier(.25,.1,.25,1)` (AppKit default animation
  duration 0.25 s, default timing curve); no springs except sheets (~300 ms).

---

## 7. macOS components

- Buttons in the toolbar: borderless glyphs; group related ones (reply group,
  flag menu). Primary action color only on the default button of a sheet.
- Context menus: desktop → native `Menu` from `@tauri-apps/api/menu` with
  `menu.popup()` (needs `core:menu:*` permissions for the origin); Safari/PWA →
  HTML menu with §6.3 menu metrics, `backdrop-filter: blur(30px) saturate(180%)`
  over `rgb(246 246 246 / .8)` light / `rgb(40 40 40 / .8)` dark (verify).
- Toasts: **none**. Undo goes through Edit ▸ Undo (Cmd+Z) and the toolbar
  subtitle shows short activity ("Sending 1 message…") like Mail. Errors: inline
  text or an alert sheet. In code, the `notify()` API maps to: GNOME → toast,
  macOS → toolbar status line for ≤ 5 s.
- Banners: Mail-style strip at the top of the reading pane (rounded 8, fill
  `quaternaryLabelColor`, 12 pt text, trailing button) for remote content,
  PGP, offline state.
- Empty states: centred secondary-label text, Title 2–3 size, no illustration
  ("No Message Selected", "No Messages"); optional SF-style glyph 48 pt
  tertiary.
- Settings: separate-window feel. Phase 1: a sheet with a toolbar of tab
  icons (≈ 32 pt glyph above an 11 pt label, selected tab on a rounded
  `quaternaryLabelColor` fill), window-sized to content, form layout with
  right-aligned 13 pt labels and left-aligned controls. Phase 2: a second Tauri
  window `settings` (same origin, same capability) opened with Cmd+,.
- Dialogs: confirmations as alert sheets (destructive button title names the
  action, e.g. "Delete"); Cancel on the leading side of the default button.
- Menu bar (desktop): full app menu (Mail-like: Leoposta, File, Edit, View,
  Mailbox, Message, Format, Window, Help) with every toolbar action, built with
  the Tauri menu API (HIG: every toolbar item also in the menu bar).

## 8. macOS mail layout

| Area | Composition |
|---|---|
| Sidebar (full height, vibrancy) | toolbar region above it holds only the traffic lights and, at its trailing edge, the **Hide/Show Sidebar** button; sections "Favorites" (Inbox, Flagged, Sent, Drafts), then one section per account; section headers 11 pt bold `tertiaryLabelColor`, collapse on hover chevron; rows 28 pt, 20 px accent-tinted glyphs, 13 pt labels, unread count `secondaryLabelColor` trailing; width ≈ 220 pt (min 160, max 300). |
| List column | toolbar section: mailbox title (Headline 13–15 bold) + subtitle (11 pt secondary, "128 messages, 4 unread"), filter button; rows on `controlBackgroundColor`. |
| List row (≈, measure Mail) | leading 20 pt column with 10 pt accent unread dot; sender Headline (13 bold) ellipsis; date 11–12 pt secondary right aligned; subject 12–13 regular label; preview 12 pt secondary, 2 lines; padding ≈ 8×10 pt; separators `separatorColor` inset to the text start; selection §6.4 with ≈ 10 pt inset and ≈ 6 radius (Big Sur "inset" style). |
| Reading pane | toolbar section: Compose (pencil-square glyph), separator, Archive, Trash, Junk, separator, Reply, Reply All, Forward, Flag (menu), Move (menu), search field trailing (≈ 180–240 pt). Header: avatar circle 36–40 pt, sender bold 13–15, address/"To:" 11–12 secondary, date trailing secondary; subject below in bold 15; body on `textBackgroundColor`. |
| Narrow | below ≈ 900 pt hide the sidebar automatically (HIG); below ≈ 600 pt show list or message with a back button. Minimum window 600 × 400. |

## 9. macOS window chrome (desktop, phase 2)

- `tauri.conf.json` / builder (`#[cfg(target_os = "macos")]`):
  `.decorations(true).title_bar_style(TitleBarStyle::Overlay).hidden_title(true)
  .traffic_light_position(LogicalPosition::new(19.0, 19.0))` (close-button
  frame origin; ≈ 14 pt frame centred in 52 pt → y = 19; tao sets the title-bar
  container height to button height + y), `.accept_first_mouse(true)` (first
  click on an inactive window must start a drag), `.transparent(true)` and
  `windowEffects: { effects: ["sidebar"], state: "followsWindowActiveState" }`
  (`macOSPrivateApi` is a no-op since Tauri 2.12.1).
- Only the sidebar region of the page is transparent; list and reading panes
  paint `controlBackgroundColor`. Inactive window: the material turns opaque by
  itself, traffic lights turn grey, selections become unemphasized, toolbar
  glyphs dim (≈ `tertiaryLabelColor`; verify).
- Drag: toolbar empty space with `data-tauri-drag-region="deep"`; Tauri's
  script maximizes on mouse-up of a double click on macOS (matches system;
  the system "double-click title bar" setting is ignored — acceptable).
- Full screen: hide the traffic-light gap (`fullscreen` state) and let the
  toolbar start at x = 12.

## 10. Icons

| Platform | Source | License | Rule |
|---|---|---|---|
| GNOME | adwaita-icon-theme `Adwaita/symbolic/*` (e.g. `mail-reply-sender`, `mail-reply-all`, `mail-forward`, `mail-mark-junk`, `mail-message-new`, `mail-send`, `mail-attachment`, `mail-unread`, `starred`, `non-starred`, `user-trash`, `folder`, `document-edit`, `system-search`, `open-menu`, `view-more`, `sidebar-show`, `go-previous`, `pan-down`, `window-close/minimize/maximize/restore`, `dialog-warning`, `network-offline`, `channel-secure`) | LGPL-3.0 **or** CC-BY-SA-3.0-US; attribution "GNOME Project" (https://github.com/GNOME/adwaita-icon-theme/blob/master/COPYING) | Copy unmodified SVGs into `src/assets/icons/adwaita/` with a `LICENSE.md` (source commit, license choice CC-BY-SA-3.0-US, attribution). Recolor only via `currentColor` in our CSS (`mask-image` or inline `fill="currentColor"` swap documented as a modification). |
| GNOME, missing ones (inbox, archive, outbox, tag, scheduled) | GNOME Icon Development Kit (https://gitlab.gnome.org/Teams/Design/icon-development-kit) | CC0-1.0 | Same folder layout, `src/assets/icons/gnome-idk/`. |
| macOS | own SVGs drawn in SF style (1.5 px strokes at 16 px, rounded caps/joins, optical sizes 16/20/24) | MIT (ours) | **Do not** export or trace SF Symbols. |
| Both | one `Icon.svelte` that maps a logical name (`reply`, `archive`, …) to the platform file; 16 px default, `aria-hidden` + button label/tooltip. |

## 11. Licensing notes

- libadwaita is LGPL-2.1-or-later. Colors, sizes, radii, durations and
  formulas in this spec are design values (facts) re-implemented in our own CSS.
  Do not paste libadwaita SCSS files or large blocks verbatim into the repo;
  cite the source file in a comment instead.
- Adwaita icons: LGPL-3.0 or CC-BY-SA-3.0-US. Choose CC-BY-SA-3.0-US, keep
  attribution and license text next to the files, mark modifications; the files
  stay under that license inside the MIT repo (add a third-party section to
  `LICENSE`/README). Icon Development Kit icons: CC0-1.0, no conditions
  (attribution still courteous).
- Fonts: Adwaita Sans and Cantarell are OFL-1.1 and could be bundled, but a
  native look uses the user's configured font, so do not bundle. SF Pro: Apple's
  font license limits use to mock-ups for Apple platforms — never bundle; rely on
  `-apple-system`.
- SF Symbols: may not be redistributed as assets; draw our own glyphs.
- Apple and GNOME values in this document are measurements or published
  numbers. No personal data is used; examples use `erika@example.test`.

---

## 12. Implementation plan (small steps)

Each step follows AGENTS.md: failing test first, real-stack e2e for
user-reachable paths, `npm run typecheck`, `npm test`, `npm run test:server`,
`npm run test:e2e:real`, and `tests/desktop/run-desktop-smoke.sh` for shell
changes.

| # | Step | Files | Verification |
|---|---|---|---|
| 1 | Platform detection + `<html>` attributes + test override | `src/lib/platform.ts`, `src/lib/shell.ts`, `src/main.ts` | Vitest: UA/`userAgentData` cases, payload → attributes, live update function |
| 2 | Token layer: GNOME light/dark + accents, macOS light/dark; map existing `--color-*` aliases in `src/app.css` to platform tokens so components keep working | `src/styles/gnome.css`, `src/styles/macos.css`, `src/app.css` | Playwright screenshots of the main view × {gnome, macos} × {light, dark} (`toHaveScreenshot`, `?platform=`); contrast checks (WCAG AA on text tokens) |
| 3 | Typography + focus ring + selection + caret; remove custom scrollbars in desktop shell | `src/app.css`, `src/styles/*.css` | Vitest computed-style checks; WebKitGTK smoke shows overlay scrollbars |
| 4 | Rust appearance (Linux): portal ReadAll + SettingChanged, GtkSettings fallback, pure parsing functions, initial payload in `initialization_script`, live `eval` | `src-tauri/src/appearance_linux.rs`, `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml` | `cargo test` for parsers (button layout, font string, accent nearest, color-scheme); desktop smoke asserts `__LEOPOSTA_SHELL__` and attributes; manual: change accent/dark in GNOME Settings, app follows within 1 s |
| 5 | Header bar component + window controls + drag/title-bar actions; runtime capability | `src/components/HeaderBar.svelte`, `src/components/WindowControls.svelte`, `src/lib/windowDrag.ts`, `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `package.json` (`@tauri-apps/api`) | Vitest: layout parsing → rendered buttons; desktop test under a real WM (headless `mutter --headless --wayland --virtual-monitor 1400x900`, or Xvfb + a WM) clicks maximize/restore/minimize/close and checks window state through GTK/`xprop`; security review (ACL scope) |
| 6 | Undecorated transparent window + GTK CSS provider + window-state attributes + solid fallback | `src-tauri/src/lib.rs`, `src/styles/gnome.css` | Screenshot under GNOME Wayland vs Files/Settings (corners, shadow, tiled, maximized); Xvfb run shows `solid` without black corners |
| 7 | Pane restructure (split views), per-pane header bars, adaptive `data-layout` | `src/App.svelte`, `src/components/Sidebar.svelte`, `MessageList.svelte`, `MessageView.svelte` | e2e-real: navigation, reading, actions specs still pass; new e2e for narrow layout (viewport 400×700: folder → list → message → back) |
| 8 | Message list row anatomy, unread dot, star, sections, selection mode | `MessageList.svelte` | e2e: star toggles on server (IMAP `\Flagged`), unread dot disappears after read (server `\Seen`); screenshots |
| 9 | Toast queue + banner + status pages | `src/components/Toast.svelte`, `Banner.svelte`, `StatusPage.svelte`, `App.svelte`, `DamagedFilesNotice.svelte` | e2e: delete → toast "Undo" restores message on server; offline banner in `pwa.spec.ts` |
| 10 | Popovers/menus + context menu restyle | `ContextMenu.svelte`, `MovePicker.svelte`, `AccountSwitcher.svelte` | e2e: right-click → Move → message moved on server; keyboard navigation |
| 11 | Dialogs: alert, preferences dialog, compose dialog, bottom-sheet mode | `Settings.svelte`, `Compose.svelte`, new `Dialog.svelte` | e2e: settings save persists; compose send arrives (SMTP), Save Draft lands in Drafts |
| 12 | Controls: buttons, entries, switch, check, dropdown, spin | `src/styles/controls-*.css`, components using them | Visual baselines; keyboard focus ring screenshots |
| 13 | Icons + `Icon.svelte` + license files | `src/assets/icons/**`, `src/components/Icon.svelte`, `LICENSE` | Vitest: every logical name resolves on both platforms; license file present |
| 14 | Window menu spike (§5.7) | `src-tauri/src/lib.rs` | manual on Wayland + X11; fallback popover e2e in desktop test |
| 15 | macOS phase: tokens from NSColor, overlay title bar, traffic lights, vibrancy, native menus/context menus, settings window | `src-tauri/src/appearance_macos.rs`, `lib.rs`, `tauri.conf.json` (dmg/app target) | Build on macOS CI runner; screenshot vs Mail.app (Sonoma, Sequoia) light/dark, blue + graphite accents |

Reference screenshots: GNOME 48+ VM (light/dark, accents blue/pink/slate, text
scale 1.0/1.25): Files, Settings, Newsflash, Fractal; measure with GTK
Inspector (`GTK_DEBUG=interactive`). Compare crops (header bar, sidebar row,
list row, popover, toast, dialog) with a pixel-diff tool at ≤ 2 % tolerance.
Do not commit screenshots that show real accounts.

## 13. Finest-details checklist

GNOME
- [ ] Header bar 46 px, flat on the pane color; 1 px undershoot line + 4 px gradient only when content is scrolled under it.
- [ ] Backdrop: top-bar contents `opacity(.5)`, sidebars switch to backdrop colors, 200 ms ease-out; window shadow lighter.
- [ ] Window controls: 24 px circles at 10% `currentColor`, 15% hover, 30% pressed, 3 px apart, no red close; restore icon when maximized; order and side from `button-layout`.
- [ ] Window corners 15 px, inner 1 px `rgb(255 255 255/.07)` highlight; 0 px when maximized/tiled/fullscreen/solid.
- [ ] Double/middle/right click on header follow `action-*-click-titlebar`.
- [ ] Sidebar selection is neutral grey (10%), never accent; rows 36 px, radius 9, 6 px side margin, 2 px gap.
- [ ] Pane separators are 1 px `inset` shadows in sidebar border color, not borders.
- [ ] Focus ring 2 px accent-color at 50%, inside (−2 px) except suggested buttons/switches (+1 px); animates in from +4 px over 200 ms; only `:focus-visible`.
- [ ] Text selection accent-bg 30%; neutral 10% in backdrop; caret `currentColor`.
- [ ] Disabled 50% opacity (flat buttons 30%); dimmed text 55% opacity, not a grey color.
- [ ] All buttons bold; icon buttons 34×34; tooltips on every icon-only button.
- [ ] Destructive buttons tinted (red text on 15% fill), not solid red.
- [ ] Suggested action: accent bg, white text, hover overlay 10%.
- [ ] Overlay scrollbars from WebKitGTK (no custom scrollbar CSS on desktop).
- [ ] Dates and counts `tabular-nums`.
- [ ] Toast pill `#505053`, 24 px from bottom, 5 s, one at a time, Undo only after destructive actions.
- [ ] Banner tint `#7d7d83` 30% over the pane color.
- [ ] Dialog: 15 px radius, scale 0.8→1 spring, dimming 2× shade; bottom sheet under 450 × 360.
- [ ] Popover 15 px radius; menu items 32 px, radius 9, 6 px inset.
- [ ] Status pages: 128 px icon at 55%, title-1; compact 96 px, title-2.
- [ ] Unread: bold sender + 8 px accent dot; read: regular.
- [ ] Breakpoints scale with text-scaling-factor (sp).
- [ ] Accent: named swatch nearest to the portal RGB; standalone accent for text/links.
- [ ] High contrast: border opacity 50%, focus 80%, dim 90%.
- [ ] Reduced motion: no springs, no slide; fades ≤ 100 ms or none.

macOS
- [ ] Traffic lights inside the 52 pt toolbar, vertically centred; nothing interactive under them; first item after ≈ 78 pt.
- [ ] Sidebar full height with vibrancy, opaque when the window is inactive.
- [ ] Sidebar icons in accent color; rows 28 pt (medium); selection inset rounded rect.
- [ ] List selection accent when focused, grey when not; white text only on accent.
- [ ] Native focus ring (`outline: auto`), native text selection, native overlay scrollbars.
- [ ] Native context menus and menu bar on desktop; every toolbar action also in a menu.
- [ ] No toasts; Cmd+Z undo; status in toolbar subtitle.
- [ ] First click on an inactive window starts a drag (`acceptFirstMouse`).
- [ ] 13 pt body everywhere; no letter-spacing hacks.

Both
- [ ] No inert chrome: window controls render only when the IPC call is allowed (probe `is_maximized` at start; hide on failure).
- [ ] No flash: attributes set before first paint from the init payload.
- [ ] RTL: controls and back buttons mirror; `-rtl` icon variants used.
- [ ] Keyboard: every header button reachable by Tab; F10 opens the primary menu (GNOME); Cmd/Ctrl+, opens settings.

## 14. Risks and open questions

### 14.1 Spike results (2026-12, GNOME 49 / mutter 49.8, GTK 3.24.52, WebKitGTK 2.54.2, tao 0.37.2, Tauri 2.12.5)

Test bed: `tests/desktop/gnome-chrome.sh` runs the real release binary in an
isolated headless GNOME Shell (`gnome-shell --headless --wayland
--virtual-monitor`, own `dbus-run-session`, own XDG dirs and dconf, so the
user's session and settings are never touched), once as a Wayland client
and once as an X11 (Xwayland) client. Input comes from Mutter's
RemoteDesktop D-Bus API, so the compositor itself sees it (xdotool/XTEST
input does not reach Mutter's move/resize grabs). Screenshots come from
`org.gnome.Shell.Screenshot` on the private bus.

1. **Undecorated window (D4 as first written) fails.** With
   `decorations(false)` GTK3 draws no shadow at all (Wayland and X11): an
   undecorated GTK window has no CSD frame, and tao's empty title bar only
   turns off server-side decorations. **Works:** `decorated = true` plus
   `gtk_window_set_titlebar(<hidden EventBox>)` before the window is first
   shown (built with `visible(false)`), an RGBA visual, a transparent
   webview background and the CSS provider of §5.4. GTK then draws the
   libadwaita shadow, the 15 px corners come from the page, and the shadow
   margin resizes the window, on Wayland **and** on X11 (Xwayland under
   Mutter). No X11 fallback needed while a compositor runs.
2. **Not Tauri's `.transparent(true)`.** tao then installs a draw handler that
   clears the webview's area on every window draw; with WebKitGTK's
   non-DMA-BUF renderer (`WEBKIT_DISABLE_DMABUF_RENDERER=1`, used where
   DMA-BUF is broken and in CI) the page stayed transparent after a
   maximize except for the parts that repainted on hover. The shell sets the
   RGBA visual and the transparent webview itself (`chrome_linux.rs`).
   Regression check: maximize step of `gnome-chrome.sh` (runs with the
   non-DMA-BUF renderer).
3. **First paint.** The page painted one frame in the browser skin before
   `main.ts` set the attributes; WebKitGTK kept those opaque pixels in the
   transparent corners. `public/boot.js` (a blocking classic script before
   the stylesheets) now sets the attributes first (§1.2 "no flash").
4. **Runtime capability for the random port works.** `CapabilityBuilder`
   with `.remote("http://127.0.0.1:<port>/*").local(false).window("main")`
   and one app permission is accepted; the page's `__TAURI_INTERNALS__.invoke`
   reaches the command (the probe passes in the real binary). The URL
   pattern matches only that exact origin (unit test against
   `RemoteUrlPattern`: other port, `localhost`, https, other host and
   `file:` do not match). We use one own command instead of the
   `core:window:*` permissions: no `label` argument that could address
   another window, a fixed action set, and actions that need the original
   GDK press event (move drag, window menu) can use it.
5. **Window menu works** on Wayland and X11: the shell keeps the last
   button-press `GdkEvent` of the webview and calls
   `gdk_window_show_window_menu`; Mutter shows its own menu (Take
   Screenshot, Hide, Maximize, Move, Resize, Always on Top, …). The HTML
   fallback menu (Minimize, Maximize/Restore, Close) appears when the call
   returns false.
6. **Drag** with `gtk_window_begin_move_drag` using that press event works on
   both backends; the page starts it after a 4 px move (like GTK's drag
   threshold), so double/middle/right clicks keep their own actions.
7. **Text scaling (risk 4) answered:** WebKitGTK applies the GNOME
   text-scaling-factor as a page zoom: at 1.25, `devicePixelRatio` is 1.25,
   `innerWidth` shrinks by the same factor and an `11pt` element stays
   `14.67px` in CSS. So the base size is `font.sizePt` pt **without**
   multiplying by `textScale`, and breakpoints in CSS px are already in sp;
   no JS conversion needed.
8. **No compositor** (Xvfb): the window is undecorated, square, with the
   1 px frame of `data-window-state="solid"`; no black corners (checked).
9. **Backdrop:** WebKitGTK's `window` focus/blur and `document.hasFocus()` do
   not follow the window's active state on Wayland. The shell sends GTK's
   `is-active` as `focused` in the payload; the page uses it on the desktop
   and the focus events only in the browser.
10. **Portal reading:** `ReadAll` on `org.freedesktop.portal.Settings` with a
   1 s timeout, `SettingChanged` for live updates (dark style switches
   live, checked). Without a session bus the GtkSettings fallback runs.

Security of the capability: granted only to the `main` window, only for the
exact `http://127.0.0.1:<port>` origin of this launch, and only
`allow-window-action`; the command refuses any other window label and any
action outside drag/minimize/toggle-maximize/close/menu/lower/probe. No
fs, shell, http, event or `core:window` permission is given to the remote
origin. The existing `on_navigation` guard keeps the webview on that origin.

1. GTK3 decoration restyling + transparent webview on Wayland: verify corners
   match (no 1 px dark corner artefacts) and that resize from the shadow still
   works (spike in step 6 before the visual work).
2. Runtime capability with `remote` URL pattern for a random port: confirm the
   URL pattern format (`http://127.0.0.1:PORT/*`) and that `drag.js` and
   `@tauri-apps/api` calls pass the ACL (step 5 test).
3. `gdk_window_show_window_menu` from an IPC callback (serial validity on
   Wayland) — spike, fallback popover.
4. Font size: confirm WebKitGTK does not scale `pt` sizes a second time with
   `text-scaling-factor` (compare a 1.25 scale screenshot with a GTK app).
5. macOS numbers in §6.3/§8 are approximate; measure Sonoma and Sequoia Mail
   before step 15. macOS is not a build target today.
6. Owner choice: keep user-resizable pane widths (current behaviour) or adopt
   libadwaita fixed fractions.

## 15. Implementation notes (phase 1, GNOME)

The code carries no comments (factory rule); what a reader needs to know
lives here and in §14.1.

### Page (`src/`)

- `public/boot.js` is a classic blocking script in `<head>`, before the
  stylesheets and the module bundle. It sets `data-platform`, `data-shell`,
  `data-theme`, `data-accent` and `data-window-state` with the same
  rules as `src/lib/shell.ts`; `src/__tests__/boot.test.ts` keeps both in
  step. Without it the desktop window paints one frame in the browser skin
  and WebKitGTK keeps those opaque pixels in the transparent corners.
- `src/lib/shell.ts` is the only reader of `window.__LEOPOSTA_SHELL__`. It
  validates the payload (unknown values fall back to GNOME defaults; a font
  family must look like a family name before it goes into CSS) and applies
  live updates from `window.__leopostaShellUpdate`. On the desktop the
  payload is the truth (colour scheme, contrast, backdrop from GTK's
  `is-active`); in the browser the media queries and window focus events
  are. The base font size is `sizePt` pt, never multiplied by `textScale`
  (§14.1 item 7). Window controls appear only after the `probe` action
  answered `true`.
- `src/lib/platform.ts`: `?platform=` only changes the look and never
  overrides the desktop shell.
- `src/lib/windowDrag.ts`: empty header space is anything inside the header
  that is not a control (buttons, links, inputs, interactive roles,
  `[data-no-drag]`). A move starts after 4 px with the button held, so a
  double, middle or right click keeps its own action.
- `HeaderBar.svelte` wires those handlers with a Svelte attachment that
  re-runs when the IPC probe answers. Its fallback window menu (Minimize,
  Maximize/Restore, Close) opens when the system menu is not available.
- `src/styles/gnome.css`:
  - Values are libadwaita design values re-implemented from
    `_colors.scss`, `_defaults.scss`, `_palette.scss` and `widgets/*.scss`.
  - The app's `--color-accent` is libadwaita's standalone accent with a
    matching text colour (white on light, `#1d1d20` on dark): the swatch
    with white text is 3.8:1 and the app requires WCAG AA. Decorative
    fills use `--accent-bg-color` (the swatch).
  - Base rules (body font, bold buttons, caret, focus ring) use `:where()`
    so a component's own style wins.
  - In the desktop app `html` and `body` are transparent and `.app` is the
    rounded window body with libadwaita's 1 px inner highlight; maximized,
    tiled, fullscreen and solid windows are square.
- `src/app.css` keeps its custom scrollbars only outside the desktop app:
  any `::-webkit-scrollbar` or `scrollbar-color` rule replaces WebKitGTK's
  native overlay scrollbars.
- Icons: `src/lib/icons.ts` maps logical names to the Adwaita files;
  `Icon.svelte` draws them as a mask over `currentColor` (the SVG files stay
  unmodified, see `THIRD_PARTY_NOTICES.md`).

### Shell (`src-tauri/`)

- `appearance.rs`: the payload and the pure parsers. Button layout keeps
  only close/minimize/maximize in order; no colon means "all at the end",
  a second colon ends the list (GTK's rules). `button-placement` from the
  portal wins over `button-layout`. Colour scheme 0 (no preference) is
  light. Unknown title-bar actions become `none`. The accent name is the
  libadwaita swatch nearest in OKLCh (`adw_accent_color_nearest_from_rgba`).
  GNOME's "Animations" off is sent as reduced motion. The JSON comes from
  serde, so a user's font name cannot break out of the init script.
- `appearance_linux.rs`: `ReadAll` with a 1 s timeout, then
  `SettingChanged`; values may or may not be boxed in a `v`; wrong types are
  ignored. Fonts are parsed with Pango. Without a portal: GtkSettings.
- `chrome_linux.rs`: see §14.1 items 1–2 and 5–6. The decoration CSS is the
  libadwaita `_window.scss` values on GTK3's `decoration` node at
  application priority; the GTK window background is transparent and the
  hidden title bar has no height. The last webview button press is kept for
  `begin_move_drag` and `gdk_window_show_window_menu`, which need its serial
  and time on Wayland. Every change (portal, window state, is-active) goes to
  the page with `eval`, which needs no IPC permission.
- `lib.rs`: the window is built hidden with decorations on, prepared, then
  shown. `window_action` runs GTK calls on the main thread and refuses any
  window but `main`. The capability is added at runtime because the port is
  random; `build.rs` declares the one app command.

### Tests

- `tests/desktop/gnome-chrome.sh` starts an isolated headless GNOME Shell
  (`dbus-run-session`, own XDG dirs and dconf, a session mode without the
  start-up overview, the RemoteDesktop portal disabled so no consent dialog
  appears) and runs `tests/desktop/gnome/chrome_test.py`. That driver
  launches the real binary, sends compositor input through Mutter's
  RemoteDesktop API, takes screenshots through `org.gnome.Shell.Screenshot`
  (owning the allow-listed bus name `org.gnome.SettingsDaemon.MediaKeys`,
  which only exists in the private bus), and waits for log lines and
  screen states with deadlines. The Xvfb pass runs without a session bus so
  the user's portal is never read and the GtkSettings fallback is used.
- `tests/desktop/webkit-smoke.py --shell` injects the payload like `lib.rs`
  and a recording IPC to check the header bar in WebKitGTK.
- `tests/e2e-real/native-ui.spec.ts` covers the browser skin;
  `tests/e2e-real/desktop-shell.spec.ts` (desktop project only:
  `testIgnore` of the pwa project) simulates the shell payload and IPC.


## 16. Implementation notes (phase 2, package 1: sidebar, list rows, icons)

- Icons (§10): `src/lib/icons.ts` maps a logical name to a path below
  `src/assets/icons/` (`adwaita/<name>-symbolic` or `gnome-idk/<name>`).
  New Adwaita 49 files: `pan-end` (tree expander), `x-office-calendar`,
  `x-office-address-book`, `document-open-recent` (Scheduled),
  `list-add` (New Folder). From the GNOME
  Icon Development Kit (CC0, commit `ec29596`): `inbox`, `box` (Archive),
  `archive-extract` (Outbox). The kit's files use GTK's "grappa" SVG
  dialect; browsers ignore the `gpa:` attributes and use the fallback paint,
  so the mask works unchanged in Chromium and WebKitGTK. `open-box` and
  `mail-read` do not render correctly that way and are not used.
- Sidebar (§4.4): every mailbox, app view and folder row carries an
  `Icon`; no emoji are left in the sidebar. **New Message** is a flat icon
  button at the start of the folder header bar (`.compose-btn`, accessible
  name "New Message"). The account switcher row only exists with more than
  one account. (Package 1 kept a Settings row at the bottom of the
  sidebar; package 2 replaced it with the primary menu.)
- GNOME geometry lives in `src/styles/gnome.css` under
  `:root[data-platform="gnome"]` and wins over the component styles by
  specificity: rows 36 px, 6 px side margin, 2 px gap, radius 9, padding
  3×14, gap 12; neutral selection 10 % (13 % hover, 16 % pressed); section
  headers as dimmed `.heading` without capitals; unread counts as dimmed
  tabular numbers (the pill stays in the icon-only layout ≤ 768 px).
- Panes (§4.1): the list pane uses `--secondary-sidebar-bg-color`
  (backdrop variant when the window is inactive); sidebar and list draw
  their right edge as a 1 px inset shadow in `--sidebar-border-color`. The
  split handles stay for resizing but are invisible 5 px strips that
  overlap the edge (§4.1 allows this when resizing is kept).
- List row (§4.3): leading 14 px column with the 8 px unread dot in
  `--accent-bg-color` (`role="img"`, name "Unread"); line 1 holds sender,
  attachment icon, star and date (tabular). The star shows
  `non-starred-symbolic` only on row hover, focus or selection (always on
  devices without hover) and `starred-symbolic` in `#f5c211` when set.
  Unread makes only the sender bold. `ROW_HEIGHT` is 80 px: 78 px row plus
  the 2 px gap on GNOME, 80 px rows elsewhere.
- Still with emoji or old styling, by package: reading-pane toolbar and
  attachment header (layout package with the per-pane header bars),
  context-menu icons (popovers), toasts and empty states (feedback).
- Tests: `src/__tests__/icons.test.ts` (both icon sets, licences, unused
  files), `Sidebar.test.ts` and `messageListRow.test.ts` (icons, no emoji,
  row anatomy, star actions), and the real-stack journey "GNOME sidebar and
  message rows" in `tests/e2e-real/native-ui.spec.ts` (geometry, colours,
  `\Seen` and `\Flagged` on the IMAP server, New Message opens compose).

## 17. Implementation notes (phase 2, package 2: primary menu, preferences, shortcuts, about)

- Primary menu (§3.4): `open-menu-symbolic` button "Main Menu" at the end of
  the folder header bar (`.primary-menu-btn`, `aria-haspopup="menu"`,
  `aria-expanded`). Items: Preferences (Ctrl+,), Keyboard Shortcuts
  (Ctrl+?), About Leoposta. F10 toggles it; the open state is the
  bindable `menuOpen` prop of `Sidebar.svelte`, owned by `App.svelte`.
  `ContextMenu.svelte` gained an accessible `label` and per-item `accel`
  (shown dimmed after the label, also as `aria-keyshortcuts`). The
  Settings row at the bottom of the sidebar is gone. In the icon-only
  sidebar (≤ 768 px) the folder header bar stacks its buttons.
- Global keys (`src/lib/shortcuts.ts`): Ctrl/Cmd+, preferences, Ctrl+?
  and `?` the shortcuts window (`?` only outside text fields), F10 the
  menu. `SHORTCUT_GROUPS` is the single list the shortcuts window shows;
  `globalShortcut` and `App.svelte` must handle every entry.
- `Dialog.svelte`: the shared floating dialog (§3.6): 46 px header with an
  optional centred title and a circular flat close button (`window-close`,
  name "Close"), `--dialog-bg-color`, 15 px radius, dialog shadow with the
  1 px inner highlight; Escape, backdrop click and the close button close
  it; focus moves in and back to the opener; Tab stays inside; every key
  stops at the dialog so mail shortcuts (`d`, `a`, …) never act on the list
  behind it. `App.svelte`'s `isTyping` also treats an open dialog as typing.
- Keyboard Shortcuts window (`ShortcutsDialog.svelte`): one boxed list per
  group, rows 50 px, keys as keycaps joined by "+", alternatives by "or".
- About (`AboutDialog.svelte`, after `AdwAboutDialog`): app icon, name,
  tagline, version pill `<version> (<commit>)`, boxed list with Website,
  Report an Issue and Third-Party Notices (open in the browser: the desktop
  shell sends `target="_blank"` links to `xdg-open`), licence line and the
  icon attribution. The version comes from `package.json` and the commit
  from `git rev-parse --short=7 HEAD` of the build checkout
  (`scripts/build-info.js`, set as `VITE_LEOPOSTA_VERSION` /
  `VITE_LEOPOSTA_BUILD` by `vite.config.ts` and `vitest.config.ts`); outside
  a checkout the commit is left out. So the owner can see which build runs.
- Preferences (§3.6): the Settings modal is now the "Preferences" dialog:
  640 px wide, the page switcher (Account | Rules, `role="tab"`) centred in
  the 46 px header, circular close button "Close preferences"; on GNOME
  the section titles are `.heading`, entries and selects are libadwaita
  entries (10 % fill, no border, radius 9, inner focus ring). The form
  logic is unchanged. Boxed-list rows (`AdwEntryRow`, `AdwSwitchRow`) for
  the account form are left for a later package.
- Tests: `shortcuts.test.ts`, `contextMenuKeyboard.test.ts` (label, accel),
  `Sidebar.test.ts` (main menu), `appDialogs.test.ts` (Dialog, shortcuts,
  about), `scripts/build-info.test.js`, and the real-stack journey "main
  menu: Preferences, Keyboard Shortcuts and About …" in
  `tests/e2e-real/native-ui.spec.ts` (menu by click and F10, Ctrl+,, tabs,
  version label, and `d` pressed inside two dialogs leaves the selected
  message on the IMAP server). Older journeys open the preferences through
  `openPreferences()` in `tests/e2e-real/helpers-actions.ts`.

## 18. Implementation notes (phase 2, package 3: toasts with Undo, banner, status pages)

- Undo needs the message's new UID. `moveChecked` returns ImapFlow's
  answer; `withUid` (`server/lib/removal.js`) adds `uid` from its `uidMap`
  (UIDPLUS `COPYUID`, also on the COPY + delete path). `DELETE
  /message/:id` (move to Trash) and `POST /message/:id/move` answer with
  `uid` only when the server reported it; a permanent delete never has
  one. Without it the toast has no Undo button.
- `runMessageAction` calls `notify(note, { uid, from, to })` when the move
  can be undone. `App.svelte` runs a selection as one batch (`actMany`):
  one toast for all of it (`batchNote`: "Moved to Trash (2 messages)",
  different results joined with " · ") and one Undo that moves every
  message back (`undoMoves`, `undoNote`: "Restored", "2 messages
  restored", "Could not undo 1 of 3: …"), then reloads the open list.
- Toast (§3.5): pill at the bottom centre, 24 px up, `#505053` with white
  text, 46 px high; an optional flat action button and a circular Close
  button ("Close notification"). The toast itself still lets clicks
  through (`pointer-events: none`); only its buttons take them. An action
  runs once and dismisses the toast. Toasts with Undo stay 5 s, others 3 s.
  A newer toast replaces the current one instead of queueing behind it
  (deliberate: a queue would show stale news late).
- `Banner.svelte` (§3.5): the offline notice of the message list
  ("Offline — showing N cached messages") is a banner above the list,
  not an error line.
- `StatusPage.svelte` (§3.7): empty list ("No Messages" / "No Results",
  compact), empty reading pane ("No Message Selected", compact, also
  shown by `App.svelte` when nothing is selected), a message that is gone
  ("Message Not Found"), and the first-run "Welcome to Leoposta" with a
  pill "Set up an account" button.
- Tests: `server/removal.test.js` (uid in the answers),
  `messageActions.test.ts` (undo info), `undo.test.ts`, `toast.test.ts`
  (Close, action once), `feedbackWidgets.test.ts`, and the real-stack
  journey "toasts: Delete and a two-message Archive can be undone …" in
  `tests/e2e-real/native-ui.spec.ts` (Trash and INBOX checked on the IMAP
  server after Delete, Undo, bulk Archive, Undo and Close).

## 19. Implementation notes (phase 2, package 5a: reading-pane toolbar, Show Headers)

- Toolbar (§4.2, message pane): a `role="toolbar"` ("Message actions") of
  flat 34 px icon buttons without text, each with a tooltip (`title`) and an
  accessible name. Start: Edit draft (Drafts only), Reply, Reply all,
  Forward. End: Archive (not in Archive), Junk / Not junk, Delete, Star
  (yellow when set), More (`view-more-symbolic`). The back button is
  `go-previous-symbolic`. No emoji are left in the toolbar.
- More menu (`ContextMenu`, name "More"): Mark as Unread / Mark as Read
  (U), Move to… (V), Show Headers. The keyboard shortcuts are unchanged.
- Show Headers (`HeadersDialog.svelte`, "Message Headers"): `GET
  /api/message/:id/headers?folder=` fetches only `BODY.PEEK[HEADER]`
  (`fetchOne(uid, { headers: true })`), so the body is not downloaded and
  the mail is not marked read; the block is cut at 256 KiB
  (`truncated: true`). The dialog shows the subject, the **Route** built
  from the `Received:` headers by `src/lib/receivedChain.ts` (unfolded,
  first hop first: sender name/HELO, IP, receiving host, time) and the raw
  header block, selectable, with Copy.
- Tests: `server/mailroutes.test.js` (headers only, no body, no `\Seen`,
  404/400, 256 KiB cut), `receivedChain.test.ts` (order, IPv6, partial
  hops, linear time), and the real-stack journey "reading pane: icon-only
  toolbar …" in `tests/e2e-real/native-ui.spec.ts` (every button icon-only
  with its tooltip; the dialog's raw headers equal the server's header
  block; the route lists the two hops first hop first).


## 20. Implementation notes (phase 2, packages 4 and 5b: popovers, pane header bars, adaptive layout)

- Popovers (§3.4): `gnome.css` styles `ContextMenu` and the recipient suggestions (radius 15, padding 6,
  items 32 px with radius 9, hover 10 %, pressed 19 %). Menus of the Main Menu, More and Snooze buttons
  have an arrow (`anchorX`); menus at the pointer have none. The account switcher stays a native `select`.
- Header bars (§4.2): the list pane has its own bar with the folder name, the unread count and the offline
  line; the reading pane's bar holds Back and the message actions. The search field stays under the list
  bar. Not built, because they are new functions: the search toggle, Select mode, Print, View Source,
  Open in New Window, and the account switcher as the title of the folder bar.
- Reading pane (§4.5): header, body and attachments are clamped to 800 px; a 40 px initial beside the
  subject; attachments wrap as cards. The "From:" and "To:" lines keep their text.
- Adaptive layout (§4.6): `src/lib/layout.ts`, `data-layout` on `.app`. In `medium` and `narrow` the
  folder pane is an overlay opened by "Show sidebar" in the list bar (F10 opens it with the Main Menu); the
  panes behind it are `inert`; Escape, the dimmed area, "Hide sidebar" or a folder close it. The list bar
  then also has "New Message". In `narrow` all message actions, not only four, are in the bottom bar, so
  that none is lost. The icon-only sidebar of the old layout is gone. Messages cannot be dragged onto a
  folder while the folder pane is an overlay; Move to… does that. The minimum window size in `lib.rs` is
  unchanged.
- The drawer closes when anything else opens (Compose, a folder, a palette entry, a dialog); a dialog
  opened from it returns focus to "Show sidebar". A layout change closes the main menu and the folder
  menu; an open Snooze dialog stays. The window buttons of the start side are in the drawer while it is
  open and in the reading bar in `narrow`. The app-wide banners are a strip above the header bars that
  moves the window. In `narrow` the unsent badge has its own room below the bottom bar.
