"""稀疏标注界面显示层（缩放、去掉虚影小字）的测试：纯函数 + 假画布，不开 Tk 窗口。"""
import types
import unittest

from PIL import Image

import sparse_annotate as sa
import sparse_annotate_view as sv

VIEW = (200, 100)


class ZoomMathTests(unittest.TestCase):
    def test_wheel_notches_scale_and_clamp(self):
        self.assertAlmostEqual(sv.zoom_after(1.0, 120), 1.25)
        self.assertAlmostEqual(sv.zoom_after(1.0, 240), 1.5625)
        self.assertEqual(sv.zoom_after(1.0, -120), 1.0)
        self.assertEqual(sv.zoom_after(7.9, 1200), sv.ZOOM_MAX)

    def test_offset_stays_inside_zoomed_image(self):
        self.assertEqual(sv.clamp_offset(VIEW, 1.0, (30, 40)), (0.0, 0.0))
        self.assertEqual(sv.clamp_offset(VIEW, 2.0, (500, -5)), (200.0, 0.0))
        self.assertEqual(sv.clamp_offset(VIEW, 2.0, (50, 60)), (50.0, 60.0))

    def test_zoom_keeps_point_under_cursor(self):
        before = sv.canvas_to_norm(VIEW, 1.5, (40, 20), (120, 30))
        offset = sv.zoom_about(VIEW, 1.5, 3.0, (40, 20), (120, 30))
        after = sv.canvas_to_norm(VIEW, 3.0, offset, (120, 30))
        self.assertAlmostEqual(before[0], after[0])
        self.assertAlmostEqual(before[1], after[1])

    def test_zoom_about_clamps_at_edges(self):
        self.assertEqual(sv.zoom_about(VIEW, 1.0, 2.0, (0, 0), (0, 0)), (0.0, 0.0))
        self.assertEqual(sv.zoom_about(VIEW, 2.0, 1.0, (150, 80), (10, 10)), (0.0, 0.0))

    def test_canvas_and_norm_round_trip_and_clamp(self):
        norm = sv.canvas_to_norm(VIEW, 2.0, (100, 50), (50, 25))
        self.assertEqual(norm, [0.375, 0.375])
        self.assertEqual(sv.norm_to_canvas(VIEW, 2.0, (100, 50), norm), (50.0, 25.0))
        self.assertEqual(sv.canvas_to_norm(VIEW, 1.0, (0, 0), (-5, 500)), [0.0, 1.0])

    def test_source_crop_is_visible_part_of_source(self):
        self.assertEqual(sv.source_crop((2000, 1000), VIEW, 1.0, (0, 0)), (0.0, 0.0, 2000.0, 1000.0))
        self.assertEqual(sv.source_crop((2000, 1000), VIEW, 2.0, (200, 100)), (1000.0, 500.0, 2000.0, 1000.0))


class GhostTests(unittest.TestCase):
    def test_only_current_dancer_previous_visible_point(self):
        previous = {'dancers': {'1': {'state': 'visible', 'point_xy_norm': [0.1, 0.2]},
                                '2': {'state': 'visible', 'point_xy_norm': [0.3, 0.4]},
                                '3': {'state': 'occluded', 'point_xy_norm': None}}}
        self.assertEqual(sv.ghost_marks(previous, 2), [[0.3, 0.4]])
        self.assertEqual(sv.ghost_marks(previous, 3), [])
        self.assertEqual(sv.ghost_marks(None, 1), [])


class FakeCanvas:
    def __init__(self, width=200, height=120):
        self.size, self.calls = (width, height), []

    def __getitem__(self, key):
        return '0'

    def winfo_width(self):
        return self.size[0]

    def winfo_height(self):
        return self.size[1]

    def delete(self, *args):
        self.calls.append(('delete',) + args)

    def __getattr__(self, name):
        if name.startswith('create_'):
            return lambda *args, **kwargs: self.calls.append((name, args, kwargs))
        raise AttributeError(name)


def make_app(zoom=1.0, offset=(0.0, 0.0)):
    truth = sa.new_truth('studio-XX', 'a' * 64, [400, 200], 2, 0.0, 10.0, detection_hz=10)
    sa.set_dancer(truth, 0.0, 1, 'visible', [0.25, 0.5], [100, 100])
    sa.set_dancer(truth, 0.0, 2, 'visible', [0.75, 0.5], [300, 100])
    app = object.__new__(sv.ViewApp)
    app.truth, app.index, app.dancer = truth, 1, 2
    app.image_size = [400, 200]
    app.current_image = Image.new('RGB', (400, 200))
    app.canvas = FakeCanvas()
    app.ImageTk = types.SimpleNamespace(PhotoImage=lambda image: image)
    app.show_reference, app.reference = False, None
    app.zoom, app.view_offset = zoom, offset
    return app


class DrawTests(unittest.TestCase):
    def test_ghost_has_no_text_and_only_current_dancer(self):
        app = make_app()
        app.draw_canvas()
        texts = [c for c in app.canvas.calls if c[0] == 'create_text']
        self.assertEqual(texts, [])
        ovals = [c for c in app.canvas.calls if c[0] == 'create_oval']
        self.assertEqual(len(ovals), 1)
        x1, y1, x2, y2 = ovals[0][1]
        self.assertAlmostEqual((x1 + x2) / 2, 150.0)
        self.assertAlmostEqual((y1 + y2) / 2, 50.0)

    def test_zoomed_draw_crops_source_and_places_marks(self):
        app = make_app(zoom=2.0, offset=(100.0, 50.0))
        app.draw_canvas()
        self.assertEqual(app.display, (400, 200))
        image = [c for c in app.canvas.calls if c[0] == 'create_image'][0][2]['image']
        self.assertEqual(image.size, (200, 100))
        ovals = [c for c in app.canvas.calls if c[0] == 'create_oval']
        x1, y1, x2, y2 = ovals[0][1]
        self.assertAlmostEqual((x1 + x2) / 2, 200.0)
        self.assertAlmostEqual((y1 + y2) / 2, 50.0)

    def test_click_under_zoom_records_source_position(self):
        app = make_app(zoom=2.0, offset=(100.0, 50.0))
        app.draw_canvas()
        app.history, app.anchor_index = [], -1
        app.advance = app.autosave = lambda: None
        app.index, app.dancer = 1, 1
        app.click(types.SimpleNamespace(x=50, y=25))
        entry = app.truth['checkpoints'][1]['dancers']['1']
        self.assertEqual(entry['point_xy_norm'], [0.375, 0.375])
        self.assertEqual(entry['point_xy_px'], [150.0, 75.0])


if __name__ == '__main__':
    unittest.main()
