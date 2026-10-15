import copy
import unittest
import bundle_io
import metrics
import ground_truth as gt
from test_core import fixture


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.bundle = fixture()
        self.bundle['pilot_config'] = {'sampled_source_indices': [0, 2, 4]}
        self.old = dict(schema='fixed-camera-human-truth-v1', truth_authority='human_image_review',
                        asset_id='studio-05', source_sha256='fixture', bundle_sha256='fixture', frames=[])
        for i in range(6):
            row = gt.make_row(i, 'target', 1, [10+i, 10, 30+i, 80],
                              'auto_continuation_proposal' if i in [0, 4] else 'gap_interpolated_proposal',
                              f'd{i}' if i in [0, 4] else None, source_tracklet='t1')
            row.pop('user_confirmed', None)
            self.old['frames'].append(dict(source_frame_index=i, pts=i/10, truth=[row]))

    def test_legacy_confirmed_detections_migrate_but_interpolation_never_does(self):
        before = copy.deepcopy(self.old)
        s = bundle_io.session_from_truth(self.bundle, 'fixture', self.old)
        result = gt.export_truth(s, allow_partial=True)
        self.assertEqual(self.old, before)
        self.assertEqual(result['pending']['frame_indices'], [2])
        self.assertEqual([len(f['truth']) for f in result['frames']], [1, 0, 1])
        self.assertEqual(result['frames'][0]['truth'][0]['provenance'], 'tracklet_proposal')
        self.assertTrue(result['frames'][0]['truth'][0]['user_confirmed'])

    def test_foreign_or_demo_truth_cannot_be_promoted(self):
        for change in [dict(bundle_sha256='wrong'), dict(status='DEMO_ONLY_DO_NOT_SCORE'), dict(truth_authority='agent')]:
            with self.assertRaises(ValueError):
                bundle_io.session_from_truth(self.bundle, 'fixture', dict(self.old, **change))

    def test_metric_reader_fails_closed_and_excludes_unconfirmed_or_interpolated_rows(self):
        value = dict(schema='fixed-camera-human-truth-v2', truth_authority='human_image_review',
                     status='PENDING_HUMAN_CONFIRMATION', annotation_frame_indices=[0],
                     frames=[dict(source_frame_index=0, truth=[
                         dict(provenance='tracklet_proposal', user_confirmed=False),
                         dict(provenance='interpolated', user_confirmed=True),
                         dict(provenance='manual_box'), dict(provenance='occluded')]),
                         dict(source_frame_index=1, truth=[dict(provenance='user_detection')])])
        with self.assertRaises(ValueError):
            metrics.scoring_frames(value)
        frames = metrics.scoring_frames(value, require_complete=False)
        self.assertEqual(len(frames), 1)
        self.assertEqual([r['provenance'] for r in frames[0]['truth']], ['manual_box'])
        self.assertEqual([r['provenance'] for r in frames[0]['review_states']], ['manual_box', 'occluded'])

    def test_audit_separates_missing_low_rejected_and_adopted_but_unlabelled(self):
        from truth_migration import audit_identity
        self.bundle['frames'][0]['detections'] = []
        self.bundle['frames'][2]['detections'][0]['score'] = .002
        for index in [1, 3, 5]:
            self.bundle['frames'][index].update(detector_ran=False, detections=[])
        self.bundle['tracker_rows'] = [dict(frame_index=4, detection_id='d4', track_id=7)]
        audit = audit_identity(self.bundle, self.old, 1)
        rows = {r['frame_index']:r for r in audit['rows']}
        self.assertEqual(rows[0]['classification'], 'no_spatial_match')
        self.assertEqual(rows[2]['classification'], 'low_score_not_adopted')
        self.assertEqual(rows[4]['classification'], 'adopted')
        self.assertEqual(rows[1]['classification'], 'not_scheduled')
        self.assertFalse(rows[2]['independent_reference'])

    def test_explicit_human_detection_reference_resolves_overlapping_candidates(self):
        from truth_migration import audit_identity
        self.bundle['frames'][4]['detections'].append(dict(id='duplicate', bbox=[14,10,34,80], score=.01))
        self.bundle['tracker_rows'] = [dict(frame_index=4, detection_id='d4', track_id=7)]
        row = audit_identity(self.bundle, self.old, 1)['rows'][4]
        self.assertEqual(row['classification'], 'adopted')
        self.assertEqual(row['selected_detection_id'], 'd4')

    def test_complete_flag_cannot_hide_missing_scorable_identity(self):
        value = dict(schema='fixed-camera-human-truth-v2', truth_authority='human_image_review', status='COMPLETE',
                     expected_k=1, annotation_frame_indices=[0], frames=[dict(source_frame_index=0, truth=[
                         dict(provenance='interpolated', role='target', dancer_id=1)])])
        with self.assertRaises(ValueError):
            metrics.scoring_frames(value)

    def test_detector_missingness_is_separate_from_tracker_sampling(self):
        from truth_migration import audit_identity
        self.bundle['frames'][1].update(detector_ran=True, detections=[])
        self.bundle['frames'][3].update(detector_ran=False, detections=[])
        audit = audit_identity(self.bundle, self.old, 1)
        self.assertEqual(audit['rows'][1]['classification'], 'not_scheduled')
        self.assertEqual(audit['rows'][1]['spatial_match_status'], 'no_spatial_match')
        self.assertEqual(audit['rows'][3]['spatial_match_status'], 'detector_not_run')
        self.assertEqual(audit['all_source_frames']['no_spatial_match_frames'], [1])
