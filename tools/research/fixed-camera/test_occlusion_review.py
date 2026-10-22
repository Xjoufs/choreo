"""Review completeness is not identity-score coverage."""
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import ground_truth as gt
import metrics
from bundle_io import open_draft, save_draft
from test_core import fixture
from test_granularity import sampled_session
from test_partial_confirmation import app_fixture


class VisibilityReviewTests(unittest.TestCase):
    def test_uncertain_without_box_is_reviewed_and_exported_not_pending(self):
        s = sampled_session()
        for i in [0, 2, 4]:
            row = gt.make_row(i, 'target', 1, None, 'user_visibility')
            row.update(visibility='uncertain', user_confirmed=True)
            gt.put_truth(s, row)
        result = gt.confirm_available_range(s, 0, 5)
        self.assertEqual(result['confirmed_frame_indices'], [0, 2, 4])
        value = gt.export_truth(s)
        self.assertEqual(value['status'], 'COMPLETE')
        self.assertEqual(value['pending']['frame_indices'], [])
        self.assertEqual([f['truth'][0]['visibility'] for f in value['frames']], ['uncertain']*3)
        self.assertTrue(all(not f['truth'] for f in metrics.scoring_frames(value)))

    def test_occluded_is_complete_but_not_in_identity_denominator(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.mark_visibility(s, 2, 1, 'occluded')
        gt.mark_visibility(s, 4, 1, 'occluded')
        gt.confirm_available_range(s, 0, 5)
        value = gt.export_truth(s)
        self.assertEqual(value['status'], 'COMPLETE')
        self.assertEqual([len(f['truth']) for f in metrics.scoring_frames(value)], [1, 0, 0])

    def test_no_detection_is_not_a_pending_box_request(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        s['frames'][2]['detections'] = []
        result = gt.review_range(s, 0, 5)
        self.assertEqual(result['pending'], [])
        self.assertEqual(result['unresolved'][0]['frame_index'], 2)
        self.assertEqual(gt.export_truth(s, allow_partial=True)['status'], 'PENDING_HUMAN_CONFIRMATION')

    def test_classified_non_targets_and_ignored_detections_are_not_pending(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        gt.label_detection(s, 2, 'd2', 'non_target', None)
        s['ignored_detections'] = [dict(frame_index=2, detection_id='low2')]
        self.assertEqual(gt.review_range(s, 0, 5)['pending'], [])
        s['ignored_detections'] = []
        pending = gt.review_range(s, 0, 5)['pending']
        self.assertEqual([p['frame_index'] for p in pending], [2])
        self.assertEqual(pending[0]['detection_ids'], ['low2'])

    def test_interpolation_not_generated_across_other_identity_overlap(self):
        s = sampled_session()
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.label_detection(s, 4, 'd4', 'target', 1)
        gt.label_detection(s, 2, 'd2', 'target', 2)
        gt.propose_gaps(s, 1)
        rows = [r for r in s['truth'] if r['frame_index'] == 2 and r['dancer_id'] == 1]
        self.assertFalse(any('interpolated' in r['provenance'] for r in rows))

    def test_suggestions_preserve_confirmed_boxes_roundtrip_and_need_confirmation(self):
        s = sampled_session()
        gt.label_detection(s, 0, 'd0', 'target', 1)
        s['frames'][2]['detections'] = []
        s['frames'][4]['detections'] = []
        original = copy.deepcopy(s['truth'])
        ranges = gt.propose_occlusions(s)
        self.assertEqual([(r['dancer_id'], r['start_frame'], r['end_frame']) for r in ranges], [(1, 2, 4)])
        self.assertEqual(s['truth'][0], original[0])
        self.assertEqual(s['reviewed_frames'], [])
        self.assertEqual(gt.export_truth(s, allow_partial=True)['status'], 'PENDING_HUMAN_CONFIRMATION')
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'draft.json'
            save_draft(s, path)
            b = fixture()
            b['pilot_config'] = {'sampled_source_indices': [0, 2, 4]}
            reopened = open_draft(b, 'fixture', path)
            self.assertEqual(reopened['truth'], s['truth'])
        gt.confirm_occlusion_suggestion(s, 1, 2, 4)
        self.assertEqual(s['reviewed_frames'], [2, 4])
        self.assertEqual(gt.occlusion_ranges(s), [])
        self.assertTrue(all(r['user_confirmed'] for r in s['truth']))

    def test_overlap_suggests_only_unconfirmed_identities_and_never_human_boxes(self):
        s = sampled_session()
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        gt.label_detection(s, 0, 'd0', 'target', 1)
        gt.assign_tracklet(s, 't1', 'target', 2)
        # Independent confirmed identity must not be replaced by any proposal.
        gt.label_detection(s, 2, 'd2', 'target', 1)
        proposal = gt.make_row(2, 'target', 2, [13, 10, 33, 80], 'tracklet_proposal', 'low2')
        gt.put_truth(s, proposal)
        gt.propose_occlusions(s)
        at = [r for r in s['truth'] if r['frame_index'] == 2]
        self.assertEqual(next(r for r in at if r['dancer_id'] == 1)['provenance'], 'user_detection')
        hidden = next(r for r in at if r['dancer_id'] == 2)
        self.assertEqual(hidden['provenance'], 'occluded_proposal')
        self.assertIsNone(hidden['bbox'])
        self.assertFalse(hidden['user_confirmed'])
        self.assertEqual(hidden['suggested_from']['detection_id'], 'low2')
        before = copy.deepcopy(s)
        gt.propose_occlusions(s)
        self.assertEqual(s, before, 'Generating suggestions twice must be idempotent')

    def test_proposal_cannot_be_laundered_by_complete_flag_or_reopening(self):
        s = sampled_session()
        gt.propose_occlusions(s)
        s['reviewed_frames'] = [0, 2, 4]
        with self.assertRaisesRegex(ValueError, '遮挡建议'):
            gt.export_truth(s)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'bad-draft.json'
            save_draft(s, path)
            bundle = fixture()
            bundle['pilot_config'] = {'sampled_source_indices': [0, 2, 4]}
            with self.assertRaisesRegex(ValueError, '遮挡建议'):
                open_draft(bundle, 'fixture', path)

    def test_overlap_detection_is_not_silently_assigned_to_another_id(self):
        s = sampled_session()
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        gt.label_detection(s, 2, 'd2', 'target', 1)
        s['frames'][2]['detections'][1]['bbox'] = [13, 10, 33, 80]
        pending = gt.review_range(s, 2, 2)['pending']
        self.assertEqual(pending[0]['detection_ids'], ['low2'])


class ScoringMaskTests(unittest.TestCase):
    def truth(self):
        s = sampled_session()
        gt.set_setup_selection(s, 2, [60, 10, 80, 80], 0)
        for i in [0, 2, 4]:
            gt.label_detection(s, i, f'd{i}', 'target', 1)
            gt.label_detection(s, i, f'low{i}', 'target', 2)
        gt.mark_visibility(s, 2, 2, 'occluded')
        gt.mark_visibility(s, 4, 2, 'uncertain')
        gt.confirm_available_range(s, 0, 5)
        return gt.export_truth(s)

    def test_uncertain_excludes_entire_frame_for_every_method(self):
        frames = metrics.scoring_frames(self.truth())
        self.assertEqual([len(f['truth']) for f in frames], [2, 1, 0])
        self.assertEqual(frames[2]['score_exclusion'], 'uncertain_frame')
        self.assertEqual(frames[1]['excluded_dancer_ids'], [2])

    def test_occluded_overlap_predicted_but_visible_wrong_id_is_still_scored(self):
        predictions = [dict(frame_index=2, dancer_id=2, bbox=[12, 10, 32, 80]),
                       dict(frame_index=0, dancer_id=2, bbox=[10, 10, 30, 80]),
                       dict(frame_index=4, dancer_id=1, bbox=[14, 10, 34, 80])]
        result = metrics.classify_predictions(self.truth(), predictions)
        self.assertEqual([r['evaluation'] for r in result], ['predicted', 'scored', 'excluded'])
        self.assertEqual(result[0]['overlapping_truth_ids'], [1])
        self.assertEqual(predictions[0].keys(), {'frame_index', 'dancer_id', 'bbox'})

    def test_identity_accuracy_denominator_and_non_target_metric_share_mask(self):
        value = self.truth()
        predictions = [dict(frame_index=0, dancer_id=2, bbox=[10, 10, 30, 80]),
                       dict(frame_index=0, dancer_id=1, bbox=[60, 10, 80, 80]),
                       dict(frame_index=2, dancer_id=1, bbox=[12, 10, 32, 80]),
                       dict(frame_index=2, dancer_id=2, bbox=[12, 10, 32, 80]),
                       dict(frame_index=4, dancer_id=1, bbox=[14, 10, 34, 80])]
        result = metrics.score_identity_frames(value, predictions)
        self.assertEqual(result['per_dancer']['1'], dict(visible_identity_frames=2, correct_identity_frames=1, identity_accuracy=.5))
        self.assertEqual(result['per_dancer']['2'], dict(visible_identity_frames=1, correct_identity_frames=0, identity_accuracy=0.))
        self.assertEqual(result['predicted_outputs'], 1)
        self.assertEqual(result['uncertain_video_frames'], 1)
        matches = [dict(p, pts=p['frame_index']/10, track_id='t', verified=True, truth_role='non_target') for p in predictions]
        score = metrics.score_non_target_substitutions(matches, [], truth=value)
        self.assertEqual(score['excluded_or_predicted_identity_frames'], 2)
        self.assertEqual(score['non_target_substitution_identity_frames'], 3)

    def test_unconfirmed_suggestion_is_never_usable_for_excluding_a_tracker_error(self):
        value = self.truth()
        row = value['frames'][1]['truth'][1]
        row.update(provenance='occluded_proposal', user_confirmed=False)
        with self.assertRaises(ValueError):
            metrics.classify_predictions(value, [dict(frame_index=2, dancer_id=2, bbox=[12, 10, 32, 80])])


class VisibilityUITests(unittest.TestCase):
    def test_restore_visual_review_does_not_expand_the_reviewed_queue(self):
        with app_fixture() as app:
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] == 0]
            row = gt.make_row(2, 'target', 1, None, 'occluded_proposal')
            row.update(visibility='occluded', suggestion_reasons=['consecutive_missing_sampled_boxes'],
                       review_id='R001', review_state='needs_human', review_basis='Needs a human.')
            gt.put_truth(app.session, row)
            before = copy.deepcopy(app.session['truth'])
            draft = app.bundle_path.parent/'agent-review.json'
            save_draft(app.session, draft)
            app.restore(draft)
            self.assertEqual(app.session['truth'], before)
            self.assertEqual(len(app.occlusion_suggestions), 1)
            self.assertEqual(app.occlusion_suggestions[0]['frame_indices'], [2])
            self.assertFalse(app.dirty)

    def test_agent_doubt_is_shown_and_not_silently_confirmed_as_occlusion(self):
        with app_fixture() as app:
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] == 0]
            gt.propose_occlusions(app.session)
            for row in app.session['truth']:
                if row['provenance'] == 'occluded_proposal':
                    row.update(review_id='R001', review_state='needs_human', review_tendency='visible',
                               review_basis='人物可见，但候选框与原编号冲突。')
            app.next_occlusion()
            self.assertIn('R001', app.hint.get())
            self.assertIn('人物可见', app.hint.get())
            before = copy.deepcopy(app.session['truth'])
            with patch('annotate.messagebox.askyesno', return_value=False):
                app.confirm_occlusion()
            self.assertEqual(app.session['truth'], before)
            self.assertIn('取消', app.hint.get())

    def test_range_uncertain_immediately_updates_review_count_and_exports(self):
        with app_fixture() as app:
            gt.confirm_available_range(app.session, 0, 5)
            app.start_frame.set('2')
            app.end_frame.set('4')
            app.visibility('uncertain')
            self.assertEqual(app.session['reviewed_frames'], [0, 2, 4])
            self.assertIn('已复核 3 帧', app.status.get())
            self.assertEqual(gt.export_truth(app.session)['status'], 'COMPLETE')

    def test_suggestion_range_confirm_updates_without_inventing_a_box(self):
        with app_fixture() as app:
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] == 0]
            gt.propose_occlusions(app.session)
            app.refresh_pending()
            app.next_occlusion()
            self.assertEqual((app.start_frame.get(), app.end_frame.get()), ('2', '4'))
            app.confirm_occlusion()
            self.assertEqual(app.session['reviewed_frames'], [2, 4])
            self.assertEqual(app.occlusion_suggestions, [])
            self.assertTrue(all(r['bbox'] is None for r in app.session['truth'] if r['frame_index'] in [2, 4]))


if __name__ == '__main__':
    unittest.main()
