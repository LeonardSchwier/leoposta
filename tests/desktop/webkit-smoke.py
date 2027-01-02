#!/usr/bin/env python3
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib, Gtk, WebKit2

CAPTURE_JS = r"""
(() => {
  if (window.__smoke) return;
  const s = window.__smoke = { errors: [] };
  const post = (kind, detail) => {
    const rec = { kind, detail: String(detail).slice(0, 2000), t: Math.round(performance.now()) };
    s.errors.push(rec);
    try { window.webkit.messageHandlers.smoke.postMessage(JSON.stringify(rec)); } catch (_) {}
  };
  addEventListener('error', (e) => {
    const t = e.target;
    if (t && t !== window && t.outerHTML) {
      // Resource-load error (<script src>, <link href>, <img>): no message,
      // only the element that failed.
      post('resource', t.outerHTML.slice(0, 500));
    } else {
      post('error', (e.message || 'error') + (e.filename ? ` at ${e.filename}:${e.lineno}:${e.colno}` : '') +
        (e.error && e.error.stack ? `\n${e.error.stack}` : ''));
    }
  }, true);
  addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    post('unhandledrejection', r && r.stack ? r.stack : (r && r.message) || String(r));
  });
  const origError = console.error.bind(console);
  console.error = (...args) => {
    post('console.error', args.map((a) => (a && a.stack) ? a.stack : (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
    origError(...args);
  };
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    const method = (init && init.method) || (input && input.method) || 'GET';
    try {
      const res = await origFetch(input, init);
      if (url.includes('/api/') && res.status >= 400) {
        let body = '';
        try { body = (await res.clone().text()).slice(0, 300); } catch (_) {}
        post('api', `${method} ${url} -> ${res.status} ${body}`);
      }
      return res;
    } catch (err) {
      if (url.includes('/api/') && !(err && err.name === 'AbortError')) post('api', `${method} ${url} failed: ${err}`);
      throw err;
    }
  };
})();
"""

PROBE_JS = r"""
(() => {
  const q = (sel) => { try { return document.querySelector(sel); } catch (_) { return null; } };
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
  const app = q('#app');
  return JSON.stringify({
    href: location.href,
    readyState: document.readyState,
    hasCapture: !!window.__smoke,
    errors: window.__smoke ? window.__smoke.errors : [],
    ready: !!q(%(wait)s),
    unstyled: links.filter((l) => !l.sheet).map((l) => l.outerHTML),
    appChildren: app ? app.childElementCount : -1,
    title: document.title,
  });
})()
"""

FIND_ROW_JS = r"""
(() => {
  const want = %(text)s;
  const rows = [...document.querySelectorAll('.message-row')];
  const row = rows.find((r) => r.textContent.includes(want));
  if (!row) return JSON.stringify({ found: false, rows: rows.map((r) => r.textContent.trim().slice(0, 80)) });
  row.click();
  return JSON.stringify({ found: true });
})()
"""

FIND_TEXT_JS = r"""
(() => {
  const want = %(text)s;
  const view = document.querySelector('.message-view');
  return JSON.stringify({ found: !!view && view.textContent.includes(want), view: view ? view.textContent.trim().slice(0, 200) : null });
})()
"""

OPEN_ATTACHMENT_JS = r"""
(() => {
  const want = %(text)s;
  if (document.querySelector('.preview-modal')) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return JSON.stringify({ found: false, closing: true });
  }
  const items = [...document.querySelectorAll('.attachment-item')];
  const item = items.find((i) => (i.querySelector('.att-name') || {}).textContent === want);
  if (!item) return JSON.stringify({ found: false, items: items.map((i) => i.textContent.trim().slice(0, 60)) });
  item.querySelector('.att-main').click();
  return JSON.stringify({ found: true });
})()
"""

DOWNLOAD_JS = r"""
(() => {
  const want = %(text)s;
  if (document.querySelector('.preview-modal')) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return JSON.stringify({ found: false, closing: true });
  }
  const items = [...document.querySelectorAll('.attachment-item')];
  const item = items.find((i) => (i.querySelector('.att-name') || {}).textContent === want);
  if (!item) return JSON.stringify({ found: false, items: items.map((i) => i.textContent.trim().slice(0, 60)) });
  item.querySelector('.att-download').click();
  return JSON.stringify({ found: true });
})()
"""

EXPECT_DOWNLOAD_JS = r"""
(() => {
  const want = %(text)s;
  const ask = document.querySelector('[role=dialog][aria-label="Save Attachment"]');
  if (ask) {
    const save = [...ask.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save');
    if (!ask.textContent.includes(want) || !save) return JSON.stringify({ found: false, view: ask.textContent.trim().slice(0, 200) });
    window.__askedSave = true;
    save.click();
    return JSON.stringify({ found: false, asked: true });
  }
  const calls = (window.__ipc || []).filter((c) => c.startsWith('save_download:')).map((c) => JSON.parse(c.slice('save_download:'.length)));
  const call = calls.find((c) => c.name === want);
  const toast = document.querySelector('[data-testid=toast]');
  const toastText = toast ? toast.textContent : '';
  return JSON.stringify({ found: !!window.__askedSave && !!call && toastText.includes('Saved') && toastText.includes(want), asked: !!window.__askedSave, data: call ? call.data : null, calls: calls.length, toast: toastText });
})()
"""

EXPECT_PDF_JS = r"""
(() => {
  const modal = document.querySelector('.preview-modal');
  if (!modal) return JSON.stringify({ found: false, view: 'no preview open' });
  const c = modal.querySelector('canvas.pdf-page');
  if (!c || !c.width) return JSON.stringify({ found: false, view: modal.textContent.trim().slice(0, 200) });
  const ctx = c.getContext('2d');
  const at = (x, y) => Array.from(ctx.getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data);
  const middle = at(0.5, 0.5), corner = at(0.02, 0.02);
  const dark = middle[0] < 40 && middle[3] > 200, white = corner[0] > 215 && corner[3] > 200;
  return JSON.stringify({ found: dark && white && !modal.querySelector('iframe'), view: 'canvas middle=' + middle + ' corner=' + corner });
})()
"""

DRAG_PREP_JS = r"""
(() => {
  const subject = %(subject)s, folder = %(folder)s;
  if (document.querySelector('.preview-modal')) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return JSON.stringify({ ready: false, why: 'closing preview' });
  }
  if (!window.__dragImages) {
    window.__dragImages = [];
    const orig = DataTransfer.prototype.setDragImage;
    DataTransfer.prototype.setDragImage = function (el, x, y) {
      window.__dragImages.push({ cls: el.className, text: el.textContent, zoom: el.style.zoom || '', connected: el.isConnected });
      return orig.call(this, el, x, y);
    };
    // Did the target mailbox light up under the pointer (dragover)?
    window.__dropHighlight = false;
    new MutationObserver(() => {
      if (document.querySelector('.sidebar .drop-target')) window.__dropHighlight = true;
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  const row = [...document.querySelectorAll('.message-row')].find((r) => r.textContent.includes(subject));
  const target = [...document.querySelectorAll('.sidebar .folder-item')]
    .find((b) => (b.querySelector('.folder-name') || {}).textContent === folder);
  if (!row || !target) return JSON.stringify({ ready: false, why: 'row ' + !!row + ' folder ' + !!target });
  window.__dragFolder = folder;
  const c = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; };
  return JSON.stringify({ ready: true, row: c(row), folder: c(target), dpr: window.devicePixelRatio });
})()
"""

DRAG_MEASURE_JS = r"""
(() => {
  const textRect = (el) => {
    if (!el || !el.firstChild) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const ghost = document.querySelector('.lp-drag-image--ghost');
  const inbox = [...document.querySelectorAll('.sidebar .folder-item .folder-name')].find((e) => e.textContent === 'Inbox');
  let marker = null;
  if (ghost && !ghost.hidden) {
    let mark = ghost.querySelector('[data-paint-check]');
    if (!mark) {
      mark = document.createElement('span');
      mark.dataset.paintCheck = '';
      mark.style.cssText = 'position:absolute;right:0;bottom:0;width:8px;height:4px;pointer-events:none;background:linear-gradient(to right,#f0f 50%,#0f0 50%)';
      ghost.appendChild(mark);
    }
    const r = mark.getBoundingClientRect();
    marker = {x:r.x, y:r.y, w:r.width, h:r.height};
  }
  return JSON.stringify({ ghost: !!ghost && !ghost.hidden, marker,
    title: textRect(ghost && ghost.querySelector('.lp-drag-image__title')), reference: textRect(inbox) });
})()
"""

DRAG_CHECK_JS = r"""
(() => {
  const subject = %(subject)s;
  const rowLeft = [...document.querySelectorAll('.message-row')].some((r) => r.textContent.includes(subject));
  const active = [...document.querySelectorAll('.sidebar .drop-target .folder-name')]
    .some((e) => e.textContent === window.__dragFolder);
  return JSON.stringify({ done: !rowLeft && (window.__dragImages || []).length > 0, rowLeft,
    images: window.__dragImages || [], active, highlighted: !!window.__dropHighlight, leftovers: document.querySelectorAll('.lp-drag-image').length,
    dpr: window.devicePixelRatio });
})()
"""

DOM_JS = r"""
(() => {
  const html = document.documentElement ? document.documentElement.outerHTML : '';
  return JSON.stringify({ head: (document.head || {}).outerHTML || '', body: document.body ? document.body.outerHTML.slice(0, 3000) : '(no body)', length: html.length });
})()
"""


SHELL_PAYLOAD = {
    "platform": "linux", "desktop": "gnome", "colorScheme": "light", "accentRgb": None,
    "accentName": "blue", "contrast": "normal", "reducedMotion": False,
    "font": {"family": "Adwaita Sans", "sizePt": 11, "textScale": 1},
    "monospaceFont": {"family": "Adwaita Mono", "sizePt": 11, "textScale": 1},
    "buttonLayout": {"start": [], "end": ["minimize", "maximize", "close"]},
    "titlebarActions": {"double": "toggle-maximize", "middle": "none", "right": "menu"},
    "overlayScrolling": True, "windowState": "normal", "windowControls": True, "focused": True,
}


def shell_script(origin):
    return ("if (location.origin === %s) { window.__LEOPOSTA_SHELL__ = %s; window.__ipc = [];"
            " window.__TAURI_INTERNALS__ = { invoke: (cmd, args) => {"
            " if (cmd === 'save_download') { window.__ipc.push('save_download:' + JSON.stringify({ name: args.name, data: args.data }));"
            " return Promise.resolve({ id: 0, name: args.name, folder: args.dir || '/tmp/leoposta-smoke/Downloads' }) }"
            " window.__ipc.push(cmd + ':' + (args && args.action));"
            " return Promise.resolve(true) } }; }") % (json.dumps(origin), json.dumps(SHELL_PAYLOAD))


SHELL_CHECK_JS = r"""
(() => {
  const h = document.documentElement
  const out = { shell: h.dataset.shell, platform: h.dataset.platform, ipc: (window.__ipc || []).slice() }
  const end = document.querySelector('[data-testid="window-controls-end"]')
  const bar = document.querySelector('header.main-headerbar')
  if (!end || !bar) return JSON.stringify({ ...out, found: false, why: 'no header bar / window controls yet' })
  out.buttons = [...end.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
  out.barHeight = Math.round(bar.getBoundingClientRect().height)
  const app = document.querySelector('.app')
  out.radius = getComputedStyle(app).borderTopLeftRadius
  out.bodyBg = getComputedStyle(document.body).backgroundColor
  out.scrollbarWidth = getComputedStyle(h).scrollbarWidth
  if (!window.__clicked) { window.__clicked = true; end.querySelector('[data-control="maximize"]').click() }
  out.found = out.shell === 'desktop' && out.platform === 'gnome'
    && JSON.stringify(out.buttons) === '["Minimize","Maximize","Close"]'
    && out.barHeight === 46 && out.radius === '15px' && out.bodyBg === 'rgba(0, 0, 0, 0)'
    && out.scrollbarWidth !== 'thin'
    && out.ipc.includes('window_action:probe') && out.ipc.includes('window_action:toggle-maximize')
  return JSON.stringify(out)
})()
"""


def token_script(origin, token):
    return "if (location.origin === %s) { window.__LEOPOSTA_DESKTOP_TOKEN__ = %s; }" % (
        json.dumps(origin), json.dumps(token))


def capture_root():
    with tempfile.NamedTemporaryFile(suffix=".png") as f:
        subprocess.run(["import", "-window", "root", f.name], check=True)
        return GdkPixbuf.Pixbuf.new_from_file(f.name)


def screen_rect(rect, ox, oy, scale):
    return (round((ox + rect["x"]) * scale), round((oy + rect["y"]) * scale),
            round(rect["w"] * scale), round(rect["h"] * scale))


def overlaps(a, b):
    x, y, w, h = a
    u, v, width, height = b
    return x < u + width and u < x + w and y < v + height and v < y + h


def painted(mark):
    px = mark.get_pixels()
    def color(x):
        i = mark.get_height() // 2 * mark.get_rowstride() + x * mark.get_n_channels()
        return tuple(px[i:i + 3])
    return color(mark.get_width() // 4) == (255, 0, 255) and color(3 * mark.get_width() // 4) == (0, 255, 0)


def text_detail(pixbuf):
    w, h, n, stride = pixbuf.get_width(), pixbuf.get_height(), pixbuf.get_n_channels(), pixbuf.get_rowstride()
    px = pixbuf.get_pixels()
    gray = lambda x, y: sum(px[y * stride + x * n + c] for c in range(3)) / 3
    total, count = 0.0, 0
    for by in range(0, h - 1, 2):
        for bx in range(0, w - 1, 2):
            block = [gray(bx, by), gray(bx + 1, by), gray(bx, by + 1), gray(bx + 1, by + 1)]
            mean = sum(block) / 4
            total += sum(abs(v - mean) for v in block) / 4
            count += 1
    return total / count if count else 0.0


class Smoke:
    def __init__(self, args):
        self.args = args
        self.errors = []
        self.failures = []
        self.status = None
        self.phase = "load"
        self.phase_deadline = None
        self.started = time.monotonic()
        self.last_probe = None
        self.ready_at = None
        self.steps = []
        if args.shell:
            self.steps.append(("shell", "header bar + window controls"))
        if args.click_text:
            self.steps.append(("click", args.click_text))
        if args.expect_text:
            self.steps.append(("expect", args.expect_text))
        for name in args.open_pdf or []:
            self.steps.append(("open-attachment", name))
            self.steps.append(("expect-pdf", name))
        if args.download:
            self.steps.append(("download", args.download))
            self.steps.append(("expect-download", args.download))
        if args.drag_to_folder:
            self.steps.append(("drag", args.drag_to_folder))
            self.steps.append(("expect-drag", args.drag_to_folder))
        self.drag_proc = None
        self.drag_plan = None
        self.drag_stage = None
        self.drag_deadline = None
        self.drag_nudges = 0
        self.drag_sharpness = None
        self.drag_marker = None

        ctx = WebKit2.WebContext.new_ephemeral()
        ctx.set_cache_model(WebKit2.CacheModel.DOCUMENT_VIEWER)
        ucm = WebKit2.UserContentManager()
        ucm.register_script_message_handler("smoke")
        ucm.connect("script-message-received::smoke", self.on_message)
        if args.token:
            origin = "/".join(args.url.split("/")[:3])
            ucm.add_script(WebKit2.UserScript.new(
                token_script(origin, args.token),
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.START, None, None))
        if args.shell:
            origin = "/".join(args.url.split("/")[:3])
            ucm.add_script(WebKit2.UserScript.new(
                shell_script(origin),
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.START, None, None))
        ucm.add_script(WebKit2.UserScript.new(
            CAPTURE_JS,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START, None, None))
        self.view = WebKit2.WebView(web_context=ctx, user_content_manager=ucm)
        settings = self.view.get_settings()
        settings.set_enable_write_console_messages_to_stdout(True)
        settings.set_enable_developer_extras(False)
        self.view.connect("load-failed", self.on_load_failed)
        self.view.connect("web-process-terminated", self.on_crash)
        self.win = Gtk.Window(title="leoposta webkit smoke")
        self.win.set_default_size(args.width, args.height)
        self.win.add(self.view)
        self.win.connect("destroy", lambda *_: self.finish(1, "window destroyed"))
        self.win.show_all()

    def on_message(self, _ucm, result):
        try:
            value = result.get_js_value().to_string()
            self.errors.append(json.loads(value))
        except Exception as exc:
            self.errors.append({"kind": "smoke", "detail": "bad message: %s" % exc})

    def on_load_failed(self, _view, _event, uri, error):
        if error.matches(WebKit2.NetworkError.quark(), WebKit2.NetworkError.CANCELLED):
            return False
        self.failures.append("main-frame load failed: %s (%s)" % (uri, error.message))
        self.finish(1, "load failed")
        return False

    def on_crash(self, _view, reason):
        self.failures.append("web process terminated: %s" % reason.value_nick)
        self.finish(1, "web process crashed")

    def eval(self, js, cb):
        def done(view, res):
            try:
                val = view.evaluate_javascript_finish(res)
                cb(json.loads(val.to_string()))
            except GLib.Error as exc:
                cb({"__error": exc.message})
        self.view.evaluate_javascript(js, -1, None, None, None, done)

    def tick(self):
        if self.status is not None:
            return False
        if time.monotonic() - self.started > self.args.timeout:
            self.failures.append("timed out after %ss in phase %r" % (self.args.timeout, self.phase))
            self.finish(1, "timeout")
            return False
        self.eval(PROBE_JS % {"wait": json.dumps(self.args.wait)}, self.on_probe)
        return True

    def on_probe(self, p):
        if self.status is not None:
            return
        if "__error" in p:
            return
        self.last_probe = p
        page_errors = p.get("errors") or []
        if page_errors and self.phase != "settle":
            self.phase = "settle"
            self.phase_deadline = time.monotonic() + 0.75
            return
        if self.phase == "settle":
            if time.monotonic() >= self.phase_deadline:
                self.finish(1 if page_errors else 0, "errors on page" if page_errors else "ok")
            return
        if self.phase == "load":
            if p.get("ready"):
                if p.get("unstyled"):
                    self.failures.append("stylesheet(s) not applied: %s" % p["unstyled"])
                    self.finish(1, "unstyled")
                    return
                self.ready_at = time.monotonic() - self.started
                print("[smoke] ready (%r) after %.2fs on %s" % (self.args.wait, self.ready_at, p.get("href")), flush=True)
                self.next_step()
            return
        if self.phase == "shell":
            self.eval(SHELL_CHECK_JS, self.on_shell)
            return
        if self.phase == "click":
            self.eval(FIND_ROW_JS % {"text": json.dumps(self.current[1])}, self.on_click)
            return
        if self.phase == "expect":
            self.eval(FIND_TEXT_JS % {"text": json.dumps(self.current[1])}, self.on_expect)
            return
        if self.phase == "open-attachment":
            self.eval(OPEN_ATTACHMENT_JS % {"text": json.dumps(self.current[1])}, self.on_click)
            return
        if self.phase == "expect-pdf":
            self.eval(EXPECT_PDF_JS, self.on_expect)
            return
        if self.phase == "download":
            self.eval(DOWNLOAD_JS % {"text": json.dumps(self.current[1])}, self.on_click)
            return
        if self.phase == "expect-download":
            self.eval(EXPECT_DOWNLOAD_JS % {"text": json.dumps(self.current[1])}, self.on_download)
            return
        if self.phase == "drag":
            if self.drag_plan is None:
                self.eval(DRAG_PREP_JS % {"subject": json.dumps(self.args.click_text), "folder": json.dumps(self.current[1])}, self.on_drag_prep)
            elif self.drag_proc is None or self.drag_proc.poll() is not None:
                self.eval(DRAG_CHECK_JS % {"subject": json.dumps(self.args.click_text)}, self.on_drag_progress)
            return
        if self.phase == "expect-drag":
            self.eval(DRAG_CHECK_JS % {"subject": json.dumps(self.args.click_text)}, self.on_drag_check)
            return
        if self.phase == "done":
            if time.monotonic() >= self.phase_deadline:
                self.snapshot_then_finish()

    def next_step(self):
        if self.steps:
            self.current = self.steps.pop(0)
            self.phase = self.current[0]
            print("[smoke] step: %s %r" % self.current, flush=True)
        else:
            self.phase = "done"
            self.phase_deadline = time.monotonic() + self.args.settle

    def on_download(self, r):
        if self.phase != "expect-download" or not r.get("found"):
            self.last_view = r
            return
        if r.get("data") != self.args.download_base64:
            self.failures.append("save_download got other bytes than the attachment: %d base64 chars, want %d" % (len(r.get("data") or ""), len(self.args.download_base64 or "")))
            self.finish(1, "download")
            return
        print("[smoke] download: save_download got the attachment byte for byte; toast %r" % r.get("toast"), flush=True)
        self.next_step()

    def on_click(self, r):
        if self.phase in ("click", "open-attachment", "download") and r.get("found"):
            self.next_step()
        else:
            self.last_rows = r.get("rows") or r.get("items")

    def on_shell(self, r):
        if self.phase == "shell" and r.get("found"):
            print("[smoke] shell: %s" % r, flush=True)
            self.next_step()
        else:
            self.last_view = r

    def on_expect(self, r):
        if self.phase in ("expect", "expect-pdf") and r.get("found"):
            self.next_step()
        else:
            self.last_view = r.get("view")

    def xdotool(self, *commands):
        self.drag_proc = subprocess.Popen(["sh", "-c", " && ".join(commands)])

    def drag_scale_matches(self, r):
        scale, dpr, expected = self.win.get_scale_factor(), r.get("dpr"), self.args.drag_scale
        if expected is None or scale == dpr == expected:
            return True
        self.failures.append("expected drag scale %d, got GTK %s and WebKit %s" % (expected, scale, dpr))
        self.finish(1, "drag")
        return False

    def on_drag_prep(self, r):
        if self.phase != "drag" or self.drag_plan is not None:
            return
        if not r.get("ready"):
            self.last_view = r.get("why")
            return
        if not self.drag_scale_matches(r):
            return
        scale = self.win.get_scale_factor()
        _, ox, oy = self.win.get_window().get_origin()
        dev = lambda pt: (int(round((ox + pt["x"]) * scale)), int(round((oy + pt["y"]) * scale)))
        (rx, ry), (fx, fy) = dev(r["row"]), dev(r["folder"])
        self.drag_plan = {"row": (rx, ry), "folder": (fx, fy)}
        print("[smoke] dragging row (%d,%d) -> %r (%d,%d), scale %d, dpr %s" % (rx, ry, self.current[1], fx, fy, scale, r.get("dpr")), flush=True)
        self.drag_stage = "start"
        self.drag_deadline = time.monotonic() + 15
        self.xdotool("xdotool mousemove %d %d" % (rx, ry), "xdotool mousedown 1",
                     *["xdotool mousemove %d %d" % (rx + 4 * i, ry - 4 * i) for i in range(1, 6)])

    def on_drag_progress(self, r):
        if self.phase != "drag" or self.drag_plan is None or (self.drag_proc is not None and self.drag_proc.poll() is None):
            return
        if time.monotonic() > self.drag_deadline:
            self.failures.append("drag stuck in stage %r: %s" % (self.drag_stage, r))
            self.finish(1, "drag")
            return
        (rx, ry), (fx, fy) = self.drag_plan["row"], self.drag_plan["folder"]
        wiggle = 2 if self.drag_nudges % 2 else -2
        if self.drag_stage == "start":
            if not r.get("images"):
                self.drag_nudges += 1
                self.xdotool("xdotool mousemove %d %d" % (rx + 24 + wiggle, ry - 24))
                return
            self.drag_stage = "travel"
            self.drag_nudges = 0
            self.xdotool(*["xdotool mousemove %d %d" % (rx + (fx - rx) * i // 12, ry + (fy - ry) * i // 12) for i in range(1, 13)])
            return
        if self.drag_stage == "travel":
            if not self.drag_scale_matches(r):
                return
            if not r.get("highlighted") or not r.get("active"):
                if self.drag_sharpness is not None:
                    self.failures.append("drag moved off the destination after the measurement")
                    self.finish(1, "drag")
                    return
                self.drag_nudges += 1
                self.xdotool("xdotool mousemove %d %d" % (fx + wiggle, fy))
                return
            if (r.get("dpr") or 1) > 1 and self.drag_sharpness is None:
                self.drag_stage = "measure"
                self.eval(DRAG_MEASURE_JS, self.on_drag_measure)
                return
            if self.args.drag_screenshot:
                try:
                    frame = capture_root()
                    if self.drag_marker and painted(frame.new_subpixbuf(*self.drag_marker)):
                        return
                    frame.savev(self.args.drag_screenshot, "png", [], [])
                except (GLib.Error, OSError, subprocess.SubprocessError) as exc:
                    self.failures.append("could not save the drag frame: %s" % exc)
                    self.finish(1, "drag")
                    return
            self.drag_stage = "drop"
            self.xdotool("xdotool mousemove %d %d" % (fx + 2, fy), "xdotool mouseup 1")
            return
        if self.drag_stage == "drop":
            self.drag_stage = "done"
            self.next_step()

    def on_drag_measure(self, m):
        if self.phase != "drag" or self.drag_stage != "measure":
            return
        if not m.get("ghost") or not m.get("title") or not m.get("reference") or not m.get("marker"):
            self.failures.append("no drag chip drawn in the page during the drag on a HiDPI screen: %s" % m)
            self.finish(1, "drag")
            return
        scale = self.win.get_scale_factor()
        _, ox, oy = self.win.get_window().get_origin()
        try:
            frame = capture_root()
        except (GLib.Error, OSError, subprocess.SubprocessError) as exc:
            self.failures.append("could not capture the drag frame: %s" % exc)
            self.finish(1, "drag")
            return
        marker, subject, inbox = rects = [screen_rect(m[key], ox, oy, scale) for key in ("marker", "title", "reference")]
        if any(x < 0 or y < 0 or w < 2 or h < 2 or x + w > frame.get_width() or y + h > frame.get_height()
               for x, y, w, h in rects) or overlaps(marker, subject) or overlaps(marker, inbox) or overlaps(subject, inbox):
            self.failures.append("invalid drag measurement areas: %s" % m)
            self.finish(1, "drag")
            return
        if not painted(frame.new_subpixbuf(*marker)):
            self.drag_stage = "travel"
            return
        self.drag_marker = marker
        title = text_detail(frame.new_subpixbuf(*subject))
        reference = text_detail(frame.new_subpixbuf(*inbox))
        self.drag_sharpness = {"title": round(title, 2), "reference": round(reference, 2)}
        print("[smoke] drag chip detail %.2f vs sidebar text %.2f (device px, scale %d)" % (title, reference, scale), flush=True)
        if reference <= 0 or title < 0.5 * reference:
            self.failures.append("the dragged chip is blurred: detail %.2f vs %.2f for sidebar text (a 1x bitmap blown up)" % (title, reference))
            self.finish(1, "drag")
            return
        self.eval("(() => { document.querySelector('.lp-drag-image--ghost [data-paint-check]').remove(); return 'true'; })()",
                  self.on_drag_marker_removed)

    def on_drag_marker_removed(self, removed):
        if removed is not True:
            self.failures.append("could not remove the drag preview marker")
            self.finish(1, "drag")
            return
        self.drag_stage = "travel"

    def on_drag_check(self, r):
        if self.phase != "expect-drag" or not r.get("done"):
            self.last_view = r
            return
        if self.drag_proc is not None and self.drag_proc.poll() is None:
            return
        if not self.drag_scale_matches(r):
            return
        imgs, dpr = r.get("images") or [], r.get("dpr") or 1
        problems = []
        if dpr > 1:
            if len(imgs) != 1 or imgs[0].get("cls") != "lp-drag-placeholder" or imgs[0].get("text"):
                problems.append("on HiDPI GTK must get the empty placeholder, not a bitmap of the chip: %s" % imgs)
            if self.drag_sharpness is None:
                problems.append("the in-page drag chip was never measured")
        elif len(imgs) != 1 or "lp-drag-image" not in imgs[0].get("cls", "") or not imgs[0].get("connected") or imgs[0].get("zoom"):
            problems.append("drag image was not the app's unzoomed chip: %s" % imgs)
        if not r.get("highlighted"):
            problems.append("the target mailbox never showed the drop highlight during dragover")
        if r.get("leftovers"):
            problems.append("%d drag chip(s) left in the document after the drop" % r["leftovers"])
        if problems:
            self.failures.extend(problems)
            self.finish(1, "drag")
            return
        print("[smoke] drag: message left the list; drop target highlighted: %s; drag image %s; chip sharpness %s" % (r.get("highlighted"), imgs[0], self.drag_sharpness), flush=True)
        self.next_step()

    def snapshot_then_finish(self):
        if self.phase == "snapshot":
            return
        self.phase = "snapshot"
        if not self.args.screenshot:
            self.finish(0, "ok")
            return

        def done(view, res):
            try:
                surface = view.get_snapshot_finish(res)
                surface.write_to_png(self.args.screenshot)
                print("[smoke] screenshot: %s" % self.args.screenshot, flush=True)
            except Exception as exc:
                print("[smoke] screenshot failed: %s" % exc, file=sys.stderr, flush=True)
            self.finish(0, "ok")
        self.view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, done)

    def finish(self, status, why):
        if self.status is not None:
            return
        self.status = status
        self.why = why
        if status != 0:
            self.eval(DOM_JS, self.on_dom)
            GLib.timeout_add(1500, Gtk.main_quit)
        else:
            Gtk.main_quit()

    def on_dom(self, d):
        self.dom = d
        Gtk.main_quit()

    def report(self):
        page_errors = (self.last_probe or {}).get("errors") or []
        seen = {json.dumps(e, sort_keys=True) for e in page_errors}
        for e in self.errors:
            if json.dumps(e, sort_keys=True) not in seen:
                page_errors.append(e)
        if self.status == 0 and not page_errors and not self.failures:
            print("[smoke] PASS %s (ready in %.2fs)" % (self.args.url, self.ready_at or 0), flush=True)
            return 0
        print("[smoke] FAIL %s: %s" % (self.args.url, getattr(self, "why", "?")), file=sys.stderr)
        for f in self.failures:
            print("  failure: %s" % f, file=sys.stderr)
        for e in page_errors:
            print("  %s: %s" % (e.get("kind"), e.get("detail")), file=sys.stderr)
        if getattr(self, "last_rows", None) is not None:
            print("  message rows seen: %s" % self.last_rows, file=sys.stderr)
        if getattr(self, "last_view", None) is not None:
            print("  reading pane: %s" % self.last_view, file=sys.stderr)
        p = self.last_probe or {}
        print("  last probe: href=%s readyState=%s capture=%s #app children=%s title=%r" % (
            p.get("href"), p.get("readyState"), p.get("hasCapture"), p.get("appChildren"), p.get("title")), file=sys.stderr)
        dom = getattr(self, "dom", None)
        if dom and "__error" not in dom:
            print("  <head>: %s" % dom.get("head", "")[:2000], file=sys.stderr)
            print("  <body>: %s" % dom.get("body", ""), file=sys.stderr)
        return 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url")
    ap.add_argument("--token", help="inject as window.__LEOPOSTA_DESKTOP_TOKEN__ (like the Tauri shell)")
    ap.add_argument("--shell", action="store_true",
                    help="inject the desktop shell's appearance payload and a recording IPC; check the GNOME header bar and window controls")
    ap.add_argument("--wait", default=".sidebar", help="CSS selector that means 'app is up' (default .sidebar)")
    ap.add_argument("--timeout", type=float, default=30.0)
    ap.add_argument("--settle", type=float, default=1.5, help="quiet seconds after the last step")
    ap.add_argument("--click-text", help="click the .message-row containing this text")
    ap.add_argument("--expect-text", help="then wait for this text in .message-view")
    ap.add_argument("--open-pdf", action="append", metavar="NAME",
                    help="then open this attachment and require PDF.js to draw its page (repeatable)")
    ap.add_argument("--download", metavar="NAME",
                    help="then press this attachment's Download button and require the desktop save_download call and the Saved toast")
    ap.add_argument("--download-base64", metavar="B64", help="the exact bytes --download must hand to save_download")
    ap.add_argument("--drag-to-folder", metavar="NAME",
                    help="then drag the --click-text row onto sidebar mailbox NAME with the real pointer (needs xdotool, X11)")
    ap.add_argument("--drag-screenshot", metavar="PNG", help="screen grab during that drag (needs ImageMagick import)")
    ap.add_argument("--drag-scale", type=int, choices=(1, 2), help="require this GTK scale and WebKit pixel ratio for the drag")
    ap.add_argument("--screenshot", help="write a PNG of the window on success")
    ap.add_argument("--width", type=int, default=1180)
    ap.add_argument("--height", type=int, default=780)
    args = ap.parse_args()

    if args.drag_to_folder and not args.click_text:
        ap.error("--drag-to-folder needs --click-text (the row to drag)")
    if args.drag_to_folder and not shutil.which("xdotool"):
        print("[smoke] --drag-to-folder needs xdotool", file=sys.stderr)
        return 2
    if not Gtk.init_check(sys.argv)[0]:
        print("[smoke] cannot open a display (run under xvfb-run -a?)", file=sys.stderr)
        return 2
    smoke = Smoke(args)
    smoke.view.load_uri(args.url)
    GLib.timeout_add(200, smoke.tick)
    Gtk.main()
    return smoke.report()


if __name__ == "__main__":
    sys.exit(main())
