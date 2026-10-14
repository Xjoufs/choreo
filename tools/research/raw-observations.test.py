import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('raw_extract', Path(__file__).with_name('raw-observations.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RawExtractionTests(unittest.TestCase):
    def setUp(self):
        self.policy = dict(mandatoryOriginalVideo='C:/video/1341_raw.MP4', authorizedCaseDirectory='C:/case1-10',
                           cases=[dict(id='case1', file='case1.mp4', partition='development'),
                                  dict(id='case2', file='case2.mp4', partition='sealed')])

    def test_normal_development(self):
        self.assertEqual(module.authorize(self.policy, 'case1', 'C:/case1-10/case1.mp4'), 'development')

    def test_original(self):
        self.assertEqual(module.authorize(self.policy, '1341_raw', 'C:/video/1341_raw.MP4'), 'development')

    def test_sealed_never_loads(self):
        with self.assertRaises(ValueError):
            module.authorize(self.policy, 'case2', 'C:/case1-10/case2.mp4')

    def test_path_substitution(self):
        with self.assertRaises(ValueError):
            module.authorize(self.policy, 'case1', 'C:/case1-10/case2.mp4')

    def test_appearance_match_not_detection_index(self):
        row = dict(bbox=dict(x1=2, y1=3, x2=20, y2=40), confidence=0.8,
                   keypoints=[dict(index=5, x=8, y=9, score=.9)], detectionIndex=1)
        self.assertEqual(module.signature(row), module.signature(dict(row, detectionIndex=7)))
        self.assertNotEqual(module.signature(row), module.signature(dict(row, confidence=.7)))

    def test_small_crop_retained(self):
        self.assertEqual(module.crop_box(dict(x1=-1, y1=4.2, x2=2.1, y2=8.1), dict(width=10, height=10)), [0, 4, 3, 9])

    def test_invalid_crop_fails_not_fake_embedding(self):
        with self.assertRaises(ValueError):
            module.crop_box(dict(x1=12, y1=1, x2=15, y2=3), dict(width=10, height=10))


if __name__ == '__main__':
    unittest.main()
