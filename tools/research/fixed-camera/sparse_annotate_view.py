"""稀疏标注界面的显示层改进（2026-11-10，用户标封存集 studio-13 时提出）。

sparse_annotate.py 在 T2_LOCK 清单里，验收跑完之前一个字节不改；这里继承它的界面类，只改显示：
- 去掉画面上「N号(上一点)」小字：只给当前要点的编号画一个不带字的虚线小圈（上一检查点的位置）；
- Ctrl + 滚轮以光标为中心放大 / 缩小（1×–8×），右键拖动平移，Ctrl + 0 复原。
点击换算随缩放一起算；真值格式、草稿与导出逻辑都沿用原类，不变。

python tools/research/fixed-camera/sparse_annotate_view.py --bundle ... --policy ... --k K   （参数同 sparse_annotate.py）
"""
import types

import sparse_annotate as sa

ZOOM_MIN, ZOOM_MAX, ZOOM_STEP = 1.0, 8.0, 1.25
GHOST_FILL = '#8fd7ff'


def zoom_after(zoom, delta):
    """滚轮一格（Windows delta = ±120）乘 / 除 1.25，夹在 [1, 8]。"""
    value = float(zoom) * (ZOOM_STEP ** (float(delta) / 120.0))
    return min(ZOOM_MAX, max(ZOOM_MIN, value))


def clamp_offset(view, zoom, offset):
    """视口左上角在放大后画面里的位置，夹在画面内。"""
    width, height = view
    max_x, max_y = width * zoom - width, height * zoom - height
    return (float(min(max(0.0, offset[0]), max_x)), float(min(max(0.0, offset[1]), max_y)))


def canvas_to_norm(view, zoom, offset, point):
    width, height = view
    return [min(1.0, max(0.0, (offset[0] + point[0]) / (width * zoom))),
            min(1.0, max(0.0, (offset[1] + point[1]) / (height * zoom)))]


def norm_to_canvas(view, zoom, offset, norm):
    width, height = view
    return (norm[0] * width * zoom - offset[0], norm[1] * height * zoom - offset[1])


def zoom_about(view, zoom, new_zoom, offset, cursor):
    """换倍率时让光标下的那个画面点不动（碰到边缘就夹住）。"""
    width, height = view
    nx = (offset[0] + cursor[0]) / (width * zoom)
    ny = (offset[1] + cursor[1]) / (height * zoom)
    return clamp_offset(view, new_zoom, (nx * width * new_zoom - cursor[0], ny * height * new_zoom - cursor[1]))


def source_crop(image_size, view, zoom, offset):
    """视口里看到的那块原图（原图像素，浮点）。"""
    iw, ih = image_size
    width, height = view
    sx, sy = iw / (width * zoom), ih / (height * zoom)
    return (offset[0] * sx, offset[1] * sy, (offset[0] + width) * sx, (offset[1] + height) * sy)


def ghost_marks(previous_checkpoint, current_dancer):
    """只留当前编号在上一检查点的可见点位（不画字）。"""
    return [point for dancer, point in sa.ghost_points(previous_checkpoint) if dancer == int(current_dancer)]


def _inside(view, x, y, margin=12):
    return -margin <= x <= view[0] + margin and -margin <= y <= view[1] + margin


class ViewApp(sa.SparseAnnotationApp):  # Tk 部分只在真实窗口里跑；画面与点击换算有假画布测试
    def __init__(self, root, *args, **kwargs):
        self.zoom, self.view_offset, self._pan = 1.0, (0.0, 0.0), None
        super().__init__(root, *args, **kwargs)
        root.bind_all('<Control-MouseWheel>', self.on_zoom_wheel)
        root.bind('<Control-Key-0>', lambda e: self.reset_zoom())
        self.canvas.bind('<ButtonPress-3>', self.on_pan_start)
        self.canvas.bind('<B3-Motion>', self.on_pan_move)
        self.canvas.bind('<ButtonRelease-3>', lambda e: setattr(self, '_pan', None))
        root.title(root.title() + ' · Ctrl+滚轮缩放 · 右键拖动平移 · Ctrl+0 复原')

    def draw_canvas(self):
        image = self.current_image
        if image is None:
            return
        row = self.current()
        try:
            configured = int(self.canvas['width'])
        except (TypeError, ValueError):
            configured = 0
        view = sa.display_size(self.canvas.winfo_width(), configured, image.width, image.height,
                               max_width=1240, canvas_height=self.canvas.winfo_height())
        zoom = self.zoom
        offset = clamp_offset(view, zoom, self.view_offset)
        self.view, self.view_offset = view, offset
        self.display = (view[0] * zoom, view[1] * zoom)
        crop = source_crop((image.width, image.height), view, zoom, offset)
        self.photo = self.ImageTk.PhotoImage(image.resize(view, box=crop))
        self.canvas.delete('all')
        self.canvas.create_image(0, 0, anchor='nw', image=self.photo)
        for dancer, entry in sorted(row['dancers'].items(), key=lambda kv: int(kv[0])):
            point = entry['point_xy_norm']
            if not point:
                continue
            x, y = norm_to_canvas(view, zoom, offset, point)
            if _inside(view, x, y):
                self.canvas.create_oval(x - 7, y - 7, x + 7, y + 7, outline='#3cc7ff', width=2)
                self.canvas.create_text(x + 10, y, text=dancer, fill='#3cc7ff', font=('Microsoft YaHei UI', 12, 'bold'), anchor='w')
        if self.show_reference and self.reference:
            sx, sy = self.display[0] / float(self.image_size[0]), self.display[1] / float(self.image_size[1])
            for dancer, bbox in sa.reference_boxes(self.reference['data'], row['pts']):
                x1, y1 = bbox[0] * sx - offset[0], bbox[1] * sy - offset[1]
                x2, y2 = bbox[2] * sx - offset[0], bbox[3] * sy - offset[1]
                self.canvas.create_rectangle(x1, y1, x2, y2, outline='#f59e0b', width=2, dash=(6, 3))
                self.canvas.create_text(x1 + 4, y1 + 10, text='参%d' % dancer, fill='#f59e0b',
                                        font=('Microsoft YaHei UI', 11, 'bold'), anchor='w')
        previous = self.truth['checkpoints'][self.index - 1] if self.index > 0 else None
        for point in ghost_marks(previous, self.dancer):
            gx, gy = norm_to_canvas(view, zoom, offset, point)
            if _inside(view, gx, gy):
                self.canvas.create_oval(gx - 5, gy - 5, gx + 5, gy + 5, outline=GHOST_FILL, width=1, dash=(3, 2))

    def click(self, event):
        """把视口里的点击换成放大后画面上的位置，再交给原类（原类按 self.display 归一化）。"""
        ox, oy = self.view_offset
        super().click(types.SimpleNamespace(x=ox + event.x, y=oy + event.y))

    # ── 缩放与平移（只在真实窗口里触发）────────────────────────────────
    def on_zoom_wheel(self, event):  # pragma: no cover - 需要 Tk
        if str(self.root.winfo_containing(event.x_root, event.y_root)) != str(self.canvas):
            return None
        view = getattr(self, 'view', None)
        if not view:
            return 'break'
        cursor = (min(max(0, event.x_root - self.canvas.winfo_rootx()), view[0]),
                  min(max(0, event.y_root - self.canvas.winfo_rooty()), view[1]))
        new_zoom = zoom_after(self.zoom, event.delta)
        self.view_offset = zoom_about(view, self.zoom, new_zoom, self.view_offset, cursor)
        self.zoom = new_zoom
        self.draw_canvas()
        self.say('画面 %.1f×（Ctrl+滚轮缩放 · 右键拖动平移 · Ctrl+0 复原）' % self.zoom)
        return 'break'

    def reset_zoom(self):  # pragma: no cover - 需要 Tk
        self.zoom, self.view_offset = 1.0, (0.0, 0.0)
        self.draw_canvas()
        self.say('画面已复原 1.0×')

    def on_pan_start(self, event):  # pragma: no cover - 需要 Tk
        self._pan = (event.x, event.y, self.view_offset)

    def on_pan_move(self, event):  # pragma: no cover - 需要 Tk
        if self._pan is None or self.zoom <= 1.0:
            return
        x0, y0, (ox, oy) = self._pan
        self.view_offset = (ox - (event.x - x0), oy - (event.y - y0))
        self.draw_canvas()


def main(argv=None):
    sa.SparseAnnotationApp = ViewApp
    return sa.main(argv)


if __name__ == '__main__':
    raise SystemExit(main())
