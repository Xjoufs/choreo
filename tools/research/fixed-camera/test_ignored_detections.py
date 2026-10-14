import copy
import unittest

import ground_truth as gt
from test_continuation import fixture


class IgnoredDetectionTests(unittest.TestCase):
    def setUp(self):
        self.bundle = fixture()
        for frame in self.bundle['frames']:
            frame['detector_ran'] = True
        self.session = gt.new_session(self.bundle, 'synthetic')
        gt.set_setup_selection(self.session, 1, [10, 10, 30, 80], 0)
        self.session['ignored_detections'] = [dict(frame_index=0, detection_id='d0')]

    def test_auto_assignment_cannot_restore_a_deleted_detection(self):
        original = copy.deepcopy(self.bundle)
        gt.assign_tracklet(self.session, 't1', 'target', 1)
        self.assertFalse(any(row['frame_index'] == 0 for row in self.session['truth']))
        self.assertEqual(self.bundle, original)

    def test_export_keeps_deleted_raw_detection_but_never_matches_it(self):
        for frame in self.session['frames']:
            gt.add_manual_box(self.session, frame['index'], frame['detections'][0]['bbox'], 1)
        gt.confirm_range(self.session, 0, 8)
        result = gt.export_truth(self.session)
        assignment = result['frames'][0]['detection_assignments'][0]
        self.assertEqual(assignment, dict(detection_id='d0', dancer_id=None, role='unmatched'))
        self.assertEqual(result['frames'][1]['detection_assignments'][0]['dancer_id'], 1)
        self.assertEqual(len(self.session['frames'][0]['detections']), 1)


if __name__ == '__main__':
    unittest.main()
