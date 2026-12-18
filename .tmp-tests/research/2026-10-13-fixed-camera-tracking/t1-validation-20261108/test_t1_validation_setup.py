"""t1_validation_setup 的单元测试：前缀停止条件、与开发集 derive_setup（全量真值）结果相同、输入一致性核对。

python -m unittest test_t1_validation_setup -v
"""
import copy
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / 't1-matrix-20261104'))
import t1_setup  # noqa: E402
import t1_validation_setup as vs  # noqa: E402

SHA = 'a' * 64
BOXES = [[0, 0, 100, 200], [200, 0, 300, 200], [400, 0, 500, 200]]
CENTRES = [[50, 100], [250, 100], [450, 100]]


def bundle(frames=4):
    out = {'asset_id': 'studio-x', 'source_sha256': SHA, 'width': 1920, 'height': 1080, 'frames': []}
    for i in range(frames):
        pts = i * 5.0
        out['frames'].append({'index': i * 150, 'pts': pts, 'detector_ran': True, 'detection_cap_reached': False,
                              'detections': [{'id': f'f{i:06d}-d{j:03d}', 'bbox': list(b), 'score': 0.9} for j, b in enumerate(BOXES)]})
    return out


def visible(i):
    return {'state': 'visible', 'point_xy_norm': [CENTRES[i][0] / 1920, CENTRES[i][1] / 1080], 'point_xy_px': list(CENTRES[i])}


def occluded():
    return {'state': 'occluded', 'point_xy_norm': None, 'point_xy_px': None}


def truth(rows):
    """rows: 每个检查点一个 dict {dancer: entry}；None 表示还没标。"""
    t = {'schema': 'choreostage-sparse-identity-truth-v1', 'source_id': 'studio-x', 'source_sha256': SHA, 'image_size': [1920, 1080],
         'K': 3, 'setup_pts': 0.0, 'video_fps': 30.0, 'checkpoints': [], 'events': [], 'non_targets': [], 'review_status': 'draft'}
    for i, row in enumerate(rows):
        t['checkpoints'].append({'pts': i * 5.0, 'source_frame_index': i * 150, 'origin': 'grid', 'dancers': dict(row or {})})
    return t


ALL = {'1': visible(0), '2': visible(1), '3': visible(2)}
ONE_OCCLUDED = {'1': visible(0), '2': occluded(), '3': visible(2)}


class PrefixStatus(unittest.TestCase):
    def test_nothing_annotated_asks_for_first_checkpoint(self):
        s = vs.prefix_status(truth([None, None, None, None]), bundle())
        self.assertFalse(s['ready'])
        self.assertEqual(s['next_pts'], 0.0)

    def test_first_checkpoint_all_seedable_is_enough(self):
        s = vs.prefix_status(truth([ALL, None, None, None]), bundle())
        self.assertTrue(s['ready'])
        self.assertEqual(s['end_index'], 0)
        self.assertEqual(s['basis'], 'first_checkpoint_with_all_k_seedable')

    def test_partial_checkpoint_is_not_complete(self):
        s = vs.prefix_status(truth([{'1': visible(0), '2': visible(1)}, None, None, None]), bundle())
        self.assertFalse(s['ready'])
        self.assertEqual(s['next_pts'], 0.0)

    def test_occluded_dancer_needs_next_checkpoint(self):
        s = vs.prefix_status(truth([ONE_OCCLUDED, None, None, None]), bundle())
        self.assertFalse(s['ready'])
        self.assertEqual(s['next_pts'], 5.0)
        self.assertEqual(s['seedable_by_checkpoint'], [{'pts': 0.0, 'seedable': 2, 'K': 3}])
        s = vs.prefix_status(truth([ONE_OCCLUDED, ALL, None, None]), bundle())
        self.assertTrue(s['ready'])
        self.assertEqual(s['end_index'], 1)

    def test_two_dancers_in_one_box_are_not_seedable(self):
        shared = {'1': visible(0), '2': {'state': 'visible', 'point_xy_norm': [60 / 1920, 120 / 1080], 'point_xy_px': [60, 120]}, '3': visible(2)}
        s = vs.prefix_status(truth([shared, None, None, None]), bundle())
        self.assertFalse(s['ready'])
        self.assertEqual(s['seedable_by_checkpoint'][0]['seedable'], 1)

    def test_no_checkpoint_with_all_k_falls_back_to_full_truth(self):
        s = vs.prefix_status(truth([ONE_OCCLUDED] * 4), bundle())
        self.assertTrue(s['ready'])
        self.assertEqual(s['end_index'], 3)
        self.assertEqual(s['basis'], 'full_truth_no_checkpoint_with_all_k_seedable')


class SameAsDevelopmentRule(unittest.TestCase):
    """前缀推出的 setup 必须和开发集用全量真值跑 derive_setup 的结果逐字节相同。"""

    def assert_same(self, rows_prefix, rows_full):
        b = bundle()
        setup, derivation, status = vs.derive_from_prefix('studio-x', truth(rows_prefix), b)
        full_setup, full_derivation = t1_setup.derive_setup('studio-x', truth(rows_full), b)
        self.assertEqual(setup, full_setup)
        self.assertEqual(derivation['primary_checkpoint_pts'], full_derivation['primary_checkpoint_pts'])
        self.assertEqual(derivation['per_dancer'], full_derivation['per_dancer'])
        self.assertEqual(derivation['unseeded_dancers'], [])
        return setup, derivation, status

    def test_first_checkpoint(self):
        setup, derivation, _ = self.assert_same([ALL, None, None, None], [ALL, ONE_OCCLUDED, ALL, ALL])
        self.assertEqual([s['dancer_id'] for s in setup['selections']], [1, 2, 3])
        self.assertEqual({s['frame_index'] for s in setup['selections']}, {0})
        self.assertEqual(derivation['validation_prefix']['checkpoint_pts'], [0.0])

    def test_second_checkpoint_after_occlusion(self):
        _, derivation, _ = self.assert_same([ONE_OCCLUDED, ALL, None, None], [ONE_OCCLUDED, ALL, ALL, ONE_OCCLUDED])
        self.assertEqual(derivation['primary_checkpoint_pts'], 5.0)
        self.assertEqual(derivation['validation_prefix']['checkpoint_pts'], [0.0, 5.0])

    def test_later_annotations_beyond_prefix_are_ignored(self):
        self.assert_same([ALL, ONE_OCCLUDED, ALL, ALL], [ALL, ONE_OCCLUDED, ALL, ALL])

    def test_not_ready_refuses(self):
        with self.assertRaises(ValueError):
            vs.derive_from_prefix('studio-x', truth([ONE_OCCLUDED, None, None, None]), bundle())


class InputChecks(unittest.TestCase):
    def test_source_mismatch_refuses(self):
        t = truth([ALL, None, None, None])
        t['source_sha256'] = 'b' * 64
        with self.assertRaises(ValueError):
            vs.derive_from_prefix('studio-x', t, bundle())

    def test_asset_mismatch_refuses(self):
        with self.assertRaises(ValueError):
            vs.derive_from_prefix('studio-y', truth([ALL, None, None, None]), bundle())

    def test_annotation_and_pilot_frames_must_match(self):
        a, p = bundle(), bundle()
        vs.check_same_frames(a, p)
        p['frames'][1]['detections'][0]['bbox'][0] += 1
        with self.assertRaises(ValueError):
            vs.check_same_frames(a, p)

    def test_expected_k(self):
        vs.check_k('studio-03', {'K': 5})
        with self.assertRaises(ValueError):
            vs.check_k('studio-03', {'K': 4})

    def test_setup_has_no_tracker_fields(self):
        setup, _, _ = vs.derive_from_prefix('studio-x', truth([ALL, None, None, None]), bundle())
        self.assertEqual(set(setup), {'asset_id', 'source_sha256', 'selections'})
        for s in setup['selections']:
            self.assertEqual(set(s), {'dancer_id', 'frame_index', 'pts', 'bbox'})


class PrefixSnapshot(unittest.TestCase):
    """setup 锁定后，完整真值的前缀检查点必须与推种子时的快照完全相同。"""

    def test_snapshot_round_trip(self):
        t = truth([ONE_OCCLUDED, ALL, None, None])
        snap = vs.prefix_snapshot(t, 1)
        self.assertEqual([c['pts'] for c in snap['checkpoints']], [0.0, 5.0])
        full = truth([ONE_OCCLUDED, ALL, ALL, ALL])
        self.assertEqual(vs.prefix_differences(snap, full), [])

    def test_changed_point_is_reported(self):
        t = truth([ALL, None, None, None])
        snap = vs.prefix_snapshot(t, 0)
        full = truth([ALL, ALL, ALL, ALL])
        full['checkpoints'][0]['dancers']['2'] = copy.deepcopy(visible(2))
        self.assertEqual(len(vs.prefix_differences(snap, full)), 1)

    def test_changed_k_is_reported(self):
        snap = vs.prefix_snapshot(truth([ALL, None, None, None]), 0)
        full = truth([ALL, ALL, ALL, ALL])
        full['K'] = 4
        self.assertTrue(vs.prefix_differences(snap, full))


class SetupMeta(unittest.TestCase):
    def test_meta_fields(self):
        b = bundle()
        t = truth([ALL, None, None, None])
        m = vs.setup_meta('studio-x', t, b)
        self.assertEqual(m['K'], 3)
        self.assertEqual(m['image_size'], [1920, 1080])
        self.assertEqual(m['start_pts'], 0.0)
        self.assertEqual(m['end_pts'], 15.0)
        self.assertAlmostEqual(m['video_fps'], 30.0)
        self.assertEqual(m['source_sha256'], SHA)


if __name__ == '__main__':
    unittest.main()
