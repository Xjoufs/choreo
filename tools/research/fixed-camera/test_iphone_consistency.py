import json
import tempfile
import unittest
from pathlib import Path

import iphone_consistency as ic

FIXTURE = Path(__file__).parent / 'fixtures' / 'iphone-export-sample.json'


class ConsistencyTests(unittest.TestCase):
    def test_fixture_pairs_by_pts_and_scores_identical_boxes(self):
        iphone_frames, size = ic.load_iphone_frames(FIXTURE)
        self.assertEqual(len(iphone_frames), 2)
        self.assertEqual(size, [1920, 1080])

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'desktop.json'
            payload = {'frames': [
                {'pts': frame['pts'], 'frame_index': index, 'detections': [
                    {'bbox': box, 'score': conf, 'keypoints': kp}
                    for box, conf, kp in zip(frame['boxes_px'], frame['confidences'], frame['keypoints_px'])
                ]}
                for index, frame in enumerate(iphone_frames)
            ]}
            path.write_text(json.dumps(payload), encoding='utf-8')
            desktop_frames = ic.load_desktop_frames(path)

        pairs = ic.pair_frames(iphone_frames, desktop_frames, 10)
        self.assertEqual(len(pairs), 2)
        report = ic.aggregate(pairs)
        self.assertEqual(report['box_count_match_rate'], 1.0)
        self.assertEqual(report['iou_median'], 1.0)
        self.assertEqual(report['confidence_diff_median'], 0.0)
        self.assertEqual(report['keypoint_mean_px'], 0.0)

    def test_frames_outside_tolerance_are_not_paired(self):
        iphone_frames, _ = ic.load_iphone_frames(FIXTURE)
        desktop_frames = [{'pts': 99.0, 'source_frame_index': 0, 'boxes_px': [],
                           'confidences': [], 'keypoints_px': []}]
        self.assertEqual(ic.pair_frames(iphone_frames, desktop_frames, 10), [])

    def test_mismatched_box_counts_lower_the_rate(self):
        iphone_frames, _ = ic.load_iphone_frames(FIXTURE)
        desktop_frames = [{'pts': frame['pts'], 'source_frame_index': 0,
                           'boxes_px': frame['boxes_px'][:1], 'confidences': frame['confidences'][:1],
                           'keypoints_px': frame['keypoints_px'][:1]}
                          for frame in iphone_frames]
        report = ic.aggregate(ic.pair_frames(iphone_frames, desktop_frames, 10))
        self.assertEqual(report['box_count_match_rate'], 0.0)


class LoaderStrictnessTests(unittest.TestCase):
    """缺时间戳/bbox 维/置信度必须报错，不得静默补 0.0（PLAN 06:35 第 3 项 ii）。"""

    def write(self, payload):
        handle = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8')
        handle.write(json.dumps(payload))
        handle.close()
        self.addCleanup(lambda: Path(handle.name).unlink(missing_ok=True))
        return handle.name

    def iphone(self, frame):
        return self.write({'autoAnalysis': {'frames': [frame]}})

    def desktop(self, frame):
        return self.write({'frames': [frame]})

    def test_iphone_frame_without_timestamp_is_rejected(self):
        path = self.iphone({'imageSize': {'width': 1920, 'height': 1080}, 'persons': []})
        with self.assertRaisesRegex(ValueError, 'timestamp/pts'):
            ic.load_iphone_frames(path)

    def test_iphone_frame_without_image_size_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'persons': []})
        with self.assertRaisesRegex(ValueError, 'imageSize'):
            ic.load_iphone_frames(path)

    def test_iphone_bbox_missing_dimension_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0}, 'confidence': 0.9}]})
        with self.assertRaisesRegex(ValueError, 'bbox 缺 x2/y2'):
            ic.load_iphone_frames(path)

    def test_iphone_person_without_confidence_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0, 'x2': 3.0, 'y2': 4.0}}]})
        with self.assertRaisesRegex(ValueError, 'confidence'):
            ic.load_iphone_frames(path)

    def test_iphone_keypoint_without_coordinate_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0, 'x2': 3.0, 'y2': 4.0},
                                         'confidence': 0.9,
                                         'keypoints': [{'x': 5.0, 'y': 6.0}, {'x': 7.0}]}]})
        with self.assertRaisesRegex(ValueError, '第 1 个关键点缺 y'):
            ic.load_iphone_frames(path)

    def test_desktop_frame_without_pts_is_rejected(self):
        path = self.desktop({'detections': []})
        with self.assertRaisesRegex(ValueError, 'pts'):
            ic.load_desktop_frames(path)

    def test_desktop_bbox_with_wrong_length_is_rejected(self):
        path = self.desktop({'pts': 0.0, 'detections': [{'bbox': [1.0, 2.0, 3.0], 'score': 0.5}]})
        with self.assertRaisesRegex(ValueError, 'bbox 不是 4 个数'):
            ic.load_desktop_frames(path)

    def test_desktop_detection_without_score_is_rejected(self):
        path = self.desktop({'pts': 0.0, 'detections': [
            {'bbox': [1.0, 2.0, 3.0, 4.0], 'keypoints': []}]})
        with self.assertRaisesRegex(ValueError, 'score'):
            ic.load_desktop_frames(path)


if __name__ == '__main__':
    unittest.main()
