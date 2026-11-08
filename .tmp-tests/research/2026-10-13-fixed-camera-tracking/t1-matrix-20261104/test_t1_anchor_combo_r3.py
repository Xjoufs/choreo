"""t1_anchor_combo_r3 的单元测试：触发、含锚点窗、门限、切点跳变修正、切下的段重新分配、多刀。

python -m unittest test_t1_anchor_combo_r3 -v
"""
import unittest

import t1_anchor_combo_r3 as r3
import t1_anchor_sim as sim


def win(start, za, zo):
    return {'start': float(start), 'end': float(start) + 2.0, 'z_anchor': za, 'z_other': zo}


def chain_rows(xs, start=0.0, step=0.5, track=5, y=200.0):
    return [dict(frame_index=i, pts=start + i * step, bbox=[x - 20, y - 100, x + 20, y], track=track) for i, x in enumerate(xs)]


class Trigger(unittest.TestCase):
    def test_two_consecutive_windows_trigger(self):
        w = [win(0, 0.5, 0.2), win(2, -0.1, 0.6), win(4, -0.2, 0.7), win(6, 0.4, 0.1)]
        self.assertEqual(r3.trigger_runs(w), [(1, 2)])

    def test_single_window_does_not_trigger(self):
        w = [win(0, 0.5, 0.2), win(2, -0.1, 0.6), win(4, 0.3, 0.7)]
        self.assertEqual(r3.trigger_runs(w), [])

    def test_window_containing_anchor_does_not_take_part(self):
        w = [win(0, -0.1, 0.6), win(2, -0.2, 0.7), win(4, 0.5, 0.1)]
        self.assertEqual(r3.trigger_runs(w, anchor_times=[1.0]), [])
        w = [win(0, -0.1, 0.6), win(2, -0.2, 0.7), win(4, -0.3, 0.8)]
        self.assertEqual(r3.trigger_runs(w, anchor_times=[1.0]), [(1, 2)])

    def test_other_best_below_half_does_not_trigger(self):
        w = [win(0, -0.1, 0.45), win(2, -0.2, 0.49), win(4, -0.3, 0.3)]
        self.assertEqual(r3.trigger_runs(w), [])

    def test_missing_z_breaks_a_run(self):
        w = [win(0, -0.1, 0.6), win(2, None, 0.7), win(4, -0.3, 0.8)]
        self.assertEqual(r3.trigger_runs(w), [])


class CutPoint(unittest.TestCase):
    def test_after_anchor_cut_at_run_start_without_jump(self):
        rows = chain_rows([100 + i for i in range(20)])
        w = [win(0, 0.5, 0.2), win(2, 0.5, 0.2), win(4, -0.1, 0.6), win(6, -0.2, 0.7), win(8, -0.2, 0.7)]
        self.assertEqual(r3.cut_times([(2, 4)], w, 1.0, rows, 100.0), [4.0])

    def test_jump_within_one_second_moves_the_cut(self):
        xs = [100] * 9 + [180] * 11      # 4.5 s 处底边中点跳 0.8 个中位框高
        rows = chain_rows(xs)
        w = [win(0, 0.5, 0.2), win(2, 0.5, 0.2), win(4, -0.1, 0.6), win(6, -0.2, 0.7), win(8, -0.2, 0.7)]
        self.assertEqual(r3.cut_times([(2, 4)], w, 1.0, rows, 100.0), [4.5])

    def test_small_jump_does_not_move_the_cut(self):
        xs = [100] * 9 + [140] * 11      # 0.4 个中位框高
        rows = chain_rows(xs)
        w = [win(0, 0.5, 0.2), win(2, 0.5, 0.2), win(4, -0.1, 0.6), win(6, -0.2, 0.7), win(8, -0.2, 0.7)]
        self.assertEqual(r3.cut_times([(2, 4)], w, 1.0, rows, 100.0), [4.0])

    def test_before_anchor_cut_at_run_end(self):
        rows = chain_rows([100 + i for i in range(20)])
        w = [win(0, -0.1, 0.6), win(2, -0.2, 0.7), win(4, 0.5, 0.2), win(6, 0.5, 0.2), win(8, 0.5, 0.2)]
        self.assertEqual(r3.cut_times([(0, 1)], w, 9.0, rows, 100.0), [4.0])

    def test_no_anchor_cuts_both_ends(self):
        rows = chain_rows([100 + i for i in range(20)])
        w = [win(0, 0.5, 0.2), win(2, -0.1, 0.6), win(4, -0.2, 0.7), win(6, 0.5, 0.2), win(8, 0.5, 0.2)]
        self.assertEqual(r3.cut_times([(1, 2)], w, None, rows, 100.0), [2.0, 6.0])


class ApplyCuts(unittest.TestCase):
    def test_anchor_segment_keeps_id_and_cut_off_segment_is_new(self):
        rows = chain_rows([100] * 20) + chain_rows([500] * 20, track=6)
        new, ids = r3.apply_cuts(rows, 5, [4.0], keep_time=1.0, next_id=7)
        self.assertEqual(ids, [7])
        by = {(r['track'], r['pts']) for r in new if r['bbox'][0] == 80}
        self.assertTrue(all(t == 5 for t, p in by if p < 4.0) and all(t == 7 for t, p in by if p >= 4.0))
        self.assertEqual({r['track'] for r in new if r['bbox'][0] == 480}, {6})

    def test_multiple_cuts(self):
        rows = chain_rows([100] * 20)
        new, ids = r3.apply_cuts(rows, 5, [4.0, 7.0], keep_time=1.0, next_id=9)
        self.assertEqual(ids, [9, 10])
        self.assertEqual([r['track'] for r in new if r['pts'] in (3.5, 4.0, 6.5, 7.0)], [5, 9, 9, 10])

    def test_keep_time_in_the_middle(self):
        rows = chain_rows([100] * 20)
        new, ids = r3.apply_cuts(rows, 5, [2.0, 7.0], keep_time=5.0, next_id=9)
        self.assertEqual([r['track'] for r in new if r['pts'] in (1.5, 2.0, 6.5, 7.0)], [9, 5, 5, 10])

    def test_cut_off_segment_reenters_assignment(self):
        rows = chain_rows([100] * 21, track=5)
        truth = {'K': 1, 'image_size': [1000, 400], 'detection_hz': 2.0, 'source_id': 't', 'source_sha256': 'x', 'non_targets': [],
                 'checkpoints': [{'pts': 0.0, 'source_frame_index': 0, 'dancers': {'1': {'state': 'visible', 'point_xy_norm': [0.1, 0.375]}}},
                                 {'pts': 10.0, 'source_frame_index': 20, 'dancers': {'1': {'state': 'visible', 'point_xy_norm': [0.1, 0.375]}}}]}
        cut, _ids = r3.apply_cuts(rows, 5, [5.0], keep_time=0.0, next_id=6)
        pieces = sim.propagate_pieces(cut, truth, [0], r3.NO_CONT)
        hard_tracks = {t for (w, t), pid in pieces['pid_of'].items() if pid in pieces['pid_label']}
        unlabeled = {t for (w, t), pid in pieces['pid_of'].items() if pid not in pieces['pid_label']}
        self.assertEqual(hard_tracks, {5})
        self.assertIn(6, unlabeled)


if __name__ == '__main__':
    unittest.main()
