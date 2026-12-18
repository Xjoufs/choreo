"""二次认领（t1_identity.second_claim，全局分配之后）的行为测试。先写测试再写实现。

v5 规则（2026-11-08 修订）：H3 改为「择一」（前向取开始最早、后向取结束最晚，另一条候选相差 ≤ 0.5 s 才判歧义全弃）；
规则 2 去掉覆盖率 80%，改为 H1 排除后恰剩一个编号；新增规则 3（残余池外观分配，可开关）；次序 规则 2 → 规则 1 → 规则 3，迭代到不动点。
v4 版本的本文件存档在 archive/test_t1_reclaim.v4.py。

python -m unittest test_t1_reclaim -v
"""
import json
import math
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t1_identity as ti  # noqa: E402
import t1_v4 as v4  # noqa: E402
import t1_v5 as v5  # noqa: E402
from test_t1_identity_export import GRID, crossing_scene, without_timing  # noqa: E402

MEDIAN_H = 200.0  # 中位框高（像素）；gap_d 0.75 → 150 px
PARAMS = dict(gap_t=2.0, gap_d=0.75, exclusion=True, min_len=3.0, overlap_max=0.5, ambiguity_s=0.5, residual=None)


def box_at(x, bottom=500.0, h=200.0):
    """底边中点在 (x, bottom) 的框。"""
    return [x - 40.0, bottom - h, x + 40.0, bottom]


def chain(cid, start, end, dancer=None, first_x=0.0, last_x=None, z=None):
    last_x = first_x if last_x is None else last_x
    return dict(id=cid, start=start, end=end, dancer=dancer, first_box=box_at(first_x), last_box=box_at(last_x), z=z)


def claim(chains, numbers=(1, 2, 3), **overrides):
    return ti.second_claim(chains, list(numbers), dict(PARAMS, **overrides), MEDIAN_H)


class ContinuationTests(unittest.TestCase):
    def test_forward_continuation_claims_the_number(self):
        claims, records = claim([chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 900)])
        self.assertEqual(claims, {5: 1})
        self.assertEqual(records[0]['rule'], 'continuation-forward')
        self.assertEqual(records[0]['rule_no'], 1)
        self.assertEqual(records[0]['anchors'], [0])
        self.assertAlmostEqual(records[0]['gap_s'], 0.5)
        self.assertAlmostEqual(records[0]['distance_over_median_height'], 10.0 / MEDIAN_H)

    def test_backward_continuation_claims_the_number(self):
        claims, records = claim([chain(5, 6.0, 10.0, None, 900, 300), chain(0, 10.5, 20.0, 2, 310, 310)])
        self.assertEqual(claims, {5: 2})
        self.assertEqual(records[0]['rule'], 'continuation-backward')

    def test_gap_and_distance_limits(self):
        far = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 300, 300)]   # 200 px > 150 px
        late = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 12.5, 14.0, None, 100, 100)]  # 间隔 2.5 s > 2 s
        touching = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.0, 14.0, None, 100, 100)]  # 间隔 0，不在 (0, gap_t]
        for case in (far, late, touching):
            self.assertEqual(claim(case, exclusion=False)[0], {})

    def test_h1_number_already_present_during_the_unclaimed_span(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 14.0, None, 110, 110), chain(7, 11.0, 12.5, 1, 800, 800)]
        self.assertEqual(claim(chains, exclusion=False)[0], {})

    def test_h1_allows_overlap_up_to_half_a_second(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 14.0, None, 110, 110), chain(7, 13.6, 20.0, 1, 800, 800)]
        self.assertEqual(claim(chains, exclusion=False)[0], {5: 1})

    def test_h2_two_numbers_qualify_so_nothing_is_claimed(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 500), chain(8, 12.5, 20.0, 2, 505, 505)]
        self.assertEqual(claim(chains, exclusion=False)[0], {})

    def test_iteration_lets_a_new_claim_anchor_the_next(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 400), chain(6, 12.5, 15.0, None, 410, 410)]
        claims, records = claim(chains, exclusion=False)
        self.assertEqual(claims, {5: 1, 6: 1})
        by_chain = {r['chain']: r for r in records}
        self.assertEqual((by_chain[5]['iteration'], by_chain[6]['iteration']), (1, 2))
        self.assertEqual(by_chain[6]['anchors'], [5])


class H3PickOneTests(unittest.TestCase):
    """H3 择一：同一断点的候选里，前向取开始最早者、后向取结束最晚者；另一条候选与它相差 ≤ 0.5 s 才判歧义全弃。"""

    def test_forward_picks_the_earliest_start(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 110), chain(6, 11.2, 12.5, None, 90, 90)]  # 相差 0.7 s
        claims, records = claim(chains)
        self.assertEqual(claims, {5: 1})  # 链 6 之后与 1 号链 5 重叠 0.8 s，被 H1 挡
        self.assertEqual(records[0]['break_candidates'], 2)

    def test_forward_starts_within_half_a_second_is_ambiguous(self):
        for other_start in (11.0, 10.5):  # 恰好 0.5 s；同时开始
            chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 110), chain(6, other_start, 12.5, None, 90, 90)]
            self.assertEqual(claim(chains)[0], {}, other_start)

    def test_backward_picks_the_latest_end(self):
        chains = [chain(5, 7.0, 9.5, None, 900, 310), chain(6, 7.5, 8.8, None, 700, 290), chain(0, 10.0, 20.0, 2, 300, 300)]  # 结束相差 0.7 s
        self.assertEqual(claim(chains)[0], {5: 2})

    def test_backward_ends_within_half_a_second_is_ambiguous(self):
        chains = [chain(5, 7.0, 9.5, None, 900, 310), chain(6, 7.5, 9.1, None, 700, 290), chain(0, 10.0, 20.0, 2, 300, 300)]  # 相差 0.4 s
        self.assertEqual(claim(chains)[0], {})

    def test_candidate_outside_the_distance_limit_does_not_make_it_ambiguous(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 12.0, None, 110, 110), chain(6, 10.7, 12.5, None, 400, 400)]  # 300 px
        self.assertEqual(claim(chains)[0], {5: 1})


class ExclusionTests(unittest.TestCase):
    """规则 2：未认领链 ≥ 3 s，H1 排除（该编号已有链与它重叠 > 0.5 s）之后恰剩一个编号 → 认领。"""

    def base(self):
        return [chain(0, 0.0, 20.0, 1, 100, 100), chain(1, 4.0, 16.0, 2, 300, 300)]

    def test_only_one_number_left_after_h1_exclusion_is_claimed(self):
        claims, records = claim(self.base() + [chain(5, 5.0, 15.0, None, 900, 900)])
        self.assertEqual(claims, {5: 3})
        self.assertEqual((records[0]['rule'], records[0]['rule_no']), ('exclusion', 2))
        self.assertEqual(sorted(records[0]['anchors']), [0, 1])
        self.assertAlmostEqual(records[0]['min_overlap_of_other_numbers_s'], 10.0)

    def test_two_numbers_left_is_not_claimed(self):
        self.assertEqual(claim([chain(0, 0.0, 20.0, 1, 100, 100), chain(5, 5.0, 15.0, None, 900, 900)])[0], {})

    def test_partial_overlap_over_half_a_second_excludes_the_number(self):
        chains = [chain(0, 0.0, 20.0, 1, 100, 100), chain(1, 5.0, 12.0, 2, 300, 300), chain(5, 5.0, 15.0, None, 900, 900)]  # 2 号只盖 70%
        self.assertEqual(claim(chains)[0], {5: 3})

    def test_overlap_up_to_half_a_second_does_not_exclude(self):
        chains = [chain(0, 0.0, 20.0, 1, 100, 100), chain(1, 14.6, 20.0, 2, 300, 300), chain(5, 5.0, 15.0, None, 900, 900)]  # 重叠 0.4 s
        self.assertEqual(claim(chains)[0], {})

    def test_chain_38_numbers(self):
        """studio-10 链 38（9.5–31.8 s，K = 5）：1、2 号覆盖 100%，5 号 98%，4 号 76%，3 号 0%。v4 的 80% 规则空出 3、4 两个号不认领；
        现在 4 号与它重叠 16.95 s > 0.5 s 被排除，只剩 3 号。"""
        chains = [chain(1, 0.0, 40.0, 1, 100, 100), chain(2, 0.0, 40.0, 2, 300, 300), chain(5, 9.9, 40.0, 5, 500, 500),
                  chain(4, 9.5, 26.45, 4, 700, 700), chain(38, 9.5, 31.8, None, 1500, 1500)]
        claims, records = claim(chains, numbers=(1, 2, 3, 4, 5))
        self.assertEqual(claims, {38: 3})
        self.assertEqual(records[0]['rule'], 'exclusion')
        self.assertAlmostEqual(records[0]['min_overlap_of_other_numbers_s'], 16.95)

    def test_short_chain_is_not_claimed_by_exclusion(self):
        self.assertEqual(claim(self.base() + [chain(5, 5.0, 7.5, None, 900, 900)])[0], {})

    def test_switch_off(self):
        self.assertEqual(claim(self.base() + [chain(5, 5.0, 15.0, None, 900, 900)], exclusion=False)[0], {})

    def test_two_new_claims_of_one_number_that_overlap_cancel(self):
        chains = self.base() + [chain(5, 5.0, 15.0, None, 900, 900), chain(6, 6.0, 14.0, None, 1200, 1200)]
        self.assertEqual(claim(chains)[0], {})


class ResidualTests(unittest.TestCase):
    """规则 3：H1 排除后的候选编号 m ≥ 2 时，比该链对这 m 个编号的外观 z；最高者领先次高 ≥ m_res 且最高 z > 0 → 认领。"""

    def scene(self, z, start=5.0, end=15.0):
        return [chain(0, 0.0, 20.0, 1, 100, 100), chain(5, start, end, None, 900, 900, z=z)]  # 1 号被排除，池子是 {2, 3}

    def test_clear_lead_in_the_pool_is_claimed_and_excluded_numbers_are_ignored(self):
        claims, records = claim(self.scene([0.9, 0.5, 0.2]), residual=0.15)  # 1 号 z 最高但已被排除
        self.assertEqual(claims, {5: 2})
        r = records[0]
        self.assertEqual((r['rule'], r['rule_no'], r['m']), ('residual', 3, 2))
        self.assertAlmostEqual(r['z_top'], 0.5)
        self.assertAlmostEqual(r['z_second'], 0.2)
        self.assertAlmostEqual(r['z_margin'], 0.3)
        self.assertEqual(r['pool'], [2, 3])
        self.assertEqual(r['anchors'], [0])

    def test_margin_equal_to_m_res_is_enough(self):
        self.assertEqual(claim(self.scene([0.9, 0.5, 0.2]), residual=0.3)[0], {5: 2})

    def test_margin_below_m_res_is_not_claimed(self):
        self.assertEqual(claim(self.scene([0.9, 0.5, 0.4]), residual=0.15)[0], {})

    def test_top_z_not_above_zero_is_not_claimed(self):
        for z in ([0.9, -0.1, -0.5], [0.9, 0.0, -0.5]):
            self.assertEqual(claim(self.scene(z), residual=0.15)[0], {}, z)

    def test_chain_without_appearance_is_not_claimed(self):
        self.assertEqual(claim(self.scene(None), residual=0.15)[0], {})
        self.assertEqual(claim(self.scene([None, None, None]), residual=0.15)[0], {})

    def test_switch_off(self):
        self.assertEqual(claim(self.scene([0.9, 0.5, 0.2]), residual=None)[0], {})

    def test_short_chain_is_not_claimed(self):
        self.assertEqual(claim(self.scene([0.9, 0.5, 0.2], 5.0, 7.5), residual=0.15)[0], {})

    def test_rule_1_runs_before_rule_3(self):
        chains = [chain(0, 0.0, 10.0, 1, 100, 100), chain(5, 10.5, 14.0, None, 110, 110, z=[0.1, 0.9, 0.0])]  # 池子 {1,2,3}，外观偏 2 号
        claims, records = claim(chains, residual=0.15)
        self.assertEqual(claims, {5: 1})
        self.assertEqual(records[0]['rule'], 'continuation-forward')

    def test_rule_3_claim_can_anchor_rule_1_in_the_next_iteration(self):
        chains = self.scene([0.9, 0.5, 0.2]) + [chain(6, 15.5, 17.0, None, 910, 910)]
        claims, records = claim(chains, residual=0.15)
        self.assertEqual(claims, {5: 2, 6: 2})
        by_chain = {r['chain']: r for r in records}
        self.assertEqual((by_chain[5]['rule'], by_chain[6]['rule']), ('residual', 'continuation-forward'))
        self.assertEqual((by_chain[5]['iteration'], by_chain[6]['iteration']), (1, 2))


class ConfidenceTests(unittest.TestCase):
    def test_reclaimed_chain_inherits_the_weakest_anchor(self):
        chains = [dict(id=0, dancer=1, margin=0.8, seed=None), dict(id=1, dancer=2, margin='inf', seed=None),
                  dict(id=5, dancer=1, margin=None, reclaimed=dict(order=1, anchors=[0])),
                  dict(id=6, dancer=3, margin=None, reclaimed=dict(order=2, anchors=[1, 5]))]
        conf = v4.confidences(chains)
        self.assertEqual((conf[0], conf[1], conf[5], conf[6]), (0.8, math.inf, 0.8, 0.8))

    def test_residual_claim_uses_its_pool_margin_and_later_claims_inherit_it(self):
        chains = [dict(id=0, dancer=1, margin=0.8, seed=None),
                  dict(id=5, dancer=2, margin=None, reclaimed=dict(order=1, rule='residual', anchors=[0], z_margin=0.3)),
                  dict(id=6, dancer=2, margin=None, reclaimed=dict(order=2, rule='continuation-forward', anchors=[5]))]
        conf = v5.confidences(chains)
        self.assertEqual((conf[0], conf[5], conf[6]), (0.8, 0.3, 0.3))


class SwitchTests(unittest.TestCase):
    def test_switch_off_is_identical_and_switch_on_is_deterministic(self):
        frames, selections, P = crossing_scene()
        plain_detail, off_detail = {}, {}
        plain = ti.run_identity(frames, selections, P, GRID, plain_detail)
        off = ti.run_identity(frames, selections, P, GRID, off_detail, reclaim=None)
        self.assertEqual(json.dumps(plain[0], sort_keys=True), json.dumps(off[0], sort_keys=True))
        self.assertEqual(without_timing(plain[2]), without_timing(off[2]))
        self.assertEqual(json.dumps(plain_detail, sort_keys=True), json.dumps(off_detail, sort_keys=True))
        runs = []
        for _ in range(2):
            detail, log = {}, {}
            rows, signals, stats = ti.run_identity(frames, selections, P, GRID, detail, reclaim=dict(PARAMS, residual=0.15), reclaim_log=log)
            runs.append(json.dumps([rows, signals, without_timing(stats), detail, log], sort_keys=True))
        self.assertEqual(runs[0], runs[1])

    def test_run_identity_hands_the_global_z_to_second_claim(self):
        frames, selections, P = crossing_scene()
        detail = {}
        with mock.patch.object(ti, 'second_claim', wraps=ti.second_claim) as spy:
            ti.run_identity(frames, selections, P, GRID, detail, reclaim=dict(PARAMS, residual=0.15))
        chains_in = spy.call_args[0][0]
        exported = {c['id']: c['z'] for c in detail['chains']}
        self.assertEqual(len(chains_in), len(exported))
        for c in chains_in:
            if exported[c['id']] is None:
                self.assertIsNone(c['z'])
                continue
            for got, want in zip(c['z'], exported[c['id']]):
                if want is None:
                    self.assertIsNone(got)
                else:
                    self.assertAlmostEqual(got, want, places=6)


if __name__ == '__main__':
    unittest.main()
