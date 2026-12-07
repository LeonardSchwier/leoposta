# Adwaita symbolic icons

The `*-symbolic.svg` files in this folder are unmodified copies from the
**Adwaita icon theme** by the **GNOME Project** (https://www.gnome.org),
version 49.0 (https://gitlab.gnome.org/GNOME/adwaita-icon-theme, folder
`Adwaita/symbolic/`).

The icon theme is dual-licensed under the GNU LGPL v3 or the Creative
Commons Attribution-Share Alike 3.0 United States License (see `COPYING`).
Leoposta uses them under **CC-BY-SA-3.0-US** (full text: `COPYING_CCBYSA3`).
They stay under that licence inside this otherwise MIT-licensed repository.

Attribution: "Adwaita icons by the GNOME Project, CC-BY-SA-3.0-US".

Modifications: none to the files. The app recolours them at runtime by using
each file only as a CSS `mask-image` over `currentColor`
(`src/components/Icon.svelte`).
