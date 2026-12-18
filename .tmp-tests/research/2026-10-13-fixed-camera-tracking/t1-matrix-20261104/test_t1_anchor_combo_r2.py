"""t1_anchor_combo_r2 的单元测试：切链（不同编号的两锚之间在最大框间跳变处切开）、误切事件计数、真值换人区间。

python -m unittest test_t1_anchor_combo_r2 -v
"""
import unittest

import t1_anchor_combo_r2 as r2


def rows_of(track, xs, start=0.0, step=1.0):
    return [dict(frame_index=i, pts=start + i * step, bbox=[x - 20, 100, x + 20, 200], track=track, ref=(i, track)) for i, x in enumerate(xs)]


class CutChains(unittest.TestCase):
    def test_cut_at_largest_jump_between_two_anchors_with_different_numbers(self):
        rows = rows_of(5, [100, 102, 104, 300, 302, 304]) + rows_of(6, [800] * 6)
        new, cuts = r2.cut_chains(rows, [(0.0, {5: 1, 6: 3}), (5.0, {5: 2, 6: 3})])
        self.assertEqual(len(cuts), 1)
        self.assertEqual((cuts[0]['chain'], cuts[0]['at_s'], cuts[0]['labels']), (5, 3.0, [1, 2]))
        tracks = {r['pts']: r['track'] for r in new if r['ref'][1] == 5}
        self.assertEqual([tracks[t] for t in sorted(tracks)], [5, 5, 5, 7, 7, 7])
        self.assertEqual({r['track'] for r in new if r['ref'][1] == 6}, {6})

    def test_same_number_at_both_anchors_is_not_cut(self):
        rows = rows_of(5, [100, 102, 104, 300, 302, 304])
        new, cuts = r2.cut_chains(rows, [(0.0, {5: 1}), (5.0, {5: 1})])
        self.assertEqual(cuts, [])
        self.assertEqual(new, rows)

    def test_three_anchors_alternating_numbers_cut_twice(self):
        rows = rows_of(5, [100, 300, 302, 304, 600, 602, 604])
        new, cuts = r2.cut_chains(rows, [(0.0, {5: 1}), (3.0, {5: 2}), (6.0, {5: 1})])
        self.assertEqual([c['at_s'] for c in cuts], [1.0, 4.0])
        tracks = [r['track'] for r in sorted(new, key=lambda r: r['pts'])]
        self.assertEqual(tracks, [5, 6, 6, 6, 7, 7, 7])

    def test_anchor_frames_stay_on_their_own_side(self):
        rows = rows_of(5, [100, 900, 902, 904])  # 最大跳变紧挨着第一个锚点
        new, cuts = r2.cut_chains(rows, [(0.0, {5: 1}), (3.0, {5: 2})])
        by_pts = {r['pts']: r['track'] for r in new}
        self.assertEqual((by_pts[0.0], by_pts[3.0]), (5, 6))


class FlipRuns(unittest.TestCase):
    def test_runs_of_at_least_two_seconds_are_counted(self):
        windows = [(0, 2, 1.0, 0.5), (2, 4, 0.2, 0.8), (4, 6, 1.0, 0.1), (6, 8, 0.1, 0.9), (8, 9, 0.1, 0.9)]
        self.assertEqual(r2.flip_runs(windows), [(2, 4), (6, 9)])

    def test_short_or_unknown_windows_do_not_count(self):
        windows = [(0, 1.5, 0.1, 0.9), (1.5, 3.5, None, 0.9), (3.5, 5, 0.2, 0.3)]
        self.assertEqual(r2.flip_runs(windows), [])


class SwitchInterval(unittest.TestCase):
    def test_interval_between_last_a_and_first_b(self):
        ids = [(0.0, {1}), (5.0, {1}), (10.0, set()), (15.0, {2}), (20.0, {2})]
        self.assertEqual(r2.switch_interval(ids, 1, 2), (5.0, 15.0))

    def test_no_switch_returns_none(self):
        self.assertIsNone(r2.switch_interval([(0.0, {1}), (5.0, {1, 2})], 1, 2))


if __name__ == '__main__':
    unittest.main()
