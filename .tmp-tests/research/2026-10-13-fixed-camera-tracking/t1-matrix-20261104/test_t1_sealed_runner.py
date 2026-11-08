"""t1_sealed_runner 的单元测试：不用真值选时刻、锁定时刻与真值检查点对齐、关二次认领的对照参数、非锚点格。

python -m unittest test_t1_sealed_runner -v
"""
import unittest

import t1_sealed_runner as runner


def rows_at(pts, boxes):
    return [dict(frame_index=int(pts * 10), pts=pts, bbox=b, track=i) for i, b in enumerate(boxes)]


class SelectTimes(unittest.TestCase):
    def test_picks_frames_with_box_count_closest_to_k_and_twenty_seconds_apart(self):
        far = [[0, 0, 10, 50], [100, 0, 110, 50], [200, 0, 210, 50]]
        rows = rows_at(0.0, far[:1]) + rows_at(5.0, far) + rows_at(10.0, far) + rows_at(30.0, far) + rows_at(40.0, far[:2])
        times = runner.select_anchor_times(rows, [0.0, 5.0, 10.0, 30.0, 40.0], [1000, 400], K=3, hz=10.0)
        self.assertEqual(times, [5.0, 30.0])

    def test_no_boxes_no_anchor(self):
        self.assertEqual(runner.select_anchor_times([], [0.0, 5.0], [1000, 400], K=3, hz=10.0), [])


class AlignToTruth(unittest.TestCase):
    truth = {'checkpoints': [{'pts': 0.0}, {'pts': 5.0}, {'pts': 10.0}, {'pts': 15.0}]}

    def test_locked_times_map_to_checkpoint_indices(self):
        self.assertEqual(runner.anchor_indices_for(self.truth, [5.0, 15.0]), [1, 3])

    def test_time_not_on_truth_grid_refuses(self):
        with self.assertRaises(ValueError):
            runner.anchor_indices_for(self.truth, [7.5])


class NoReclaim(unittest.TestCase):
    def test_second_claim_off_claims_nothing(self):
        import t1_anchor_combo as combo
        box = lambda x: [x - 20, 100, x + 20, 200]  # noqa: E731
        pieces = {0: dict(start=0, end=3, first_box=box(100), last_box=box(100)), 1: dict(start=3.5, end=10, first_box=box(105), last_box=box(105)),
                  2: dict(start=0, end=10, first_box=box(500), last_box=box(500))}
        labels, source, records = combo.combine(pieces, {0: 1}, {0: 0}, set(), {}, {2: [None, 2.0]}, [1, 2], runner.NO_RECLAIM, 100.0)
        self.assertEqual((labels, records), ({0: 1}, []))


class NonAnchorCells(unittest.TestCase):
    def test_only_non_anchor_checkpoint_cells_are_kept(self):
        cells = {'0.0|1': 'correct', '5.0|1': 'missing', '10.0|1': 'identity_error'}
        truth = {'checkpoints': [{'pts': 0.0}, {'pts': 5.0}, {'pts': 10.0}]}
        self.assertEqual(runner.non_anchor(cells, truth, [0, 2]), {'5.0|1': 'missing'})


if __name__ == '__main__':
    unittest.main()
