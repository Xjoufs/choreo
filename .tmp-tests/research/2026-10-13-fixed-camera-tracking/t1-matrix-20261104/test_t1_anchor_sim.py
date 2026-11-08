"""t1_anchor_sim 的单元测试：前后传播、续接、歧义停下、冲突留空、时间排他（各有正例与反例）、锚点贴标、φ 平均。

python -m unittest test_t1_anchor_sim -v
"""
import math
import unittest

import t1_anchor_sim as sim

LOCKED, RELAXED = sim.GATES['locked'], sim.GATES['relaxed']
H = 100.0  # 中位框高


def box(x, y=200.0, w=40.0, h=H):
    """底边中点在 (x, y) 的框。"""
    return [x - w / 2, y - h, x + w / 2, y]


def unit(start, end, x0, x1=None):
    return dict(start=start, end=end, first_box=box(x0), last_box=box(x1 if x1 is not None else x0))


class Propagation(unittest.TestCase):
    def test_seed_keeps_its_label_along_the_track(self):
        out = sim.propagate({'A': unit(0, 10, 100)}, {'A': 1}, LOCKED, H, [1, 2])
        self.assertEqual(out, {'A': (1, 0)})

    def test_forward_continuation_within_gate(self):
        units = {'A': unit(0, 3, 100, 120), 'B': unit(3.5, 10, 130)}
        self.assertEqual(sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2])['B'], (1, 1))

    def test_gap_beyond_locked_gate_stops_but_relaxed_continues(self):
        units = {'A': unit(0, 3, 100, 120), 'B': unit(4.5, 10, 130)}
        self.assertNotIn('B', sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2]))
        self.assertEqual(sim.propagate(units, {'A': 1}, RELAXED, H, [1, 2])['B'], (1, 1))

    def test_distance_beyond_gate_stops(self):
        units = {'A': unit(0, 3, 100, 120), 'B': unit(3.5, 10, 120 + 0.8 * H)}
        self.assertNotIn('B', sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2]))

    def test_backward_continuation(self):
        units = {'A': unit(0, 4, 300), 'B': unit(4.5, 10, 310)}
        self.assertEqual(sim.propagate(units, {'B': 2}, LOCKED, H, [1, 2])['A'], (2, 1))

    def test_chained_continuation_counts_hops(self):
        units = {'A': unit(0, 3, 100), 'B': unit(3.5, 6, 110, 120), 'C': unit(6.5, 10, 130)}
        out = sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2])
        self.assertEqual((out['B'], out['C']), ((1, 1), (1, 2)))

    def test_ambiguous_candidates_stop(self):
        units = {'A': unit(0, 3, 100), 'B': unit(3.4, 10, 110), 'C': unit(3.6, 10, 90)}
        out = sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2])
        self.assertNotIn('B', out)
        self.assertNotIn('C', out)

    def test_candidates_far_apart_in_time_are_not_ambiguous(self):
        units = {'A': unit(0, 3, 100), 'B': unit(3.2, 10, 110), 'C': unit(3.9, 10, 90)}
        out = sim.propagate(units, {'A': 1}, LOCKED, H, [1, 2])
        self.assertEqual(out['B'], (1, 1))
        self.assertNotIn('C', out)

    def test_no_seed_no_labels(self):
        self.assertEqual(sim.propagate({'A': unit(0, 10, 100)}, {}, LOCKED, H, [1]), {})


class Merge(unittest.TestCase):
    units = {'A': unit(0, 10, 100), 'B': unit(0, 10, 300), 'C': unit(2, 8, 500), 'D': unit(11, 12, 700)}

    def test_agreeing_sides_are_adopted(self):
        labels, conflicts, stopped = sim.merge(self.units, {'A': (1, 0)}, {'A': (1, 0)})
        self.assertEqual((labels, conflicts, stopped), ({'A': 1}, set(), set()))

    def test_disagreeing_sides_conflict_and_blank(self):
        labels, conflicts, _ = sim.merge(self.units, {'A': (1, 0)}, {'A': (2, 0)})
        self.assertEqual((labels, conflicts), ({}, {'A'}))

    def test_one_side_is_adopted(self):
        labels, conflicts, _ = sim.merge(self.units, {'A': (1, 0)}, {'B': (2, 1)})
        self.assertEqual((labels, conflicts), ({'A': 1, 'B': 2}, set()))

    def test_exclusivity_later_arrival_stops(self):
        labels, _c, stopped = sim.merge(self.units, {'A': (1, 0), 'C': (1, 2)}, {})
        self.assertEqual((labels, stopped), ({'A': 1}, {'C'}))

    def test_exclusivity_same_hop_both_stop(self):
        labels, _c, stopped = sim.merge(self.units, {'A': (1, 1)}, {'C': (1, 1)})
        self.assertEqual((labels, stopped), ({}, {'A', 'C'}))

    def test_same_label_without_time_overlap_is_kept(self):
        labels, _c, stopped = sim.merge(self.units, {'A': (1, 0), 'D': (1, 3)}, {})
        self.assertEqual((labels, stopped), ({'A': 1, 'D': 1}, set()))


class AnchorLabels(unittest.TestCase):
    persons = [{'track': 7, 'bbox_norm': [0.1, 0.1, 0.3, 0.9]}, {'track': 8, 'bbox_norm': [0.25, 0.1, 0.45, 0.9]},
               {'track': 9, 'bbox_norm': [0.6, 0.1, 0.8, 0.9]}]

    def entry(self, x, y=0.5, state='visible'):
        return {'state': state, 'point_xy_norm': [x, y] if state == 'visible' else None}

    def test_point_in_one_box_labels_its_track(self):
        labels, counts = sim.label_anchor(self.persons, {'1': self.entry(0.15), '2': self.entry(0.7)})
        self.assertEqual(labels, {7: 1, 9: 2})
        self.assertEqual(counts['usable'], 2)

    def test_point_in_no_box_or_two_boxes_is_unusable(self):
        labels, counts = sim.label_anchor(self.persons, {'1': self.entry(0.5), '2': self.entry(0.28)})
        self.assertEqual(labels, {})
        self.assertEqual((counts['no_box'], counts['multi_box']), (1, 1))

    def test_two_points_in_one_box_are_both_unusable(self):
        labels, counts = sim.label_anchor(self.persons, {'1': self.entry(0.62), '2': self.entry(0.78)})
        self.assertEqual(labels, {})
        self.assertEqual(counts['shared_box'], 2)

    def test_not_visible_is_counted_apart(self):
        labels, counts = sim.label_anchor(self.persons, {'1': self.entry(0, state='occluded')})
        self.assertEqual((labels, counts['not_visible'], counts['usable']), ({}, 1, 0))


class Phases(unittest.TestCase):
    def test_anchor_indices(self):
        self.assertEqual(sim.anchor_indices(7, 3, 1), [1, 4])
        self.assertEqual(sim.anchor_indices(4, 1, 0), [0, 1, 2, 3])

    def test_every_checkpoint_is_non_anchor_at_least_once(self):
        for n in (3, 8, 37):
            for step in (2, 3, 6):
                seen = set()
                for phi in sim.phases(n, step):
                    seen |= set(range(n)) - set(sim.anchor_indices(n, step, phi))
                self.assertEqual(seen, set(range(n)), (n, step))

    def test_phases_without_anchor_are_dropped(self):
        self.assertEqual(sim.phases(3, 6), [0, 1, 2])

    def test_phase_average_pools_cells_and_averages_counts(self):
        base = dict(errors=0, missing=0, overlap=0, phantom=0, non_target=0, conflict=0)
        avg = sim.phase_average([dict(base, correct=9, cells=10, errors=1), dict(base, correct=1, cells=10, errors=2)])
        self.assertAlmostEqual(avg['rate'], 0.5)
        self.assertAlmostEqual(avg['errors'], 1.5)
        self.assertEqual(avg['phases'], 2)

    def test_windows(self):
        self.assertEqual(sim.make_windows([5.0, 10.0]), [(-math.inf, 5.0, None, 0), (5.0, 10.0, 0, 1), (10.0, math.inf, 1, None)])
        self.assertEqual(sim.make_windows([]), [(-math.inf, math.inf, None, None)])


def rows_for(track, start, end, x, hz=10):
    n = int(round((end - start) * hz))
    return [dict(frame_index=int(round((start + i / hz) * 30)), pts=round(start + i / hz, 6), bbox=box(x), track=track) for i in range(n + 1)]


def truth(points):
    """points：{pts: {dancer: x 或 None(遮挡)}}，图像 1000×400，框高 100，点在框中部。"""
    t = {'K': 2, 'image_size': [1000, 400], 'detection_hz': 10.0, 'source_id': 'test', 'source_sha256': 'x', 'checkpoints': [], 'non_targets': []}
    for pts, ds in sorted(points.items()):
        dancers = {}
        for d, x in ds.items():
            dancers[str(d)] = ({'state': 'visible', 'point_xy_norm': [x / 1000, 150 / 400], 'point_xy_px': [x, 150]} if x is not None
                               else {'state': 'occluded', 'point_xy_norm': None, 'point_xy_px': None})
        t['checkpoints'].append({'pts': pts, 'source_frame_index': int(pts * 30), 'dancers': dancers})
    return t


class SimulatePhase(unittest.TestCase):
    """step 2、φ 0：锚点在 0 s 与 10 s，只评 5 s。"""

    def run_phase(self, rows, points):
        return sim.simulate_phase(rows, truth(points), 2, 0, LOCKED, duration=10.0)

    def test_continuation_bridges_the_gap(self):
        rows = rows_for(1, 0, 10, 100) + rows_for(2, 0, 4, 300) + rows_for(3, 4.5, 10, 305)
        out = self.run_phase(rows, {0.0: {1: 100, 2: 300}, 5.0: {1: 100, 2: 305}, 10.0: {1: 100, 2: 305}})
        self.assertEqual(out['cells'], {'5.0|1': 'correct', '5.0|2': 'correct'})
        self.assertEqual((out['counts']['correct'], out['counts']['cells'], out['counts']['conflict']), (2, 2, 0))

    def test_backward_side_covers_when_forward_cannot(self):
        rows = rows_for(1, 0, 10, 100) + rows_for(2, 0, 4, 300) + rows_for(3, 4.5, 10, 600)
        out = self.run_phase(rows, {0.0: {1: 100, 2: 300}, 5.0: {1: 100, 2: 600}, 10.0: {1: 100, 2: 600}})
        self.assertEqual(out['cells']['5.0|2'], 'correct')

    def test_identity_switch_on_one_track_is_a_conflict(self):
        rows = rows_for(1, 0, 10, 100) + rows_for(2, 0, 10, 300)
        out = self.run_phase(rows, {0.0: {1: 100, 2: 300}, 5.0: {1: 100, 2: 300}, 10.0: {1: 300, 2: 100}})
        self.assertEqual(out['cells'], {'5.0|1': 'missing', '5.0|2': 'missing'})
        self.assertEqual(out['counts']['conflict'], 2)

    def test_anchor_cells_are_not_scored_and_unusable_anchor_is_counted(self):
        rows = rows_for(1, 0, 10, 100)
        out = self.run_phase(rows, {0.0: {1: 100, 2: 800}, 5.0: {1: 100, 2: None}, 10.0: {1: 100, 2: 800}})
        self.assertEqual(set(out['cells']), {'5.0|1', '5.0|2'})
        self.assertEqual(out['cells']['5.0|2'], 'correct')  # 遮挡且无框挂 2 号 → v3 记正确
        self.assertEqual((out['anchor']['usable'], out['anchor']['no_box']), (2, 2))


if __name__ == '__main__':
    unittest.main()
