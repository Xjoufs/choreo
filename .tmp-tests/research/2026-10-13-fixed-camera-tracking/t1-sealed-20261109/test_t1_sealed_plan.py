import copy
import unittest

import t1_sealed_plan as sp

K = 2
TIMES = [0.0, 5.0, 10.0, 15.0, 20.0]


def cell(state='visible', x=0.5):
    if state == 'visible':
        return {'state': state, 'point_xy_norm': [x, 0.5], 'point_xy_px': [x * 100, 50.0]}
    return {'state': state, 'point_xy_norm': None, 'point_xy_px': None}


def truth(filled):
    """filled：已标完的检查点时刻集合；其余检查点为空。"""
    rows = [{'pts': t, 'source_frame_index': int(t * 30), 'origin': 'grid',
             'dancers': ({'1': cell(x=0.2), '2': cell('occluded')} if t in filled else {})} for t in TIMES]
    return {'source_id': 'studio-02', 'source_sha256': 'abc', 'image_size': [100, 100], 'K': K, 'setup_pts': 0.0,
            'video_fps': 30.0, 'checkpoint_interval_seconds': 5.0, 'checkpoints': rows}


class SnapshotTest(unittest.TestCase):
    def test_prefix_is_contiguous_complete_run_from_start_plus_anchor_rows(self):
        snap = sp.snapshot_of(truth({0.0, 5.0, 15.0}), [15.0])
        self.assertEqual([r['pts'] for r in snap['prefix']], [0.0, 5.0])
        self.assertEqual([r['pts'] for r in snap['anchors']], [15.0])
        self.assertEqual(snap['anchor_times'], [15.0])
        self.assertEqual(snap['K'], K)

    def test_snapshot_is_a_copy(self):
        t = truth({0.0, 10.0})
        snap = sp.snapshot_of(t, [10.0])
        t['checkpoints'][0]['dancers']['1']['state'] = 'uncertain'
        self.assertEqual(snap['prefix'][0]['dancers']['1']['state'], 'visible')

    def test_refuses_when_first_checkpoint_incomplete(self):
        with self.assertRaises(ValueError):
            sp.snapshot_of(truth({5.0, 10.0}), [10.0])

    def test_refuses_when_anchor_row_incomplete_or_off_grid(self):
        with self.assertRaises(ValueError):
            sp.snapshot_of(truth({0.0}), [10.0])
        with self.assertRaises(ValueError):
            sp.snapshot_of(truth({0.0, 10.0}), [12.0])


class DifferencesTest(unittest.TestCase):
    def setUp(self):
        self.snap = sp.snapshot_of(truth({0.0, 5.0, 15.0}), [15.0])

    def test_no_difference_when_rest_filled_later(self):
        self.assertEqual(sp.snapshot_differences(self.snap, truth(set(TIMES))), [])

    def test_detects_changed_prefix_cell(self):
        t = truth(set(TIMES))
        t['checkpoints'][1]['dancers']['1'] = cell(x=0.7)
        self.assertEqual(len(sp.snapshot_differences(self.snap, t)), 1)

    def test_detects_changed_anchor_cell_and_header(self):
        t = truth(set(TIMES))
        t['checkpoints'][3]['dancers']['2'] = cell('out_of_view')
        t['K'] = 3
        diffs = sp.snapshot_differences(self.snap, t)
        self.assertEqual(len(diffs), 2)

    def test_detects_missing_row(self):
        t = truth(set(TIMES))
        t['checkpoints'] = [r for r in t['checkpoints'] if r['pts'] != 15.0]
        self.assertEqual(len(sp.snapshot_differences(self.snap, t)), 1)


class RegistrationProblemsTest(unittest.TestCase):
    def frozen(self):
        t = truth(set(TIMES))
        t['review_status'] = 'frozen'
        return t

    def args(self, t, **over):
        a = dict(asset='studio-02', truth=t, grid=list(TIMES), anchor_times=[15.0], source_sha256='abc',
                 snapshot=sp.snapshot_of(truth({0.0, 15.0}), [15.0]))
        a.update(over)
        return a

    def test_clean(self):
        self.assertEqual(sp.registration_problems(**self.args(self.frozen())), [])

    def test_each_gate(self):
        draft = self.frozen()
        draft['review_status'] = 'draft'
        self.assertTrue(sp.registration_problems(**self.args(draft)))
        self.assertTrue(sp.registration_problems(**self.args(self.frozen(), source_sha256='zzz')))
        self.assertTrue(sp.registration_problems(**self.args(self.frozen(), grid=TIMES[:-1])))
        self.assertTrue(sp.registration_problems(**self.args(self.frozen(), anchor_times=[12.0])))
        moved = self.frozen()
        moved['checkpoints'][0]['dancers']['1'] = cell(x=0.9)
        self.assertTrue(sp.registration_problems(**self.args(moved)))
        self.assertTrue(sp.registration_problems(**self.args(self.frozen(), snapshot=None)))
        gap = self.frozen()
        del gap['checkpoints'][2]['dancers']['2']
        self.assertTrue(sp.registration_problems(**self.args(gap)))


if __name__ == '__main__':
    unittest.main()
