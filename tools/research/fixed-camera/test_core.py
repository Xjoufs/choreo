import copy
import json
import unittest
from pathlib import Path
from unittest.mock import patch

import ground_truth as gt
from policy import authorize_asset, verify_asset
from metrics import score_non_target_substitutions


def fixture():
    frames = []
    for i in range(6):
        frames.append(dict(index=i, pts=i / 10, image=f'{i}.jpg', detector_ran=True,
                           detections=[dict(id=f'd{i}', bbox=[10+i, 10, 30+i, 80], score=.9),
                                       dict(id=f'low{i}', bbox=[60, 10, 80, 80], score=.02)]))
    return dict(schema='fixed-camera-pilot-v1', asset_id='studio-05', source_sha256='fixture',
                width=100, height=100, frames=frames, tracklets=[dict(id='t1', points=[
                    dict(frame_index=i, detection_id=f'd{i}') for i in [0, 2, 4]])])


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads(Path(__file__).with_name('SUITE_POLICY.json').read_text('utf-8'))

    def test_closed_inputs_never_open_media(self):
        with patch('pathlib.Path.open', side_effect=AssertionError('media read')):
            for name in ['case2', 'case4', 'case5', 'case7', 'case8', 'studio-02', 'studio-04', 'unknown']:
                with self.assertRaises(ValueError):
                    verify_asset(self.policy, name, 'annotation')

    def test_pilot_gates_only_other_studio_annotation(self):
        # This test describes the old pilot gate; v4 general access is tested separately.
        self.policy['annotation'].update(currentStudioId='studio-05', userPilotConfirmed=False,
                                         allowedIds=['case1', 'case3', 'studio-05'])
        self.policy['annotation'].pop('accessMode', None)
        self.assertEqual(authorize_asset(self.policy, 'studio-05', 'annotation')['id'], 'studio-05')
        authorize_asset(self.policy, 'case1', 'annotation')
        for name in ['studio-01', 'studio-03']:
            authorize_asset(self.policy, name, 'tracking')
            with self.assertRaises(ValueError):
                authorize_asset(self.policy, name, 'annotation')
        for name in ['1341_raw', 'case6']:
            with self.assertRaises(ValueError):
                authorize_asset(self.policy, name, 'tracking')

    def test_disguised_path_denied_before_open(self):
        with patch('pathlib.Path.open', side_effect=AssertionError('media read')):
            with self.assertRaises(ValueError):
                verify_asset(self.policy, 'studio-05', 'annotation', source_override='C:/sealed.mp4')


class TruthTests(unittest.TestCase):
    def setUp(self):
        self.bundle = fixture()
        self.session = gt.new_session(self.bundle, 'bundle-hash')
        gt.set_setup_selection(self.session, 1, [10, 10, 30, 80], 0)

    def test_no_tracker_owned_truth_and_all_low_unused_boxes_available(self):
        self.assertEqual(self.session['truth'], [])
        self.assertEqual(len(gt.frame_candidates(self.session, 1)), 2)
        gt.label_detection(self.session, 1, 'low1', 'target', 1)
        row = self.session['truth'][0]
        self.assertEqual(row['bbox'], [60, 10, 80, 80])
        self.assertEqual(row['provenance'], 'user_detection')
        self.assertEqual(self.bundle, fixture())

    def test_manual_box_any_frame_survives_track_assignment(self):
        gt.add_manual_box(self.session, 1, [50, 20, 70, 90], 1)
        gt.assign_tracklet(self.session, 't1', 'target', 1)
        row = next(r for r in self.session['truth'] if r['frame_index'] == 1)
        self.assertEqual(row['bbox'], [50, 20, 70, 90])
        self.assertIsNone(row['detection_id'])
        self.assertEqual(row['provenance'], 'manual_box')
        self.assertEqual(self.session['reviewed_frames'], [])

    def test_non_target_is_separate_and_roundtrips(self):
        gt.assign_tracklet(self.session, 't1', 'non_target', None)
        loaded = json.loads(json.dumps(self.session))
        self.assertEqual(loaded['truth'][0]['role'], 'non_target')
        self.assertIsNone(loaded['truth'][0]['dancer_id'])
        self.assertEqual(len(loaded['truth']), 5)

    def test_relabel_same_detection_replaces_role_and_identity(self):
        gt.label_detection(self.session,0,'d0','target',1)
        gt.label_detection(self.session,0,'d0','non_target',None)
        self.assertEqual(len(self.session['truth']),1)
        self.assertEqual(self.session['truth'][0]['role'],'non_target')
        gt.set_setup_selection(self.session,2,[60,10,80,80],0)
        gt.label_detection(self.session,0,'d0','target',1)
        gt.label_detection(self.session,0,'d0','target',2)
        self.assertEqual(len(self.session['truth']),1)
        self.assertEqual(self.session['truth'][0]['dancer_id'],2)

    def test_conflicting_loaded_detection_truth_cannot_be_confirmed(self):
        gt.label_detection(self.session,0,'d0','target',1)
        conflict = dict(self.session['truth'][0],object_id='other',role='non_target',dancer_id=None)
        self.session['truth'].append(conflict)
        with self.assertRaises(ValueError):
            gt.confirm_range(self.session,0,0)

    def test_split_boundaries_do_not_drop_or_duplicate(self):
        with self.assertRaises(ValueError):
            gt.split_tracklet(self.session, 't1', 0)
        gt.split_tracklet(self.session, 't1', 4)
        points = [p['detection_id'] for t in self.session['tracklets'] for p in t['points']]
        self.assertEqual(sorted(points), ['d0', 'd2', 'd4'])
        self.assertEqual(len(points), len(set(points)))

    def test_seed_ambiguity_and_time_boundary(self):
        self.session['tracklets'].append(copy.deepcopy(self.session['tracklets'][0]))
        self.session['tracklets'][-1]['id'] = 't2'
        candidates = gt.set_setup_selection(self.session, 1, [10, 10, 30, 80], 0)
        self.assertEqual(candidates, ['t1', 't2'])
        self.assertIsNone(self.session['setup'][0]['seed_tracklet_id'])
        self.assertEqual(gt.seed_candidates(self.session, [10, 10, 30, 80], 2.4), ['t1', 't2'])
        self.assertEqual(gt.seed_candidates(self.session, [10, 10, 30, 80], 2.40001), [])

    def test_export_requires_independent_complete_review(self):
        gt.assign_tracklet(self.session, 't1', 'target', 1)
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)
        with self.assertRaises(ValueError):
            gt.confirm_range(self.session, 0, 5)
        gt.mark_visibility(self.session, 5, 1, 'unverifiable')
        gt.confirm_range(self.session, 0, 5)
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)
        for index in [1,3]:
            gt.label_detection(self.session,index,f'd{index}','target',1)
        gt.mark_visibility(self.session,5,1,'occluded')
        gt.confirm_range(self.session,0,5)
        exported = gt.export_truth(self.session)
        self.assertEqual(len(exported['frames']), 6)
        self.assertEqual(len(exported['frames'][1]['detection_assignments']), 2)
        self.assertEqual(exported['truth_authority'], 'human_image_review')
        gt.add_manual_box(self.session, 1, [15, 10, 40, 80], 1)
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)

    def test_unknown_frame_and_invalid_box_fail_without_mutation(self):
        before = copy.deepcopy(self.session)
        for frame, box in [(90, [0,0,1,1]), (0, [10,10,9,50]), (0, [0,0,200,200])]:
            with self.assertRaises(ValueError):
                gt.add_manual_box(self.session, frame, box, 1)
            self.assertEqual(self.session, before)

    def test_short_gaps_are_explicit_unreviewed_proposals_not_automatic_truth(self):
        gt.assign_tracklet(self.session, 't1', 'target', 1)
        gt.propose_gaps(self.session, 1)
        self.assertEqual(len(self.session['truth']), 5)
        self.assertFalse(any(r['frame_index'] == 5 for r in self.session['truth']), 'No extrapolation after the last confirmed anchor')
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)


class MetricTests(unittest.TestCase):
    def test_first_frame_substitution_deduplicated_and_all_frames_covered(self):
        matches = [dict(frame_index=i, pts=i/60, dancer_id=d, track_id=f't{d}', truth_role='non_target', verified=True)
                   for i, d in [(0,1), (0,1), (0,2), (1,1)]]
        reviews = [dict(issue_id='r', start_pts=0, end_pts=0, dancer_ids=[1], track_ids=[])]
        result = score_non_target_substitutions(matches, reviews)
        self.assertEqual(result['non_target_substitution_identity_frames'], 3)
        self.assertEqual(result['non_target_substitution_video_frames'], 2)
        self.assertEqual(result['unflagged_non_target_substitution_identity_frames'], 2)
        self.assertEqual(result['per_main_dancer_counts'], {'1':2, '2':1})
        self.assertFalse(result['review_coverage_pass'])

    def test_no_truth_is_not_zero_error(self):
        self.assertIsNone(score_non_target_substitutions([], [])['non_target_substitution_identity_frames'])
        row = dict(frame_index=0, pts=0, dancer_id=1, track_id='t', truth_role=None, verified=False)
        self.assertIsNone(score_non_target_substitutions([row], [])['non_target_substitution_identity_frames'])


if __name__ == '__main__':
    unittest.main()
