#!/usr/bin/env python3
"""Real pointer and keyboard input through Mutter's RemoteDesktop D-Bus API, in
the PRIVATE session bus of tests/desktop/gnome-session.sh. Unlike xdotool, the
compositor itself sees this input, so window moves, resizes and the window
menu work on Wayland and on X11 (Xwayland) alike.

usage: input.py CMD...
  move:X,Y   pointer to X,Y (clamped to the top-left first, then relative)
  rel:DX,DY  relative move in 10 steps
  down | up  left button
  click | dbl | rclick | mclick
  esc        Escape key
  sleep:S
"""
import sys
import time

from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def call(path, iface, method, args=None):
    return bus.call_sync('org.gnome.Mutter.RemoteDesktop', path, iface, method, args, None, 0, 5000, None)


session = call('/org/gnome/Mutter/RemoteDesktop', 'org.gnome.Mutter.RemoteDesktop', 'CreateSession').unpack()[0]
S = 'org.gnome.Mutter.RemoteDesktop.Session'
call(session, S, 'Start')
BUTTONS = {'l': 272, 'r': 273, 'm': 274}  # BTN_LEFT, BTN_RIGHT, BTN_MIDDLE


def rel(dx, dy):
    call(session, S, 'NotifyPointerMotionRelative', GLib.Variant('(dd)', (float(dx), float(dy))))


def button(b, down):
    call(session, S, 'NotifyPointerButton', GLib.Variant('(ib)', (BUTTONS[b], down)))


def key(sym):
    for down in (True, False):
        call(session, S, 'NotifyKeyboardKeysym', GLib.Variant('(ub)', (sym, down)))


def move(x, y):
    for _ in range(4):
        rel(-4000, -4000)
    time.sleep(0.05)
    for _ in range(10):
        rel(x / 10, y / 10)
        time.sleep(0.01)


try:
    for c in sys.argv[1:]:
        if c.startswith('move:'):
            move(*map(float, c[5:].split(',')))
        elif c.startswith('rel:'):
            dx, dy = map(float, c[4:].split(','))
            for _ in range(10):
                rel(dx / 10, dy / 10)
                time.sleep(0.02)
        elif c == 'down':
            button('l', True)
        elif c == 'up':
            button('l', False)
        elif c in ('click', 'rclick', 'mclick'):
            b = {'click': 'l', 'rclick': 'r', 'mclick': 'm'}[c]
            button(b, True)
            time.sleep(0.05)
            button(b, False)
        elif c == 'dbl':
            for _ in range(2):
                button('l', True)
                time.sleep(0.04)
                button('l', False)
                time.sleep(0.08)
        elif c == 'esc':
            key(0xff1b)
        elif c.startswith('sleep:'):
            time.sleep(float(c[6:]))
        else:
            sys.exit(f'unknown command {c}')
        time.sleep(0.15)
finally:
    call(session, S, 'Stop')
