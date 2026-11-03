import json
import tempfile
import unittest
from pathlib import Path

import iphone_consistency as ic

FIXTURE = Path(__file__).parent / 'fixtures' / 'iphone-export-sample.json'


class ConsistencyTests(unittest.TestCase):
    def test_fixture_pairs_by_pts_and_scores_identical_boxes(self):
        iphone_frames, size = ic.load_iphone_frames(FIXTURE, source='persons')
        self.assertEqual(len(iphone_frames), 2)
        self.assertEqual(size, [1920, 1080])

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'desktop.json'
            payload = {'frames': [
                {'pts': frame['pts'], 'frame_index': index, 'detections': [
                    {'bbox': box, 'score': conf,
                     'keypoints': [[*kp.get(n, (0.0, 0.0)), 0.9] for n in ic.COCO_KEYPOINTS]}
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
        iphone_frames, _ = ic.load_iphone_frames(FIXTURE, source='persons')
        desktop_frames = [{'pts': 99.0, 'source_frame_index': 0, 'boxes_px': [],
                           'confidences': [], 'keypoints_px': []}]
        self.assertEqual(ic.pair_frames(iphone_frames, desktop_frames, 10), [])

    def test_mismatched_box_counts_lower_the_rate(self):
        iphone_frames, _ = ic.load_iphone_frames(FIXTURE, source='persons')
        desktop_frames = [{'pts': frame['pts'], 'source_frame_index': 0,
                           'boxes_px': frame['boxes_px'][:1], 'confidences': frame['confidences'][:1],
                           'keypoints_px': frame['keypoints_px'][:1]}
                          for frame in iphone_frames]
        report = ic.aggregate(ic.pair_frames(iphone_frames, desktop_frames, 10))
        self.assertEqual(report['box_count_match_rate'], 0.0)


def _candidate(box, conf, keypoints=()):
    return {'bbox': dict(zip(('x1', 'y1', 'x2', 'y2'), box)), 'confidence': conf,
            'keypoints': [{'name': n, 'x': x, 'y': y, 'score': 0.9} for n, x, y in keypoints]}


def _coco_row(named):
    """桌面缓存的关键点是 COCO 17 点顺序的 [x, y, score]；未给的点放在远处。"""
    return [[*named.get(name, (5000.0, 5000.0)), 0.9] for name in ic.COCO_KEYPOINTS]


class SameSourceTests(unittest.TestCase):
    """iPhone 侧必须拿检测器原始候选、按桌面缓存同一置信度下限比较，关键点按名字对齐。"""

    def write(self, payload):
        handle = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8')
        handle.write(json.dumps(payload))
        handle.close()
        self.addCleanup(lambda: Path(handle.name).unlink(missing_ok=True))
        return handle.name

    def setUp(self):
        box_a, box_b = [100.0, 100.0, 300.0, 700.0], [900.0, 100.0, 1100.0, 700.0]
        shoulders = (('left_shoulder', 150.0, 200.0), ('right_shoulder', 250.0, 200.0))
        self.iphone = self.write({'autoAnalysis': {'frames': [{
            'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
            # 跟踪后的 persons：含一个 confidence 0 的预测框，不是检测器输出
            'persons': [{'bbox': dict(zip(('x1', 'y1', 'x2', 'y2'), box_a)), 'confidence': 0.9},
                        {'bbox': {'x1': 1500, 'y1': 100, 'x2': 1700, 'y2': 700}, 'confidence': 0.0}],
            'detectionCandidates': [_candidate(box_a, 0.9, shoulders), _candidate(box_b, 0.8),
                                    _candidate([1800.0, 10.0, 1900.0, 90.0], 0.05)],
        }]}})
        self.desktop = self.write({
            'contract': {'detector': {'confidence': 0.1}},
            'frames': [{'pts': 0.0, 'frame_index': 0, 'detections': [
                {'bbox': box_a, 'score': 0.9,
                 'keypoints': _coco_row({'left_shoulder': (150.0, 200.0), 'right_shoulder': (250.0, 200.0)})},
                {'bbox': box_b, 'score': 0.8, 'keypoints': _coco_row({})}]}]})
        self.truth = self.write({'frames': [{'pts': 0.0, 'truth': [
            {'role': 'target', 'visibility': 'visible', 'provenance': 'user_detection', 'bbox': box_a},
            {'role': 'target', 'visibility': 'visible', 'provenance': 'user_detection', 'bbox': box_b}]}]})

    def report(self, truth=True):
        floor = ic.desktop_confidence_floor(self.desktop)
        iphone_frames, _ = ic.load_iphone_frames(self.iphone, min_confidence=floor)
        desktop_frames = ic.load_desktop_frames(self.desktop)
        truth_frames = ic.load_truth_frames(self.truth) if truth else None
        return ic.aggregate(ic.pair_frames(iphone_frames, desktop_frames, 10), truth_frames, 10)

    def test_uses_raw_candidates_above_desktop_floor(self):
        report = self.report()
        self.assertEqual(report['box_count_match_rate'], 1.0)
        self.assertEqual(report['iou_median'], 1.0)

    def test_keypoints_are_compared_by_name(self):
        self.assertEqual(self.report()['keypoint_mean_px'], 0.0)

    def test_gate_passes_when_iou_and_recall_agree(self):
        report = self.report()
        self.assertEqual(report['recall_iphone'], 1.0)
        self.assertEqual(report['recall_desktop'], 1.0)
        self.assertEqual(report['verdict'], 'consistent')

    def test_gate_fails_when_recall_differs(self):
        desktop = json.loads(Path(self.desktop).read_text(encoding='utf-8'))
        desktop['frames'][0]['detections'] = desktop['frames'][0]['detections'][:1]
        self.desktop = self.write(desktop)
        report = self.report()
        self.assertEqual(report['recall_diff'], 0.5)
        self.assertEqual(report['verdict'], 'inconsistent')

    def test_gate_needs_truth_for_recall(self):
        self.assertEqual(self.report(truth=False)['verdict'], 'insufficient-evidence')

    def test_frame_without_candidates_is_rejected(self):
        path = self.write({'autoAnalysis': {'frames': [{
            'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080}, 'persons': []}]}})
        with self.assertRaisesRegex(ValueError, 'detectionCandidates'):
            ic.load_iphone_frames(path)

    def test_desktop_cache_without_contract_floor_is_rejected(self):
        path = self.write({'frames': []})
        with self.assertRaisesRegex(ValueError, 'contract.detector.confidence'):
            ic.desktop_confidence_floor(path)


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
            ic.load_iphone_frames(path, source='persons')

    def test_iphone_frame_without_image_size_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'persons': []})
        with self.assertRaisesRegex(ValueError, 'imageSize'):
            ic.load_iphone_frames(path, source='persons')

    def test_iphone_bbox_missing_dimension_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0}, 'confidence': 0.9}]})
        with self.assertRaisesRegex(ValueError, 'bbox 缺 x2/y2'):
            ic.load_iphone_frames(path, source='persons')

    def test_iphone_person_without_confidence_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0, 'x2': 3.0, 'y2': 4.0}}]})
        with self.assertRaisesRegex(ValueError, 'confidence'):
            ic.load_iphone_frames(path, source='persons')

    def test_iphone_keypoint_without_coordinate_is_rejected(self):
        path = self.iphone({'timestamp': 0.0, 'imageSize': {'width': 1920, 'height': 1080},
                            'persons': [{'bbox': {'x1': 1.0, 'y1': 2.0, 'x2': 3.0, 'y2': 4.0},
                                         'confidence': 0.9,
                                         'keypoints': [{'x': 5.0, 'y': 6.0}, {'x': 7.0}]}]})
        with self.assertRaisesRegex(ValueError, '第 1 个关键点缺 y'):
            ic.load_iphone_frames(path, source='persons')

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
