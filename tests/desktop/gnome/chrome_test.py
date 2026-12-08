#!/usr/bin/env python3
import argparse
import os
import re
import signal
import subprocess
import sys

from gi.repository import Gio, GLib
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
BIN = os.path.join(ROOT, 'src-tauri', 'target', 'release', 'leoposta')
OUT = os.path.join(ROOT, 'test-results', 'native-ui')
SCREEN_W, SCREEN_H = 1400, 900
TERMINATED = -signal.SIGTERM


class Failure(Exception):
    pass


def log(msg):
    print('[gnome-chrome] %s' % msg, flush=True)


def wait_until(check, seconds, what, interval_ms=100):
    found = {}
    loop = GLib.MainLoop()
    deadline = GLib.get_monotonic_time() + int(seconds * 1e6)

    def tick():
        value = check()
        if value:
            found['value'] = value
            loop.quit()
            return False
        if GLib.get_monotonic_time() >= deadline:
            loop.quit()
            return False
        return True

    if tick():
        GLib.timeout_add(interval_ms, tick)
        loop.run()
    if 'value' not in found:
        raise Failure('timed out after %ss waiting for %s' % (seconds, what))
    return found['value']


def read(path):
    try:
        with open(path, encoding='utf-8', errors='replace') as f:
            return f.read()
    except FileNotFoundError:
        return ''


def light_body(c):
    return min(c) >= 220


def dark_body(c):
    return 20 <= max(c) <= 70 and max(c) - min(c) <= 8


def body_box(img, body=light_body):
    px = img.load()
    w, h = img.size
    xs, ys = [], []
    for y in range(40, h, 2):
        row = [x for x in range(0, w, 2) if body(px[x, y][:3])]
        if len(row) > 40:
            xs += [row[0], row[-1]]
            ys.append(y)
    if not ys:
        return None
    return min(xs), min(ys), max(xs), max(ys)


def pixel(img, x, y):
    return img.getpixel((x, y))[:3]


class Shell:
    def __init__(self, session_dir):
        self.dir = session_dir
        self.log = os.path.join(session_dir, 'shell.log')
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        self.proc = None
        self.rd = None
        self.shots = 0

    def start(self):
        out = open(self.log, 'w')
        self.proc = subprocess.Popen(
            ['gnome-shell', '--headless', '--wayland', '--virtual-monitor', '%dx%d' % (SCREEN_W, SCREEN_H),
             '--wayland-display=wayland-leoposta', '--mode=leoposta-test'],
            stdout=out, stderr=subprocess.STDOUT)
        self.wait_name('org.gnome.Shell.Screenshot', 90)
        self.wait_name('org.gnome.Mutter.RemoteDesktop', 30)
        os.environ['WAYLAND_DISPLAY'] = 'wayland-leoposta'
        display = wait_until(lambda: (re.findall(r'Using public X11 display (:\d+)', read(self.log)) or [None])[-1],
                             30, 'the Xwayland display')
        os.environ['DISPLAY'] = display
        runtime = os.environ['XDG_RUNTIME_DIR']
        auth = wait_until(lambda: next((f for f in os.listdir(runtime) if f.startswith('.mutter-Xwaylandauth.')), None),
                          30, 'the Xwayland auth file')
        os.environ['XAUTHORITY'] = os.path.join(runtime, auth)
        self.bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
                           GLib.Variant('(su)', ('org.gnome.SettingsDaemon.MediaKeys', 4)), None, 0, -1, None)
        path = self.bus.call_sync('org.gnome.Mutter.RemoteDesktop', '/org/gnome/Mutter/RemoteDesktop',
                                  'org.gnome.Mutter.RemoteDesktop', 'CreateSession', None, None, 0, 5000, None).unpack()[0]
        self.rd = path
        self.rd_call('Start')
        wait_until(self.try_shot, 30, 'the screenshot permission')
        log('headless GNOME Shell up (Wayland wayland-leoposta, Xwayland %s)' % display)

    def wait_name(self, name, seconds):
        wait_until(lambda: self.bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                                              'NameHasOwner', GLib.Variant('(s)', (name,)), None, 0, -1, None).unpack()[0],
                   seconds, 'the bus name %s' % name)

    def stop(self):
        if self.rd:
            self.rd_call('Stop')
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(30)

    def rd_call(self, method, args=None):
        self.bus.call_sync('org.gnome.Mutter.RemoteDesktop', self.rd, 'org.gnome.Mutter.RemoteDesktop.Session',
                           method, args, None, 0, 5000, None)

    def try_shot(self):
        try:
            return self.shot(os.path.join(self.dir, 'probe.png'))
        except GLib.Error as e:
            if 'AccessDenied' in e.message:
                return None
            raise

    def shot(self, path=None):
        self.shots += 1
        path = path or os.path.join(self.dir, 'shot-%d.png' % self.shots)
        ok, _ = self.bus.call_sync('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot', 'org.gnome.Shell.Screenshot',
                                   'Screenshot', GLib.Variant('(bbs)', (False, False, path)), None, 0, 10000, None).unpack()
        if not ok:
            raise Failure('screenshot failed')
        return Image.open(path).convert('RGB')

    def rel(self, dx, dy, steps=10):
        for _ in range(steps):
            self.rd_call('NotifyPointerMotionRelative', GLib.Variant('(dd)', (dx / steps, dy / steps)))

    def move(self, x, y):
        self.rel(-8000, -8000, steps=4)
        self.rel(x, y)

    def button(self, which, down):
        code = {'left': 272, 'right': 273, 'middle': 274}[which]
        self.rd_call('NotifyPointerButton', GLib.Variant('(ib)', (code, down)))

    def click(self, x, y, which='left', count=1):
        self.move(x, y)
        for _ in range(count):
            self.button(which, True)
            self.button(which, False)

    def key(self, keysym):
        for down in (True, False):
            self.rd_call('NotifyKeyboardKeysym', GLib.Variant('(ub)', (keysym, down)))


class App:
    def __init__(self, shell, backend, session_dir):
        self.shell = shell
        self.backend = backend
        self.log_path = os.path.join(session_dir, 'app-%s.log' % backend)
        env = dict(os.environ, GDK_BACKEND=backend, WEBKIT_DISABLE_DMABUF_RENDERER='1', LEOPOSTA_GOA='off',
                   LEOPOSTA_GNUPG='off')
        self.proc = subprocess.Popen([BIN], env=env, stdout=open(self.log_path, 'w'), stderr=subprocess.STDOUT)

    def log_count(self, text):
        return read(self.log_path).count(text)

    def wait_log(self, text, count=1, seconds=30):
        wait_until(lambda: self.log_count(text) >= count, seconds, '%r in the app log (%s)' % (text, self.backend))

    def wait_screen(self, predicate, what, seconds=15, body=light_body):
        def check():
            img = self.shell.shot()
            box = body_box(img, body)
            return (img, box) if predicate(img, box) else None
        return wait_until(check, seconds, '%s (%s)' % (what, self.backend), interval_ms=200)

    def stop(self):
        self.proc.terminate()
        code = self.proc.wait(20)
        if code != TERMINATED:
            raise Failure('%s: the app exited with %s on SIGTERM' % (self.backend, code))


def near(a, b, tolerance):
    return abs(a - b) <= tolerance


def same(box, ref, tolerance=4):
    return box is not None and all(near(a, b, tolerance) for a, b in zip(box, ref))


def check_backend(shell, backend, session_dir):
    app = App(shell, backend, session_dir)
    try:
        app.wait_log('window opened')
        if 'portal=true scheme=light accent=blue composited=true' not in read(app.log_path):
            raise Failure('%s: appearance not read from the portal' % backend)
        img, (x0, y0, x1, y1) = app.wait_screen(lambda i, b: b is not None, 'the window body')
        img = app.wait_screen(lambda i, b: same(b, (x0, y0, x1, y1), 0), 'a settled window')[0]
        img.save(os.path.join(OUT, 'leoposta-%s-light.png' % backend))
        log('%s: window body at %d,%d - %d,%d' % (backend, x0, y0, x1, y1))
        if pixel(img, (x0 + x1) // 2, y0 - 6)[0] >= 0xc0:
            raise Failure('%s: no window shadow around the window' % backend)
        if pixel(img, x0 + 1, y0 + 1)[0] >= 220:
            raise Failure('%s: window corner is not rounded' % backend)
        log('%s: shadow and rounded corners: ok' % backend)

        def header_y(box):
            return box[1] + 23

        def maximize_x(box):
            return box[2] - 7 - 17 - 37

        def minimize_x(box):
            return box[2] - 7 - 17 - 74

        shell.click(maximize_x((x0, y0, x1, y1)), header_y((x0, y0, x1, y1)))
        app.wait_log('window state: maximized')
        img, mbox = app.wait_screen(lambda i, b: b is not None and near(b[0], 0, 4) and near(b[2], SCREEN_W - 2, 4),
                                    'a maximized window filling the screen')
        img.save(os.path.join(OUT, 'leoposta-%s-maximized.png' % backend))
        shell.click(maximize_x(mbox), header_y(mbox))
        app.wait_log('window state: normal')
        app.wait_screen(lambda i, b: same(b, (x0, y0, x1, y1)), 'the restored window')
        log('%s: maximize and restore buttons: ok' % backend)

        shell.click(x0 + 700, header_y((x0, y0, x1, y1)), count=2)
        app.wait_log('window state: maximized', 2)
        mbox = app.wait_screen(lambda i, b: b is not None and near(b[0], 0, 4), 'maximized by double click')[1]
        shell.click(x0 + 700, header_y(mbox), count=2)
        app.wait_log('window state: normal', 2)
        app.wait_screen(lambda i, b: same(b, (x0, y0, x1, y1)), 'restored by double click')
        log('%s: double click toggles maximize: ok' % backend)

        shell.move(x0 + 700, header_y((x0, y0, x1, y1)))
        shell.button('left', True)
        shell.rel(-6, -3)
        app.wait_log('window move started')
        shell.rel(-100, -40)
        shell.button('left', False)
        _, after = app.wait_screen(lambda i, b: b is not None and b[0] < x0 - 60, 'the moved window')
        dx, dy = after[0] - x0, after[1] - y0
        if not (-110 <= dx <= -80 and -48 <= dy <= -25):
            raise Failure('%s: drag moved the window by %d,%d, not about -106,-43' % (backend, dx, dy))
        _, after = app.wait_screen(lambda i, b: same(b, after, 0), 'a settled window after the drag')
        log('%s: header bar drag moves the window: ok' % backend)

        ax0, ay0, ax1, ay1 = after
        shell.move(ax0 - 8, (ay0 + ay1) // 2)
        shell.button('left', True)
        shell.rel(60, 0)
        shell.button('left', False)
        _, resized = app.wait_screen(lambda i, b: b is not None and near(b[0] - ax0, 60, 8) and near(b[2], ax1, 4),
                                     'the window resized from its left shadow margin')
        log('%s: resize from the shadow margin: ok' % backend)

        rx0, ry0, rx1, ry1 = resized
        shell.click(rx0 + 500, header_y(resized), which='right')
        img, _ = app.wait_screen(lambda i, b: pixel(i, rx0 + 560, ry0 + 83)[0] < 90, "Mutter's window menu")
        img.save(os.path.join(OUT, 'leoposta-%s-window-menu.png' % backend))
        shell.key(0xff1b)
        app.wait_screen(lambda i, b: pixel(i, rx0 + 560, ry0 + 83)[0] >= 200, 'the window menu closed')
        log('%s: right click opens the window menu: ok' % backend)

        subprocess.run(['gsettings', 'set', 'org.gnome.desktop.interface', 'color-scheme', 'prefer-dark'], check=True)
        img, _ = app.wait_screen(lambda i, b: b is not None, 'the dark style', body=dark_body)
        img.save(os.path.join(OUT, 'leoposta-%s-dark.png' % backend))
        subprocess.run(['gsettings', 'set', 'org.gnome.desktop.interface', 'color-scheme', 'default'], check=True)
        app.wait_screen(lambda i, b: same(b, resized), 'the light style again')
        log('%s: follows the dark style live: ok' % backend)

        shell.click(minimize_x(resized), header_y(resized))
        app.wait_screen(lambda i, b: b is None, 'the minimized window gone')
        log('%s: minimize: ok' % backend)
    finally:
        app.stop()


def reference_app(shell, session_dir):
    for scheme, name in (('default', 'light'), ('prefer-dark', 'dark')):
        subprocess.run(['gsettings', 'set', 'org.gnome.desktop.interface', 'color-scheme', scheme], check=True)
        proc = subprocess.Popen(['gnome-text-editor', '--standalone'], env=dict(os.environ, GDK_BACKEND='wayland'),
                                stdout=open(os.path.join(session_dir, 'text-editor.log'), 'w'), stderr=subprocess.STDOUT)
        body = light_body if name == 'light' else dark_body
        img = wait_until(lambda: (lambda i: i if body_box(i, body) else None)(shell.shot()), 30,
                         'GNOME Text Editor (%s)' % name, interval_ms=200)
        img.save(os.path.join(OUT, 'gnome-text-editor-%s.png' % name))
        proc.terminate()
        code = proc.wait(20)
        if code not in (0, TERMINATED):
            raise Failure('gnome-text-editor exited with %s' % code)


def settings():
    for key, value in (
        ('org.gnome.shell welcome-dialog-last-shown-version', "'999'"),
        ('org.gnome.desktop.background picture-uri', "''"),
        ('org.gnome.desktop.background picture-uri-dark', "''"),
        ('org.gnome.desktop.background picture-options', "'none'"),
        ('org.gnome.desktop.background primary-color', "'#c0bfbc'"),
        ('org.gnome.desktop.wm.preferences button-layout', "'appmenu:minimize,maximize,close'"),
        ('org.gnome.desktop.interface color-scheme', "'default'"),
    ):
        schema, k = key.split(' ')
        subprocess.run(['gsettings', 'set', schema, k, value], check=True)


def session(session_dir, backends):
    settings()
    shell = Shell(session_dir)
    try:
        shell.start()
        for backend in backends:
            check_backend(shell, backend, session_dir)
        reference_app(shell, session_dir)
    finally:
        shell.stop()
    log('PASS (screenshots in test-results/native-ui/)')


def solid(session_dir):
    log_path = os.path.join(session_dir, 'app-solid.log')
    env = dict(os.environ, GDK_BACKEND='x11', WEBKIT_DISABLE_DMABUF_RENDERER='1', LEOPOSTA_GOA='off', LEOPOSTA_GNUPG='off')
    proc = subprocess.Popen([BIN], env=env, stdout=open(log_path, 'w'), stderr=subprocess.STDOUT)
    try:
        wait_until(lambda: 'window opened' in read(log_path), 30, 'the window (Xvfb)')
        if 'portal=false scheme=light accent=blue composited=false' not in read(log_path):
            raise Failure('the Xvfb run did not use the no-compositor, no-portal path: %s' % read(log_path))
        path = os.path.join(OUT, 'solid-xvfb.png')

        def grab():
            subprocess.run(['import', '-window', 'root', path], check=True)
            img = Image.open(path).convert('RGB')
            box = body_box(img)
            return (img, box) if box and pixel(img, (box[0] + box[2]) // 2, box[1] + 23) != (0, 0, 0) else None
        img, (x0, y0, x1, y1) = wait_until(grab, 30, 'the window on Xvfb', interval_ms=300)
        for x, y in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
            if sum(pixel(img, x, y)) <= 300:
                raise Failure('black window corner at %d,%d without a compositor' % (x, y))
        log('solid (Xvfb, no compositor): square, no black corners: ok')
    finally:
        proc.terminate()
        code = proc.wait(20)
        if code != TERMINATED:
            raise Failure('the app exited with %s on SIGTERM (Xvfb)' % code)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=('session', 'solid'))
    ap.add_argument('--dir', required=True)
    ap.add_argument('--backends', default='wayland x11')
    args = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    try:
        if args.mode == 'session':
            session(args.dir, args.backends.split())
        else:
            solid(args.dir)
    except Failure as e:
        print('FAIL: %s' % e, file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
