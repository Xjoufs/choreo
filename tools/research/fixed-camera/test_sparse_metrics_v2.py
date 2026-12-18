"""T1 协议 v2 判定（重叠遮挡格单列）的合成夹具测试；v1 的 sparse_metrics.score 必须不受影响。

python -m unittest test_sparse_metrics_v2 -v
"""
import copy
import unittest

import sparse_metrics as sm
import sparse_metrics_v2 as sm2


def truth(points, states=None, non_targets=()):
    """points: {dancer: (x, y) 归一化}；一个检查点 pts=0。"""
    states = states or {}
    return {'schema': 'choreostage-sparse-identity-truth-v1', 'source_id': 'studio-XX', 'source_sha256': 'b' * 64,
            'image_size': [100, 100], 'K': len(points), 'setup_pts': 0.0, 'formal_start_pts': None,
            'checkpoint_interval_seconds': 5.0, 'detection_hz': 10,
            'checkpoints': [{'pts': 0.0, 'source_frame_index': 0, 'origin': 'grid',
                             'dancers': {str(d): ({'state': states.get(d, 'visible'), 'point_xy_norm': list(p),
                                                   'point_xy_px': [p[0] * 100, p[1] * 100]}
                                                  if states.get(d, 'visible') == 'visible' else
                                                  {'state': states[d], 'point_xy_norm': None, 'point_xy_px': None})
                                         for d, p in points.items()}}],
            'events': [], 'non_targets': list(non_targets), 'review_status': 'frozen', 'provenance': {}}


def prediction(persons, signals=None):
    return {'schema': sm.PREDICTION_SCHEMA, 'frames': [{'pts': 0.0, 'persons': persons}], 'review_signals': signals or []}


def box(dancer, bbox, track='t'):
    return {'dancer_id': dancer, 'track_id': track, 'bbox_norm': bbox}


# 1 号点 (0.45, 0.5)，2 号点 (0.55, 0.5)，两人重叠
POINTS = {1: (0.45, 0.5), 2: (0.55, 0.5)}
E_BOX = [0.40, 0.2, 0.60, 0.8]  # 盖住 1 号和 2 号的点


class OverlapRuleTests(unittest.TestCase):
    def test_all_three_conditions_make_occlusion_overlap(self):
        t, p = truth(POINTS), prediction([box(2, E_BOX, 'e')])
        v1 = sm.score(t, p)
        self.assertEqual(v1['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')
        v2 = sm2.score_v2(t, p)
        cell = v2['checkpoints'][0]['dancers']['1']
        self.assertEqual(cell['outcome'], 'occlusion_overlap')
        self.assertEqual(cell['overlap_with'], '2')
        self.assertEqual(v2['checkpoints'][0]['dancers']['2']['outcome'], 'correct')
        m = v2['metrics']
        self.assertEqual((m['identity_error_checkpoints'], m['unflagged_identity_errors'], m['occlusion_overlap_checkpoints']), (0, 0, 1))
        self.assertEqual(v2['failure_cases'], [])

    def test_dancer_with_own_box_elsewhere_stays_identity_error(self):
        t = truth(POINTS)
        p = prediction([box(2, E_BOX, 'e'), box(1, [0.0, 0.0, 0.1, 0.1], 'd')])  # 1 号有自己的框，只是不在点上
        self.assertEqual(sm2.score_v2(t, p)['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')

    def test_wrong_box_not_covering_its_own_dancer_stays_identity_error(self):
        t = truth({1: (0.45, 0.5), 2: (0.90, 0.5)})  # 2 号本人在别处，这个 2 号框只盖住 1 号
        p = prediction([box(2, E_BOX, 'e')])
        self.assertEqual(sm2.score_v2(t, p)['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')

    def test_owner_not_visible_stays_identity_error(self):
        t = truth(POINTS, states={2: 'occluded'})
        p = prediction([box(2, E_BOX, 'e')])
        self.assertEqual(sm2.score_v2(t, p)['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')

    def test_any_covering_box_that_is_itself_wrong_keeps_identity_error(self):
        t = truth({1: (0.45, 0.5), 2: (0.55, 0.5), 3: (0.90, 0.5)})
        p = prediction([box(2, E_BOX, 'e'), box(3, [0.42, 0.3, 0.48, 0.7], 'f')])  # 3 号框盖住 1 号点，但不盖 3 号自己
        self.assertEqual(sm2.score_v2(t, p)['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')

    def test_unnumbered_box_only_is_still_missing(self):
        t, p = truth(POINTS), prediction([box(None, E_BOX, 'raw')])
        v2 = sm2.score_v2(t, p)
        self.assertEqual(v2['checkpoints'][0]['dancers']['1']['outcome'], 'missing')
        self.assertEqual(v2['metrics']['occlusion_overlap_checkpoints'], 0)

    def test_flagged_overlap_is_counted_once_and_not_as_flagged_error(self):
        t = truth(POINTS)
        p = prediction([box(2, E_BOX, 'e')], [{'pts_start': 0.0, 'pts_end': 0.0, 'dancers': [1], 'track_ids': ['e'], 'reason': 'x'}])
        m = sm2.score_v2(t, p)['metrics']
        self.assertEqual((m['identity_error_checkpoints'], m['unflagged_identity_errors'], m['occlusion_overlap_checkpoints']), (0, 0, 1))


class V1UnchangedTests(unittest.TestCase):
    def test_score_v2_does_not_mutate_inputs_or_change_v1(self):
        t, p = truth(POINTS), prediction([box(2, E_BOX, 'e')])
        t0, p0 = copy.deepcopy(t), copy.deepcopy(p)
        before = sm.score(t, p)
        sm2.score_v2(t, p)
        self.assertEqual(t, t0)
        self.assertEqual(p, p0)
        self.assertEqual(sm.score(t, p), before)

    def test_metrics_keep_v1_keys_and_add_overlap(self):
        t, p = truth(POINTS), prediction([box(2, E_BOX, 'e')])
        v1, v2 = sm.score(t, p)['metrics'], sm2.score_v2(t, p)['metrics']
        self.assertTrue(set(v1) <= set(v2))
        self.assertIn('occlusion_overlap_checkpoints', v2)
        self.assertEqual(v1['correct_checkpoints'], v2['correct_checkpoints'])
        self.assertEqual(v1['missing_checkpoints'], v2['missing_checkpoints'])


if __name__ == '__main__':
    unittest.main()
