# Measure the visible desktop drag preview

The desktop smoke moves a message to Archive using the actual pointer
on WebKitGTK at double scale. A run reported zero detail for the title
while the sidebar still measured 10.98. A DOM rectangle and a previously
highlighted folder do not establish which frame is on the X11 root
window. A later successful run does not explain the earlier image.

In tests/desktop/webkit-smoke.py require the selected folder to be the
current highlighted destination. Add a temporary, absolutely positioned
two-color mark in the preview's unused padding. It must move with the
preview, stay outside the title and sidebar measurements and accept no
pointer events. Wait for its colors at the measured position. Capture
one X11 frame and take both text samples from that same frame. Once it
contains the mark, enforce the existing sharpness ratio immediately.
Never choose a frame based on how sharp the text looks. The existing
15-second drag limit still applies while waiting. Remove the mark
before the final screenshot. Save the first frame where its pixels
have disappeared. Require both GTK and WebKit to report double scale
before dragging, during movement and after dropping. Application files
remain unchanged.

1. In tests/desktop/test-drag-frame.py supply a previous frame, a
   misplaced mark and matching frames with known title detail to the
   actual measurement callback. Include the timeout and verify that
   a visible but blurred title fails. Run the tests on the previous
   callback first.
2. In tests/desktop/webkit-smoke.py verify the active folder, locate
   the mark and read the complete screen once per frame. Crop by the
   current scale and window origin. Reject invalid or overlapping
   regions. Preserve the unmodified text detail measurement and all
   drop, cleanup, attachment, download and origin checks.
3. Run the focused tests inside tests/desktop/run-desktop-smoke.sh.
   Check the test suite with python3 -I tests/desktop/test-drag-frame.py.
   Exercise the full bundled stack and repeat with a cold X server.
4. Route a change to the Python measurement test through the desktop
   smoke in scripts/test-files.sh. In scripts/test-files.test.js check
   that a single changed test and a group of desktop files each start
   one run, and that failures reach CI. Exercise the real dispatcher,
   then complete all repository checks on the final revision.
