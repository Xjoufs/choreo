"""稀疏评分器的合成夹具测试（不读真实视频、不依赖 cv2）。"""
import json
import unittest
from pathlib import Path

import sparse_metrics as sm


def truth_1x1(pts=0.0, state='visible', point=(0.5, 0.5)):
    """一个检查点、一位主舞的最小真值。"""
    return {
        'schema': 'choreostage-sparse-identity-truth-v1', 'source_id': 'studio-XX',
        'source_sha256': 'b' * 64, 'image_size': [100, 200], 'K': 1,
        'setup_pts': 0.0, 'formal_start_pts': None, 'checkpoint_interval_seconds': 5.0,
        'detection_hz': 10,
        'checkpoints': [{'pts': pts, 'source_frame_index': int(round(pts * 10)), 'origin': 'grid',
                         'dancers': {'1': {'state': state,
                                           'point_xy_norm': list(point) if state == 'visible' else None,
                                           'point_xy_px': [point[0] * 100, point[1] * 200] if state == 'visible' else None}}}],
        'events': [], 'non_targets': [], 'review_status': 'frozen', 'provenance': {},
    }


def prediction(frames, signals=None):
    return {'schema': sm.PREDICTION_SCHEMA, 'frames': frames, 'review_signals': signals or []}


def person(dancer, bbox, track='t1'):
    return {'dancer_id': dancer, 'track_id': track, 'bbox_norm': bbox}


class GeometryTests(unittest.TestCase):
    def test_point_in_bbox_inclusive(self):
        box = [0.2, 0.2, 0.6, 0.6]
        self.assertTrue(sm.point_in_bbox([0.5, 0.5], box))
        self.assertTrue(sm.point_in_bbox([0.2, 0.6], box))
        self.assertFalse(sm.point_in_bbox([0.1, 0.5], box))
        self.assertFalse(sm.point_in_bbox(None, box))

    def test_iou_bounds(self):
        self.assertAlmostEqual(sm.iou([0, 0, 1, 1], [0, 0, 1, 1]), 1.0)
        self.assertEqual(sm.iou([0, 0, 1, 1], [2, 2, 3, 3]), 0.0)
        self.assertAlmostEqual(sm.iou([0, 0, 1, 1], [0, 0, 0.5, 0.5]), 0.25, places=6)


class ConversionTests(unittest.TestCase):
    def test_row_predictions_group_by_pts_and_normalise(self):
        rows = [{'frame_index': 0, 'pts': 0.0, 'dancer_id': 1, 'track_id': 'a',
                 'bbox': [10.0, 20.0, 50.0, 80.0]},
                {'frame_index': 0, 'pts': 0.0, 'dancer_id': 2, 'track_id': 'b',
                 'bbox': [60.0, 20.0, 90.0, 80.0]}]
        out = sm.convert_row_predictions(rows, [100, 200])
        self.assertEqual(len(out['frames']), 1)
        self.assertEqual(out['frames'][0]['persons'][0]['bbox_norm'], [0.1, 0.1, 0.5, 0.4])

    def test_row_predictions_require_frame_index_instead_of_guessing(self):
        rows = [{'pts': 0.0, 'dancer_id': 1, 'track_id': 'a', 'bbox': [10.0, 20.0, 50.0, 80.0]}]
        with self.assertRaisesRegex(ValueError, 'frame_index'):
            sm.convert_row_predictions(rows, [100, 200])

    def test_iphone_export_uses_top_level_fps_when_frame_index_missing(self):
        project = {'videoFps': 30,
                   'frames': [{'pts': 1.0, 'persons': [{'targetDancerId': 1, 'bbox': [1.0, 2.0, 3.0, 4.0]}]},
                              {'pts': 2.5, 'persons': []}]}
        out = sm.convert_iphone_export(project, [100, 200])
        self.assertEqual([row['source_frame_index'] for row in out['frames']], [30, 75])

    def test_iphone_export_requires_frame_index_or_fps(self):
        project = {'frames': [{'pts': 1.5, 'persons': []}]}
        with self.assertRaisesRegex(ValueError, 'frameIndex'):
            sm.convert_iphone_export(project, [100, 200])

    def test_iphone_export_null_frame_index_without_fps_is_a_clear_error(self):
        """JSON 里 frameIndex 为 null（NaN 序列化结果）不能当帧号，也不能抛 TypeError。"""
        project = {'frames': [{'pts': 1.5, 'frameIndex': None, 'persons': []}]}
        with self.assertRaisesRegex(ValueError, 'frameIndex'):
            sm.convert_iphone_export(project, [100, 200])

    def test_iphone_export_accepts_explicit_fps_argument(self):
        project = {'frames': [{'pts': 2.0, 'persons': []}]}
        out = sm.convert_iphone_export(project, [100, 200], fps=15)
        self.assertEqual(out['frames'][0]['source_frame_index'], 30)


        project = {'frames': [{'pts': 1.0, 'frameIndex': 3,
                               'persons': [{'targetDancerId': 2, 'bbox': [10.0, 20.0, 50.0, 80.0], 'trackId': 7}],
                               'needsReview': True,
                               'identityBreaks': [{'ptsStart': 0.5, 'ptsEnd': 1.5, 'dancerIds': [2],
                                                   'reason': 'swap'}]}]}
        out = sm.convert_iphone_export(project, [100, 200])
        self.assertEqual(out['frames'][0]['persons'][0]['dancer_id'], 2)
        self.assertEqual(out['frames'][0]['persons'][0]['track_id'], '7')
        self.assertEqual(len(out['review_signals']), 2)
        self.assertEqual(out['review_signals'][1]['reason'], 'swap')


class OutcomeTests(unittest.TestCase):
    def test_correct_when_own_box_contains_point(self):
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'correct')
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)

    def test_identity_error_when_another_dancer_box_contains_point(self):
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6])]}]))
        outcome = result['checkpoints'][0]['dancers']['1']
        self.assertEqual(outcome['outcome'], 'identity_error')
        self.assertEqual(outcome['wrong_dancer_id'], '2')
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 1)
        self.assertEqual(result['failure_cases'][0]['pts'], 0.0)

    def test_missing_when_no_box_contains_point(self):
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(1, [0.7, 0.7, 0.9, 0.9])]}]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'missing')
        self.assertEqual(result['metrics']['missing_checkpoints'], 1)
        self.assertEqual(result['metrics']['missing_with_unnumbered_box_checkpoints'], 0)

    def test_unnumbered_box_over_point_is_missing_not_identity_error(self):
        """用户 2026-11-04 决定：只被无编号框盖住 = 人在、号丢了，按漏检算，不记错认、不进失败案例。"""
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(None, [0.4, 0.4, 0.6, 0.6], track='raw7')]}]))
        outcome = result['checkpoints'][0]['dancers']['1']
        self.assertEqual(outcome['outcome'], 'missing')
        self.assertIsNone(outcome['wrong_dancer_id'])
        self.assertEqual(result['metrics']['missing_checkpoints'], 1)
        self.assertEqual(result['metrics']['missing_with_unnumbered_box_checkpoints'], 1)
        self.assertEqual(result['metrics']['identity_error_checkpoints'], 0)
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)
        self.assertEqual(result['failure_cases'], [])

    def test_numbered_wrong_box_still_wins_over_unnumbered_box(self):
        persons = [person(None, [0.4, 0.4, 0.6, 0.6], track='raw7'), person(2, [0.3, 0.3, 0.7, 0.7], track='t2')]
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': persons}]))
        outcome = result['checkpoints'][0]['dancers']['1']
        self.assertEqual((outcome['outcome'], outcome['wrong_dancer_id']), ('identity_error', '2'))
        self.assertEqual(result['metrics']['missing_with_unnumbered_box_checkpoints'], 0)

    def test_non_target_substitution_is_flagged_separately(self):
        truth = truth_1x1()
        truth['non_targets'] = [{'pts': 0.0, 'source_frame_index': 0, 'label': 'bystander',
                                 'point_xy_norm': [0.45, 0.5], 'point_xy_px': [45, 100]}]
        # 2026-11-04 起无编号框只算 missing，所以顶替必须由带别人编号的框触发
        result = sm.score(truth, prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6])]}]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'non_target_substitution')
        self.assertEqual(result['metrics']['non_target_substitution_checkpoints'], 1)

    def test_phantom_when_occluded_dancer_still_has_box(self):
        result = sm.score(truth_1x1(state='occluded'),
                          prediction([{'pts': 0.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'phantom')
        self.assertEqual(result['metrics']['phantom_checkpoints'], 1)
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)

    def test_uncertain_checkpoint_is_skipped_entirely(self):
        truth = truth_1x1(state='uncertain')
        truth['checkpoints'][0]['dancers']['2'] = {'state': 'visible', 'point_xy_norm': [0.1, 0.1],
                                                   'point_xy_px': [10, 20]}
        truth['K'] = 2
        result = sm.score(truth, prediction([{'pts': 0.0, 'persons': [person(2, [0.0, 0.0, 0.2, 0.2])]}]))
        self.assertEqual(result['checkpoints'][0]['skipped'], 'uncertain')
        self.assertEqual(result['metrics']['skipped_uncertain_checkpoints'], 1)
        self.assertEqual(result['metrics']['correct_checkpoints'], 0)

    def test_no_frame_within_tolerance_counts_as_missing(self):
        result = sm.score(truth_1x1(), prediction([{'pts': 3.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'missing')


class SignalTests(unittest.TestCase):
    def test_flagged_error_is_not_counted_in_unflagged(self):
        signal = {'pts_start': 0.0, 'pts_end': 10.0, 'dancers': [1], 'track_ids': [], 'reason': 'swap'}
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6])]}],
                                                  [signal]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')
        self.assertTrue(result['checkpoints'][0]['dancers']['1']['flagged'])
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)
        self.assertEqual(result['metrics']['identity_error_checkpoints'], 1)

    def test_signal_for_other_dancer_does_not_flag(self):
        signal = {'pts_start': 0.0, 'pts_end': 10.0, 'dancers': [9], 'track_ids': [], 'reason': 'other'}
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6])]}],
                                                  [signal]))
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 1)

    def test_app_zero_width_break_at_matched_frame_flags_checkpoint(self):
        """App 的 identityBreak 只有帧时刻；检查点 5.0 配到 4.9716 那帧时也必须算已提示。"""
        signal = {'pts_start': 4.9716, 'pts_end': 4.9716, 'dancers': [], 'track_ids': ['t9'],
                  'reason': 'identity-switch'}
        result = sm.score(truth_1x1(pts=5.0),
                          prediction([{'pts': 4.9716, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6], 't9')]}],
                                     [signal]))
        self.assertEqual(result['checkpoints'][0]['dancers']['1']['outcome'], 'identity_error')
        self.assertTrue(result['checkpoints'][0]['dancers']['1']['flagged'])
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)

    def test_zero_width_break_on_neighbour_frame_does_not_flag(self):
        signal = {'pts_start': 5.1, 'pts_end': 5.1, 'dancers': [], 'track_ids': ['t9'],
                  'reason': 'identity-switch'}
        result = sm.score(truth_1x1(pts=5.0),
                          prediction([{'pts': 4.9716, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6], 't9')]},
                                      {'pts': 5.1, 'persons': []}], [signal]))
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 1)

    def test_break_on_unrelated_track_does_not_flag(self):
        """同帧别人的 track 断了，不能把 1 号的错认算成已提示。"""
        signal = {'pts_start': 0.0, 'pts_end': 0.0, 'dancers': [], 'track_ids': ['t7'],
                  'reason': 'lost'}
        result = sm.score(truth_1x1(),
                          prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6], 't9'),
                                                               person(3, [0.0, 0.0, 0.1, 0.1], 't7')]}],
                                     [signal]))
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 1)

    def test_break_on_track_carrying_dancer_id_flags(self):
        """1 号编号被挂到别处的框上（该框 track 断了），也是在提示 1 号。"""
        signal = {'pts_start': 0.0, 'pts_end': 0.0, 'dancers': [], 'track_ids': ['t1'],
                  'reason': 'identity-switch'}
        result = sm.score(truth_1x1(),
                          prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6], 't9'),
                                                               person(1, [0.0, 0.0, 0.1, 0.1], 't1')]}],
                                     [signal]))
        self.assertEqual(result['metrics']['unflagged_identity_errors'], 0)

    def test_review_items_merge_and_rate(self):
        signals = [{'pts_start': 0.0, 'pts_end': 5.0}, {'pts_start': 4.0, 'pts_end': 9.0},
                   {'pts_start': 30.0, 'pts_end': 31.0}]
        stats = sm.review_items_per_minute(signals, 60.0)
        self.assertEqual(stats['items'], 2)
        self.assertAlmostEqual(stats['items_per_minute'], 2.0)
        self.assertEqual(stats['max_items_in_60s'], 2)


class AggregateTests(unittest.TestCase):
    def test_worst_video_is_max_unflagged(self):
        clean = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]))
        bad = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(2, [0.4, 0.4, 0.6, 0.6])]}]))
        clean['source_id'], bad['source_id'] = 'studio-05', 'studio-10'
        report = sm.aggregate([clean, bad])
        self.assertEqual(report['worst_video']['source_id'], 'studio-10')
        self.assertTrue(report['failure_cases'])

    def test_aggregate_requires_worst_video_and_failure_cases(self):
        result = sm.score(truth_1x1(), prediction([{'pts': 0.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]))
        with self.assertRaises(ValueError):
            sm.aggregate([result], must_include=('worst_video', 'not_a_field'))


class SelfConsistencyTests(unittest.TestCase):
    def dense(self, rows, width=100, height=200, k=1):
        frames = []
        for frame_index, pts, truth_rows in rows:
            frames.append({'source_frame_index': frame_index, 'pts': pts,
                           'truth': [{'role': 'target', 'dancer_id': d, 'bbox': box,
                                      'visibility': 'visible'} for d, box in truth_rows]})
        return {'asset_id': 'studio-05', 'source_sha256': 'c' * 64, 'expected_k': k,
                'image_size': [width, height], 'width': width, 'height': height,
                'setup': {'setup_pts': 0.0}, 'frames': frames}

    def test_derived_sparse_matches_dense_direction(self):
        dense = self.dense([(0, 0.0, [(1, [10, 20, 50, 80])]),
                            (50, 5.0, [(1, [10, 20, 50, 80])])])
        sparse = sm.derive_sparse_from_dense(dense)
        self.assertEqual([row['pts'] for row in sparse['checkpoints']], [0.0, 5.0])
        rows = [{'frame_index': 0, 'pts': 0.0, 'dancer_id': 1, 'track_id': 'a', 'bbox': [10, 20, 50, 80]},
                {'frame_index': 50, 'pts': 5.0, 'dancer_id': 1, 'track_id': 'a', 'bbox': [10, 20, 50, 80]}]
        outcome = sm.self_consistency(dense, sparse, rows, [100, 200])
        self.assertEqual(outcome['disagreements'], [])
        self.assertEqual(outcome['sparse']['metrics']['unflagged_identity_errors'], 0)

    def test_self_consistency_reports_disagreement(self):
        dense = self.dense([(0, 0.0, [(1, [10, 20, 50, 80])])])
        sparse = sm.derive_sparse_from_dense(dense)
        rows = [{'frame_index': 0, 'pts': 0.0, 'dancer_id': 2, 'track_id': 'b', 'bbox': [10, 20, 50, 80]}]
        outcome = sm.self_consistency(dense, sparse, rows, [100, 200])
        self.assertEqual(outcome['disagreements'], [])

    def test_derive_preserves_occluded_without_point(self):
        dense = self.dense([(0, 0.0, [(1, [10, 20, 50, 80])])])
        dense['frames'][0]['truth'][0]['visibility'] = 'occluded'
        sparse = sm.derive_sparse_from_dense(dense)
        entry = sparse['checkpoints'][0]['dancers']['1']
        self.assertEqual(entry['state'], 'occluded')
        self.assertIsNone(entry['point_xy_norm'])


class ProvenanceToleranceTests(unittest.TestCase):
    """provenance 是来源记录：评分器不得要求、也不得拒绝其中的键（决策 2026-10-24 06:30 第 2 项）。"""

    def test_unknown_provenance_keys_do_not_block_scoring(self):
        truth = truth_1x1()
        truth['provenance'] = {
            'anchor_pts': 0.0, 'anchor_source': 'user',
            'bundle_path': 'C:/tmp/studio-06-pilot/BUNDLE.json', 'bundle_sha256': 'c' * 64,
            'future_key': {'nested': [1, 2, 3]},
        }
        frames = [{'pts': 0.0, 'persons': [person(1, [0.4, 0.4, 0.6, 0.6])]}]
        result = sm.score(truth, prediction(frames), image_size=[100, 200], duration_pts=5.0)
        self.assertEqual(result['metrics']['correct_checkpoints'], 1)
        self.assertEqual(result['metrics']['identity_error_checkpoints'], 0)


class IphoneExportFixtureTests(unittest.TestCase):
    """用 App 真实导出的固定样例验证字段对齐（决策 2026-10-25 03:35 第 3 项）。"""

    def load(self):
        path = Path(__file__).parent / 'fixtures' / 'iphone-export-sample.json'
        return json.loads(path.read_text(encoding='utf-8'))

    def test_app_export_fixture_converts_with_real_schema(self):
        out = sm.convert_iphone_export(self.load())
        self.assertEqual([row['pts'] for row in out['frames']], [0.0, 0.5])
        self.assertEqual([row['source_frame_index'] for row in out['frames']], [0, 5])
        first = out['frames'][0]['persons'][0]
        self.assertEqual(first['dancer_id'], 1)
        self.assertEqual(first['track_id'], 'track-1')
        for got, want in zip(first['bbox_norm'], [100 / 1920, 200 / 1080, 220 / 1920, 900 / 1080]):
            self.assertAlmostEqual(got, want, places=5)
        self.assertEqual(first['bbox_px'], [100.0, 200.0, 220.0, 900.0])

    def test_app_export_breaks_and_needs_review_become_signals(self):
        out = sm.convert_iphone_export(self.load())
        breaks = [row for row in out['review_signals'] if row['reason'] == 'identity-switch']
        self.assertEqual(len(breaks), 1)
        self.assertEqual(breaks[0]['track_ids'], ['track-2'])
        self.assertEqual(breaks[0]['dancers'], [])
        self.assertEqual(breaks[0]['pts_start'], 0.5)
        self.assertEqual(breaks[0]['pts_end'], 0.5)
        needs_review = [row for row in out['review_signals'] if row['reason'] == 'needsReview']
        self.assertEqual(len(needs_review), 1)
        self.assertEqual(needs_review[0]['pts_start'], 0.5)

    def test_app_export_accepts_explicit_image_size_override(self):
        out = sm.convert_iphone_export(self.load(), image_size=[960, 540])
        first = out['frames'][0]['persons'][0]
        for got, want in zip(first['bbox_norm'], [100 / 960, 200 / 540, 220 / 960, 900 / 540]):
            self.assertAlmostEqual(got, want, places=5)

    def test_app_export_rejects_identity_break_without_identity(self):
        """空 identityBreak 会被 _signal_covers 当作「该时刻所有人都已提示」，必须报错。"""
        project = {'sampleFps': 30, 'autoAnalysis': {'frames': [{
            'timestamp': 0.5, 'frameIndex': 15,
            'imageSize': {'width': 1920, 'height': 1080},
            'persons': [],
            'identityBreaks': [{'timestamp': 0.5, 'reason': 'identity-switch'}],
        }]}}
        with self.assertRaisesRegex(ValueError, 'identityBreak 既无 trackId'):
            sm.convert_iphone_export(project)


if __name__ == '__main__':
    unittest.main()
