"""Keyboard and overlay acceptance against synthetic Tk frames only."""
import copy
import sys
import unittest
from unittest.mock import patch
from bundle_io import save_draft,open_draft

import test_guided_ui as fixtures


class ShortcutTests(unittest.TestCase):
    def setUp(self):
        self.case = fixtures.GuidedWidgetTests()
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)
        self.app,self.root = self.case.app,self.case.root
        self.root.focus_force()
        self.app.canvas.focus_set()
        self.root.update()

    def key(self,key,state=0,release=True):
        self.root.event_generate('<KeyPress>',keysym=key,state=state)
        self.root.update()
        if release:
            self.root.event_generate('<KeyRelease>',keysym=key,state=state)
            self.root.update()

    def one_dancer(self):
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.case.click(20)

    def check_list_navigation(self,listing,steps):
        listing.focus_set()
        self.root.update()
        x,y,width,height = listing.bbox(0)
        listing.event_generate('<ButtonPress-1>',x=x+2,y=y+height//2)
        listing.event_generate('<ButtonRelease-1>',x=x+2,y=y+height//2)
        self.root.update()
        self.assertEqual(listing.curselection(),(0,))
        for key,index in steps:
            listing.event_generate('<KeyPress>',keysym=key)
            listing.event_generate('<KeyRelease>',keysym=key)
            self.root.update()
            self.assertEqual(listing.curselection(),(index,))
            self.assertEqual(listing.index('active'),index)
            self.assertEqual(listing.index('anchor'),index)

    def test_track_list_down_up_remains_continuous_after_render(self):
        self.one_dancer()
        for index in [2,4]:
            self.app.go(index)
            self.app.split()
        self.check_list_navigation(self.app.tracklet_list,[('Down',1),('Down',2),('Up',1),('Up',0)])
        self.assertEqual(self.app.selected_tracklet,self.app.session['tracklets'][0]['id'])

    def test_detection_lists_down_up_remain_continuous_after_render(self):
        self.one_dancer()
        for stage,listing in [('setup',self.app.setup_detection_list),('assign',self.app.detection_list)]:
            self.app.set_stage(stage)
            self.check_list_navigation(listing,[('Down',1),('Down',2),('Down',3),('Up',2)])
            self.assertEqual(self.app.selected_detection,'c0')

    def test_truth_list_down_up_remains_continuous_after_render(self):
        self.case.select_four()
        self.app.set_stage('review')
        self.check_list_navigation(self.app.truth_list,[('Down',1),('Down',2),('Down',3),('Up',2)])
        self.assertEqual(self.app.selected_truth,self.app.current_truth()[2]['object_id'])

    def test_split_track_labels_use_actual_source_pts_not_stale_metadata(self):
        self.one_dancer()
        self.app.session['tracklets'][0].update(start_pts=0,end_pts=1.9)
        self.app.go(2)
        self.app.split()
        self.assertIn('0.0–0.0s',self.app.tracklet_list.get(0))
        self.assertIn('0.2–0.4s',self.app.tracklet_list.get(1))

    def test_ctrl_s_saves_draft_from_focused_listbox(self):
        self.one_dancer()
        listing = self.app.tracklet_list
        listing.focus_set()
        self.root.update()
        self.assertIs(self.root.focus_get(),listing)
        listing.event_generate('<KeyPress>',keysym='s',state=4)
        listing.event_generate('<KeyRelease>',keysym='s',state=4)
        self.root.update()
        self.assertEqual(len(list((self.case.bundle.parent/'user-annotations').glob('draft-*.json'))),1)
        self.assertEqual(self.app.session['reviewed_frames'],[])

    def test_shortcut_footer_is_one_unclipped_line_across_both_panels(self):
        from tkinter import font
        self.root.geometry('1120x720')
        self.root.update()
        hint = self.app.shortcut_hint
        text = hint.cget('text')
        self.assertNotIn('\n',text)
        self.assertIs(hint.master,self.app.canvas.master.master.master)
        self.assertGreater(hint.winfo_width(),self.root.winfo_width()-30)
        self.assertTrue(hint.winfo_viewable())
        self.assertGreaterEqual(hint.winfo_height(),hint.winfo_reqheight())
        self.assertLessEqual(font.Font(font=hint.cget('font')).measure(text),hint.winfo_width())
        self.assertLessEqual(hint.winfo_rooty()+hint.winfo_height(),self.root.winfo_rooty()+self.root.winfo_height())
        for key in ['1–9','A','S','B','O','D','Z','空格','←→','Shift']:
            self.assertIn(key,text)

    @unittest.skipUnless(sys.platform == 'win32','Windows IME integration')
    def test_native_ime_disabled_for_canvas_and_restored_for_text_inputs(self):
        import ctypes
        from ctypes import wintypes
        import tkinter as tk
        user = ctypes.WinDLL('user32',use_last_error=True)
        ime = ctypes.WinDLL('imm32',use_last_error=True)
        user.GetFocus.restype = wintypes.HWND
        user.GetKeyboardLayout.argtypes = [wintypes.DWORD]
        user.GetKeyboardLayout.restype = wintypes.HANDLE
        ime.ImmGetContext.argtypes = [wintypes.HWND]
        ime.ImmGetContext.restype = wintypes.HANDLE
        ime.ImmReleaseContext.argtypes = [wintypes.HWND,wintypes.HANDLE]
        ime.ImmGetOpenStatus.argtypes = [wintypes.HANDLE]
        ime.ImmGetOpenStatus.restype = wintypes.BOOL

        def context(hwnd):
            value = ime.ImmGetContext(hwnd)
            if value:
                ime.ImmReleaseContext(hwnd,value)
            return value

        self.app.k_input.focus_set()
        self.root.update()
        native = user.GetFocus()
        self.assertEqual(native,self.root.winfo_id(),'Tk native focus is the root HWND, not the Canvas HWND')
        original = context(native)
        self.assertTrue(original,'Text input must retain an IME context')
        original_open = ime.ImmGetOpenStatus(original)
        layout = user.GetKeyboardLayout(0)
        dialog = tk.Toplevel(self.root)
        dialog.withdraw()
        self.addCleanup(dialog.destroy)
        dialog_context = context(dialog.winfo_id())
        self.assertTrue(dialog_context)
        for widget in [self.app.canvas,self.app.section_headers['setup'],self.app.setup_detection_list]:
            widget.focus_set()
            self.root.update()
            self.assertIs(self.root.focus_get(),widget)
            self.assertIsNone(context(user.GetFocus()),f'{widget.winfo_class()} must not feed letter shortcuts to the IME')
            self.assertEqual(context(dialog.winfo_id()),dialog_context,'Other app windows must not be disassociated')
            self.app.k_input.focus_set()
            self.root.update()
            self.assertEqual(context(user.GetFocus()),original,'Restore the same input context for Chinese typing')
            self.assertEqual(ime.ImmGetOpenStatus(original),original_open,'Do not toggle the shared IME open state')
            self.assertEqual(user.GetKeyboardLayout(0),layout,'Do not switch the keyboard language')

    def test_default_canvas_has_only_dancer_numbers_and_fixed_matching_colors(self):
        self.assertFalse(self.app.show_tracks.get())
        self.assertIn('请点击 1 号主舞',self.app.hint.get())
        self.one_dancer()
        labels = self.app.canvas.find_withtag('dancer-label')
        self.assertEqual([self.app.canvas.itemcget(i,'text') for i in labels], ['1'])
        box = self.app.canvas.find_withtag('dancer-box-1')[0]
        tag = self.app.canvas.find_withtag('dancer-label-bg-1')[0]
        self.assertEqual(self.app.canvas.itemcget(box,'outline'),self.app.canvas.itemcget(tag,'fill'))
        self.assertFalse(any('t1' in self.app.canvas.itemcget(i,'text') for i in self.app.canvas.find_all() if self.app.canvas.type(i)=='text'))
        self.key('3',state=4)
        self.assertTrue(any('t1' in self.app.canvas.itemcget(i,'text') for i in self.app.canvas.find_all() if self.app.canvas.type(i)=='text'))

    def test_overlapping_dancer_labels_are_separated_inside_canvas(self):
        self.assertFalse(self.app.show_tracks.get())
        self.one_dancer()
        self.app.session['truth'].append(dict(self.app.session['truth'][0],object_id='main-2',dancer_id=2,detection_id=None))
        self.app.render()
        labels = [self.app.canvas.bbox(i) for i in self.app.canvas.find_withtag('dancer-label')]
        self.assertEqual(len(labels),2)
        a,b=labels
        self.assertFalse(a[0]<b[2] and b[0]<a[2] and a[1]<b[3] and b[1]<a[3])
        self.assertTrue(all(x1>=0 and y1>=0 and x2<=self.app.canvas.winfo_width() and y2<=self.app.canvas.winfo_height() for x1,y1,x2,y2 in labels))

    def test_click_selects_track_and_a_s_z_operate_on_it(self):
        self.one_dancer()
        self.app.go(2)
        self.case.click(22)
        self.key('a')
        self.assertEqual(self.app.session['tracklets'][0].get('dancer_id'),1)
        self.key('s')
        self.assertEqual(len(self.app.session['tracklets']),2)
        self.key('z')
        self.assertEqual(len(self.app.session['tracklets']),1)
        self.key('F3')
        self.assertEqual(self.app.stage,'review')
        self.key('Right',state=1)
        self.assertEqual(self.app.index,3)
        self.key('Left')
        self.assertEqual(self.app.index,2)
        self.key('space')
        self.assertTrue(self.app.playing)
        self.key('space')
        self.assertFalse(self.app.playing)

    def test_b_and_held_digit_drag_create_manual_truth(self):
        self.one_dancer()
        self.app.go(1)
        for key in ['b','1']:
            self.key(key,release=False)
            ox,oy,scale=self.app.geometry
            self.app.canvas.event_generate('<ButtonPress-1>',x=round(ox+40*scale),y=round(oy+20*scale))
            self.app.canvas.event_generate('<B1-Motion>',x=round(ox+55*scale),y=round(oy+75*scale))
            self.app.canvas.event_generate('<ButtonRelease-1>',x=round(ox+55*scale),y=round(oy+75*scale))
            self.root.event_generate('<KeyRelease>',keysym=key)
            self.root.update()
            self.assertTrue(self.app.current_truth(),'Holding the draw key must create a manual truth box')
            self.assertEqual(self.app.current_truth()[0]['provenance'],'manual_box')
            self.app.undo()
            if key == 'b':
                self.key('b')

    def test_input_fields_do_not_trigger_drawing_assignment_or_playback(self):
        before=copy.deepcopy(self.app.session)
        self.app.k_input.focus_force()
        for key in ['2','b','a','o','space']:
            self.key(key)
        self.assertEqual(self.app.session,before)
        self.assertEqual(self.app.dancer_id.get(),'1')
        self.assertFalse(self.app.playing)

    def test_tapping_b_arms_drawing_after_release_and_second_b_cancels(self):
        self.one_dancer()
        self.app.go(1)
        self.key('b')
        self.assertEqual(self.app.mode,'manual')
        ox,oy,scale=self.app.geometry
        self.app.canvas.event_generate('<ButtonPress-1>',x=round(ox+40*scale),y=round(oy+20*scale))
        self.app.canvas.event_generate('<B1-Motion>',x=round(ox+55*scale),y=round(oy+75*scale))
        self.app.canvas.event_generate('<ButtonRelease-1>',x=round(ox+55*scale),y=round(oy+75*scale))
        self.root.update()
        self.assertTrue(self.app.current_truth())
        self.assertEqual(self.app.current_truth()[0]['provenance'],'manual_box')
        self.assertEqual(self.app.mode,'manual')
        self.key('b')
        self.assertIsNone(self.app.mode)

    def test_keyboard_confirm_and_export_refuse_incomplete_k_before_any_review(self):
        self.case.click(20)
        self.key('1')
        self.key('a')
        self.key('g')
        with patch('annotate.messagebox.askyesno',return_value=True) as dialog, patch('annotate.messagebox.showerror') as error:
            self.key('Return',state=4)
            self.assertFalse(dialog.called)
            error.assert_called_once()
        self.assertEqual(self.app.session['reviewed_frames'],[])
        self.key('e',state=4)
        self.assertIn('K',self.app.hint.get())
        self.assertFalse((self.case.bundle.parent/'user-annotations').exists())

    def test_home_end_go_to_exact_source_boundaries(self):
        self.key('End')
        self.assertEqual(self.app.index,5)
        self.key('Home')
        self.assertEqual(self.app.index,0)

    def test_manual_visibility_and_box_override_old_track_identity_overlay(self):
        self.one_dancer()
        self.key('a')
        self.app.go(2)
        self.key('o')
        self.assertEqual(self.app.canvas.find_withtag('dancer-label'),())
        self.key('Escape')
        self.app.manual_box([45,20,55,75])
        self.assertEqual(len(self.app.canvas.find_withtag('dancer-label')),1)

    def test_pausing_cancels_the_scheduled_playback_callback(self):
        self.key('space')
        self.key('space')
        self.assertFalse(self.root.tk.call('after','info'))

    def test_k_shortcut_opens_selection_and_focuses_editable_count(self):
        self.one_dancer()
        self.key('k')
        self.assertEqual(self.app.stage,'setup')
        self.assertEqual(self.root.focus_get(),self.app.k_input)

    def test_ctrl_shortcuts_save_confirm_export_and_toggle_without_claiming_auto_truth(self):
        self.one_dancer()
        self.key('t')
        self.key('a')
        self.key('g')
        self.assertEqual(self.app.session['reviewed_frames'],[])
        self.key('a',state=4)
        self.assertFalse(self.app.auto_continue.get())
        self.key('r')
        self.assertEqual(self.app.role.get(),'非跟踪对象（伴舞）')
        self.key('1')
        self.assertEqual(self.app.role.get(),'主舞')
        self.app.go(5)
        self.app.selected_detection = 'd5'
        self.app.assign_detection()
        with patch('annotate.messagebox.askyesno',return_value=True), patch('annotate.messagebox.showwarning') as warning:
            self.key('Return',state=4)
        self.assertEqual(self.app.session['reviewed_frames'],[0,2,4,5])
        warning.assert_called_once()
        for index in (1,3):
            self.app.go(index)
            self.app.selected_detection = f'd{index}'
            self.key('c')
        with patch('annotate.messagebox.askyesno',return_value=True):
            self.key('Return',state=4)
        self.assertEqual(self.app.session['reviewed_frames'],[0,1,2,3,4,5])
        self.key('e',state=4)
        self.assertEqual(len(list((self.case.bundle.parent/'user-annotations').glob('sampled-truth-*.json'))),1)
        self.key('s',state=4)
        self.assertEqual(len(list((self.case.bundle.parent/'user-annotations').glob('draft-*.json'))),4)

    def test_soft_deletion_survives_draft_and_manual_truth_box_is_clickable(self):
        self.one_dancer()
        self.case.click(70)
        self.key('d')
        path=self.case.bundle.parent/'ignored-draft.json'
        save_draft(self.app.session,path)
        loaded=open_draft(self.app.bundle,self.app.bundle_hash,path)
        self.assertEqual(loaded['ignored_detections'],[dict(frame_index=0,detection_id='low0')])
        self.app.go(1)
        self.app.manual_box([45,20,55,75])
        self.case.click(50)
        self.key('d')
        self.assertEqual(self.app.current_truth(),[])
        self.key('z')
        self.assertEqual(self.app.current_truth()[0]['provenance'],'manual_box')

    def test_occlusion_marks_immediately_closes_as_one_undo_and_blocks_export(self):
        self.one_dancer()
        before=copy.deepcopy(self.app.session)
        self.key('o')
        self.assertEqual(self.app.current_truth()[0]['visibility'],'occluded')
        with patch('annotate.messagebox.askyesno') as dialog, patch('annotate.messagebox.showerror') as error:
            for action in [self.app.confirm,self.app.export,self.app.save]:
                self.app.safe(action)
                self.assertIn('再次按 O',self.app.hint.get())
            self.assertFalse(dialog.called)
            error.assert_called_once()
        self.app.go(2)
        self.key('o')
        self.assertEqual([(r['frame_index'],r['visibility']) for r in self.app.session['truth']],[(0,'occluded'),(1,'occluded'),(2,'occluded')])
        self.key('z')
        self.assertEqual(self.app.session,before)
        self.key('o')
        self.key('Escape')
        self.assertEqual(self.app.session,before)

    def test_d_deletes_selected_manual_or_raw_box_and_undo_restores(self):
        self.one_dancer()
        before=copy.deepcopy(self.app.session)
        self.case.click(20)
        self.key('d')
        self.assertEqual(self.app.session['truth'],[])
        self.assertEqual(self.app.session['ignored_detections'],[{'frame_index':0,'detection_id':'d0'}])
        self.key('z')
        self.assertEqual(self.app.session,before)
        self.case.click(70)
        self.key('d')
        self.assertIn({'frame_index':0,'detection_id':'low0'},self.app.session['ignored_detections'])
        self.assertEqual(len(self.app.bundle['frames'][0]['detections']),4)


if __name__ == '__main__':
    unittest.main()
