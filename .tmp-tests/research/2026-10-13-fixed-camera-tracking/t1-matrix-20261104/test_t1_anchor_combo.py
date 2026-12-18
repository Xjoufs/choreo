"""t1_anchor_combo 的单元测试：多锚点种子汇总、硬锚不可覆盖、传播后外观分配不越时间排他、冲突留空、来源标记、设置 B 选点。

python -m unittest test_t1_anchor_combo -v
"""
import math
import unittest

import numpy as np

import t1_anchor_combo as combo
import t1_identity as ti

GRID = next(g for g in ti.GRID if g['name'] == 'osnet-t60-ax-l60')
P = dict(ti.DEFAULTS)
R30 = dict(gap_t=1.0, gap_d=0.75, exclusion=True, min_len=3.0, overlap_max=0.5, ambiguity_s=0.5, residual=0.3)


def box(x, y=200.0, w=40.0, h=100.0):
    return [x - w / 2, y - h, x + w / 2, y]


def piece(start, end, x0=100.0, x1=None):
    return dict(start=start, end=end, first_box=box(x0), last_box=box(x1 if x1 is not None else x0))


class FakeApp:
    def __init__(self, table):
        self.table = table

    def z(self, a, b):
        return self.table.get((a, b))


class ChooseBest(unittest.TestCase):
    def test_most_usable_first_then_earliest_with_gap(self):
        times = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45]
        usable = [3, 5, 5, 2, 4, 5, 1, 0, 4, 2]
        self.assertEqual(combo.choose_best_anchors(usable, times), [1, 5, 9])  # 40 s 距 25 s 只有 15 s，轮到 45 s

    def test_gap_rule_limits_short_videos(self):
        self.assertEqual(combo.choose_best_anchors([4, 4, 4], [0, 5, 10]), [0])

    def test_checkpoints_without_usable_dancers_are_never_chosen(self):
        self.assertEqual(combo.choose_best_anchors([0, 0, 2, 0, 0, 0], [0, 5, 10, 15, 20, 25]), [2])


class SeedRefs(unittest.TestCase):
    def test_hard_pieces_from_all_anchors_are_pooled_per_dancer(self):
        refs = {0: [(0, 0), (1, 0)], 1: [(5, 1)], 2: [(9, 0)], 3: [(12, 2)]}
        out = combo.seed_refs({0: 1, 1: 2, 2: 1, 3: 1}, {0: 0, 1: 0, 2: 0, 3: 2}, set(), refs)
        self.assertEqual(out, {1: [[(0, 0), (1, 0)], [(9, 0)]], 2: [[(5, 1)]]})

    def test_conflicted_or_propagated_pieces_do_not_seed(self):
        refs = {0: [(0, 0)], 1: [(3, 0)]}
        out = combo.seed_refs({0: 1, 1: 1}, {0: 0, 1: 1}, {0}, refs)
        self.assertEqual(out, {})


class ExclusionMask(unittest.TestCase):
    def test_number_held_by_overlapping_labeled_piece_is_masked(self):
        cands = {10: piece(0, 4)}
        labeled = {20: (2, piece(3.4, 8))}
        self.assertEqual(combo.exclusion_mask(cands, labeled, [1, 2, 3]), {(10, 1)})  # 下标 1 = 编号 2

    def test_overlap_within_half_second_is_allowed(self):
        cands = {10: piece(0, 4)}
        labeled = {20: (2, piece(3.6, 8))}
        self.assertEqual(combo.exclusion_mask(cands, labeled, [1, 2, 3]), set())


class MaskedSolve(unittest.TestCase):
    def recs(self):
        return [dict(seed=None, length=10, positions=[0, 1, 2], samples='a'),
                dict(seed=None, length=10, positions=[5, 6], samples='b')]

    def app(self):
        return FakeApp({('a', 'g1'): 1.5, ('a', 'g2'): 0.9, ('b', 'g1'): 0.2, ('b', 'g2'): 1.2})

    def test_empty_mask_matches_locked_solve(self):
        galleries = {1: 'g1', 2: 'g2'}
        ref, z_ref, _ = ti.solve(self.recs(), [1, 2], galleries, self.app(), P, GRID)
        got, z_got, _ = combo.masked_solve(self.recs(), [1, 2], galleries, self.app(), P, GRID, set())
        self.assertEqual(got, ref)
        self.assertTrue(np.array_equal(z_got, z_ref, equal_nan=True))
        self.assertEqual(got, {0: 1, 1: 2})

    def test_mask_removes_the_choice_and_falls_back(self):
        got, _z, _ = combo.masked_solve(self.recs(), [1, 2], {1: 'g1', 2: 'g2'}, self.app(), P, GRID, {(0, 0)})
        self.assertEqual(got, {0: 2, 1: 2})

    def test_mask_can_leave_a_piece_unassigned(self):
        got, _z, _ = combo.masked_solve(self.recs(), [1, 2], {1: 'g1', 2: 'g2'}, self.app(), P, GRID, {(1, 1)})
        self.assertEqual(got, {0: 1})


class Combine(unittest.TestCase):
    def test_hard_anchor_is_never_overridden(self):
        pieces = {0: piece(0, 10, 100), 1: piece(0, 10, 300)}
        labels, source, _ = combo.combine(pieces, {0: 1}, {0: 0}, set(), {0: 2, 1: 2}, {}, [1, 2], R30, 100.0)
        self.assertEqual(labels[0], 1)
        self.assertEqual(source[0], 'hard')
        self.assertEqual((labels[1], source[1]), (2, 'appearance'))

    def test_conflicted_piece_stays_blank_even_when_rule_2_would_claim_it(self):
        pieces = {0: piece(0, 10, 100), 1: piece(0, 10, 300)}
        labels, _s, _ = combo.combine(pieces, {0: 1}, {0: 0}, {1}, {}, {}, [1, 2], R30, 100.0)
        self.assertNotIn(1, labels)
        labels, source, _ = combo.combine(pieces, {0: 1}, {0: 0}, set(), {}, {}, [1, 2], R30, 100.0)
        self.assertEqual((labels[1], source[1]), (2, 'rule2'))

    def test_sources_for_propagation_and_rule_1(self):
        pieces = {0: piece(0, 3, 100), 1: piece(3.5, 6, 110, 120), 2: piece(6.5, 10, 125)}
        labels, source, _ = combo.combine(pieces, {0: 1, 1: 1}, {0: 0, 1: 1}, set(), {}, {}, [1, 2, 3], R30, 100.0)
        self.assertEqual((source[0], source[1]), ('hard', 'propagation'))
        self.assertEqual((labels[2], source[2]), (1, 'rule1'))

    def test_rule_3_only_when_enabled(self):
        pieces = {0: piece(0, 10, 100), 1: piece(0, 10, 300), 2: piece(0, 10, 500)}
        z = {2: [None, 1.0, 0.2]}
        on, src_on, _ = combo.combine(pieces, {0: 1}, {0: 0}, set(), {}, z, [1, 2, 3], R30, 100.0)
        off, _src, _ = combo.combine(pieces, {0: 1}, {0: 0}, set(), {}, z, [1, 2, 3], dict(R30, residual=None), 100.0)
        self.assertEqual((on.get(2), src_on.get(2)), (2, 'rule3'))
        self.assertNotIn(2, off)


if __name__ == '__main__':
    unittest.main()
