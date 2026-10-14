import unittest
import ground_truth as gt
from test_continuation import fixture


class ReviewGateTests(unittest.TestCase):
    def setUp(self):
        self.session = gt.new_session(fixture(), 'synthetic')
        for frame in self.session['frames']:
            frame['detector_ran'] = True
        gt.set_setup_selection(self.session, 1, [10, 10, 30, 80], 0)
        for track in self.session['tracklets']:
            gt.assign_tracklet(self.session, track['id'], 'target', 1)
        self.session['expected_k'] = 2

    def test_partial_setup_cannot_confirm_or_mutate_reviewed_frames(self):
        with self.assertRaises(ValueError):
            gt.confirm_range(self.session, 0, 8)
        self.assertEqual(self.session['reviewed_frames'], [])

    def test_prefilled_reviewed_frames_cannot_bypass_k_at_export(self):
        self.session['reviewed_frames'] = list(range(9))
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)


if __name__ == '__main__':
    unittest.main()
