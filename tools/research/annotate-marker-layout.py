"""Local independent dancer-ground annotation. No model overlays or inferred clicks."""
import argparse
import copy
import hashlib
import json
import math
import uuid
from datetime import datetime, timezone
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, simpledialog, ttk
from PIL import Image, ImageTk


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_new(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write('\n')


def fit_geometry(width, height, canvas_width, canvas_height):
    scale = min(canvas_width / width, canvas_height / height)
    dw, dh = width * scale, height * scale
    return (canvas_width - dw) / 2, (canvas_height - dh) / 2, dw, dh


def canvas_point(x, y, width, height, geometry):
    ox, oy, dw, dh = geometry
    if not (ox <= x < ox + dw and oy <= y < oy + dh):
        return None
    return {'x': round((x - ox) * width / dw, 6), 'y': round((y - oy) * height / dh, 6)}


def validate_record(record):
    if len(record['points']) != record['expectedPeople'] or type(record['confirmed']) is not bool:
        raise ValueError('人数或确认状态无效。')
    w, h = record['imageSize']['width'], record['imageSize']['height']
    for point in record['points']:
        if point['status'] == 'visible':
            x, y = point['x'], point['y']
            if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (x, y)) or not (0 <= x <= w and 0 <= y <= h):
                raise ValueError('点击位置必须在画面内。')
        elif point['status'] in ('invisible', 'pending'):
            if point['x'] is not None or point['y'] is not None:
                raise ValueError('不可见或待标注的位置必须为空，不能猜测。')
            if point['status'] == 'invisible' and not point['reason'].strip():
                raise ValueError('不可见时请填写原因。')
        else:
            raise ValueError('未知标注状态。')
    if record['source'] not in ('unreviewed', 'user-clicked'):
        raise ValueError('标注来源无效。')
    if record['confirmed'] and (record['source'] != 'user-clicked' or any(p['status'] == 'pending' for p in record['points'])):
        raise ValueError('请先处理每个人，再确认本帧。')


def set_point(record, index, point, reason=''):
    updated = copy.deepcopy(record)
    updated['points'][index] = ({'status': 'visible', **point, 'reason': ''} if point is not None else
                                {'status': 'invisible', 'x': None, 'y': None, 'reason': reason.strip()})
    updated.update(source='user-clicked', confirmed=False)
    validate_record(updated)
    record.update(updated)


def confirm_record(record):
    updated = copy.deepcopy(record)
    updated.update(confirmed=True, source='user-clicked')
    validate_record(updated)
    record.update(updated)


def reset_record(record):
    record.update(points=[{'status': 'pending', 'x': None, 'y': None, 'reason': ''}
                          for _ in range(record['expectedPeople'])], source='unreviewed', confirmed=False)


class AnnotationApp:
    def __init__(self, root, manifest_path):
        self.root = root
        self.manifest_path = Path(manifest_path).resolve()
        self.manifest_hash = sha256(self.manifest_path)
        self.manifest = json.loads(self.manifest_path.read_text(encoding='utf-8'))
        self.records = copy.deepcopy(self.manifest['records'])
        self.index, self.selected, self.dirty = 0, 0, False
        self.undo_stack = []
        self.output = self.manifest_path.parent / 'user-annotations'
        self.output.mkdir(exist_ok=True)
        root.title('半自动队形 · 独立触地点标注（不显示算法结果）')
        root.geometry(f'{min(1440, root.winfo_screenwidth()-60)}x{min(980, root.winfo_screenheight()-90)}')
        root.minsize(920, 650)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', font=('Microsoft YaHei UI', 10))
        style.configure('TButton', padding=(9, 6))
        container = ttk.Frame(root, padding=12)
        container.pack(fill='both', expand=True)
        self.heading = tk.StringVar()
        ttk.Label(container, textvariable=self.heading, font=('Microsoft YaHei UI', 14, 'bold')).pack(anchor='w')
        ttk.Label(container, text='逐个点击舞者两脚之间的地面触地点；抬脚时仍按地面接触位置。遮挡不能判断就标“不可见”，不要猜。').pack(anchor='w', pady=(6, 2))
        ttk.Label(container, text='编号只在本帧内使用，不表示身份。不要点旁观者。切换图片前无需保存；完成后请点“保存新文件”。').pack(anchor='w')
        nav = ttk.Frame(container)
        nav.pack(fill='x', pady=8)
        ttk.Button(nav, text='上一帧', command=lambda: self.move(-1)).pack(side='left')
        ttk.Button(nav, text='下一帧', command=lambda: self.move(1)).pack(side='left', padx=6)
        self.frame_choice = ttk.Combobox(nav, state='readonly', width=28,
                                        values=[r['id'] for r in self.records])
        self.frame_choice.pack(side='left', padx=8)
        self.frame_choice.bind('<<ComboboxSelected>>', lambda e: self.go(self.frame_choice.current()))
        self.progress = tk.StringVar()
        ttk.Label(nav, textvariable=self.progress).pack(side='right')
        bottom = ttk.Frame(container)
        bottom.pack(side='bottom', fill='x', pady=(8, 0))
        controls = ttk.Frame(bottom)
        controls.pack(fill='x')
        ttk.Label(controls, text='当前标注：').pack(side='left')
        self.person_choice = ttk.Combobox(controls, state='readonly', width=9)
        self.person_choice.pack(side='left', padx=5)
        self.person_choice.bind('<<ComboboxSelected>>', lambda e: self.select(self.person_choice.current()))
        ttk.Button(controls, text='不可见…', command=self.invisible).pack(side='left', padx=4)
        ttk.Button(controls, text='撤销', command=self.undo).pack(side='left', padx=4)
        ttk.Button(controls, text='清空本帧', command=self.clear).pack(side='left', padx=4)
        ttk.Button(controls, text='确认本帧并下一帧', command=self.confirm).pack(side='left', padx=4)
        self.save_button = ttk.Button(controls, text='保存新文件', command=self.save)
        self.save_button.pack(side='right', padx=4)
        ttk.Button(controls, text='打开已有标注', command=self.load).pack(side='right', padx=4)
        self.details = tk.StringVar()
        ttk.Label(bottom, textvariable=self.details, wraplength=1300).pack(anchor='w', pady=6)
        self.status = tk.StringVar(value='尚未保存。原图、旧标注和原始观测均不会被覆盖。')
        ttk.Label(bottom, textvariable=self.status, wraplength=1300, foreground='#275777').pack(anchor='w')
        self.canvas = tk.Canvas(container, background='#16202b', highlightthickness=0)
        self.canvas.pack(fill='both', expand=True)
        self.canvas.bind('<Configure>', lambda e: self.render())
        self.canvas.bind('<Button-1>', self.click)
        root.bind('<Control-s>', lambda e: self.save())
        root.protocol('WM_DELETE_WINDOW', self.close)
        self.show()

    @property
    def record(self):
        return self.records[self.index]

    def checkpoint(self):
        self.undo_stack.append((self.index, copy.deepcopy(self.record)))
        self.dirty = True

    def select(self, index):
        self.selected = index
        self.render()

    def go(self, index):
        self.index = max(0, min(len(self.records)-1, index))
        self.selected = next((i for i, p in enumerate(self.record['points']) if p['status'] == 'pending'), 0)
        self.show()

    def move(self, delta):
        self.go(self.index + delta)

    def show(self):
        r = self.record
        if sha256(r['framePath']) != r['frameSHA256']:
            raise ValueError('原图 SHA 不匹配，停止标注。')
        self.picture = Image.open(r['framePath']).convert('RGB')
        self.heading.set(f'{r["caseId"]}  ·  第 {self.index+1}/{len(self.records)} 帧  ·  {r["expectedPeople"]} 人  ·  原视频 {r["timestamp"]:.6f} 秒')
        self.frame_choice.current(self.index)
        self.person_choice['values'] = [f'本帧点 {i+1}' for i in range(r['expectedPeople'])]
        self.refresh()

    def refresh(self):
        self.person_choice.current(self.selected)
        self.progress.set(f'已确认 {sum(r["confirmed"] for r in self.records)} / {len(self.records)} 帧')
        names = {'pending': '待标', 'visible': '已点', 'invisible': '不可见'}
        r = self.record
        self.details.set('  |  '.join(f'{i+1}: {names[p["status"]]}' for i, p in enumerate(r['points'])) +
                         f'    中点 {r["markerTime"]:.6f}s；显示最近源帧 {r["timestamp"]:.6f}s' + ('；短区间单列' if r['shortInterval'] else '') +
                         ('    [本帧已确认]' if r['confirmed'] else '    [本帧待确认]'))
        self.render()

    def render(self):
        if not hasattr(self, 'picture'):
            return
        w, h = self.picture.size
        self.geometry = fit_geometry(w, h, max(1, self.canvas.winfo_width()), max(1, self.canvas.winfo_height()))
        ox, oy, dw, dh = self.geometry
        self.photo = ImageTk.PhotoImage(self.picture.resize((max(1, round(dw)), max(1, round(dh))), Image.Resampling.LANCZOS))
        self.canvas.delete('all')
        self.canvas.create_image(ox, oy, anchor='nw', image=self.photo)
        for i, p in enumerate(self.record['points']):
            if p['status'] == 'visible':
                x, y = ox+p['x']*dw/w, oy+p['y']*dh/h
                color = '#ffdf65' if i == self.selected else '#54f5e0'
                self.canvas.create_oval(x-6, y-6, x+6, y+6, outline=color, width=2)
                self.canvas.create_line(x-11, y, x+11, y, fill=color)
                self.canvas.create_line(x, y-11, x, y+11, fill=color)
                self.canvas.create_text(x+12, y-14, text=str(i+1), fill=color, font=('Segoe UI', 13, 'bold'))

    def advance(self):
        self.selected = next((i for i, p in enumerate(self.record['points']) if p['status'] == 'pending'), self.selected)
        self.refresh()

    def click(self, event):
        p = canvas_point(event.x, event.y, *self.picture.size, self.geometry)
        if p is None:
            return
        self.checkpoint()
        set_point(self.record, self.selected, p)
        self.advance()

    def invisible(self):
        reason = simpledialog.askstring('不可见', '填写原因（例如：人物遮挡 / 脚被遮挡 / 出画）。不能猜测位置。', parent=self.root)
        if reason and reason.strip():
            self.checkpoint()
            set_point(self.record, self.selected, None, reason)
            self.advance()

    def undo(self):
        if self.undo_stack:
            index, record = self.undo_stack.pop()
            self.records[index] = record
            self.dirty = True
            self.go(index)

    def clear(self):
        if messagebox.askyesno('清空本帧', '只清空当前帧的点击与确认，旧文件不变。', parent=self.root):
            self.checkpoint()
            reset_record(self.record)
            self.selected = 0
            self.refresh()

    def confirm(self):
        try:
            confirm_record(self.record)
            self.dirty = True
            self.move(1)
        except ValueError as error:
            messagebox.showwarning('尚未完成', str(error), parent=self.root)

    def payload(self):
        for record in self.records:
            validate_record(record)
        return {'schema': 'choreo-marker-position-truth-v1', 'manifestSHA256': self.manifest_hash,
                'annotationLayer': 'anonymous-dancer-ground-positions', 'createdAt': datetime.now(timezone.utc).isoformat(),
                'records': self.records}

    def save(self):
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S_%fZ') + '-' + uuid.uuid4().hex[:8]
        output = self.output / f'marker-positions-{stamp}.json'
        write_new(output, self.payload())
        markers = {'schema': 'choreo-simulated-markers-v1', 'source': 'R2-static-interval-midpoints-not-user-timeline-actions',
                   'markers': [{k: r[k] for k in ('id', 'caseId', 'markerTime', 'timestamp')} for r in self.records]}
        write_new(output.with_name(f'simulated-markers-{stamp}.json'), markers)
        self.dirty = False
        self.status.set(f'已另存：{output}（同时导出模拟标记点；未确认帧不会计分）')

    def load(self):
        selected = filedialog.askopenfilename(parent=self.root, initialdir=self.output, filetypes=[('JSON', '*.json')])
        if not selected:
            return
        try:
            payload = json.loads(Path(selected).read_text(encoding='utf-8-sig'))
            if payload['schema'] != 'choreo-marker-position-truth-v1' or payload['manifestSHA256'] != self.manifest_hash:
                raise ValueError('不是本批帧的标注文件。')
            if len(payload['records']) != len(self.records):
                raise ValueError('帧数不匹配。')
            mutable = {'points', 'confirmed', 'source', 'notes'}
            for expected, actual in zip(self.manifest['records'], payload['records']):
                if {k: v for k, v in expected.items() if k not in mutable} != {k: v for k, v in actual.items() if k not in mutable}:
                    raise ValueError('图像 / 标记时刻 / 尺度元数据不匹配。')
                validate_record(actual)
            if self.dirty and not messagebox.askyesno('打开文件', '当前未保存内容会被替换，是否继续？', parent=self.root):
                return
            self.records = payload['records']
            self.undo_stack.clear()
            self.dirty = False
            self.go(0)
            self.status.set(f'已打开：{selected}')
        except (ValueError, KeyError, TypeError) as error:
            messagebox.showerror('无法载入', str(error), parent=self.root)

    def close(self):
        if not self.dirty or messagebox.askyesno('未保存', '存在未保存修改，是否直接关闭？', parent=self.root):
            self.root.destroy()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--smoke-test', type=Path)
    args = parser.parse_args()
    root = tk.Tk()
    app = AnnotationApp(root, args.manifest)
    if args.smoke_test:
        root.update()
        baseline = copy.deepcopy(app.records)
        cw, ch = app.canvas.winfo_width(), app.canvas.winfo_height()
        assert cw > 600 and ch > 250
        app.canvas.event_generate('<Button-1>', x=cw//2, y=ch//2)
        root.update()
        assert app.record['points'][0]['status'] == 'visible'
        app.undo()
        assert app.records == baseline
        for index in range(len(app.records)):
            app.go(index)
            root.update()
            assert app.picture.size == (1920, 1080)
        app.go(0)
        assert all(not r['confirmed'] for r in app.records)
        payload = app.payload()
        payload['testEvidenceOnly'] = True
        write_new(args.smoke_test, payload)
        assert json.loads(args.smoke_test.read_text(encoding='utf-8'))['records'] == app.records
        print(json.dumps({'nativeWindowCreated': True, 'framesRendered': len(app.records),
                          'canvasPixels': [cw, ch], 'clickUndoRoundtrip': True, 'confirmedTruthPoints': 0}))
        root.destroy()
    else:
        root.mainloop()


if __name__ == '__main__':
    main()
