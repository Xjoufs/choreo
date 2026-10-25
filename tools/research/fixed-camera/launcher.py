"""One native desktop entry for every explicitly authorized development recording."""
import argparse
import queue
import threading
from pathlib import Path
import tkinter as tk
from tkinter import messagebox, simpledialog, ttk

from annotate import AnnotationApp
from library import catalog, frozen_truths, prepare_asset, recommended_asset, resume_annotation
from policy import authorize_asset, read_json
from ui_messages import explain_error

STATES = {'frozen': '正式真值已冻结 · 可重开', 'ready': '已准备 · 可标注', 'unprepared': '待准备 · 点击后自动处理'}
REPO_ROOT = Path(__file__).resolve().parents[3]


def sparse_k(policy, asset):
    """稀疏标注的 K：取 studioCases.declaredK；缺省返回 None，由界面问用户。"""
    rows = [row for row in policy.get('studioCases') or [] if row.get('id') == asset]
    if len(rows) != 1:
        return None
    value = rows[0].get('declaredK')
    return int(value) if value else None


def has_unsaved(application_windows, sparse_windows):
    """任一标注窗口（含稀疏窗口）有未存改动就返回 True；稀疏窗口只在自动保存失败时算脏。"""
    apps = list(application_windows.values()) + list(sparse_windows.values())
    return any(app.root.winfo_exists() and getattr(app, 'dirty', False) for app in apps)


class LibraryApp:
    def __init__(self, root, policy_path, base):
        self.root, self.policy_path, self.base = root, Path(policy_path), Path(base)
        self.busy, self.windows, self.events = False, {}, queue.Queue()
        self.sparse_windows, self.pending_sparse = {}, False
        root.title('舞蹈真值标注 · 开发视频库')
        root.geometry('1000x650')
        root.minsize(800, 500)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', font=('Microsoft YaHei UI', 11))
        style.configure('Treeview', rowheight=34)
        frame = ttk.Frame(root, padding=24)
        frame.pack(fill='both', expand=True)
        ttk.Label(frame, text='舞蹈真值标注', font=('Microsoft YaHei UI', 23, 'bold')).pack(anchor='w')
        ttk.Label(frame, text='同一套工具 · 选择开发视频 → 自动准备 → 人工标注 → 保存 / 导出', foreground='#35536b').pack(anchor='w', pady=8)
        self.recommendation = tk.StringVar(root)
        ttk.Label(frame, textvariable=self.recommendation, foreground='#164b84', wraplength=730).pack(anchor='w', pady=8)
        list_frame = ttk.Frame(frame)
        self.tree = ttk.Treeview(list_frame, columns=('k', 'state'), show='tree headings', selectmode='browse', height=6)
        self.tree.heading('#0', text='开发视频')
        self.tree.heading('k', text='参考人数 K（未核实）')
        self.tree.heading('state', text='进度')
        self.tree.column('#0', width=200)
        self.tree.column('k', width=190)
        self.tree.column('state', width=390)
        scroll = ttk.Scrollbar(list_frame, orient='vertical', command=self.tree.yview)
        self.tree.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.tree.pack(side='left', fill='both', expand=True)
        self.tree.bind('<Double-1>', lambda event: self.start())
        footer = ttk.Frame(frame)
        footer.pack(side='bottom', fill='x')
        controls = ttk.Frame(footer)
        controls.pack(fill='x', pady=14)
        self.open_button = ttk.Button(controls, text='准备并打开 / 继续标注（Enter）', command=self.start)
        self.open_button.pack(side='left')
        self.refresh_button = ttk.Button(controls, text='刷新（Ctrl+R）', command=self.safe_refresh)
        self.refresh_button.pack(side='left', padx=10)
        self.sparse_button = ttk.Button(controls, text='稀疏真值标注（每检查点点一次）',
                                        command=lambda: self.start(sparse=True))
        self.sparse_button.pack(side='left', padx=10)
        self.progress = ttk.Progressbar(footer, mode='indeterminate')
        self.progress.pack(fill='x')
        self.message = tk.StringVar(root, value='仅显示已授权开发集；sealed、excluded 和 camera-check 不进入标注，不读取画面。')
        ttk.Label(footer, textvariable=self.message, wraplength=730).pack(anchor='w', pady=8)
        ttk.Label(footer, text='↑↓ 选择视频  ·  Enter 打开  ·  Ctrl+R 刷新  ·  原片按需读取，不复制视频、帧图或缩略图', foreground='#526476', wraplength=730).pack(anchor='w')
        list_frame.pack(fill='both', expand=True)
        root.bind('<Return>', lambda event: self.start())
        root.bind('<Control-r>', lambda event: self.safe_refresh())
        root.protocol('WM_DELETE_WINDOW', self.close)
        self.refresh()
        self.poll_timer = root.after(100, self.poll)

    def refresh(self):
        rows = catalog(read_json(self.policy_path), self.base)
        selected = self.tree.selection()
        for item in self.tree.get_children():
            self.tree.delete(item)
        for row in rows:
            self.tree.insert('', 'end', iid=row['id'], text=row['id'], values=(row['k'] or '待填写', STATES[row['state']]))
        recommended = recommended_asset(rows)
        pick = selected[0] if selected and self.tree.exists(selected[0]) else recommended
        if pick:
            self.tree.selection_set(pick)
            self.tree.focus(pick)
            self.tree.see(pick)
        self.recommendation.set(f'按既定顺序，下一段：{recommended or "暂无开发视频"}。已完成的视频可随时重开；切换不会覆盖旧标注。')

    def safe_refresh(self):
        try:
            self.refresh()
        except Exception as error:
            messagebox.showerror('刷新未完成', explain_error(error), parent=self.root)

    def start(self, sparse=False):
        if self.busy:
            return
        selection = self.tree.selection()
        if not selection:
            self.message.set('请先用方向键或鼠标选择一段开发视频，再按 Enter。')
            return
        asset = selection[0]
        old = self.windows.get(asset)
        if old and old.root.winfo_exists():
            old.root.deiconify()
            old.root.lift()
            return
        old_sparse = self.sparse_windows.get(asset)
        if old_sparse and old_sparse.root.winfo_exists():
            old_sparse.root.deiconify()
            old_sparse.root.lift()
            return
        self.pending_sparse = sparse
        self.busy = True
        self.open_button.state(['disabled'])
        self.refresh_button.state(['disabled'])
        self.progress.start(15)
        self.message.set(f'正在准备 {asset}；首次需要检测和外观计算，已存在结果直接复用。')
        def work():
            try:
                bundle = prepare_asset(self.policy_path, self.base, asset, lambda text: self.events.put(('progress', asset, text)))
                self.events.put(('done', asset, bundle))
            except Exception as error:
                self.events.put(('error', asset, error))
        threading.Thread(target=work, daemon=True).start()

    def poll(self):
        while not self.events.empty():
            event, asset, value = self.events.get_nowait()
            if event == 'progress':
                self.message.set(f'{asset}：{value}')
                continue
            self.busy = False
            self.progress.stop()
            self.open_button.state(['!disabled'])
            self.refresh_button.state(['!disabled'])
            try:
                if event == 'error':
                    raise value
                self.refresh()
                sparse, self.pending_sparse = self.pending_sparse, False
                self.open_bundle(asset, value, sparse=sparse)
                self.message.set(f'{asset} 已打开；关闭标注窗口后回到此处选择下一段。原标注不覆盖。')
            except Exception as error:
                self.message.set(explain_error(error))
                messagebox.showerror('未能打开', explain_error(error), parent=self.root)
        self.poll_timer = self.root.after(100, self.poll)

    def open_bundle(self, asset, bundle, sparse=False):
        authorize_asset(read_json(self.policy_path), asset, 'annotation')
        if read_json(bundle)['asset_id'] != asset:
            raise ValueError('准备结果属于另一段视频；请重新选择，不会覆盖当前标注。')
        if sparse:
            self.open_sparse(asset, bundle)
            return
        window = tk.Toplevel(self.root)
        try:
            app = AnnotationApp(window, bundle, self.policy_path)
            frozen = frozen_truths(self.base).get(asset)
            draft = resume_annotation(bundle, self.base)
            if draft:
                app.restore(draft)
                is_formal = frozen and Path(draft) == Path(frozen['path'])
                app.hint.set('已重开正式真值的可编辑副本；保存为新文件，不覆盖冻结版本。' if is_formal else '已恢复最近草稿；继续标注即可。')
            self.windows[asset] = app
            window.lift()
            window.focus_force()
        except Exception:
            window.destroy()
            raise

    def open_sparse(self, asset, bundle):
        from sparse_annotate import SparseAnnotationApp, resume_sparse_draft
        k = sparse_k(read_json(self.policy_path), asset)
        if not k:
            k = simpledialog.askinteger('主舞人数', f'{asset} 在策略里没有 declaredK；请输入主舞人数 K：',
                                        minvalue=1, maxvalue=15, parent=self.root)
            if not k:
                raise ValueError('未填写主舞人数，已取消打开稀疏标注。')
        draft, draft_path, renamed, _recomputed = resume_sparse_draft(read_json(bundle), REPO_ROOT)
        window = tk.Toplevel(self.root)
        try:
            app = SparseAnnotationApp(window, bundle, self.policy_path,
                                      str(draft_path) if draft else None,
                                      declared_k=k, repo_root=REPO_ROOT)
            self.sparse_windows[asset] = app
            if draft:
                app.say('已恢复草稿：%s（%d 个检查点，已标 %d 人）' % (
                    draft_path, len(draft['checkpoints']),
                    sum(len(row.get('dancers') or {}) for row in draft['checkpoints'])))
            if renamed:
                app.say('身份不一致的旧草稿已改名：%s，本次从新建开始' % renamed, '#a16207')
            window.lift()
            window.focus_force()
        except Exception:
            window.destroy()
            raise

    def close(self):
        if self.busy:
            messagebox.showinfo('准备进行中', '请等待当前准备完成再关闭，以保留完整候选包。', parent=self.root)
            return
        if has_unsaved(self.windows, self.sparse_windows):
            messagebox.showinfo('有未保存标注', '请先回到标注窗口按 Ctrl+S 保存，或关闭该窗口并确认放弃，再关闭视频库。', parent=self.root)
            return
        self.root.after_cancel(self.poll_timer)
        for app in self.windows.values():
            app.frame_reader.close()
        for app in self.sparse_windows.values():
            if app.root.winfo_exists():
                app.reader.close()
        self.root.destroy()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--policy', default=str(Path(__file__).with_name('SUITE_POLICY.json')))
    parser.add_argument('--base', default=str(Path(__file__).resolve().parents[3]/'.tmp-tests/research/2026-10-13-fixed-camera-tracking'))
    args = parser.parse_args()
    root = tk.Tk()
    try:
        app = LibraryApp(root, args.policy, args.base)
        root.mainloop()
    except Exception as error:
        root.withdraw()
        messagebox.showerror('未能打开视频库', explain_error(error), parent=root)
        raise
