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


if __name__ == '__main__':
    unittest.main()
