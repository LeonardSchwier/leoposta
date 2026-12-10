#!/usr/bin/env python3
import argparse
import copy
import importlib.util
import json
import os
import sys
import time

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("smoke", os.path.join(HERE, "webkit-smoke.py"))
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def shell_script(origin, dark):
    payload = copy.deepcopy(smoke.SHELL_PAYLOAD)
    payload["colorScheme"] = "dark" if dark else "light"
    return ("if (location.origin === %s) { window.__LEOPOSTA_SHELL__ = %s; window.__ipc = [];"
            " window.__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(true) }; }") % (json.dumps(origin), json.dumps(payload))


class Shots:
    def __init__(self, args, steps):
        self.args = args
        self.steps = steps
        self.index = 0
        self.failed = None
        origin = "/".join(args.url.split("/")[:3])
        ctx = WebKit2.WebContext.new_ephemeral()
        ucm = WebKit2.UserContentManager()
        for script in (smoke.token_script(origin, args.token), shell_script(origin, args.dark)):
            ucm.add_script(WebKit2.UserScript.new(script, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
        self.view = WebKit2.WebView(web_context=ctx, user_content_manager=ucm)
        settings = self.view.get_settings()
        settings.set_enable_developer_extras(False)
        if args.dark:
            Gtk.Settings.get_default().set_property("gtk-application-prefer-dark-theme", True)
        self.win = Gtk.Window(title="Leoposta")
        self.win.set_default_size(args.width, args.height)
        self.win.add(self.view)
        self.win.show_all()
        self.view.load_uri(args.url)
        self.started = time.monotonic()
        GLib.timeout_add(300, self.tick)

    def eval(self, js, cb):
        def done(view, res):
            try:
                cb(json.loads(view.evaluate_javascript_finish(res).to_string()))
            except Exception as exc:
                cb({"__error": str(exc)})
        self.view.evaluate_javascript("JSON.stringify((() => { %s })())" % js, -1, None, None, None, done)

    def fail(self, why):
        self.failed = why
        print("[shots] FAIL: %s" % why, file=sys.stderr, flush=True)
        Gtk.main_quit()

    def tick(self):
        if self.failed:
            return False
        if self.index >= len(self.steps):
            Gtk.main_quit()
            return False
        step = self.steps[self.index]
        waited = time.monotonic() - self.started
        if waited > step.get("timeout", 20):
            self.fail("step %d (%s) timed out" % (self.index, step.get("name", "?")))
            return False
        if not step.get("_ran"):
            step["_ran"] = True
            self.eval(step.get("js", "return true"), lambda r: None)
            return True
        self.eval("return !!(%s)" % step.get("until", "true"), lambda ok: self.after(step, ok))
        return True

    def after(self, step, ok):
        if ok is not True or step.get("_shot"):
            return
        step["_shot"] = True
        if "shot" not in step:
            self.index += 1
            self.started = time.monotonic()
            return

        def snap():
            def done(view, res):
                try:
                    view.get_snapshot_finish(res).write_to_png(os.path.join(self.args.out, step["shot"]))
                    print("[shots] %s" % step["shot"], flush=True)
                except Exception as exc:
                    self.fail("snapshot %s: %s" % (step["shot"], exc))
                    return
                self.index += 1
                self.started = time.monotonic()
            self.view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, done)
            return False
        GLib.timeout_add(int(step.get("settle", 0.8) * 1000), snap)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--token", required=True)
    ap.add_argument("--steps", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--dark", action="store_true")
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=800)
    args = ap.parse_args()
    steps = json.load(open(args.steps))
    os.makedirs(args.out, exist_ok=True)
    shots = Shots(args, steps)
    Gtk.main()
    return 1 if shots.failed or shots.index < len(steps) else 0


if __name__ == "__main__":
    sys.exit(main())
