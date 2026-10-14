import unittest
from prepare_pilot import sample_indices, make_tracklets


class PreparationTests(unittest.TestCase):
    def test_sampling_uses_real_pts_and_does_not_repeat_frames(self):
        frames = [dict(index=i, pts=i/60) for i in range(61)]
        self.assertEqual(sample_indices(frames, 10), list(range(0,61,6)))
        self.assertEqual(sample_indices(frames, 15), list(range(0,61,4)))
        with self.assertRaises(ValueError):
            sample_indices(frames, 30)

    def test_gap_or_two_second_limit_splits_without_losing_observations(self):
        rows = [dict(frame_index=i, pts=t, track_id=1, detection_id=f'd{i}')
                for i,t in enumerate([0,.1,.2,1,1.1,3.2])]
        result = make_tracklets(rows)
        self.assertEqual(len(result), 3)
        self.assertEqual(sum(len(t['points']) for t in result), 6)


if __name__ == '__main__':
    unittest.main()
