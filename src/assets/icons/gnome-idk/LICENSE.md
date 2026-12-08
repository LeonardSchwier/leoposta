# GNOME Icon Development Kit icons

The `*.svg` files in this folder are unmodified copies from the **GNOME Icon
Development Kit** (https://gitlab.gnome.org/Teams/Design/icon-development-kit,
folder `icons/`, commit ec29596a6ed363cbad1f6b36ac64f76f30d41ea0 of
2026-12-01), drawn by Jakub Steiner for the GNOME Project.

They are dedicated to the public domain under **CC0-1.0** (full text:
`COPYING.md`). No attribution is required; it is given anyway.

| File | Used for |
|---|---|
| `inbox.svg` | Inbox |
| `box.svg` | Archive |
| `archive-extract.svg` | Outbox |

Modifications: none to the files. The app recolours them at runtime by using
each file only as a CSS `mask-image` over `currentColor`
(`src/components/Icon.svelte`).
