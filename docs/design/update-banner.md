# "Updated, restart" banner

Agreed with the owner on 2026-12-09: after the nightly update the app says
that a new version is installed and offers to restart into it.

## Desktop app
- The nightly `scripts/auto-update.sh` installs a new build into
  `~/.local/lib/leoposta/<rev>` and points `current` at it; the running app
  stays on its own `<rev>`.
- `GET /api/version` (backend) returns `{ running, installed }`: `running` is
  the `<rev>` folder the backend runs from, `installed` the target of
  `current` (a plain revision name only). Outside that layout (a checkout,
  the PWA server) both are empty, so nothing is shown.
- The app asks when its window gets focus or becomes visible, at most every
  ten minutes (no timers). When `running` and `installed` differ:
  banner "Leoposta has been updated. Restart to use the new version." with
  **Restart** and **Later**.
- **Restart** calls the shell command `relaunch`: it starts
  `<lib>/current/bin/leoposta` (found from the running executable, detached
  in its own session) and exits; the exit handler stops the old backend.
  If the app is not in the installed layout the banner says to close and
  start it again.
- **Later** hides the banner until a newer version is installed.

## Browser (PWA)
- The service worker is registered by the app (`virtual:pwa-register`)
  instead of the injected script. When a new version is waiting
  (`onNeedRefresh`): banner "A new version of Leoposta is ready." with
  **Reload** (activates the new worker and reloads) and **Later**. Focus and
  visibility ask the registration for an update, at most every ten minutes.
