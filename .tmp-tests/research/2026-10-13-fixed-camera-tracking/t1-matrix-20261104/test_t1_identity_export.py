"""t1_identity 交叉判定导出开关（stitch_log）的行为测试。先写测试再写实现。

要求（用户 2026-11-07）：只加导出、不改逻辑；开关默认关闭；打开时原有输出不变；导出原始量
（判定时间、候选短轨迹 id、每个候选的外观分、选了谁、分差），不事后合成。

python -m unittest test_t1_identity_export -v
"""
import json
import math
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t1_colour as tcol  # noqa: E402
import t1_identity as ti  # noqa: E402


def crossing_scene(speed=25, seed=0):
    """与 t1_identity.selftest 相同的合成场景：1、2 号相向交叉，3 号在远处；speed 25 时交叉处两条都断。"""
    rng = np.random.default_rng(seed)
    P = dict(ti.DEFAULTS)
    people = {1: dict(emb=rng.normal(size=512), hue=10), 2: dict(emb=rng.normal(size=512), hue=60), 3: dict(emb=rng.normal(size=512), hue=120)}
    for p in people.values():
        p['emb'] /= np.linalg.norm(p['emb'])

    def hist(hue):
        h = np.zeros((3, tcol.DIM), dtype=np.float32)
        h[:, 8 + (hue * 8 // 180) * 16 + 3 * 4 + 3] = 1.0
        return h

    def pos(person, t):
        return {1: 200 + speed * t, 2: 800 - speed * t}.get(person, 3000)

    raw, colour = [], {}
    for t in range(100):
        dets = []
        for j, person in enumerate((1, 2, 3)):
            x = pos(person, t)
            emb = people[person]['emb'] + rng.normal(scale=0.03, size=512)
            dets.append(dict(bbox=[x - 40, 300, x + 40, 600], score=0.9, embedding=list(emb / np.linalg.norm(emb))))
            colour[(t, j)] = (hist(people[person]['hue']), np.ones(3, dtype=bool))
        raw.append(dict(frame_index=t, pts=round(t * 0.1, 3), detections=dets))
    frames = ti.prepare_frames(raw, colour, P)
    selections = [dict(dancer_id=d, frame_index=0, pts=0.0, bbox=raw[0]['detections'][d - 1]['bbox']) for d in (1, 2, 3)]
    return frames, selections, P


GRID = dict(name='osnet', mode='osnet', tau=0.6, assign_margin=None, link_margin=0.3)


def without_timing(stats):
    clean = {k: v for k, v in stats.items() if k != 'seconds'}
    clean['ilp'] = [{k: v for k, v in m.items() if k != 'seconds'} for m in stats['ilp']]
    return clean


class StitchExportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        frames, selections, P = crossing_scene()
        cls.plain = ti.run_identity(frames, selections, P, GRID)
        cls.detail_off = {}
        cls.with_detail = ti.run_identity(frames, selections, P, GRID, cls.detail_off)
        cls.log, cls.detail_on = {}, {}
        cls.logged = ti.run_identity(frames, selections, P, GRID, cls.detail_on, stitch_log=cls.log)
        cls.P = P

    def test_switch_on_leaves_rows_signals_stats_and_chain_detail_unchanged(self):
        rows, signals, stats = self.plain
        rows2, signals2, stats2 = self.logged
        self.assertEqual(json.dumps(rows, sort_keys=True), json.dumps(rows2, sort_keys=True))
        self.assertEqual(signals, signals2)
        self.assertEqual(without_timing(stats), without_timing(stats2))
        self.assertEqual(json.dumps(self.detail_off, sort_keys=True), json.dumps(self.detail_on, sort_keys=True))

    def test_decisions_record_raw_candidates_choice_and_margin(self):
        decisions = self.log['decisions']
        self.assertTrue(decisions)
        for d in decisions:
            for key in ('at', 'e', 's', 'z', 'score', 'rivals', 'margin', 'margin_infinite', 'threshold', 'joined', 'refused_by'):
                self.assertIn(key, d)
            for r in d['rivals']:
                self.assertEqual(set(r), {'e', 's', 'z', 'score'})
            if d['margin_infinite']:
                self.assertEqual(d['rivals'], [])
                self.assertIsNone(d['margin'])
            else:
                self.assertAlmostEqual(d['margin'], d['score'] - max(r['score'] for r in d['rivals']), places=12)
            if d['joined']:
                self.assertTrue(d['margin_infinite'] or d['margin'] >= d['threshold'])
                self.assertIsNone(d['refused_by'])

    def test_crossing_produces_a_two_way_decision(self):
        finite = [d for d in self.log['decisions'] if not d['margin_infinite']]
        self.assertTrue(finite, '交叉处两条都断时至少有一次二选一')

    def test_tracklet_partition_is_nested_in_chains(self):
        rows = self.logged[0]
        chain_of_row = [int(r['track_id'][1:]) for r in rows]
        tracklet_of_row = self.log['tracklet_of_row']
        self.assertEqual(len(tracklet_of_row), len(rows))
        chain_of_tracklet = {t: c for c, members in enumerate(self.log['chain_members']) for t in members}
        self.assertEqual([chain_of_tracklet[t] for t in tracklet_of_row], chain_of_row)

    def test_joined_decisions_match_chain_membership(self):
        members = self.log['chain_members']
        chain_of_tracklet = {t: c for c, m in enumerate(members) for t in m}
        for d in self.log['decisions']:
            same = chain_of_tracklet[d['e']] == chain_of_tracklet[d['s']]
            self.assertEqual(d['joined'], same and members[chain_of_tracklet[d['e']]].index(d['s']) == members[chain_of_tracklet[d['e']]].index(d['e']) + 1)

    def test_log_is_json_serialisable_with_raw_floats(self):
        text = json.dumps(self.log, allow_nan=False)
        self.assertIn('decisions', json.loads(text))
        self.assertTrue(all(isinstance(d['score'], float) for d in self.log['decisions']))


if __name__ == '__main__':
    unittest.main()
