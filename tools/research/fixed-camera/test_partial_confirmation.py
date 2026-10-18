"""A bad frame must not discard the human's other frame confirmations."""
import copy
import json
import tempfile
import tkinter as tk
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import ground_truth as gt
from annotate import AnnotationApp
from bundle_io import open_draft
from test_gui import make_fixture


@contextmanager
def app_fixture():
    with tempfile.TemporaryDirectory() as temp:
        b, p = make_fixture(Path(temp))
        bundle = json.loads(b.read_text('utf-8'))
        bundle['pilot_config'] = {'sampled_source_indices': [0, 2, 4], 'detector_hz': 10}
        b.write_text(json.dumps(bundle), encoding='utf-8')
        root = tk.Tk()
        try:
            app = AnnotationApp(root, b, p)
            app.session['expected_k'] = 1
            gt.set_setup_selection(app.session, 1, [10, 10, 30, 80], 0)
            gt.assign_tracklet(app.session, 't1', 'target', 1)
            app.set_stage('review')
            root.update()
            yield app
        finally:
            root.destroy()


class PartialConfirmationTests(unittest.TestCase):
    def test_missing_frame_does_not_rollback_other_frames_and_saved_reopen_matches(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning'):
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] != 2]
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 4])
            self.assertIn('已复核 2 帧', app.status.get())
            drafts = list((app.bundle_path.parent/'user-annotations').glob('draft-*.json'))
            self.assertEqual(len(drafts), 1)
            reopened = open_draft(app.bundle, app.bundle_hash, drafts[0])
            self.assertEqual(reopened['reviewed_frames'], [0, 4])
            self.assertEqual(reopened['truth'], app.session['truth'])
            self.assertFalse(app.dirty)

    def test_pending_list_names_missing_frame_and_jumps_to_it(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning') as warning:
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] != 2]
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 4])
            warning.assert_called_once()
            self.assertEqual(app.pending_list.size(), 1)
            self.assertIn('2', app.pending_list.get(0))
            app.pending_list.selection_set(0)
            app.pick_pending(None)
            self.assertEqual(app.index, 2)
            self.assertEqual(app.dancer_id.get(), '1')

    def test_interpolation_remains_pending_and_not_scored(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning'):
            row = next(r for r in app.session['truth'] if r['frame_index'] == 2)
            row.update(provenance='interpolated_proposal', detection_id=None)
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 4])
            self.assertEqual(row['provenance'], 'interpolated_proposal')
            self.assertFalse(gt.scoring_row(row))
            self.assertEqual(gt.export_truth(app.session, allow_partial=True)['pending']['frame_indices'], [2])

    def test_conflicting_frame_skipped_without_affecting_later_frame(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning'):
            row = copy.deepcopy(next(r for r in app.session['truth'] if r['frame_index'] == 2))
            row.update(object_id='other', role='non_target', dancer_id=None)
            app.session['truth'].append(row)
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 4])
            self.assertFalse(row.get('user_confirmed', False))

    def test_cancel_preserves_session_and_creates_no_file(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=False):
            before = copy.deepcopy(app.session)
            app.safe(app.confirm)
            self.assertEqual(before, app.session)
            self.assertFalse((app.bundle_path.parent/'user-annotations').exists())

    def test_invalid_range_has_explicit_popup_and_no_mutation(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showerror') as error:
            app.start_frame.set('invalid')
            before = copy.deepcopy(app.session)
            app.safe(app.confirm)
            self.assertEqual(before, app.session)
            error.assert_called_once()
            self.assertIn('请', error.call_args.args[1])

    def test_save_failure_shows_popup_and_keeps_unsaved_state_visible(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.save_draft', side_effect=OSError('disk full')), patch('annotate.messagebox.showerror') as error:
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 2, 4])
            self.assertIn('已复核 3 帧', app.status.get())
            self.assertTrue(app.dirty)
            error.assert_called_once()
            self.assertIn('未保存', error.call_args.args[1])
            self.assertNotIn('已保存', app.hint.get())

    def test_fix_then_reconfirm_finishes_without_requiring_other_frames_again(self):
        with app_fixture() as app, patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning'):
            app.session['truth'] = [r for r in app.session['truth'] if r['frame_index'] != 2]
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 4])
            gt.add_manual_box(app.session, 2, [10, 10, 30, 80], 1)
            app.start_frame.set('2')
            app.end_frame.set('2')
            app.safe(app.confirm)
            self.assertEqual(app.session['reviewed_frames'], [0, 2, 4])
            self.assertEqual(gt.export_truth(app.session)['status'], 'COMPLETE')


if __name__ == '__main__':
    unittest.main()
