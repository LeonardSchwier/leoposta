// Runs before the first paint: a classic, blocking script in <head>, ahead of
// the stylesheets and the app bundle (docs/design/native-ui.md §1.2, "no
// flash"). It sets the attributes the stylesheets key on, with the same
// rules as src/lib/shell.ts (which then takes over and keeps them current;
// src/__tests__/boot.test.ts keeps both in step). Without it the desktop
// window painted one frame in the browser skin, and WebKitGTK kept those
// opaque pixels in the transparent window corners.
(function () {
  try {
    var h = document.documentElement
    var s = window.__LEOPOSTA_SHELL__
    var desktop = !!s && typeof s === 'object' && (s.platform === 'linux' || s.platform === 'macos')
    var mm = function (q) { try { return window.matchMedia(q).matches } catch (e) { return false } }
    var platform
    if (desktop) {
      platform = s.platform === 'macos' ? 'macos' : 'gnome'
    } else {
      var forced = /[?&]platform=(gnome|macos)(?:&|$)/.exec(location.search || '')
      var ua = navigator.userAgent || ''
      var uad = navigator.userAgentData && navigator.userAgentData.platform
      platform = forced ? forced[1]
        : uad ? (uad === 'macOS' ? 'macos' : 'gnome')
        : /\b(iPhone|iPod)\b/.test(ua) ? 'gnome'
        : /Macintosh|Mac OS X/.test(ua) ? 'macos' : 'gnome'
    }
    var accents = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate']
    var states = ['normal', 'maximized', 'tiled', 'fullscreen', 'solid']
    h.setAttribute('data-platform', platform)
    h.setAttribute('data-shell', desktop ? 'desktop' : 'browser')
    h.setAttribute('data-color-scheme', (desktop ? s.colorScheme === 'dark' : mm('(prefers-color-scheme: dark)')) ? 'dark' : 'light')
    h.setAttribute('data-accent', desktop && accents.indexOf(s.accentName) >= 0 ? s.accentName : 'blue')
    if (desktop) h.setAttribute('data-window-state', states.indexOf(s.windowState) >= 0 ? s.windowState : 'normal')
  } catch (e) { /* the app sets them again on start */ }
})()
