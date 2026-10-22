"""Local desktop pilot. Human image judgement, not tracker membership, is truth."""
import argparse
import copy
import time
from datetime import datetime
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from PIL import Image, ImageTk

import ground_truth as gt
from bundle_io import EDITABLE, FrameReader, open_draft, save_draft, save_json_new
from continuation import load_appearance, assign_with_continuation
from policy import authorize_asset, digest, read_json
from ui_messages import explain_error
from overlays import dancer_color, label_positions

LABELS = {'主舞':'target','非跟踪对象（伴舞）':'non_target','镜像':'mirror','旁观者':'bystander'}
TEXT_INPUT_WIDGETS = (ttk.Entry,ttk.Spinbox,ttk.Combobox,tk.Entry,tk.Spinbox,tk.Text)


class AnnotationApp:
    def __init__(self, root, bundle_path, policy_path):
        self.root, self.bundle_path = root, Path(bundle_path).resolve()
        self.frame_reader = FrameReader(self.bundle_path, policy_path)
        self.bundle = self.frame_reader.bundle
        self.bundle_hash = digest(self.bundle_path)
        self.session = gt.new_session(self.bundle,self.bundle_hash)
        record = authorize_asset(read_json(policy_path),self.bundle['asset_id'],'annotation')
        self.reference_k = record.get('declaredK')
        count = self.reference_k if type(self.reference_k) is int and 1 <= self.reference_k <= 15 else 1
        self.session['expected_k'] = count
        self.session['ignored_detections'] = []
        self.appearance = load_appearance(self.bundle_path,self.bundle_hash)
        self.index, self.selected_detection, self.selected_tracklet = 0, None, None
        self.selected_truth, self.mode, self.drag_start = None, None, None
        self.history, self.photo, self.source_image = [], None, None
        self.image_index, self.playing, self.dirty = None, False, False
        self.play_timer = None
        self.paused_gap = None
        self.pending_confirmation = []
        self.occlusion_suggestions, self.active_occlusion = [], None
        self.review_summary = tk.StringVar()
        self.dancer_id = tk.StringVar(value='1')
        self.expected_k = tk.StringVar(value=str(count))
        self.k_note = tk.StringVar(value=f'资料参考 K={self.reference_k if self.reference_k is not None else "未提供"}，未核实；请按画面修改。')
        self.auto_continue = tk.BooleanVar(value=True)
        self.stage = 'setup'
        self.held_draw_keys, self.occlusion_start = set(),None
        self.keyboard_box_mode = False
        self.role = tk.StringVar(value='主舞')
        self.all_boxes, self.low_boxes = (tk.BooleanVar(value=True) for _ in range(2))
        self.show_tracks,self.show_ignored = tk.BooleanVar(value=False),tk.BooleanVar(value=False)
        self.speed = tk.StringVar(value='0.5')
        self.start_frame, self.end_frame = tk.StringVar(value='0'), tk.StringVar(value=str(len(self.bundle['frames'])-1))
        self.status, self.hint = tk.StringVar(), tk.StringVar()
        root.title(f'固定机位 · 独立轨迹真值标注 — {self.bundle["asset_id"]}')
        root.geometry(f'{min(1540,root.winfo_screenwidth()-60)}x{min(960,root.winfo_screenheight()-90)}')
        root.minsize(1120,720)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', font=('Microsoft YaHei UI',10))
        style.configure('TButton',padding=(6,5))
        style.configure('ActiveStep.TButton',background='#c9e4ff',foreground='#123f68',font=('Microsoft YaHei UI',11,'bold'))
        style.configure('Step.TButton',font=('Microsoft YaHei UI',11))
        main = ttk.Frame(root,padding=12)
        main.pack(fill='both',expand=True)
        ttk.Label(main,text=f'{self.bundle["asset_id"]}  /  人工独立真值',font=('Microsoft YaHei UI',17,'bold')).pack(anchor='w')
        ttk.Label(main,text='数字与固定颜色代表主舞；灰色虚线为未分配候选。轨迹、续接、插值仍须人工复核，封存素材不开放。').pack(anchor='w',pady=(3,8))
        panes = ttk.Panedwindow(main,orient='horizontal')
        panes.pack(fill='both',expand=True)
        left,right = ttk.Frame(panes),ttk.Frame(panes,width=365)
        panes.add(left,weight=4)
        panes.add(right,weight=1)
        self.canvas = tk.Canvas(left,bg='#152433',highlightthickness=0)
        self.canvas.pack(fill='both',expand=True)
        self.canvas.bind('<Configure>',lambda e:self.render())
        self.canvas.bind('<ButtonPress-1>',lambda e:self.safe(lambda:self.press(e)))
        self.canvas.bind('<B1-Motion>',self.drag)
        self.canvas.bind('<ButtonRelease-1>',lambda e:self.safe(lambda:self.release(e)))
        self.gap_timeline = tk.Canvas(left,height=7,highlightthickness=0,bg='#dce3ea')
        self.gap_timeline.pack(fill='x',pady=(5,0))
        self.timeline = ttk.Scale(left,from_=0,to=len(self.bundle['frames'])-1,command=lambda x:self.go(round(float(x))))
        self.timeline.pack(fill='x',pady=(8,2))
        navigation = ttk.Frame(left)
        navigation.pack(fill='x')
        for text,command in [('◀ 上一检测帧',lambda:self.step(-1)),('播放 / 暂停',self.play),('下一检测帧 ▶',lambda:self.step(1))]:
            ttk.Button(navigation,text=text,command=command).pack(side='left',padx=2)
        ttk.Combobox(navigation,textvariable=self.speed,values=['0.25','0.5','1'],state='readonly',width=5).pack(side='left',padx=6)
        ttk.Label(navigation,text='倍速；Shift+方向键走原始帧').pack(side='left')
        toggles = ttk.Frame(left)
        toggles.pack(fill='x',pady=6)
        for label,var in [('全部候选',self.all_boxes),('低分 <0.1',self.low_boxes),('轨迹 ID',self.show_tracks),('已删候选',self.show_ignored)]:
            ttk.Checkbutton(toggles,text=label,variable=var,command=self.render).pack(side='left')
        self.status_label = ttk.Label(left,textvariable=self.status,wraplength=680)
        self.status_label.pack(anchor='w')
        self.hint_label = ttk.Label(left,textvariable=self.hint,foreground='#164b84',wraplength=680)
        self.hint_label.pack(anchor='w',pady=(4,0))
        self.shortcut_hint = ttk.Label(main,text='1–9选人 A续接 S切开 B补框 | O遮挡起止 Shift+O范围 Shift+U分不清 | D删除 Z撤销 空格播放 ←→检测帧 Shift+←→原帧 | J建议 Enter确认 Y中点 N待分配 | Ctrl+Enter复核 Ctrl+S保存/E导出',font=('Microsoft YaHei UI',9),foreground='#485565')
        self.shortcut_hint.pack(fill='x',side='bottom',pady=(5,0),before=panes)
        controls = ttk.Frame(right,padding=(10,0,0,0))
        controls.pack(fill='both',expand=True)
        identity = ttk.Frame(controls)
        identity.pack(fill='x')
        ttk.Label(identity,text='主舞 ID').pack(side='left')
        ttk.Spinbox(identity,from_=1,to=15,textvariable=self.dancer_id,width=4).pack(side='left',padx=5)
        ttk.Combobox(identity,textvariable=self.role,values=list(LABELS),state='readonly',width=20).pack(side='left')
        self.sections, self.section_headers = {}, {}
        for key,label in [('setup','① 选人'),('assign','② 分配轨迹'),('review','③ 逐段确认'),('export','④ 导出')]:
            container = ttk.Frame(controls)
            container.pack(fill='x',pady=(5,0))
            self.section_headers[key] = self.button(container,label,lambda s=key:self.set_stage(s))
            self.sections[key] = ttk.Frame(container,padding=(4,3,4,5))
        setup,assign,review,export = (self.sections[k] for k in ['setup','assign','review','export'])
        count_row = ttk.Frame(setup)
        count_row.pack(fill='x')
        ttk.Label(count_row,text='主舞人数 K').pack(side='left')
        self.k_input = ttk.Spinbox(count_row,from_=1,to=15,textvariable=self.expected_k,width=4)
        self.k_input.pack(side='left',padx=5)
        self.k_input.bind('<Return>',lambda e:self.safe(self.apply_k))
        self.button(count_row,'应用人数',self.apply_k,side='left')
        ttk.Label(setup,textvariable=self.k_note,wraplength=340).pack(anchor='w',pady=3)
        ttk.Label(setup,text='直接点击人物框，编号自动递增；漏检时可拖框。',wraplength=340).pack(anchor='w')
        self.setup_detection_list = tk.Listbox(setup,height=4,exportselection=False,font=('Consolas',10))
        self.setup_detection_list.pack(fill='x')
        self.setup_detection_list.bind('<<ListboxSelect>>',self.pick_detection)
        self.button(setup,'将所选候选设为当前编号主舞',self.select_setup)
        self.button(setup,'漏检：在画面拖框选主舞',lambda:self.draw_mode('setup'))
        self.button(setup,'取消所选编号主舞（可撤销）',self.remove_setup)
        ttk.Label(assign,text='短轨迹（选择后跳到起点）').pack(anchor='w')
        self.tracklet_list = tk.Listbox(assign,height=4,exportselection=False,font=('Consolas',10))
        self.tracklet_list.pack(fill='x')
        self.tracklet_list.bind('<<ListboxSelect>>',self.pick_tracklet)
        ttk.Checkbutton(assign,text='自动延续同人轨迹（仍需人工复核）',variable=self.auto_continue).pack(anchor='w',pady=3)
        row = ttk.Frame(assign)
        row.pack(fill='x')
        self.button(row,'按轨迹分配',self.assign_track,side='left')
        self.button(row,'在当前帧切开',self.split,side='left')
        self.button(assign,'设为所选主舞种子',self.seed)
        ttk.Label(assign,text='当帧全部候选（低分 / 未采用也可选）').pack(anchor='w',pady=(6,0))
        self.detection_list = tk.Listbox(assign,height=3,exportselection=False,font=('Consolas',10))
        self.detection_list.pack(fill='x')
        self.detection_list.bind('<<ListboxSelect>>',self.pick_detection)
        row = ttk.Frame(assign)
        row.pack(fill='x')
        self.button(row,'仅此帧分配',self.assign_detection,side='left')
        self.button(row,'拖框手动补 / 改框',lambda:self.draw_mode('manual'),side='left')
        self.button(assign,'下一步：逐段确认',lambda:self.set_stage('review'))
        ttk.Label(review,text='当帧独立真值草稿（虚线为未复核建议）',wraplength=340).pack(anchor='w')
        self.truth_list = tk.Listbox(review,height=1,exportselection=False,font=('Microsoft YaHei UI',9))
        self.truth_list.pack(fill='x')
        self.truth_list.bind('<<ListboxSelect>>',self.pick_truth)
        row = ttk.Frame(review)
        row.pack(fill='x')
        self.button(row,'删除所选框',self.delete_truth,side='left')
        self.button(row,'手动补 / 改框',lambda:self.draw_mode('manual'),side='left')
        self.button(row,'仅此帧分配',self.assign_detection,side='left')
        gap_row = ttk.Frame(review)
        gap_row.pack(fill='x')
        self.button(gap_row,'补齐空档（G）',self.gaps,side='left')
        self.button(gap_row,'确认中点继续（Y）',self.confirm_gap,side='left')
        range_row = ttk.Frame(review)
        range_row.pack(fill='x',pady=(2,2))
        ttk.Label(range_row,text='帧范围').pack(side='left')
        ttk.Entry(range_row,textvariable=self.start_frame,width=6).pack(side='left',padx=4)
        ttk.Label(range_row,text='至').pack(side='left')
        ttk.Entry(range_row,textvariable=self.end_frame,width=6).pack(side='left',padx=4)
        row = ttk.Frame(review)
        row.pack(fill='x')
        for text,visibility in [('遮挡','occluded'),('出画','out_of_view'),('分不清','uncertain')]:
            self.button(row,'范围'+text,lambda v=visibility:self.visibility(v),side='left')
        self.button(review,'已观看检测帧：确认范围（不采信插值）',self.confirm)
        suggestion_row = ttk.Frame(review)
        suggestion_row.pack(fill='x')
        self.button(suggestion_row,'下一遮挡建议（J）',self.next_occlusion,side='left')
        self.button(suggestion_row,'确认建议（Enter）',self.confirm_occlusion,side='left')
        ttk.Label(review,textvariable=self.review_summary,wraplength=340).pack(anchor='w')
        pending_row = ttk.Frame(review)
        pending_row.pack(fill='x')
        self.pending_list = tk.Listbox(pending_row,height=1,exportselection=False,font=('Microsoft YaHei UI',9))
        self.pending_list.pack(side='left',fill='x',expand=True)
        scrollbar = ttk.Scrollbar(pending_row,command=self.pending_list.yview)
        scrollbar.pack(side='right',fill='y')
        self.pending_list.configure(yscrollcommand=scrollbar.set)
        self.pending_list.bind('<<ListboxSelect>>',lambda e:self.safe(lambda:self.pick_pending(e)))
        pending_actions = ttk.Frame(review)
        pending_actions.pack(fill='x')
        self.button(pending_actions,'下一待分配（N）',self.next_pending,side='left')
        self.button(pending_actions,'下一步：导出',lambda:self.set_stage('export'),side='left')
        ttk.Label(export,text='仅导出检测采样帧。插值不参与评分；缺少确认时导出待补版本及帧清单，不作为完整真值。',wraplength=340).pack(anchor='w')
        self.button(export,'导出检测帧真值 / 待补版本',self.export)
        row = ttk.Frame(controls)
        row.pack(fill='x',pady=(4,0))
        self.button(row,'保存新草稿',self.save,side='left')
        self.button(row,'重开草稿/真值',self.open,side='left')
        self.button(row,'撤销',self.undo,side='left')
        root.bind('<KeyPress>',self.key_press)
        root.bind('<KeyRelease>',self.key_release)
        self.configure_ime()
        root.protocol('WM_DELETE_WINDOW',self.close)
        self.dancer_id.trace_add('write',lambda *_:self.hint.set(self.setup_prompt()) if self.stage == 'setup' else None)
        self.resume_guidance()
        self.render()

    def configure_ime(self):
        if self.root.tk.call('tk','windowingsystem') != 'win32':
            return
        import ctypes
        from ctypes import wintypes
        self._ime_associate = ctypes.WinDLL('imm32').ImmAssociateContext
        self._ime_associate.argtypes = [wintypes.HWND,wintypes.HANDLE]
        self._ime_associate.restype = wintypes.HANDLE
        # Windows Tk keeps native keyboard focus on the root, not its logical child.
        self._ime_hwnd = self.root.winfo_id()
        self._ime_context = self._ime_associate(self._ime_hwnd,None)
        self.root.bind('<FocusIn>',self.sync_ime_focus,add='+')

    def sync_ime_focus(self,event):
        context = self._ime_context if isinstance(self.root.focus_get(),TEXT_INPUT_WIDGETS) else None
        self._ime_associate(self._ime_hwnd,context)

    def button(self,parent,text,command,side=None):
        sections = getattr(self,'sections',{})
        compact = any(parent is sections.get(stage) or parent.master is sections.get(stage) for stage in ('assign','review'))
        button = ttk.Button(parent,text=text,command=lambda:self.safe(command),padding=(6,2) if compact else (6,5))
        button.pack(side=side or 'top',fill=None if side else 'x',pady=2,padx=1)
        return button

    def safe(self,command):
        try:
            command()
        except (ValueError,KeyError,OSError,tk.TclError) as error:
            self.hint.set(explain_error(error))

    def next_dancer(self):
        selected = {s['dancer_id'] for s in self.session['setup']}
        return next((i for i in range(1,self.session['expected_k']+1) if i not in selected),None)

    def setup_prompt(self):
        return f'请点击 {self.dancer_id.get()} 号主舞；漏检时按 B 进入补框，或按住数字拖框。所有主舞须在同一帧选定。'

    def set_stage(self,stage):
        if stage != 'setup' and self.next_dancer() is not None:
            raise ValueError('请先在①选人中选满 K 位主舞；人数不符时修改 K 并应用。')
        if stage != self.stage:
            self.keyboard_box_mode = False
        self.stage = stage
        self.mode = ('setup' if stage == 'setup' else 'manual') if self.keyboard_box_mode else None
        if stage == 'setup' and self.session['setup']:
            self.go(self.session['setup'][0]['frame_index'])
        for key,section in self.sections.items():
            if key == stage:
                section.pack(fill='x')
            else:
                section.pack_forget()
            self.section_headers[key].configure(style='ActiveStep.TButton' if key == stage else 'Step.TButton')
        messages = {
            'setup':self.setup_prompt(),
            'assign':'已选满主舞。请选择短轨迹和主舞编号，再按“按轨迹分配”；自动延续只生成未复核草稿。',
            'review':'请播放并逐段检查每位主舞、低分框和漏检；修正后确认帧范围，不可只凭轨迹建议确认。',
            'export':'只导出检测采样帧；插值自动剔除，缺少确认时附待补帧清单。'}
        self.hint.set(messages[stage])

    def resume_guidance(self):
        self.expected_k.set(str(self.session['expected_k']))
        pending = self.next_dancer()
        self.dancer_id.set(str(pending or 1))
        self.set_stage('setup' if pending is not None else 'export' if set(self.session['annotation_frame_indices']) <= set(self.session['reviewed_frames']) else 'review' if self.session['reviewed_frames'] else 'assign')

    def apply_k(self):
        try:
            count = int(self.expected_k.get())
        except ValueError:
            raise ValueError('主舞人数 K 必须是 1–15 的整数；请修改人数后点击“应用人数”。') from None
        if not 1 <= count <= 15:
            raise ValueError('主舞人数 K 必须是 1–15 的整数；请修改人数后点击“应用人数”。')
        if any(s['dancer_id'] > count for s in self.session['setup']):
            raise ValueError('已有主舞编号超过新 K；请先取消多余编号，再应用人数。')
        if count != self.session['expected_k']:
            self.remember()
            self.session['expected_k'] = count
            self.session['reviewed_frames'] = []
        self.resume_guidance()

    def remove_setup(self):
        dancer = int(self.dancer_id.get())
        if dancer not in [s['dancer_id'] for s in self.session['setup']]:
            raise ValueError('该编号尚未选人；请在上方选择已选主舞的编号。')
        self.remember()
        self.session['setup'] = [s for s in self.session['setup'] if s['dancer_id'] != dancer]
        self.session['truth'] = [r for r in self.session['truth'] if r['dancer_id'] != dancer]
        for track in self.session['tracklets']:
            if track.get('dancer_id') == dancer:
                track.pop('role',None)
                track.pop('dancer_id',None)
        self.session['reviewed_frames'] = []
        self.resume_guidance()
        self.render()

    def remember(self):
        self.require_closed_occlusion()
        self.history.append({k:copy.deepcopy(self.session[k]) for k in (*EDITABLE,'expected_k','ignored_detections')})
        self.history = self.history[-20:]
        self.dirty = True

    def undo(self):
        if self.occlusion_start is not None:
            self.cancel_action()
            return
        if self.history:
            self.session.update(self.history.pop())
            self.paused_gap = None
            self.active_occlusion = None
            self.dirty = True
            self.resume_guidance()
            self.refresh_pending()
            self.render()

    def require_closed_occlusion(self):
        if self.occlusion_start is not None:
            raise ValueError('遮挡区间尚未结束；请回到原主舞编号再次按 O 结束，或按 Esc 取消，再执行此操作。')

    def toggle_occlusion(self):
        dancer = int(self.dancer_id.get())
        gt.validate_role(self.session,'target',dancer)
        if self.occlusion_start is None:
            was_dirty = self.dirty
            self.remember()
            self.occlusion_start = dict(dancer_id=dancer,frame_index=self.index,dirty=was_dirty)
            gt.mark_visibility(self.session,self.index,dancer,'occluded')
            self.hint.set(f'{dancer} 号主舞当前帧已标遮挡；请移动到区间末帧，再次按 O 结束。Esc 可完整取消。')
        else:
            if dancer != self.occlusion_start['dancer_id']:
                raise ValueError(f'遮挡区间属于 {self.occlusion_start["dancer_id"]} 号主舞；请切回该编号再次按 O，或按 Esc 取消。')
            start,end = sorted([self.occlusion_start['frame_index'],self.index])
            for index in range(start,end+1):
                gt.mark_visibility(self.session,index,dancer,'occluded')
            self.occlusion_start = None
            gt.update_reviewed_frames(self.session,start,end)
            self.refresh_pending()
            self.hint.set(f'已确认 {dancer} 号主舞第 {start}–{end} 帧遮挡，无需画框；Z 可一次撤销整个区间。Ctrl+S 保存。')
        self.render()
        if self.occlusion_start is None:
            self.finish_gap_edit()

    def cancel_action(self):
        self.mode,self.drag_start = None,None
        self.keyboard_box_mode = False
        self.held_draw_keys.clear()
        if self.occlusion_start is not None:
            self.session.update(self.history.pop())
            self.dirty = self.occlusion_start['dirty']
            self.occlusion_start = None
            self.hint.set('已取消整个遮挡区间，恢复开始前的草稿；未留下单帧遮挡。')
        else:
            self.hint.set('已取消拖框；请继续选择人物或轨迹。')
        self.render()

    def key_press(self,event):
        focus = self.root.focus_get()
        if isinstance(focus,TEXT_INPUT_WIDGETS):
            return
        key = event.keysym.lower()
        ctrl,shift = bool(event.state & 4),bool(event.state & 1)
        if not ctrl and key in '123456789' and len(key) == 1:
            self.dancer_id.set(key)
            self.role.set('主舞')
            self.held_draw_keys.add(key)
            return 'break'
        if not ctrl and key == 'b':
            if key not in self.held_draw_keys:
                self.keyboard_box_mode = not self.keyboard_box_mode
                self.mode = ('setup' if self.stage == 'setup' else 'manual') if self.keyboard_box_mode else None
                self.drag_start = None
                self.canvas.delete('manual-drag')
            self.held_draw_keys.add(key)
            self.hint.set('补框模式已开启：直接拖框，松开鼠标生成当前主舞的人工框；再按 B 或 Esc 退出。' if self.keyboard_box_mode else '补框模式已关闭；点击人物框可选择，A 分配轨迹。')
            return 'break'
        commands = {
            'a':self.assign_track,'s':self.split,'d':self.delete_truth,'delete':self.delete_truth,'z':self.undo,
            'o':self.toggle_occlusion,'space':self.play,'escape':self.cancel_action,
            'left':lambda:self.step(-1,raw=shift),
            'right':lambda:self.step(1,raw=shift),
            'home':lambda:self.go(0),'end':lambda:self.go(len(self.bundle['frames'])-1),
            'return':self.confirm_occlusion if self.stage == 'review' else self.select_setup,
            'j':self.next_occlusion,'c':self.assign_detection,'g':self.gaps,'t':self.seed,'y':self.confirm_gap,'n':self.next_pending,
            'r':lambda:self.role.set(list(LABELS)[(list(LABELS).index(self.role.get())+1)%len(LABELS)]),
            'k':lambda:(self.set_stage('setup'),self.k_input.focus_set(),self.k_input.selection_range(0,'end')),
            'f1':lambda:self.set_stage('setup'),'f2':lambda:self.set_stage('assign'),
            'f3':lambda:self.set_stage('review'),'f4':lambda:self.set_stage('export'),
            'bracketleft':lambda:self.speed.set(['0.25','0.5','1'][max(0,['0.25','0.5','1'].index(self.speed.get())-1)]),
            'bracketright':lambda:self.speed.set(['0.25','0.5','1'][min(2,['0.25','0.5','1'].index(self.speed.get())+1)])}
        if ctrl:
            commands = {'s':self.save,'o':self.open,'return':self.confirm,'e':self.export,'z':self.undo,
                        'delete':self.remove_setup,'a':lambda:self.auto_continue.set(not self.auto_continue.get())}
            for number,var in zip('1234',[self.all_boxes,self.low_boxes,self.show_tracks,self.show_ignored]):
                commands[number] = lambda v=var:(v.set(not v.get()),self.render())
        elif shift and key in ('o','v','u'):
            commands[key] = lambda:self.visibility({'o':'occluded','v':'out_of_view','u':'uncertain'}[key])
        if key in commands:
            self.safe(commands[key])
            return 'break'

    def key_release(self,event):
        self.held_draw_keys.discard(event.keysym.lower())

    def selected_role(self):
        role = LABELS[self.role.get()]
        return role,int(self.dancer_id.get()) if role == 'target' else None

    def step(self,direction,raw=False):
        if raw:
            self.go(self.index+direction)
            return
        indices = self.session['annotation_frame_indices']
        index = next((i for i in indices if i > self.index),indices[-1]) if direction > 0 else next((i for i in reversed(indices) if i < self.index),indices[0])
        self.go(index)

    def go(self,index):
        index = min(len(self.bundle['frames'])-1,max(0,index))
        if index != self.index:
            self.index,self.selected_detection,self.selected_truth = index,None,None
        if abs(self.timeline.get()-index) > .1:
            self.timeline.set(index)
        self.render()

    def pick_detection(self,event=None):
        listing = event.widget if event is not None else self.detection_list
        selection = listing.curselection()
        if selection:
            self.selected_detection = gt.frame_candidates(self.session,self.index)[selection[0]]['id']
            self.selected_truth = next((r['object_id'] for r in self.current_truth() if r['detection_id'] == self.selected_detection),None)
            self.selected_tracklet = next((t['id'] for t in self.session['tracklets'] if any(p['frame_index'] == self.index and p['detection_id'] == self.selected_detection for p in t['points'])),None)
            self.render()

    def pick_tracklet(self,event=None):
        selection = self.tracklet_list.curselection()
        if selection:
            track = self.session['tracklets'][selection[0]]
            self.selected_tracklet = track['id']
            self.go(track['points'][0]['frame_index'])

    def pick_truth(self,event=None):
        selection = self.truth_list.curselection()
        if selection:
            self.selected_truth = self.current_truth()[selection[0]]['object_id']
            self.render()

    def current_truth(self):
        return [r for r in self.session['truth'] if r['frame_index'] == self.index]

    def select_setup(self):
        if self.selected_detection is None:
            raise ValueError('先选择当帧候选，或使用手动拖框选主舞。')
        box = gt.detection(self.session,self.index,self.selected_detection)['bbox']
        self.setup_box(box,detection_id=self.selected_detection)

    def setup_box(self,box,detection_id=None):
        dancer = int(self.dancer_id.get())
        if not 1 <= dancer <= self.session['expected_k']:
            raise ValueError('主舞编号超出 K；请修改上方编号，或先应用新的人数 K。')
        gt.validate_box(self.session,box)
        if any(s['frame_index'] != self.index for s in self.session['setup'] if s['dancer_id'] != dancer):
            raise ValueError('All main dancers must be selected on the same setup frame')
        if any(s['dancer_id'] != dancer and gt.iou(s['bbox'],box) >= .95 for s in self.session['setup']):
            raise ValueError('该人物框已被其他主舞编号选中；请点击另一位主舞，或先切换编号修正原选择。')
        self.remember()
        gt.set_setup_selection(self.session,dancer,box,self.index)
        if detection_id is None:
            gt.add_manual_box(self.session,self.index,box,dancer)
        else:
            self.session['ignored_detections'] = [r for r in self.session['ignored_detections'] if (r['frame_index'],r['detection_id']) != (self.index,detection_id)]
            gt.label_detection(self.session,self.index,detection_id,'target',dancer)
        self.resume_guidance()
        self.render()

    def seed(self):
        self.remember()
        gt.choose_seed(self.session,int(self.dancer_id.get()),self.selected_tracklet)
        self.hint.set('已记录人工确认的种子；仍需分配和逐段复核。')

    def assign_track(self):
        if self.selected_tracklet is None:
            raise ValueError('尚未选择短轨迹；请在②分配轨迹列表中选一条，再按“按轨迹分配”。')
        role,dancer = self.selected_role()
        gt.validate_role(self.session,role,dancer)
        gt.tracklet(self.session,self.selected_tracklet)
        self.remember()
        result = assign_with_continuation(self.session,self.selected_tracklet,role,dancer,self.appearance,enabled=self.auto_continue.get())
        if self.next_dancer() is None:
            gt.propose_occlusions(self.session)
            self.refresh_pending()
        self.hint.set(f'已分配当前轨迹，自动续接 {max(0,len(result["assigned"])-1)} 条。{result["reason"]} 续接和插值均为未复核草稿；请到③逐段确认。')
        self.render()

    def assign_detection(self):
        gt.detection(self.session,self.index,self.selected_detection)
        gt.validate_role(self.session,*self.selected_role())
        self.remember()
        self.session['ignored_detections'] = [r for r in self.session['ignored_detections'] if (r['frame_index'],r['detection_id']) != (self.index,self.selected_detection)]
        gt.label_detection(self.session,self.index,self.selected_detection,*self.selected_role())
        if self.next_dancer() is None:
            gt.update_reviewed_frames(self.session,self.index,self.index)
            self.refresh_pending()
        self.render()
        self.finish_gap_edit()

    def manual_box(self,box):
        self.remember()
        role,dancer = self.selected_role()
        gt.add_manual_box(self.session,self.index,box,dancer,role)
        if self.next_dancer() is None:
            gt.update_reviewed_frames(self.session,self.index,self.index)
            self.refresh_pending()
        self.render()
        self.finish_gap_edit()

    def split(self):
        self.remember()
        self.selected_tracklet = gt.split_tracklet(self.session,self.selected_tracklet,self.index)
        self.render()

    def delete_truth(self):
        row = next((r for r in self.current_truth() if r['object_id'] == self.selected_truth),None)
        detection_id = row['detection_id'] if row is not None else self.selected_detection
        if row is None and detection_id is None:
            raise ValueError('尚未选择人物框；请点击画面中的候选或人工框，再按 D 删除。')
        self.remember()
        self.session['truth'] = [r for r in self.session['truth'] if not (r['frame_index'] == self.index and r['object_id'] == self.selected_truth)]
        if row is not None:
            gt.invalidate_rule_anchors(self.session, self.index, row['dancer_id'])
        if detection_id is not None:
            ignored = dict(frame_index=self.index,detection_id=detection_id)
            if ignored not in self.session['ignored_detections']:
                self.session['ignored_detections'].append(ignored)
        self.session['reviewed_frames'] = [i for i in self.session['reviewed_frames'] if i != self.index]
        if row is not None:
            for gap in self.session['gap_reviews']:
                if gap['dancer_id'] == row['dancer_id'] and gap['start_frame'] <= self.index <= gap['end_frame']:
                    gap['checked'] = False
        self.selected_truth,self.selected_detection = None,None
        self.hint.set('已删除所选草稿框/隐藏候选，原始检测仍保留；Z 撤销，Ctrl+4 查看已删候选。')
        self.render()

    def gaps(self):
        self.remember()
        gt.propose_gaps(self.session,int(self.dancer_id.get()))
        gt.propose_occlusions(self.session)
        self.refresh_pending()
        self.hint.set('重叠时段不插值；连续缺框预填遮挡建议，J 跳转、Enter 确认。不重叠空档优先接检测，黄色插值段中点暂停；插值不评分。')
        self.render()

    def confirm_gap(self):
        gap = next((g for g in self.session['gap_reviews'] if g['id'] == self.paused_gap),None)
        if gap is None or self.index != gap['midpoint_frame']:
            raise ValueError('请播放黄色空档到自动暂停的中点，检查画面后按 Y；也可手动补框。')
        row = next((r for r in self.current_truth() if r['dancer_id'] == gap['dancer_id'] and r['role'] == 'target'),None)
        if row is None or row['bbox'] is None:
            raise ValueError('当前中点没有可确认的框；请按 B 为该主舞补框，或明确标注遮挡。')
        self.remember()
        if row['detection_id'] is not None:
            gt.label_detection(self.session,self.index,row['detection_id'],'target',gap['dancer_id'])
        else:
            gt.add_manual_box(self.session,self.index,row['bbox'],gap['dancer_id'])
        self.finish_gap_edit()

    def finish_gap_edit(self):
        gap = next((g for g in self.session['gap_reviews'] if g['id'] == self.paused_gap),None)
        if gap is None:
            return
        row = next((r for r in self.session['truth'] if r['frame_index'] == gap['midpoint_frame'] and
                    r['dancer_id'] == gap['dancer_id'] and r['role'] == 'target'),None)
        if row is None or not gt.reviewed_row(row):
            return
        gap['checked'] = True
        self.paused_gap = None
        self.hint.set('中点已由你确认，继续播放；其余纯插值仍不参与评分，须另选检测或补框。')
        self.render()
        if not self.playing:
            self.play()

    def visibility(self,value):
        start,end = int(self.start_frame.get()),int(self.end_frame.get())
        gt.frame(self.session,start)
        gt.frame(self.session,end)
        if start > end:
            raise ValueError('范围起点必须不大于终点。')
        self.remember()
        for index in range(start,end+1):
            gt.mark_visibility(self.session,index,int(self.dancer_id.get()),value)
        gt.update_reviewed_frames(self.session,start,end)
        self.refresh_pending()
        self.hint.set('已记录范围状态并更新复核帧数；遮挡无需画框，分不清的整帧对所有方法不计分。Ctrl+S 保存，Z 撤销。')
        self.render()
        self.finish_gap_edit()

    def next_occlusion(self):
        self.refresh_pending()
        if not self.occlusion_suggestions:
            self.hint.set('没有待确认的遮挡建议；可用 O 标记一段遮挡，或检查待分配检测。')
            return
        item = next((r for r in self.occlusion_suggestions if r['start_frame'] > self.index),self.occlusion_suggestions[0])
        self.active_occlusion = dict(item)
        self.set_stage('review')
        self.start_frame.set(str(item['start_frame']))
        self.end_frame.set(str(item['end_frame']))
        self.dancer_id.set(str(item['dancer_id']))
        self.go(item['start_frame'])
        self.hint.set(f'建议：{item["dancer_id"]} 号第 {item["start_frame"]}–{item["end_frame"]} 帧遮挡（{len(item["frame_indices"])} 个检测帧）。请观看该段；Enter 确认整段；看得见时选框按 C，分不清按 Shift+U。建议不是真值。')
        if item.get('review_state') == 'needs_human':
            tendency = {'visible':'人物可见', 'mixed':'可见与遮挡混合', 'occluded':'可能遮挡'}.get(item.get('review_tendency'), '拿不准')
            self.hint.set(f'待你判断 {item["review_id"]}：{item["dancer_id"]} 号 {item["start_frame"]}–{item["end_frame"]} 帧，剩余 {len(item["frame_indices"])} 个采样帧。代理倾向：{tendency}。{item.get("review_basis", "")} 看得见时选框按 C；确实遮挡才按 Enter；分不清按 Shift+U。J 下一段。')

    def confirm_occlusion(self):
        if self.active_occlusion is None:
            raise ValueError('请先按 J 查看一段遮挡建议，观看后再按 Enter 确认；或用 O 自选起止帧。')
        start,end = int(self.start_frame.get()),int(self.end_frame.get())
        if self.active_occlusion.get('review_state') == 'needs_human':
            if not messagebox.askyesno('确认剩余帧确实遮挡',
                    '此段代理拿不准，可能有人物可见或编号冲突。\n只有亲自看过、确定剩余建议帧都被遮挡才确认。\n看得见请取消后选框按 C；分不清可用 Shift+U。', parent=self.root):
                self.hint.set('已取消确认，原标注未改变。请选框按 C 修正，或标为分不清；J 可查看下一段。')
                return
        self.remember()
        gt.confirm_occlusion_suggestion(self.session,int(self.dancer_id.get()),start,end)
        self.active_occlusion = None
        self.refresh_pending()
        self.render()
        self.hint.set('本段遮挡建议已确认，已复核帧数即时更新；无需画框。Ctrl+S 保存，J 下一段，Z 撤销。')

    def confirm(self):
        try:
            self.require_closed_occlusion()
            if self.next_dancer() is not None:
                raise ValueError('尚未选满 K 位主舞；请回到①完成选人，或修改 K，再人工确认。')
            start,end = int(self.start_frame.get()),int(self.end_frame.get())
            gt.review_indices(self.session,start,end)
            if not messagebox.askyesno('人工复核确认','确认已观看该范围每位主舞，并核对可见、遮挡或分不清状态？\n本操作会确认范围内的遮挡建议；拿不准请取消并改为“分不清”。\n未解决状态/冲突单列，其余帧正常确认保存；纯插值不变成真值。',parent=self.root):
                return
            self.remember()
            result = gt.confirm_available_range(self.session,start,end)
            self.refresh_pending()
            remaining = len(set(self.session['annotation_frame_indices'])-set(self.session['reviewed_frames']))
            self.set_stage('export' if remaining == 0 else 'review')
            summary = f'本次新增确认 {result["newly_confirmed_frame_count"]} 帧；已复核 {result["reviewed_frame_count"]} 帧，当前范围待分配检测 {len(result["pending"])} 帧，未解决状态 {len(result["unresolved"])} 帧。'
            self.hint.set(summary)
            self.render()
            self.root.update_idletasks()
            path = self.output_path('draft')
            save_draft(self.session,path)
            self.dirty = False
            self.hint.set(summary+' 新草稿已保存：'+str(path))
            if result['unresolved']:
                first = result['unresolved'][0]
                messagebox.showwarning('部分确认完成，仍有未解决状态',summary+f'\n首个未解决：第 {first["frame_index"]} 帧（{first["pts"]:.3f} 秒）。\n请选择检测框，或明确标遮挡/分不清；冲突需先修正。有效帧已保存，无需重做。',parent=self.root)
        except (ValueError,KeyError,OSError,tk.TclError) as error:
            message = explain_error(error)
            if self.dirty:
                message += '\n当前改动尚未保存；请保持窗口开启，排除问题后按 Ctrl+S 重试。'
            self.hint.set(message)
            messagebox.showerror('确认未完成',message,parent=self.root)

    def refresh_pending(self):
        self.pending_confirmation = gt.review_range(self.session,0,len(self.bundle['frames'])-1)['pending'] if self.next_dancer() is None else []
        self.occlusion_suggestions = gt.occlusion_ranges(self.session)
        self.review_summary.set(f'待分配检测 {len(self.pending_confirmation)} 帧 · 遮挡建议 {len(self.occlusion_suggestions)} 段')
        self.pending_list.delete(0,'end')
        for item in self.pending_confirmation:
            reasons = '；'.join((f'{p["dancer_id"]}号：' if p['dancer_id'] is not None else '')+explain_error(ValueError(p['reason'])) for p in item['issues'])
            self.pending_list.insert('end',f'{item["frame_index"]}帧 / {item["pts"]:.3f}s  {reasons}')

    def pick_pending(self,event):
        selected = self.pending_list.curselection()
        if not selected:
            return
        item = self.pending_confirmation[selected[0]]
        self.set_stage('review')
        self.go(item['frame_index'])
        dancer = next((p['dancer_id'] for p in item['issues'] if p['dancer_id'] is not None),None)
        if dancer is not None:
            self.dancer_id.set(str(dancer))
            self.role.set('主舞')
        self.hint.set(self.pending_list.get(selected[0])+'；请选择未分配检测按 C，或明确遮挡/分不清；不要求为被挡者画框。')

    def next_pending(self):
        if not self.pending_confirmation:
            self.hint.set('当前没有待补清单；请先确认已观看的范围。')
            return
        row = next((i for i,p in enumerate(self.pending_confirmation) if p['frame_index'] > self.index),0)
        self.pending_list.selection_clear(0,'end')
        self.pending_list.selection_set(row)
        self.pending_list.see(row)
        self.pick_pending(None)

    def output_path(self,prefix):
        directory = self.bundle_path.parent/'user-annotations'
        directory.mkdir(exist_ok=True)
        return directory/f'{prefix}-{datetime.now():%Y%m%d-%H%M%S-%f}.json'

    def save(self):
        self.require_closed_occlusion()
        path = self.output_path('draft')
        save_draft(self.session,path)
        self.dirty = False
        self.hint.set('草稿已保存：'+str(path))

    def open(self):
        self.require_closed_occlusion()
        if self.dirty and not messagebox.askyesno('未保存草稿','放弃当前未保存改动并重开？',parent=self.root):
            return
        path = filedialog.askopenfilename(parent=self.root,initialdir=self.bundle_path.parent/'user-annotations',filetypes=[('人工草稿或真值','*.json')])
        if path:
            self.restore(path)

    def restore(self,path):
        saved = read_json(path)
        self.session = open_draft(self.bundle,self.bundle_hash,path)
        self.session.setdefault('expected_k',max(int(self.reference_k or 1),max((s['dancer_id'] for s in self.session['setup']),default=1)))
        self.session.setdefault('ignored_detections',[])
        self.history,self.dirty = [],False
        self.paused_gap = None
        self.active_occlusion = None
        before = copy.deepcopy(self.session['truth'])
        visual_review = any(r.get('provenance') == 'agent_reviewed' or r.get('review_state') == 'needs_human'
                            for r in self.session['truth'])
        complete_snapshot = saved.get('proposal_state_complete') is True or bool(saved.get('editable_draft'))
        if self.next_dancer() is None and not visual_review and not complete_snapshot:
            gt.propose_occlusions(self.session)
        self.dirty = before != self.session['truth']
        self.resume_guidance()
        self.refresh_pending()
        self.render()

    def export(self):
        self.require_closed_occlusion()
        if self.next_dancer() is not None:
            raise ValueError('尚未选满 K 位主舞，不能正式导出；请回到①完成选人或修改 K。')
        value = gt.export_truth(self.session,allow_partial=True)
        draft_path = self.output_path('draft')
        save_draft(self.session,draft_path)
        value['editable_draft'] = dict(file=draft_path.name,sha256=digest(draft_path))
        path = self.output_path('sampled-truth')
        save_json_new(path,value)
        self.dirty = False
        self.hint.set(f'已导出检测帧并同步保存完整草稿（未自动确认候选）；待分配检测 {len(value["pending"]["frame_indices"])} 帧，缺确认状态 {value["pending"]["identity_frame_count"]} 个人物帧，未复核 {len(value["pending"]["unreviewed_frame_indices"])} 帧：'+str(path))

    def close(self):
        if not self.dirty or messagebox.askyesno('未保存','关闭并放弃未保存改动？',parent=self.root):
            self.playing = False
            if self.play_timer is not None:
                self.root.after_cancel(self.play_timer)
                self.play_timer = None
            self.root.destroy()
            self.frame_reader.close()

    def draw_mode(self,mode):
        self.mode = mode
        self.hint.set('在画面内按住左键拖出人物框；松开保存到当前帧。')

    def source_point(self,x,y):
        ox,oy,scale = self.geometry
        return [max(0,min(self.bundle['width'],(x-ox)/scale)),max(0,min(self.bundle['height'],(y-oy)/scale))]

    def press(self,event):
        self.canvas.focus_set()
        if self.mode or any(key.isdigit() for key in self.held_draw_keys):
            self.mode = self.mode or ('setup' if self.stage == 'setup' else 'manual')
            self.drag_start = self.source_point(event.x,event.y)
            return
        x,y = self.source_point(event.x,event.y)
        choices = [dict(bbox=d['bbox'],detection_id=d['id'],object_id=None) for d in gt.frame_candidates(self.session,self.index)
                   if self.show_ignored.get() or d['id'] not in self.ignored_current()]
        if self.stage != 'setup':
            choices += [r for r in self.current_truth() if r['bbox'] is not None]
        choices = [r for r in choices if r['bbox'][0] <= x <= r['bbox'][2] and r['bbox'][1] <= y <= r['bbox'][3]]
        if choices:
            selected = min(choices,key=lambda d:((d['bbox'][2]-d['bbox'][0])*(d['bbox'][3]-d['bbox'][1]),d['object_id'] is None))
            self.selected_detection,self.selected_truth = selected['detection_id'],selected['object_id']
            self.selected_tracklet = selected.get('source_tracklet') or next((t['id'] for t in self.session['tracklets'] if any(p['frame_index'] == self.index and p['detection_id'] == self.selected_detection for p in t['points'])),None)
            if self.stage == 'setup':
                self.safe(self.select_setup)
            self.render()
        elif self.stage == 'setup':
            self.hint.set('这里没有检测候选；请使用①中的“漏检：在画面拖框选主舞”，手动框出此人。')

    def drag(self,event):
        if self.drag_start is not None:
            point = self.source_point(event.x,event.y)
            self.canvas.delete('manual-drag')
            self.box(self.drag_start+point,'#ffffff',3,tag='manual-drag')

    def release(self,event):
        if self.drag_start is None:
            return
        x,y = self.source_point(event.x,event.y)
        sx,sy = self.drag_start
        box = [min(x,sx),min(y,sy),max(x,sx),max(y,sy)]
        mode,self.drag_start = self.mode,None
        if not self.keyboard_box_mode:
            self.mode = None
        (self.setup_box if mode == 'setup' else self.manual_box)(box)

    def box(self,box,color,width=1,text='',dash=None,tag=None):
        ox,oy,scale = self.geometry
        x1,y1,x2,y2 = box
        coords = (ox+x1*scale,oy+y1*scale,ox+x2*scale,oy+y2*scale)
        self.canvas.create_rectangle(*coords,outline=color,width=width,dash=dash,tags=tag or '')
        if text:
            self.canvas.create_text(coords[0]+3,coords[1]+3,anchor='nw',text=text,fill=color,font=('Microsoft YaHei UI',10,'bold'))
        return coords

    def ignored_current(self):
        return {r['detection_id'] for r in self.session['ignored_detections'] if r['frame_index'] == self.index}

    def person_box(self,box,dancer,selected=False,proposal=False):
        color = dancer_color(dancer) if dancer is not None else '#a0a8b5'
        coords = self.box(box,color,4 if selected else 3 if dancer is not None else 1,
                          dash=(5,3) if proposal or dancer is None else None,
                          tag=f'dancer-box-{dancer}' if dancer is not None else 'unassigned-box')
        if dancer is not None:
            self.number_labels.append((dancer,coords))

    def render(self):
        if not hasattr(self,'truth_list'):
            return
        source = self.bundle['frames'][self.index]
        if self.image_index != self.index:
            with self.frame_reader.get(self.index) as image:
                self.source_image = image.convert('RGB')
            self.image_index = self.index
        width,height = max(1,self.canvas.winfo_width()),max(1,self.canvas.winfo_height())
        for label in (self.status_label,self.hint_label):
            label.configure(wraplength=max(200,width-10))
        scale = min(width/self.bundle['width'],height/self.bundle['height'])
        dw,dh = max(1,round(self.bundle['width']*scale)),max(1,round(self.bundle['height']*scale))
        self.geometry = ((width-dw)/2,(height-dh)/2,scale)
        self.photo = ImageTk.PhotoImage(self.source_image.resize((dw,dh),Image.Resampling.BILINEAR))
        self.canvas.delete('all')
        self.canvas.create_image(self.geometry[0],self.geometry[1],anchor='nw',image=self.photo)
        self.gap_timeline.delete('all')
        for gap in self.session['gap_reviews']:
            unit = max(1,self.gap_timeline.winfo_width())/max(1,len(self.bundle['frames'])-1)
            self.gap_timeline.create_rectangle(gap['start_frame']*unit,0,gap['end_frame']*unit,7,
                                              fill='#dfcd79' if gap['checked'] else '#f2c94c',outline='',
                                              tags='checked-gap' if gap['checked'] else 'pending-gap')
        for proposal in self.occlusion_suggestions:
            unit = max(1,self.gap_timeline.winfo_width())/max(1,len(self.bundle['frames'])-1)
            self.gap_timeline.create_rectangle(proposal['start_frame']*unit,0,proposal['end_frame']*unit+2,7,
                                              fill='#b09ade',outline='',tags='occlusion-suggestion')
        self.number_labels = []
        adopted = {p['detection_id']:t['id'] for t in self.session['tracklets'] for p in t['points'] if p['frame_index'] == self.index}
        truth_by_detection = {r['detection_id']:r for r in self.current_truth() if r['detection_id'] is not None}
        drawn_truth,ignored = set(),self.ignored_current()
        self.detection_list.delete(0,'end')
        self.setup_detection_list.delete(0,'end')
        for j,d in enumerate(source['detections']):
            tracked = d['id'] in adopted
            label = f'{d["id"]} {d["score"]:.3f} {"已删除" if d["id"] in ignored else adopted.get(d["id"],"未采用")}'
            self.detection_list.insert('end',label)
            self.setup_detection_list.insert('end',label)
            selected = d['id'] == self.selected_detection
            if selected:
                self.detection_list.selection_set(j)
                self.detection_list.activate(j)
                self.detection_list.selection_anchor(j)
                self.detection_list.see(j)
                self.setup_detection_list.selection_set(j)
                self.setup_detection_list.activate(j)
                self.setup_detection_list.selection_anchor(j)
                self.setup_detection_list.see(j)
            visible = d['id'] not in ignored or self.show_ignored.get()
            if visible and self.all_boxes.get() and (self.low_boxes.get() or d['score'] >= .1):
                row = truth_by_detection.get(d['id'])
                assigned = row if row is not None else {}
                dancer = assigned.get('dancer_id') if assigned.get('role') == 'target' and d['id'] not in ignored else None
                self.person_box(d['bbox'],dancer,selected,proposal='proposal' in assigned.get('provenance',''))
                if row is not None:
                    drawn_truth.add(row['object_id'])
                if self.show_tracks.get() and tracked:
                    ox,oy,scale = self.geometry
                    self.canvas.create_text(ox+d['bbox'][0]*scale,oy+d['bbox'][3]*scale,anchor='sw',text=adopted[d['id']],fill='#e2e8ef',font=('Consolas',9),tags='track-debug-label')
        self.tracklet_list.delete(0,'end')
        for j,t in enumerate(self.session['tracklets']):
            start,end = (self.bundle['frames'][p['frame_index']]['pts'] for p in [t['points'][0],t['points'][-1]])
            self.tracklet_list.insert('end',f'{t["id"]}  {start:.1f}–{end:.1f}s  {t.get("role","未分配")} {t.get("dancer_id","")}')
            if t['id'] == self.selected_tracklet:
                self.tracklet_list.selection_set(j)
                self.tracklet_list.activate(j)
                self.tracklet_list.selection_anchor(j)
                self.tracklet_list.see(j)
        self.truth_list.delete(0,'end')
        for j,r in enumerate(self.current_truth()):
            state = {'visible':'可见','occluded':'遮挡','uncertain':'分不清','unverifiable':'分不清','out_of_view':'出画','interpolated':'插值（不计分）'}[r['visibility']]
            self.truth_list.insert('end',f'{r["dancer_id"] or r["role"]} | {state} | {"建议（未确认）" if r["provenance"] == "occluded_proposal" else r["provenance"]}')
            if r['bbox'] is not None and r['object_id'] not in drawn_truth:
                self.person_box(r['bbox'],r['dancer_id'] if r['role'] == 'target' else None,
                                r['object_id'] == self.selected_truth,'proposal' in r['provenance'])
            if r['object_id'] == self.selected_truth:
                self.truth_list.selection_set(j)
                self.truth_list.activate(j)
                self.truth_list.selection_anchor(j)
                self.truth_list.see(j)
        positions = label_positions([box for _,box in self.number_labels],width,height)
        for (dancer,_),(x,y) in zip(self.number_labels,positions):
            self.canvas.create_rectangle(x,y,x+40,y+28,fill=dancer_color(dancer),outline=dancer_color(dancer),tags=f'dancer-label-bg-{dancer}')
            self.canvas.create_text(x+20,y+14,text=str(dancer),fill='white',font=('Microsoft YaHei UI',15,'bold'),tags='dancer-label')
        floor = self.bundle['candidate_config']['confidence_floor']
        low = sum(d['score'] < .1 for d in source['detections'])
        self.status.set(f'帧 {self.index}/{len(self.bundle["frames"])-1}  PTS {source["pts"]:.4f}s  检测 {len(source["detections"])}（低分 {low}，采用 {len(adopted)}）\n候选下限 {floor} / 上限 {self.bundle["candidate_config"]["max_det"]}；已人工选主舞 {len(self.session["setup"])}/{self.session["expected_k"]}，已复核 {len(self.session["reviewed_frames"])} 帧。')
        if self.occlusion_start is not None:
            self.status.set(self.status.get()+f' 遮挡进行中：{self.occlusion_start["dancer_id"]} 号，自第 {self.occlusion_start["frame_index"]} 帧。')

    def play(self):
        if self.paused_gap is not None:
            self.hint.set('已停在空档抽查点；请按 Y 确认当前框，或补/改框后继续。其他插值不会自动成为真值。')
            return
        self.playing = not self.playing
        if self.play_timer is not None:
            self.root.after_cancel(self.play_timer)
            self.play_timer = None
        if self.playing:
            self.play_started,self.play_pts = time.perf_counter(),self.bundle['frames'][self.index]['pts']
            self.tick()

    def tick(self):
        self.play_timer = None
        if not self.playing:
            return
        target = self.play_pts+(time.perf_counter()-self.play_started)*float(self.speed.get())
        index = self.index
        while index+1 < len(self.bundle['frames']) and self.bundle['frames'][index+1]['pts'] <= target:
            index += 1
        pending = [g for g in self.session['gap_reviews'] if not g['checked'] and self.index <= g['midpoint_frame'] <= index]
        if pending:
            gap = min(pending,key=lambda g:g['midpoint_frame'])
            self.playing,self.paused_gap = False,gap['id']
            self.go(gap['midpoint_frame'])
            self.dancer_id.set(str(gap['dancer_id']))
            self.role.set('主舞')
            self.set_stage('review')
            self.hint.set(f'黄色空档中点：请抽查 {gap["dancer_id"]} 号主舞。Y 确认此框，或选检测 C / B 补改框后继续；仅此确认帧成为真值。')
            return
        if index != self.index:
            self.go(index)
        if index == len(self.bundle['frames'])-1:
            self.playing = False
        else:
            self.play_timer = self.root.after(15,self.tick)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle',required=True)
    parser.add_argument('--policy',required=True)
    args = parser.parse_args()
    root = tk.Tk()
    try:
        app = AnnotationApp(root,args.bundle,args.policy)
        root.mainloop()
    except Exception as error:
        root.withdraw()
        messagebox.showerror('未能打开工具',explain_error(error),parent=root)
        raise
