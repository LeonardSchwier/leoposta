# UX polish: motion, drag preview, loading states

Status: implemented on `feat/ux-polish`.

## Goal

Make Leoposta feel rounder and smoother, like the Claude web and desktop apps
and other polished productivity tools, **without ever slowing work down**.
Motion must never delay an action or an input, and keyboard work must stay
instant.

## Research (short)

Anthropic has not published how the Claude apps do motion. What follows comes
from observing the apps and from public writing on polished productivity UIs.

- **Claude apps (observed).** Menus and popovers fade and grow in quickly
  (about 150 ms) from where you opened them. Dialogs fade in with a slight
  rise. Closing is immediate or very short. There is no motion on typing, on
  sending or on list navigation. The interface uses soft fills for hover and
  selection, and it shows content placeholders instead of spinners where the
  shape of the content is known. Focus rings show for keyboard use only.
- **Linear** (performance.dev, "How's Linear so fast?"): hover highlights and
  popovers *appear instantly* and *fade out* in 150 ms. Transitions are
  0.1–0.25 s. List items have no transitions. Only transform and opacity are
  animated, sometimes colour, never layout.
- **Emil Kowalski** (emilkowal.ski, "7 practical animation tips"; the
  `emilkowalski/skills` repo): UI motion stays under 300 ms, and 180 ms feels
  more responsive than 400 ms. Use ease-out for entering and leaving, never
  ease-in. The suggested curve is `cubic-bezier(0.23, 1, 0.32, 1)`. Press
  feedback is `scale(0.97)`. Do not animate keyboard-driven actions.
- **Apple Mail / Things / Superhuman:** a dragged mail shows as a small
  preview with a count badge, not a picture of the row. A selection follows
  the keyboard with no delay. Optimistic UI: the row leaves at once, and the
  server catches up.
- **Reduced motion:** honour `prefers-reduced-motion: reduce` by removing
  non-essential motion, not only by making it shorter.

## Decisions

Tokens live in `src/app.css` (`--motion-*`, `--ease-*`). The JS copy that
`Toast` needs lives in `src/lib/motion.ts`.

| What | Motion | Duration | Easing |
|---|---|---|---|
| Dialog / sheet panel (`.lp-dialog`): Compose, Settings, Move to, Outbox, Scheduled, contact and event editors, attachment preview, command palette | opacity 0→1, `translateY(6px) scale(.98)`→none | 160 ms | `cubic-bezier(.23,1,.32,1)` |
| Dialog scrim (`.lp-backdrop`) | opacity 0→1 | 160 ms | same |
| Context menu (`.lp-menu`) | opacity, `scale(.96)`→none from top-left | 120 ms | same |
| Toast in / out | slide up 12 px + fade / fade + 6 px down | 200 ms / 120 ms | same |
| Queued-mail badge | slide up 8 px + fade | 200 ms | same |
| Row and folder hover, list selection | **instant in**, fade out | 0 / 120 ms | same |
| Drop-target mailbox | instant fill + 1.5 px accent ring, icon `scale(1.18)` | 0 in / 120 ms out | same |
| Push buttons `:active` | `scale(.97)` | 100 ms | same |
| Loading list | 6 placeholder rows, pulse of 1.4 s; shown only after 250 ms | fade 160 ms | — |
| "Loading…" in the reading pane | shown only after 250 ms | fade 160 ms | — |

Exits are instant for dialogs and menus. They unmount at once and focus goes
back at once. Only the toast fades out. While it fades, it is no longer the
status: it has no `role`, no test id and `aria-hidden`.

### Drag preview (the example from the owner)

**Before.** The browser drew a snapshot of the whole 76 px tall list row (about
500 px wide). WebKitGTK (GTK 3 port, used by the desktop app) renders drag
images at the device pixel ratio, but it gives GTK the bitmap without its
scale. On a 2× or fractionally scaled screen the row therefore showed at
twice its size (about 1000 px wide) and was resampled. We measured this under
`GDK_SCALE=2` with real pointer drags in WebKitGTK 2.54.

**After** (`src/lib/dragImage.ts`). The drag image is a small DOM chip. It
contains a vector envelope (inline SVG), the subject (text, truncated to 56
characters) and, for a multi-selection, a count badge with a second card
peeking out behind it. The chip is positioned off screen while the drag runs
and is removed on `dragend` (or at the next drag). DOM and SVG are rasterised
by the engine at the device pixel ratio, so Chromium shows the chip crisp at
its real size. In WebKitGTK on HiDPI the chip gets `zoom: 1/dpr`. That cancels
the GTK doubling, so the chip shows at its real size there too (at 1×
resolution, because WebKitGTK gives us no other option). The rows that are
dragged are dimmed to 50 %.

Tested by: `src/__tests__/dragImage.test.ts`, the Playwright journey
`tests/e2e-real/polish.spec.ts` (the chip is the drag image and the mail moves
on the server, for a single message and for a multi-selection), and a real
pointer drag in WebKitGTK at `GDK_SCALE=2` in
`tests/desktop/run-desktop-smoke.sh` step 5 (the message leaves the list, the
mailbox highlights under the pointer, and the chip carries `zoom: 0.5`).

### Rules that keep it fast

- Only `transform` and `opacity` are animated. Background colours change
  only on the way out (fade) and never on the way in.
- No animation blocks input. Dialogs accept typing on their first frame (the
  e2e test types into the palette during its entrance).
- `prefers-reduced-motion: reduce`: the global rule in `app.css` sets all
  animation and transition durations to 0.01 ms. The design-system tokens drop
  to 1 ms. The toast leaves without a fade (`exitDuration()` returns 0).

## Deliberately not animated

- **Keyboard list navigation (j/k, arrows, Shift+arrows).** The highlight on
  the new row is instant (`transition-duration: 0s`, asserted in e2e). Only
  the old highlight fades.
- **Row removal after delete, archive or move.** The row goes at once.
  A collapse animation would move the next row under the pointer or the
  keyboard while the user acts again, and the list is virtualised (fixed row
  height). Linear does the same.
- **Switching messages in the reading pane.** There is no fade on the body.
  When reading with j/k, a fade on each message is a flicker. Instead, "Loading…"
  is held back for 250 ms, so a fast open never flashes it.
- **Dialog and menu exits.** These are instant. The user has already moved on.
- **Folder switches, search results, typing, sending.** No motion at all.
- No spring or bounce effects, no staggered list entrances, and no
  `transition: all` in new code.
