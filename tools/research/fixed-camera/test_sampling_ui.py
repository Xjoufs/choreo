import json
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import ground_truth as gt
from annotate import AnnotationApp
from bundle_io import save_draft, open_draft
from test_gui import make_fixture


class SamplingWidgetTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        b, p = make_fixture(Path(temp.name))
        data = json.loads(b.read_text())
        data['pilot_config'] = {'sampled_source_indices': [0, 2, 4], 'detector_hz': 10}
        b.write_text(json.dumps(data))
        self.root = tk.Tk()
        self.addCleanup(self.root.destroy)
        self.app = AnnotationApp(self.root, b, p)
        self.addCleanup(self.cancel_timers)
        self.root.update()
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.app.setup_box([10, 10, 30, 80], 'd0')

    def cancel_timers(self):
        for timer in self.root.tk.call('after','info'):
            self.root.after_cancel(timer)

    def test_arrow_uses_detection_grid_and_shift_one_raw_frame(self):
        a = self.app
        a.key_press(SimpleNamespace(keysym='Right', state=0))
        self.assertEqual(a.index, 2)
        a.key_press(SimpleNamespace(keysym='Right', state=1))
        self.assertEqual(a.index, 3)
        a.key_press(SimpleNamespace(keysym='Left', state=0))
        self.assertEqual(a.index, 2)
        a.go(5)
        a.key_press(SimpleNamespace(keysym='Right', state=0))
        self.assertEqual(a.index, 4)

    def test_gap_midpoint_pauses_even_when_playback_skips_over_it(self):
        a = self.app
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        self.assertEqual(a.index, 2)
        self.assertFalse(a.playing)
        self.assertEqual(len(a.gap_timeline.find_withtag('pending-gap')), 1)
        self.assertNotIn(2, a.session['reviewed_frames'])
        a.confirm_gap()
        self.assertTrue(a.session['gap_reviews'][0]['checked'])
        self.assertTrue(a.playing)
        row = next(r for r in a.session['truth'] if r['frame_index'] == 2)
        self.assertEqual(row['provenance'], 'user_detection')
        a.play()
        a.go(0)
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        self.assertEqual(a.index, 5, 'An accepted gap does not repeatedly interrupt playback')

    def test_continuous_missing_boxes_use_range_suggestion_not_interpolation_midpoint(self):
        a = self.app
        a.session['annotation_frame_indices'] = [0, 1, 2, 3, 4]
        for i in [1, 2, 3]:
            a.session['frames'][i]['detections'] = []
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        self.assertIsNone(a.paused_gap)
        self.assertFalse(any(r['provenance'] == 'interpolated_proposal' for r in a.session['truth']))
        self.assertEqual(a.session['reviewed_frames'], [])
        a.next_occlusion()
        a.confirm_occlusion()
        value = gt.export_truth(a.session, allow_partial=True)
        self.assertEqual(value['pending']['frame_indices'], [])
        self.assertEqual(a.session['reviewed_frames'], [1, 2, 3])
        draft = a.bundle_path.parent/'gap-draft.json'
        save_draft(a.session, draft)
        restored = open_draft(a.bundle, a.bundle_hash, draft)
        self.assertTrue(all(r['visibility'] == 'occluded' for r in restored['truth'] if r['frame_index'] in (1, 2, 3)))

    def test_closed_occlusion_at_midpoint_resumes_without_requiring_a_box(self):
        a = self.app
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        a.toggle_occlusion()
        self.assertFalse(a.playing)
        a.toggle_occlusion()
        self.assertIsNone(a.paused_gap)
        self.assertTrue(a.playing)
        self.assertTrue(a.session['gap_reviews'][0]['checked'])

    def test_range_occlusion_at_midpoint_resumes(self):
        a = self.app
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        a.start_frame.set('2')
        a.end_frame.set('2')
        a.visibility('occluded')
        self.assertIsNone(a.paused_gap)
        self.assertTrue(a.playing)

    def test_cross_frame_occlusion_close_resumes(self):
        a = self.app
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        a.toggle_occlusion()
        a.go(3)
        a.toggle_occlusion()
        self.assertIsNone(a.paused_gap)
        self.assertTrue(a.playing)

    def test_delete_confirmed_midpoint_then_g_rebuilds_and_pauses_again(self):
        a = self.app
        gt.label_detection(a.session, 4, 'd4', 'target', 1)
        a.gaps()
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        a.confirm_gap()
        a.play()
        a.selected_truth = 'main-1'
        a.delete_truth()
        a.gaps()
        self.assertTrue(any(r['frame_index'] == 2 for r in a.session['truth']))
        self.assertFalse(a.session['gap_reviews'][0]['checked'])
        a.go(0)
        a.playing, a.play_started, a.play_pts = True, 0, 0
        with patch('annotate.time.perf_counter', return_value=5):
            a.tick()
        self.assertEqual(a.index, 2)
        self.assertFalse(a.playing)
