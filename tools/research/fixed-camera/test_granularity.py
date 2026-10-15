"""Detection-grid truth must not silently promote interpolation into evidence."""
import copy
import unittest

import ground_truth as gt
from test_core import fixture


def sampled_session():
    bundle = fixture()
    bundle['pilot_config'] = {'sampled_source_indices': [0, 2, 4], 'detector_hz': 10}
    session = gt.new_session(bundle, 'fixture')
    gt.set_setup_selection(session, 1, [10, 10, 30, 80], 0)
    return session


class GranularityTests(unittest.TestCase):
    def test_export_drops_all_off_grid_rows_even_if_reviewed(self):
        s = sampled_session()
        for i in range(6):
            gt.label_detection(s, i, f'd{i}', 'target', 1)
        gt.confirm_range(s, 0, 5)
        result = gt.export_truth(s)
        self.assertEqual([f['source_frame_index'] for f in result['frames']], [0, 2, 4])
        self.assertEqual(s['reviewed_frames'], [0, 2, 4])

    def test_review_does_not_launder_interpolation_into_scoring_truth(self):
        s = sampled_session()
        gt.assign_tracklet(s, 't1', 'target', 1)
        row = next(r for r in s['truth'] if r['frame_index'] == 2)
        row.update(provenance='interpolated_proposal', detection_id=None)
        gt.label_detection(s, 5, 'd5', 'target', 1)
        gt.confirm_range(s, 0, 5)
        with self.assertRaises(ValueError):
            gt.export_truth(s)

    def test_gap_longer_than_half_second_uses_low_untracked_detection(self):
        s = sampled_session()
        s['frames'][4]['pts'] = 4.0
        s['frames'][5]['pts'] = 4.1
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        s['frames'][2]['detections'][0]['score'] = .002
        gt.propose_gaps(s, 1)
        rows = {r['frame_index']: r for r in s['truth']}
        self.assertIn(2, rows)
        self.assertEqual(rows[2]['detection_id'], 'd2')
        self.assertFalse(rows[2].get('user_confirmed', False))
        self.assertEqual(rows[1]['provenance'], 'interpolated')
        self.assertNotIn(5, rows, 'Do not invent an unbounded endpoint hold')

    def test_gap_never_takes_another_identity_or_ignored_detection(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        gt.label_detection(s, 2, 'd2', 'target', 2)
        gt.propose_gaps(s, 1)
        row = next(r for r in s['truth'] if r['frame_index'] == 2 and r['dancer_id'] == 1)
        self.assertIsNone(row['detection_id'])
        self.assertEqual(row['provenance'], 'occluded_proposal')
        self.assertIsNone(row['bbox'], 'Overlap must not fabricate an interpolation box')
        self.assertEqual(len([r for r in s['truth'] if r['frame_index'] == 2]), 2)

    def test_partial_export_reports_missing_frames_and_identity_slots(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        result = gt.export_truth(s, allow_partial=True)
        self.assertEqual(result['pending']['frame_indices'], [2])
        self.assertEqual(result['pending']['identity_frame_count'], 1)
        self.assertEqual(result['status'], 'PENDING_HUMAN_CONFIRMATION')

    def test_confirmed_track_provenance_explicit_and_unconfirmed_filtered(self):
        s = sampled_session()
        gt.assign_tracklet(s, 't1', 'target', 1)
        result = gt.export_truth(s, allow_partial=True)
        self.assertEqual(result['pending']['identity_frame_count'], 3)
        gt.confirm_range(s, 0, 4)
        result = gt.export_truth(s)
        self.assertTrue(all(r['user_confirmed'] for f in result['frames'] for r in f['truth']))

    def test_gap_proposals_persist_without_changing_original_bundle(self):
        s = sampled_session()
        original = copy.deepcopy(s['frames'])
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        gt.propose_gaps(s, 1)
        self.assertEqual(s['frames'], original)
        self.assertEqual(len(s['gap_reviews']), 1)
        self.assertEqual(s['gap_reviews'][0]['midpoint_frame'], 2)

    def test_endpoint_edit_invalidates_and_rebuilds_unconfirmed_gap(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        gt.propose_gaps(s, 1)
        old_box = next(r['bbox'][:] for r in s['truth'] if r['frame_index'] == 2)
        s['gap_reviews'][0]['checked'] = True
        gt.add_manual_box(s, 0, [60, 10, 80, 80], 1)
        self.assertFalse(s['gap_reviews'][0]['checked'])
        gt.propose_gaps(s, 1)
        self.assertNotEqual(next(r['bbox'] for r in s['truth'] if r['frame_index'] == 2), old_box)
        self.assertEqual(len(s['gap_reviews']), 1)


if __name__ == '__main__':
    unittest.main()
