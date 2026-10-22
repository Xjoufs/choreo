import copy
import tempfile
import unittest
from pathlib import Path

import ground_truth as gt
from bundle_io import open_draft, save_draft
from test_core import fixture


def session():
    bundle = fixture()
    s = gt.new_session(bundle, 'fixture')
    gt.set_setup_selection(s, 1, [10, 10, 30, 80], 0)
    return s


def suggestion(s, index):
    row = gt.make_row(index, 'target', 1, None, 'occluded_proposal')
    row.update(visibility='occluded', suggestion_reasons=['consecutive_missing_sampled_boxes'])
    gt.put_truth(s, row)


class ReductionTests(unittest.TestCase):
    def test_merge_preserves_confirmed_bridge_and_exact_membership(self):
        s = session()
        suggestion(s, 0)
        suggestion(s, 5)
        gt.label_detection(s, 2, 'd2', 'target', 1)
        original = copy.deepcopy(s['truth'])
        ranges = gt.occlusion_ranges(s)
        self.assertEqual(len(ranges), 1)
        self.assertEqual(ranges[0]['frame_indices'], [0, 5])
        self.assertEqual(s['truth'], original)
        gt.confirm_occlusion_suggestion(s, 1, 0, 5)
        self.assertEqual(next(r for r in s['truth'] if r['frame_index'] == 2)['visibility'], 'visible')

    def test_merge_uses_pts_not_raw_frame_number(self):
        s = session()
        suggestion(s, 0)
        suggestion(s, 5)
        s['frames'][5]['pts'] = .5001
        self.assertEqual(len(gt.occlusion_ranges(s)), 2)

    def test_two_sample_continuous_gap_becomes_unscored_interpolation(self):
        s = session()
        for i in (0, 3, 4, 5):
            gt.label_detection(s, i, f'd{i}', 'target', 1)
        self.assertEqual(gt.propose_occlusions(s), [])
        rows = [r for r in s['truth'] if r['frame_index'] in (1, 2)]
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(r['provenance'] == 'interpolated_proposal' and not gt.reviewed_row(r) for r in rows))
        before = copy.deepcopy(s)
        gt.propose_occlusions(s)
        self.assertEqual(s, before)

    def test_discontinuous_or_overlapping_two_frame_gap_stays_suggestion(self):
        s = session()
        for i in (0, 3, 4, 5):
            gt.label_detection(s, i, f'd{i}', 'target', 1)
        next(r for r in s['truth'] if r['frame_index'] == 3)['bbox'] = [60, 10, 80, 80]
        self.assertEqual(gt.propose_occlusions(s)[0]['frame_indices'], [1, 2])
        s = session()
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        for i in (0, 3, 4, 5):
            gt.label_detection(s, i, f'd{i}', 'target', 1)
        for i in (1, 2):
            gt.label_detection(s, i, f'd{i}', 'target', 2)
        self.assertTrue(any(r['dancer_id'] == 1 for r in gt.propose_occlusions(s)))

    def test_agent_state_keeps_source_and_basis_after_reopen_and_confirmation(self):
        s = session()
        for i in range(6):
            row = gt.make_row(i, 'target', 1, None, 'agent_reviewed')
            row.update(visibility='occluded', review_basis='Hidden behind dancer 2 at center.',
                       review_images=['review:r1:0', 'review:r1:1', 'review:r1:2'], review_id='r1')
            gt.put_truth(s, row)
        self.assertTrue(all(gt.reviewed_row(r) for r in s['truth']))
        gt.update_reviewed_frames(s, 0, 5)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'draft.json'
            save_draft(s, path)
            reopened = open_draft(fixture(), 'fixture', path)
        self.assertEqual(reopened['truth'], s['truth'])
        value = gt.export_truth(reopened)
        self.assertEqual(value['truth_authority'], 'human_and_agent_image_review')
        self.assertTrue(all(not r['user_confirmed'] for r in reopened['truth']))

    def test_agent_state_without_visual_evidence_is_not_reviewed(self):
        row = gt.make_row(0, 'target', 1, None, 'agent_reviewed')
        row['visibility'] = 'occluded'
        self.assertFalse(gt.reviewed_row(row))

    def test_review_queue_keeps_original_segment_after_partial_resolution(self):
        s = session()
        suggestion(s, 0)
        suggestion(s, 5)
        s['frames'][5]['pts'] = 1.
        for row in s['truth']:
            row.update(review_id='R001', review_state='needs_human', review_tendency='visible',
                       review_basis='Visible at left; detection belongs to another ID.',
                       review_images=['r:0', 'r:1', 'r:2'])
        ranges = gt.occlusion_ranges(s)
        self.assertEqual(len(ranges), 1)
        self.assertEqual(ranges[0]['frame_indices'], [0, 5])
        self.assertEqual(ranges[0]['review_id'], 'R001')
        self.assertEqual(ranges[0]['review_basis'], s['truth'][0]['review_basis'])
        self.assertEqual(ranges[0]['review_tendency'], 'visible')

    def test_review_queue_does_not_merge_two_review_ids(self):
        s = session()
        for i in (0, 1):
            suggestion(s, i)
            s['truth'][-1].update(review_id=f'R{i}', review_state='needs_human')
        self.assertEqual(len(gt.occlusion_ranges(s)), 2)

    def test_short_filter_preserves_explicit_needs_human_decision(self):
        s = session()
        for i in (0, 3, 4, 5):
            gt.label_detection(s, i, f'd{i}', 'target', 1)
        for i in (1, 2):
            suggestion(s, i)
            next(r for r in s['truth'] if r['frame_index'] == i).update(review_id='R001', review_state='needs_human')
        gt.filter_short_occlusions(s)
        self.assertEqual(len(gt.occlusion_ranges(s)), 1)
        self.assertTrue(all(r['provenance'] == 'occluded_proposal' for r in s['truth'] if r['frame_index'] in (1, 2)))


if __name__ == '__main__':
    unittest.main()
