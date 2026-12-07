#!/usr/bin/env python3
"""Screenshot through org.gnome.Shell.Screenshot in the PRIVATE session bus of
tests/desktop/gnome-session.sh (never the user's own session).

GNOME Shell lets only a few well-known bus names take screenshots. In the
private bus nobody else owns them, so this script owns one of them.

usage: shot.py full OUT.png | area OUT.png X Y W H
"""
import sys
import time

from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION)
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName',
              GLib.Variant('(su)', ('org.gnome.SettingsDaemon.MediaKeys', 4)), None, 0, -1, None)
time.sleep(1)  # the shell learns the new owner asynchronously
mode, out = sys.argv[1], sys.argv[2]
if mode == 'full':
    method, args = 'Screenshot', GLib.Variant('(bbs)', (False, False, out))
else:
    x, y, w, h = map(int, sys.argv[3:7])
    method, args = 'ScreenshotArea', GLib.Variant('(iiiibs)', (x, y, w, h, False, out))
ok, _ = bus.call_sync('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot', 'org.gnome.Shell.Screenshot',
                      method, args, None, 0, 10000, None).unpack()
sys.exit(0 if ok else 1)
