import copy
import tempfile
import unittest
from pathlib import Path

import ground_truth as gt
import metrics
from bundle_io import open_draft, save_draft, session_from_truth
from test_core import fixture


def session():
    bundle = fixture()
    bundle['pilot_config'] = {'sampled_source_indices': [0, 2, 4]}
    value = gt.new_session(bundle, 'fixture')
    gt.set_setup_selection(value, 1, [10, 10, 30, 80], 0)
    gt.label_detection(value, 0, 'd0', 'target', 1)
    gt.label_detection(value, 4, 'd4', 'target', 1)
    gt.confirm_range(value, 0, 0)
    gt.confirm_range(value, 4, 4)
    return bundle, value


def completed_interpolation():
    bundle, value = session()
    row = gt.make_row(2, 'target', 1, [12, 10, 32, 80], 'interpolated')
    row.update(visibility='interpolated', source_class='machine', rule_review=dict(
        version='short-gap-v1', method='interpolation', anchor_frames=[0, 4], gap_samples=1))
    value['truth'].append(row)
    value['reviewed_frames'].append(2)
    return bundle, value


class CompletionStateTests(unittest.TestCase):
    def test_interpolation_completes_state_without_becoming_scoring_evidence(self):
        _, value = completed_interpolation()
        exported = gt.export_truth(value)
        self.assertEqual(exported['status'], 'COMPLETE')
        self.assertEqual(exported['truth_authority'], 'mixed_review_with_rule_completion')
        frames = metrics.scoring_frames(exported)
        self.assertEqual([len(f['truth']) for f in frames], [1, 0, 1])
        row = frames[1]['review_states'][0]
        self.assertEqual(row['provenance'], 'interpolated')
        self.assertFalse(row['user_confirmed'])
        self.assertEqual(row['source_class'], 'machine')
        self.assertTrue(all(a['dancer_id'] is None for a in exported['frames'][1]['detection_assignments']))
        result = metrics.classify_predictions(exported, [dict(frame_index=2, dancer_id=1, bbox=[12, 10, 32, 80])])
        self.assertEqual(result[0]['evaluation'], 'excluded')
        self.assertEqual(result[0]['exclusion_reason'], 'interpolated_identity')

    def test_completion_survives_draft_and_truth_reload_without_human_promotion(self):
        bundle, value = completed_interpolation()
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder)/'draft.json'
            save_draft(value, p)
            reopened = open_draft(bundle, 'fixture', p)
            truth = gt.export_truth(reopened)
            restored = session_from_truth(bundle, 'fixture', truth)
            self.assertEqual(gt.export_truth(restored), truth)
            row = next(r for r in reopened['truth'] if r['frame_index'] == 2)
            self.assertFalse(row['user_confirmed'])

    def test_unbounded_or_long_interpolation_is_not_completed_by_a_flag(self):
        for patch in ({'gap_samples': 3}, {'anchor_frames': [2, 4]}, {'version': 'unknown'}):
            _, value = completed_interpolation()
            value['truth'][-1]['rule_review'].update(patch)
            with self.assertRaises(ValueError):
                gt.export_truth(value)

    def test_unreviewed_proposal_is_still_not_truth(self):
        _, value = completed_interpolation()
        value['truth'][-1].pop('rule_review')
        with self.assertRaises(ValueError):
            gt.export_truth(value)


class CompletionUITests(unittest.TestCase):
    def test_completed_interpolation_renders_and_reopens_without_key_error(self):
        import test_guided_ui as fixtures
        case = fixtures.GuidedWidgetTests()
        case.setUp()
        self.addCleanup(case.doCleanups)
        case.select_four()
        row = gt.make_row(2, 'target', 1, None, 'interpolated')
        row.update(visibility='interpolated', source_class='machine', rule_review=dict(
            version='short-gap-v1', method='interpolation', anchor_frames=[0, 4], gap_samples=1))
        case.app.session['truth'] = [r for r in case.app.session['truth'] if not (r['frame_index'] == 2 and r['dancer_id'] == 1)] + [row]
        case.app.go(2)
        self.assertIn('插值', ' '.join(case.app.truth_list.get(0, 'end')))
        case.app.export()
        saved = max((case.bundle.parent/'user-annotations').glob('sampled-truth-*.json'))
        case.app.restore(saved)
        case.app.go(2)
        self.assertIn('插值', ' '.join(case.app.truth_list.get(0, 'end')))


class CompletionRuleTests(unittest.TestCase):
    def test_reassigning_anchor_tracklet_invalidates_machine_completion(self):
        _, value = session()
        for row in value['truth']:
            row['source_tracklet'] = 't1'
        value['truth'].append(gt.make_row(2, 'target', 1, [12, 10, 32, 80], 'detection_proposal'))
        gt.complete_short_gaps(value)
        gt.assign_tracklet(value, 't1', 'non_target', None)
        for index in (0, 4):
            gt.add_manual_box(value, index, [60, 10, 80, 80], 1)
            gt.confirm_range(value, index, index)
        gt.confirm_range(value, 2, 2)
        with self.assertRaises(ValueError):
            gt.export_truth(value)

    def test_boxless_occlusion_proposal_between_visible_anchors_is_unscored_interpolation(self):
        _, value = session()
        row = gt.make_row(2, 'target', 1, None, 'occluded_proposal')
        row['visibility'] = 'occluded'
        value['truth'].append(row)
        result = gt.complete_short_gaps(value)
        self.assertEqual(result['newly_completed_frames'], [2])
        self.assertEqual(value['truth'][-1]['visibility'], 'interpolated')
        self.assertFalse(gt.scoring_row(value['truth'][-1]))

    def test_editing_anchor_invalidates_previous_machine_completion(self):
        _, value = session()
        value['truth'].append(gt.make_row(2, 'target', 1, [12, 10, 32, 80], 'detection_proposal', 'd2'))
        gt.complete_short_gaps(value)
        gt.add_manual_box(value, 4, [60, 10, 80, 80], 1)
        gt.confirm_range(value, 4, 4)
        self.assertNotIn(2, value['reviewed_frames'])
        with self.assertRaises(ValueError):
            gt.export_truth(value)

    def test_missing_visible_bracket_is_interpolated_not_detection_truth(self):
        _, value = session()
        original = copy.deepcopy(value['truth'])
        result = gt.complete_short_gaps(value)
        self.assertEqual(result['newly_completed_frames'], [2])
        self.assertEqual(result['unresolved'], [])
        self.assertEqual(value['truth'][:2], original)
        row = value['truth'][-1]
        self.assertEqual(row['bbox'], [12, 10, 32, 80])
        self.assertEqual(row['visibility'], 'interpolated')
        self.assertFalse(gt.scoring_row(row))
        self.assertEqual(gt.complete_short_gaps(value)['changed'], [])

    def test_two_occluded_anchors_complete_without_a_box_or_human_promotion(self):
        _, value = session()
        for row in value['truth']:
            row.update(bbox=None, visibility='occluded', provenance='occluded', detection_id=None)
        gt.complete_short_gaps(value)
        row = value['truth'][-1]
        self.assertEqual(row['visibility'], 'occluded')
        self.assertIsNone(row['bbox'])
        self.assertFalse(row['user_confirmed'])
        exported = gt.export_truth(value)
        self.assertEqual(exported['status'], 'COMPLETE')
        self.assertTrue(all(not f['truth'] for f in metrics.scoring_frames(exported)))

    def test_mixed_anchors_give_unscored_state_not_a_fabricated_box(self):
        _, value = session()
        value['truth'][0].update(bbox=None, visibility='occluded', provenance='occluded', detection_id=None)
        gt.complete_short_gaps(value)
        row = value['truth'][-1]
        self.assertEqual(row['visibility'], 'interpolated')
        self.assertIsNone(row['bbox'])
        self.assertEqual(gt.export_truth(value)['status'], 'COMPLETE')

    def test_candidate_iou_both_sides_strict_threshold_and_machine_source(self):
        for box, wanted in (([12, 10, 32, 80], [2]), ([50, 10, 70, 80], [])):
            _, value = session()
            row = gt.make_row(2, 'target', 1, box, 'detection_proposal', 'd2')
            value['truth'].append(row)
            result = gt.complete_short_gaps(value)
            self.assertEqual(result['newly_completed_frames'], wanted)
            if wanted:
                exported = gt.export_truth(value)
                scored = metrics.scoring_frames(exported)[1]['truth'][0]
                self.assertEqual(scored['source_class'], 'machine')
                self.assertFalse(scored['user_confirmed'])
            else:
                self.assertEqual(len(result['unresolved']), 1)
                with self.assertRaises(ValueError):
                    gt.export_truth(value)
        _, value = session()
        for row in value['truth']:
            row['bbox'] = [0, 0, 30, 10]
        value['truth'].append(gt.make_row(2, 'target', 1, [0, 0, 15, 10], 'detection_proposal', 'd2'))
        self.assertEqual(gt.complete_short_gaps(value)['newly_completed_frames'], [])

    def test_long_gap_and_missing_endpoint_never_complete_or_cascade(self):
        _, value = session()
        value['annotation_frame_indices'] = [0, 1, 2, 3, 4]
        result = gt.complete_short_gaps(value)
        self.assertEqual(result['changed'], [])
        self.assertEqual(len(result['unresolved']), 3)
        _, value = session()
        value['truth'].pop()
        self.assertEqual(gt.complete_short_gaps(value)['changed'], [])

    def test_overlap_state_completes_without_drawing_interpolation_box(self):
        _, value = session()
        gt.set_setup_selection(value, 2, [60, 10, 80, 80], 0)
        for i in [0, 2, 4]:
            row = gt.make_row(i, 'target', 2, [12, 10, 32, 80], 'manual_box')
            value['truth'].append(row)
        value['reviewed_frames'] = [0, 4]
        gt.complete_short_gaps(value)
        row = next(r for r in value['truth'] if r['frame_index'] == 2 and r['dancer_id'] == 1)
        self.assertEqual(row['visibility'], 'interpolated')
        self.assertIsNone(row['bbox'])


if __name__ == '__main__':
    unittest.main()
