"""Guided desktop interactions use synthetic frames only."""
import copy
import ground_truth as gt
import json
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from annotate import AnnotationApp
from test_gui import make_fixture
from test_continuation import appearance_for
from ui_messages import explain_error


class GuidedWidgetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.bundle, self.policy = make_fixture(Path(self.temp.name))
        value = json.loads(self.bundle.read_text('utf-8'))
        for frame in value['frames']:
            frame['detections'].extend([
                dict(id=f'c{frame["index"]}', bbox=[35,10,45,80], score=.005),
                dict(id=f'e{frame["index"]}', bbox=[85,10,95,80], score=.7)])
        self.bundle.write_text(json.dumps(value), encoding='utf-8')
        self.root = tk.Tk()
        self.addCleanup(self.root.destroy)
        self.app = AnnotationApp(self.root, self.bundle, self.policy)
        self.root.update()

    def click(self, x, y=45):
        ox, oy, scale = self.app.geometry
        self.app.press(SimpleNamespace(x=ox+x*scale, y=oy+y*scale))
        self.root.update()

    def select_four(self):
        for x in [20, 70, 40, 90]:
            self.click(x)

    def test_open_prompts_first_dancer_and_clicks_advance_to_policy_k(self):
        self.assertIn('请点击 1 号主舞', self.app.hint.get())
        self.assertEqual(self.app.expected_k.get(), '4')
        self.assertIn('未核实', self.app.k_note.get())
        self.assertTrue(self.app.auto_continue.get())
        self.assertEqual(self.app.detection_list.size(), 4)
        for dancer, x in enumerate([20, 70, 40, 90], 1):
            self.click(x)
            self.assertEqual(len(self.app.session['setup']), dancer)
            if dancer < 4:
                self.assertIn(f'请点击 {dancer+1} 号主舞', self.app.hint.get())
                self.assertEqual(self.app.dancer_id.get(), str(dancer+1))
        self.assertEqual(self.app.stage, 'assign')
        self.assertEqual(self.app.session['reviewed_frames'], [])
        self.assertIn('分配', self.app.hint.get())

    def test_only_active_section_expanded_and_can_return_to_correct_selection(self):
        self.assertTrue(hasattr(self.app, 'sections'), 'The four guided sections are missing')
        self.assertEqual(list(self.app.sections), ['setup','assign','review','export'])
        self.assertEqual([k for k,v in self.app.sections.items() if v.winfo_ismapped()], ['setup'])
        self.select_four()
        self.app.set_stage('setup')
        self.app.dancer_id.set('2')
        self.app.setup_box([58,12,78,82])
        self.root.update()
        self.assertEqual(len(self.app.session['setup']), 4)
        self.assertEqual(next(s for s in self.app.session['setup'] if s['dancer_id']==2)['bbox'], [58,12,78,82])
        self.assertEqual([k for k,v in self.app.sections.items() if v.winfo_ismapped()], ['assign'])
        self.app.set_stage('review')
        self.root.update()
        self.assertEqual([k for k,v in self.app.sections.items() if v.winfo_ismapped()], ['review'])

    def test_k_is_editable_and_duplicate_click_does_not_create_another_main_dancer(self):
        self.assertTrue(hasattr(self.app, 'expected_k'), 'The declared K reference is not editable')
        self.app.expected_k.set('2')
        self.app.apply_k()
        self.click(20)
        before = copy.deepcopy(self.app.session)
        self.click(20)
        self.assertEqual(self.app.session, before)
        self.assertIn('已被', self.app.hint.get())
        self.click(70)
        self.assertEqual(self.app.stage, 'assign')
        self.assertEqual(self.app.session['expected_k'], 2)

    def test_missing_track_has_chinese_next_action_without_blocking_dialog(self):
        with patch('annotate.messagebox.showerror') as dialog:
            self.app.safe(self.app.assign_track)
        self.assertFalse(dialog.called, 'Validation must stay inline instead of blocking the window')
        self.assertIn('轨迹', self.app.hint.get())
        self.assertIn('请', self.app.hint.get())
        self.assertEqual(self.app.history, [])

    def test_selecting_on_wrong_frame_has_chinese_recovery_and_no_partial_mutation(self):
        self.assertIn('请点击 1 号主舞', self.app.hint.get())
        self.click(20)
        self.app.go(1)
        before = copy.deepcopy(self.app.session)
        self.app.safe(lambda:self.app.setup_box([60,10,80,80]))
        self.assertEqual(self.app.session, before)
        self.assertIn('同一', self.app.hint.get())
        self.assertIn('请', self.app.hint.get())

    def test_undo_restores_guided_pick_and_manual_boxes_remain_available(self):
        self.assertIn('请点击 1 号主舞', self.app.hint.get())
        self.click(20)
        self.app.undo()
        self.assertEqual(self.app.session['setup'], [])
        self.assertEqual(self.app.stage, 'setup')
        self.assertEqual(self.app.dancer_id.get(), '1')
        self.app.setup_box([10,10,30,80])
        self.assertEqual(self.app.session['truth'][0]['provenance'], 'manual_box')
        self.assertEqual(self.app.dancer_id.get(), '2')
        self.assertEqual(self.app.session['reviewed_frames'], [])

    def test_draft_reopen_preserves_edited_k_and_resumes_next_pick(self):
        self.assertTrue(hasattr(self.app, 'expected_k'), 'The declared K reference is not editable')
        self.app.expected_k.set('2')
        self.app.apply_k()
        self.click(20)
        self.app.save()
        draft = next((self.bundle.parent/'user-annotations').glob('draft-*.json'))
        self.click(70)
        with patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.filedialog.askopenfilename', return_value=str(draft)):
            self.app.open()
        self.assertEqual(self.app.expected_k.get(), '2')
        self.assertEqual(self.app.stage, 'setup')
        self.assertEqual(self.app.dancer_id.get(), '2')
        self.assertIn('请点击 2 号主舞', self.app.hint.get())

    def test_continuation_reports_count_stays_unreviewed_and_undo_is_one_action(self):
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.click(20)
        self.app.session['tracklets'] = [dict(id=f't{j+1}',points=[
            dict(frame_index=i,detection_id=f'd{i}') for i in [2*j,2*j+1]]) for j in range(3)]
        self.app.appearance = appearance_for(self.app.bundle,self.app.bundle_hash)
        self.app.selected_tracklet = 't1'
        before = copy.deepcopy(self.app.session)
        history_size = len(self.app.history)
        self.app.assign_track()
        self.assertEqual([t.get('dancer_id') for t in self.app.session['tracklets']], [1,1,1])
        self.assertIn('自动续接 2 条', self.app.hint.get())
        self.assertIn('未复核', self.app.hint.get())
        self.assertEqual(self.app.session['reviewed_frames'], [])
        self.assertEqual(len(self.app.history), history_size+1)
        self.app.undo()
        self.assertEqual(self.app.session, before)
        self.app.auto_continue.set(False)
        self.app.assign_track()
        self.assertEqual([t.get('dancer_id') for t in self.app.session['tracklets']], [1,None,None])
        self.assertIn('自动续接 0 条', self.app.hint.get())

    def test_only_explicit_human_confirmation_moves_to_export(self):
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.click(20)
        self.app.selected_tracklet = 't1'
        self.app.assign_track()
        self.app.gaps()
        self.app.set_stage('review')
        self.app.go(5)
        self.app.selected_detection = 'd5'
        self.app.assign_detection()
        with patch('annotate.messagebox.askyesno', return_value=False):
            self.app.confirm()
        self.assertEqual(self.app.session['reviewed_frames'], [5], 'Explicit frame assignment is reviewed, other track proposals are not')
        self.assertEqual(self.app.stage, 'review')
        with patch('annotate.messagebox.askyesno', return_value=True), patch('annotate.messagebox.showwarning') as warning:
            self.app.confirm()
        self.assertEqual(self.app.session['reviewed_frames'], [0,2,4,5])
        self.assertEqual(self.app.stage, 'review')
        warning.assert_called_once()
        self.assertEqual(gt.export_truth(self.app.session, allow_partial=True)['pending']['frame_indices'], [1,3])
        for index in (1,3):
            gt.label_detection(self.app.session,index,f'd{index}','target',1)
        with patch('annotate.messagebox.askyesno', return_value=True):
            self.app.confirm()
        self.assertEqual(self.app.session['reviewed_frames'], [0,1,2,3,4,5])
        self.assertEqual(self.app.stage, 'export')
        self.assertEqual(gt.export_truth(self.app.session)['status'], 'COMPLETE')

    def test_invalid_k_and_incomplete_stage_do_not_mutate_truth(self):
        before = copy.deepcopy(self.app.session)
        for invalid in ['0','16','bad']:
            self.app.expected_k.set(invalid)
            self.app.safe(self.app.apply_k)
            self.assertEqual(self.app.session,before)
            self.assertIn('请',self.app.hint.get())
        self.app.safe(lambda:self.app.set_stage('assign'))
        self.assertEqual(self.app.stage,'setup')
        self.assertEqual(self.app.session,before)

    def test_return_to_selection_shows_setup_frame_and_current_number_prompt(self):
        self.select_four()
        self.app.go(4)
        self.app.set_stage('setup')
        self.app.dancer_id.set('2')
        self.assertEqual(self.app.index,0)
        self.assertIn('请点击 2 号主舞',self.app.hint.get())

    def test_stage_actions_are_not_clipped_at_minimum_window_size(self):
        self.root.geometry('1120x720')
        self.root.update()
        self.select_four()
        for stage in ['setup','assign','review','export']:
            self.app.set_stage(stage)
            self.root.update()
            pending = [self.root]
            while pending:
                widget = pending.pop()
                pending.extend(widget.winfo_children())
                if widget.winfo_class() == 'TButton' and widget.winfo_ismapped():
                    self.assertGreaterEqual(widget.winfo_height(),widget.winfo_reqheight(),f'{stage}: {widget.cget("text")}')
                    self.assertLessEqual(widget.winfo_rooty()+widget.winfo_height(),self.root.winfo_rooty()+self.root.winfo_height(),f'{stage}: {widget.cget("text")}')

    def test_removing_a_main_dancer_is_reversible_before_reducing_k(self):
        self.app.expected_k.set('2')
        self.app.apply_k()
        self.click(20)
        self.click(70)
        before = copy.deepcopy(self.app.session)
        self.app.set_stage('setup')
        self.app.dancer_id.set('2')
        self.app.remove_setup()
        self.assertEqual([s['dancer_id'] for s in self.app.session['setup']], [1])
        self.assertEqual([r['dancer_id'] for r in self.app.session['truth']], [1])
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.assertEqual(self.app.stage,'assign')
        self.app.undo()
        self.app.undo()
        self.assertEqual(self.app.session,before)


class ErrorMessageTests(unittest.TestCase):
    def test_frame_error_identifies_the_missing_dancer_and_next_operation(self):
        message = explain_error(ValueError('Frame 12: main dancer 3 needs one box or explicit visibility state'))
        self.assertIn('第 12 帧',message)
        self.assertIn('3 号主舞',message)
        self.assertIn('遮挡、分不清（无需画框）',message)
        self.assertIn('请',message)

    def test_guard_failure_does_not_expose_raw_backend_error(self):
        for error in [ValueError('Bundle policy/schema mismatch'),KeyError('missing'),OSError('permission denied')]:
            message = explain_error(error)
            self.assertIn('请',message)
            self.assertNotIn(str(error),message)


if __name__ == '__main__':
    unittest.main()
