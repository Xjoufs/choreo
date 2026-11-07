"""t1_v3（协议 v3：显示 / 留空两档、硬上限排名、漏检归类）的行为测试。先写测试再写实现。

python -m unittest test_t1_v3 -v
"""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t1_v3 as v3  # noqa: E402


class TwoTierTests(unittest.TestCase):
    CHAINS = [dict(id=1, dancer=1), dict(id=2, dancer=2), dict(id=3, dancer=3), dict(id=4, dancer=4), dict(id=5, dancer=None)]
    CONF = {1: math.inf, 2: 0.5, 3: 0.1, 4: -math.inf}

    def test_show_at_or_above_t_high_else_blank(self):
        self.assertEqual(v3.two_tier(self.CHAINS, self.CONF, 0.3), {1: 1, 2: 2, 3: None, 4: None})
        self.assertEqual(v3.two_tier(self.CHAINS, self.CONF, 0.5), {1: 1, 2: 2, 3: None, 4: None})

    def test_infinite_t_high_shows_only_setup_chains(self):
        self.assertEqual(v3.two_tier(self.CHAINS, self.CONF, math.inf), {1: 1, 2: None, 3: None, 4: None})

    def test_t_high_zero_still_blanks_negative_margin(self):
        self.assertEqual(v3.two_tier(self.CHAINS, self.CONF, 0.0), {1: 1, 2: 2, 3: 3, 4: None})


def row(name, correct, worst, errors, missing=200):
    return dict(name=name, correct=correct, worst_errors=worst, errors=errors, missing=missing)


ROWS = [row('a', 500, 2, 4), row('b', 480, 1, 3), row('c', 480, 1, 2, 200), row('d', 480, 0, 2, 190), row('e', 430, 0, 0)]


class RankingTests(unittest.TestCase):
    def test_v3_floor_then_cap_then_correct_then_errors_then_missing(self):
        self.assertEqual([r['name'] for r in v3.rank_v3(ROWS, floor=435, cap=1)], ['d', 'c', 'b'])

    def test_v3_empty_when_nothing_passes_both(self):
        self.assertEqual(v3.rank_v3(ROWS, floor=600, cap=1), [])
        self.assertEqual(v3.rank_v3([row('x', 500, 3, 5)], floor=435, cap=1), [])

    def test_v2_rule_on_same_rows_puts_worst_first(self):
        self.assertEqual([r['name'] for r in v3.rank_v2_rule(ROWS, floor=435)], ['d', 'c', 'b', 'a'])


BOX = [0.0, 0.0, 40.0, 100.0]
POINT = (20.0, 50.0)
FAR = [60.0, 0.0, 90.0, 100.0]


def classify(window, chain_dancer, shown, chain_pts, frame_pts=10.0, cp=10.0, dancer=3):
    return v3.classify_missing(dancer, POINT, cp, frame_pts, window, chain_dancer, shown, chain_pts)


class MissingTests(unittest.TestCase):
    def test_box_at_frame_unassigned_chain_is_B(self):
        out = classify([(10.0, BOX, 7)], {7: None}, {}, {7: [9.9, 10.0]})
        self.assertEqual((out['cls'], out['chains']), ('B', [7]))

    def test_box_at_frame_own_number_blanked_is_D(self):
        out = classify([(10.0, BOX, 7)], {7: 3}, {7: None}, {7: [10.0]})
        self.assertEqual((out['cls'], out['sub']), ('D', 'own-number'))

    def test_box_at_frame_other_number_blanked_is_D(self):
        out = classify([(10.0, BOX, 7)], {7: 5}, {7: None}, {7: [10.0]})
        self.assertEqual((out['cls'], out['sub']), ('D', 'other-number'))

    def test_no_box_within_half_second_is_A(self):
        out = classify([(10.0, FAR, 7), (9.6, FAR, 7)], {7: 3}, {7: 3}, {7: [9.6, 10.0]})
        self.assertEqual(out['cls'], 'A')

    def test_A_wins_over_a_chain_gap(self):
        out = classify([], {7: 3}, {7: 3}, {7: [8.0, 12.0]})
        self.assertEqual(out['cls'], 'A')

    def test_own_chain_gap_with_boxes_nearby_is_C(self):
        out = classify([(9.7, BOX, 9), (10.3, BOX, 9)], {7: 3, 9: None}, {7: 3}, {7: [8.0, 9.5, 10.6, 12.0], 9: [9.7, 10.3]})
        self.assertEqual((out['cls'], out['chains']), ('C', [7]))

    def test_B_at_frame_wins_over_own_chain_gap(self):
        out = classify([(10.0, BOX, 9)], {7: 3, 9: None}, {7: 3}, {7: [8.0, 12.0], 9: [10.0]})
        self.assertEqual(out['cls'], 'B')

    def test_box_nearby_but_not_at_frame_and_no_own_gap_is_E(self):
        out = classify([(9.8, BOX, 9)], {9: None}, {}, {9: [9.8]})
        self.assertEqual(out['cls'], 'E')

    def test_own_chain_that_ends_before_the_checkpoint_is_not_a_gap(self):
        out = classify([(9.8, BOX, 7)], {7: 3}, {7: 3}, {7: [8.0, 9.8]})
        self.assertEqual(out['cls'], 'E')


if __name__ == '__main__':
    unittest.main()
