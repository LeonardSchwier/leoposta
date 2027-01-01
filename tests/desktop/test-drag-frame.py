import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

module = runpy.run_path(str(Path(__file__).with_name("webkit-smoke.py")))
Smoke = module["Smoke"]
GdkPixbuf = module["GdkPixbuf"]
measure = Smoke.on_drag_measure.__globals__
geometry = {"ghost": True, "title": dict(x=8, y=8, w=16, h=8),
            "reference": dict(x=8, y=24, w=16, h=8), "marker": dict(x=32, y=8, w=8, h=4)}


def frame(marker, contrast):
    image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, False, 8, 96, 80)
    image.fill(0x000000ff)
    for x in range(16, 48, 2):
        image.new_subpixbuf(x, 16, 1, 16).fill(contrast * 0x01010100 + 255)
        image.new_subpixbuf(x, 48, 1, 16).fill(0xffffffff)
    if marker is not None:
        image.new_subpixbuf(marker, 16, 8, 8).fill(0xff00ffff)
        image.new_subpixbuf(marker + 8, 16, 8, 8).fill(0x00ff00ff)
    return image


class DragFrame(unittest.TestCase):
    def setUp(self):
        self.smoke = s = Smoke.__new__(Smoke)
        s.phase, s.drag_stage, s.drag_sharpness = "drag", "measure", None
        s.args = SimpleNamespace(drag_scale=2, drag_screenshot=None)
        s.drag_plan, s.drag_proc, s.current, s.xdotool = None, None, ("drag", "Archive"), Mock()
        s.drag_nudges, s.drag_marker = 0, None
        s.win, s.finish, s.failures = Mock(), Mock(), []
        s.eval = Mock(side_effect=lambda js, cb: cb(True))
        s.win.get_scale_factor.return_value = 2
        s.win.get_window.return_value.get_origin.return_value = (True, 0, 0)
        s.drag_deadline = 115
        self.clock = Mock(return_value=100)
        patcher = patch.dict(measure, time=Mock(monotonic=self.clock), print=Mock())
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_double_scale_requires_both_gtk_and_webkit_before_any_input(self):
        s = self.smoke
        for gtk, dpr in ((2, 1), (1, 2), (1, 1), (2, None)):
            with self.subTest(gtk=gtk, dpr=dpr):
                s.drag_plan, s.finish, s.failures = None, Mock(), []
                s.win.get_scale_factor.return_value = gtk
                s.on_drag_prep(dict(ready=True, row=geometry["title"], folder=geometry["reference"], dpr=dpr))
                s.finish.assert_called_once_with(1, "drag")
                s.xdotool.assert_not_called()
                self.assertIn("scale", s.failures[0])

    def test_single_scale_drop_cannot_satisfy_double_scale_run(self):
        s = self.smoke
        s.phase, s.next_step = "expect-drag", Mock()
        s.on_drag_check(dict(done=True, highlighted=True, dpr=1,
                             images=[dict(cls="lp-drag-image", connected=True)]))
        s.finish.assert_called_once_with(1, "drag")
        s.next_step.assert_not_called()
        self.assertIn("scale", s.failures[0])

    def test_screenshot_is_the_first_clean_frame_after_removing_the_marker(self):
        s = self.smoke
        s.drag_plan = dict(row=(0, 0), folder=(1, 1))
        progress = dict(highlighted=True, active=True, dpr=2)
        marked, clean = frame(64, 255), frame(None, 255)
        capture = Mock(side_effect=[marked, marked, clean])
        with TemporaryDirectory() as tmp, patch.dict(measure, capture_root=capture):
            output = Path(tmp) / "drag.png"
            s.args.drag_screenshot = str(output)
            s.on_drag_measure(geometry)
            s.on_drag_progress(progress)
            s.xdotool.assert_not_called()
            self.assertFalse(output.exists())
            s.on_drag_progress(progress)
            s.xdotool.assert_called_once()
            self.assertEqual("xdotool mouseup 1", s.xdotool.call_args[0][-1])
            self.assertEqual(capture.call_count, 3)
            self.assertEqual(clean.get_pixels(), GdkPixbuf.Pixbuf.new_from_file(str(output)).get_pixels())
            s.finish.assert_not_called()

    def test_wait_for_the_chip_at_its_current_position_within_the_original_deadline(self):
        s = self.smoke
        s.on_drag_prep(dict(ready=True, row=geometry["title"], folder=geometry["reference"], dpr=2))
        self.assertEqual(s.drag_deadline, 115)
        for marker in (None, 48):
            s.drag_stage = "measure"
            self.clock.return_value += 6
            capture = Mock(return_value=frame(marker, 255))
            with patch.dict(measure, capture_root=capture, text_detail=Mock(return_value=1)):
                s.on_drag_measure(geometry)
                measure["text_detail"].assert_not_called()
            self.assertEqual(s.drag_stage, "travel")
            self.assertIsNone(s.drag_sharpness)
            self.assertEqual(s.drag_deadline, 115)
            s.finish.assert_not_called()
        self.clock.return_value = 116
        s.on_drag_progress({"highlighted": True, "dpr": 2})
        s.finish.assert_called_once_with(1, "drag")
        self.assertIn("drag stuck", s.failures[0])

    def test_presented_frame_is_measured_once_even_when_blurred(self):
        for contrast in (255, 128, 127, 0):
            with self.subTest(contrast=contrast):
                s = self.smoke
                s.drag_stage, s.drag_sharpness, s.failures, s.finish = "measure", None, [], Mock()
                capture = Mock(return_value=frame(64, contrast))
                detail = Mock(wraps=measure["text_detail"])
                with patch.dict(measure, capture_root=capture, text_detail=detail):
                    s.on_drag_measure(geometry)
                capture.assert_called_once_with()
                self.assertEqual(detail.call_count, 2)
                self.assertEqual(s.drag_sharpness, {"title": contrast / 2, "reference": 127.5})
                if contrast < 128:
                    s.finish.assert_called_once_with(1, "drag")
                    self.assertIn("blurred", s.failures[0])
                else:
                    s.finish.assert_not_called()
                    self.assertEqual(s.drag_stage, "travel")


if __name__ == "__main__":
    unittest.main()
