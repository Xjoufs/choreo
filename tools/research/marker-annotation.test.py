import copy
import importlib.util
import uuid
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('marker_tool', Path(__file__).with_name('annotate-marker-layout.py'))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

class AnnotationTests(unittest.TestCase):
    def record(self):
        return {'id': 'fixture', 'expectedPeople': 2, 'imageSize': {'width': 1920, 'height': 1080},
                'points': [{'status': 'pending', 'x': None, 'y': None, 'reason': ''} for _ in range(2)],
                'source': 'unreviewed', 'confirmed': False, 'notes': ''}

    def test_canvas_roundtrip_and_letterbox(self):
        g = tool.fit_geometry(1920, 1080, 1000, 800)
        self.assertIsNone(tool.canvas_point(0, 0, 1920, 1080, g))
        self.assertEqual(tool.canvas_point(500, 400, 1920, 1080, g), {'x': 960.0, 'y': 540.0})

    def test_click_invisible_confirm_and_edit_invalidate(self):
        r = self.record()
        with self.assertRaises(ValueError): tool.confirm_record(r)
        tool.set_point(r, 0, {'x': 10, 'y': 20})
        with self.assertRaises(ValueError): tool.set_point(r, 1, None)
        tool.set_point(r, 1, None, 'occluded')
        tool.confirm_record(r)
        self.assertTrue(r['confirmed'])
        tool.set_point(r, 0, {'x': 20, 'y': 30})
        self.assertFalse(r['confirmed'])

    def test_invalid_point_is_transactional(self):
        r = self.record(); old = copy.deepcopy(r)
        with self.assertRaises(ValueError): tool.set_point(r, 0, {'x': -1, 'y': 20})
        self.assertEqual(old, r)
        with self.assertRaises(ValueError): tool.set_point(r, 0, {'x': float('nan'), 'y': 20})

    def test_reset_and_export_do_not_fabricate_or_overwrite(self):
        r = self.record(); tool.set_point(r, 0, {'x': 10, 'y': 20}); tool.reset_record(r)
        self.assertTrue(all(p['x'] is None for p in r['points']))
        directory = Path(__file__).resolve().parents[2] / '.tmp-tests' / 'marker-annotation-tests' / uuid.uuid4().hex
        directory.mkdir(parents=True)
        p = directory / 'test.json'; tool.write_new(p, {'testEvidenceOnly': True, 'records': [r]})
        with self.assertRaises(FileExistsError): tool.write_new(p, {})

if __name__ == '__main__':
    unittest.main()
