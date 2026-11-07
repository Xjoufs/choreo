"""按来源校准置信度（t1_v6.confidences）的测试。先写测试再写实现。

conf = raw − δ_source；raw：原分配 = 次优裕度（补桥链取邻链最小值、种子 ∞，不变）；规则 1 = 锚链 raw 的最小值（不变）；
规则 3 = 池内 z 裕度（不变）；规则 2 = min(1, 其余编号最小重叠秒数 / 3)（新），旧约定「继承锚链最小值」保留为开关只为回归。

python -m unittest test_t1_v6 -v
"""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t1_v3 as v3  # noqa: E402
import t1_v5 as v5  # noqa: E402
import t1_v6 as v6  # noqa: E402


def scene():
    return [dict(id=0, dancer=1, margin=0.8, seed=None),
            dict(id=1, dancer=2, margin='inf', seed=None),
            dict(id=2, dancer=3, margin=0.45, seed=None),
            dict(id=5, dancer=3, margin=None, reclaimed=dict(order=1, rule='residual', anchors=[0], z_margin=0.4)),
            dict(id=6, dancer=3, margin=None, reclaimed=dict(order=2, rule='continuation-forward', anchors=[5])),
            dict(id=7, dancer=2, margin=None, reclaimed=dict(order=3, rule='exclusion', anchors=[0, 2], min_overlap_of_other_numbers_s=10.8)),
            dict(id=8, dancer=1, margin=None, reclaimed=dict(order=4, rule='exclusion', anchors=[2], min_overlap_of_other_numbers_s=1.8)),
            dict(id=9, dancer=None, margin=None)]


class Rule2RawTests(unittest.TestCase):
    def test_overlap_formula(self):
        conf = v6.confidences(scene())
        self.assertAlmostEqual(conf[7], 1.0)   # 10.8 s → min(1, 3.6) = 1.0
        self.assertAlmostEqual(conf[8], 0.6)   # 1.8 s → 0.6
        self.assertEqual(v6.rule2_raw(0.9), 0.3)
        self.assertEqual(v6.rule2_raw(None), 0.0)

    def test_old_convention_switch_inherits_weakest_anchor(self):
        conf = v6.confidences(scene(), rule2='inherit')
        self.assertEqual((conf[7], conf[8]), (0.45, 0.45))


class DeltaTests(unittest.TestCase):
    def test_delta_is_subtracted_per_source(self):
        conf = v6.confidences(scene(), delta={'r1': 0.3, 'r3': 0.15})
        self.assertEqual((conf[0], conf[1], conf[2]), (0.8, math.inf, 0.45))  # 原分配不减
        self.assertAlmostEqual(conf[5], 0.25)  # 规则 3：0.4 − 0.15
        self.assertAlmostEqual(conf[6], 0.1)   # 规则 1：锚链 raw 0.4 − 0.3（锚链自己的 δ 不传下去）
        self.assertAlmostEqual(conf[7], 1.0)   # 规则 2 的 δ 固定 0
        self.assertNotIn(9, conf)

    def test_all_zero_with_old_convention_equals_v5(self):
        chains = scene()
        self.assertEqual(v6.confidences(chains, delta={'r1': 0.0, 'r3': 0.0}, rule2='inherit'), v5.confidences(chains))

    def test_rounding_keeps_exact_boundaries(self):
        chains = [dict(id=0, dancer=1, margin=0.45, seed=None),
                  dict(id=5, dancer=1, margin=None, reclaimed=dict(order=1, rule='residual', anchors=[], z_margin=0.45))]
        self.assertEqual(v6.confidences(chains, delta={'r3': 0.15})[5], 0.3)


class BoundaryTests(unittest.TestCase):
    def test_confidence_equal_to_tau_is_shown(self):
        chains = [dict(id=0, dancer=1, margin=0.3, seed=None), dict(id=1, dancer=2, margin=0.299999, seed=None),
                  dict(id=5, dancer=3, margin=None, reclaimed=dict(order=1, rule='residual', anchors=[], z_margin=0.45))]
        conf = v6.confidences(chains, delta={'r3': 0.15})
        shown = v3.two_tier(chains, conf, 0.3)
        self.assertEqual(shown, {0: 1, 1: None, 5: 3})


if __name__ == '__main__':
    unittest.main()
