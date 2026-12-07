#!/usr/bin/env python3
"""Finds the app window in a screenshot of the test session: the bounding box
of the light window body (every channel >= 220 in the light theme, or the dark
theme's body colours with --dark) below GNOME Shell's top bar. The session's
wallpaper is a flat #c0bfbc and the shadow is darker than that, so neither
counts.

usage: locate.py SHOT.png [--dark]   -> prints "x0 y0 x1 y1" or exits 1
       locate.py SHOT.png --pixel X Y -> prints "r g b"
"""
import sys

from PIL import Image

img = Image.open(sys.argv[1]).convert('RGB')
if '--pixel' in sys.argv:
    i = sys.argv.index('--pixel')
    print(*img.getpixel((int(sys.argv[i + 1]), int(sys.argv[i + 2]))))
    sys.exit(0)
dark = '--dark' in sys.argv
w, h = img.size
px = img.load()


def body(c):
    r, g, b = c
    if dark:
        # libadwaita dark greys (#1d1d20 ... #36363a): neutral and dark.
        return max(r, g, b) <= 70 and max(r, g, b) - min(r, g, b) <= 8 and max(r, g, b) >= 20
    return min(r, g, b) >= 220


xs, ys = [], []
for y in range(40, h, 2):
    row = [x for x in range(0, w, 2) if body(px[x, y])]
    if len(row) > 40:
        xs += [row[0], row[-1]]
        ys.append(y)
if not ys:
    sys.exit(1)
print(min(xs), min(ys), max(xs), max(ys))
