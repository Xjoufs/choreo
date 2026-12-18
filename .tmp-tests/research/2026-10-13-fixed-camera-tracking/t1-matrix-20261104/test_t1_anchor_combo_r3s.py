"""t1_anchor_combo_r3s 的单元测试：由锚点点击生成拼接种子。

python -m unittest test_t1_anchor_combo_r3s -v
"""
import unittest

import numpy as np

import t1_anchor_combo_r3s as r3s
import t1_identity as ti


def row(track, pts, x, fi):
    return dict(frame_index=fi, pts=pts, bbox=[x - 20.0, 100.0, x + 20.0, 200.0], track=track)


class AnchorSelections(unittest.TestCase):
    rows = [row(1, 0.0, 100, 0), row(2, 0.0, 300, 0), row(1, 0.1, 102, 3), row(3, 20.0, 500, 600), row(4, 20.0, 700, 600)]

    def test_one_selection_per_usable_click_with_box_and_frame_from_anchor_frame(self):
        sel = r3s.anchor_selections(self.rows, [0.0, 20.0], [{1: 1, 2: 2}, {4: 1}])
        self.assertEqual(sel, [
            {'dancer_id': 1, 'frame_index': 0, 'pts': 0.0, 'bbox': [80.0, 100.0, 120.0, 200.0]},
            {'dancer_id': 2, 'frame_index': 0, 'pts': 0.0, 'bbox': [280.0, 100.0, 320.0, 200.0]},
            {'dancer_id': 1, 'frame_index': 600, 'pts': 20.0, 'bbox': [680.0, 100.0, 720.0, 200.0]}])

    def test_unusable_dancers_give_no_selection(self):
        self.assertEqual(r3s.anchor_selections(self.rows, [0.0], [{}]), [])

    def test_track_without_row_at_anchor_time_is_skipped(self):
        self.assertEqual(r3s.anchor_selections(self.rows, [5.0], [{1: 1}]), [])


class MapSeedsDropsConflicts(unittest.TestCase):
    """锁定的 map_seeds：同一条短轨迹被两个编号点到 → 两个都丢（冻结设计依赖这条行为）。"""

    def frames(self):
        box = np.array([80.0, 100.0, 120.0, 200.0])
        return [dict(frame_index=0, pts=0.0, dets=[dict(bbox=box)]), dict(frame_index=600, pts=20.0, dets=[dict(bbox=box)])]

    def test_same_tracklet_two_numbers_dropped(self):
        track_of = {(0, 0): 7, (1, 0): 7}
        sel = [{'dancer_id': 1, 'frame_index': 0, 'pts': 0.0, 'bbox': [80, 100, 120, 200]},
               {'dancer_id': 2, 'frame_index': 600, 'pts': 20.0, 'bbox': [80, 100, 120, 200]}]
        seeds, missing = ti.map_seeds(self.frames(), track_of, sel)
        self.assertEqual((seeds, missing), ({}, [1, 2]))

    def test_same_number_twice_is_kept(self):
        track_of = {(0, 0): 7, (1, 0): 7}
        sel = [{'dancer_id': 1, 'frame_index': 0, 'pts': 0.0, 'bbox': [80, 100, 120, 200]},
               {'dancer_id': 1, 'frame_index': 600, 'pts': 20.0, 'bbox': [80, 100, 120, 200]}]
        self.assertEqual(ti.map_seeds(self.frames(), track_of, sel), ({7: 1}, []))


if __name__ == '__main__':
    unittest.main()
