"""
标准队形 + 真实轨迹对照图（给主策划用 Fable 核对）。

输入：tools/replay/formationTemplateReport.ts 导出的 JSON、原视频。
输出（out_dir）：
  formations/formation-XX.png   每个队形：代表帧 + 原始站位（灰色空心）+ 标准队形（彩色实心），标题「原形状 → 新形状（模板）」
  formations-sheet.png          全部队形缩略总览
  transitions/transition-XX-YY.png  每段过渡：过渡中间那一帧上，把每个人清洗后的脚点路线画回画面
                                  （实线 = 看到的，细虚线 = 补的洞 / 尖刺，红色虚线 = 中途串号切掉的段；
                                   圆点 = 起点，方块 = 终点），右边是舞台俯视图上分摊到标准队形的轨迹
用法：
  python tools/replay/formation_template_visual.py <report.json> <video.mp4> <out_dir>
"""
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

COLORS = [(230, 25, 75), (60, 180, 75), (0, 130, 200), (245, 130, 48), (145, 30, 180),
          (70, 240, 240), (240, 50, 230), (210, 245, 60), (250, 190, 212), (0, 128, 128),
          (220, 190, 255), (170, 110, 40), (255, 250, 200), (128, 0, 0), (170, 255, 195)]
FONT_PATHS = ["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/simhei.ttf"]


def font(size):
    for path in FONT_PATHS:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def frame_at(cap, t, width=960):
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000)
    ok, frame = cap.read()
    if not ok:
        return None, 1.0
    scale = width / frame.shape[1]
    frame = cv2.resize(frame, (width, int(frame.shape[0] * scale)))
    return cv2.cvtColor(frame, cv2.COLOR_BGR2RGB), scale


def stage_panel(size, layers, title=None):
    """layers: list of (kind, dancers) — kind 'raw' 灰色空心，'std' 彩色实心。"""
    img = Image.new("RGB", (size, size), (250, 250, 248))
    d = ImageDraw.Draw(img)
    pad = 20
    inner = size - 2 * pad
    d.rectangle([pad, pad, pad + inner, pad + inner], outline=(160, 160, 160))
    d.line([pad + inner / 2, pad, pad + inner / 2, pad + inner], fill=(220, 220, 220))
    d.line([pad, pad + inner / 2, pad + inner, pad + inner / 2], fill=(220, 220, 220))
    f = font(13)
    d.text((pad + 4, pad + inner - 18), "观众 / 镜头（前）", fill=(120, 120, 120), font=f)
    to_px = lambda x, y: (pad + x / 100 * inner, pad + y / 100 * inner)
    for kind, dancers in layers:
        for dancer in dancers:
            cx, cy = to_px(dancer["x"], dancer["y"])
            color = COLORS[(dancer["id"] - 1) % len(COLORS)]
            r = 11
            if kind == "raw":
                d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(130, 130, 130), width=2)
                d.text((cx - 4, cy - 9), str(dancer["id"]), fill=(110, 110, 110), font=f)
            else:
                d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color, outline=(40, 40, 40))
                d.text((cx - 4, cy - 9), str(dancer["id"]), fill=(255, 255, 255), font=f)
    if title:
        d.text((pad, 2), title, fill=(40, 40, 40), font=f)
    return img, to_px


def draw_formation(cap, f, out_path):
    frame, _ = frame_at(cap, f["time"])
    panel, _ = stage_panel(420, [("raw", f["raw"]), ("std", f["standard"])], "灰圈 = 原始站位，彩色 = 标准队形")
    h = max(frame.shape[0] if frame is not None else 0, 420) + 50
    canvas = Image.new("RGB", (960 + 440, h), (255, 255, 255))
    if frame is not None:
        canvas.paste(Image.fromarray(frame), (0, 50))
    canvas.paste(panel, (970, 50))
    d = ImageDraw.Draw(canvas)
    head = f"队形 {f['index']}  {f['time']:.1f}s   原：{f['oldName'] or '-'}  →  新：{f['name'].split(' · ')[-1]}（{f['templateId']}，{'已吸附' if f['snapped'] else '未吸附'}）"
    if f["reasons"]:
        head += "   待确认：" + " ".join(f["reasons"])
    d.text((10, 12), head, fill=(20, 20, 20), font=font(20))
    canvas.save(out_path)
    return canvas


def dashed(draw, a, b, color, width=2, dash=8):
    ax, ay = a
    bx, by = b
    length = max(1e-6, ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5)
    n = int(length // dash)
    for k in range(0, n, 2):
        s = k / max(1, n)
        e = min(1.0, (k + 1) / max(1, n))
        draw.line([ax + (bx - ax) * s, ay + (by - ay) * s, ax + (bx - ax) * e, ay + (by - ay) * e], fill=color, width=width)


def draw_transition(cap, t, image_size, std_by_index, out_path):
    mid = (t["t0"] + t["t1"]) / 2
    frame, scale = frame_at(cap, mid)
    if frame is None:
        return
    sx = frame.shape[1] / image_size["width"]
    sy = frame.shape[0] / image_size["height"]
    img = Image.fromarray(frame)
    d = ImageDraw.Draw(img)
    f = font(14)
    step = 0.1
    for dancer in t["dancers"]:
        color = COLORS[(dancer["id"] - 1) % len(COLORS)]
        pts = [(p[0], p[1] * sx, p[2] * sy) for p in dancer["image"]]
        if not pts:
            continue
        for a, b in zip(pts, pts[1:]):
            gap = b[0] - a[0]
            suspect = any(s["start"] - step <= (a[0] + b[0]) / 2 <= s["end"] + step for s in dancer["suspectSpans"])
            if gap <= 0.15:
                d.line([a[1], a[2], b[1], b[2]], fill=color, width=3)
            else:
                dashed(d, (a[1], a[2]), (b[1], b[2]), (255, 40, 40) if suspect else color, width=2)
        x0, y0 = pts[0][1], pts[0][2]
        x1, y1 = pts[-1][1], pts[-1][2]
        d.ellipse([x0 - 6, y0 - 6, x0 + 6, y0 + 6], outline=color, width=2)
        d.rectangle([x1 - 6, y1 - 6, x1 + 6, y1 + 6], fill=color)
        label = f"{dancer['id']}" + ("（退回直线）" if dancer["fallback"] else "")
        d.text((x1 + 8, y1 - 8), label, fill=color, font=f)
    # 右侧：舞台俯视图上分摊到标准队形的轨迹。
    panel, to_px = stage_panel(420, [("std", std_by_index.get(t["to"], []))], "舞台：分摊到标准队形的轨迹（虚线 = 补 / 可疑）")
    pd = ImageDraw.Draw(panel)
    for dancer in t["dancers"]:
        color = COLORS[(dancer["id"] - 1) % len(COLORS)]
        stage = dancer["stage"]
        for a, b in zip(stage, stage[1:]):
            pa, pb = to_px(a[1], a[2]), to_px(b[1], b[2])
            if dancer["fallback"]:
                dashed(pd, pa, pb, (120, 120, 120), width=1)
            elif b[3] == "seen" and a[3] == "seen":
                pd.line([pa[0], pa[1], pb[0], pb[1]], fill=color, width=2)
            else:
                dashed(pd, pa, pb, (255, 40, 40) if b[3] == "suspect" else color, width=1, dash=5)
    canvas = Image.new("RGB", (img.width + 440, max(img.height, 420) + 46), (255, 255, 255))
    canvas.paste(img, (0, 46))
    canvas.paste(panel, (img.width + 10, 46))
    cd = ImageDraw.Draw(canvas)
    fallback = [str(x["id"]) for x in t["dancers"] if x["fallback"]]
    head = f"过渡 队形 {t['from']} → 队形 {t['to']}  [{t['t0']:.1f}–{t['t1']:.1f}s]  画面取 {mid:.1f}s；圆 = 起点，方块 = 终点；实线 = 看到，虚线 = 补洞，红虚线 = 串号切掉"
    if fallback:
        head += f"；退回直线：{','.join(fallback)}"
    cd.text((10, 12), head, fill=(20, 20, 20), font=font(17))
    canvas.save(out_path)


def main():
    report_path, video_path, out_dir = sys.argv[1:4]
    report = json.load(open(report_path, encoding="utf-8"))
    cap = cv2.VideoCapture(video_path)
    os.makedirs(os.path.join(out_dir, "formations"), exist_ok=True)
    os.makedirs(os.path.join(out_dir, "transitions"), exist_ok=True)
    thumbs = []
    for f in report["formations"]:
        canvas = draw_formation(cap, f, os.path.join(out_dir, "formations", f"formation-{f['index']:02d}.png"))
        thumbs.append(canvas.resize((canvas.width // 3, canvas.height // 3)))
    if thumbs:
        cols = 3
        w, h = thumbs[0].size
        rows = (len(thumbs) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * w, rows * h), (255, 255, 255))
        for i, thumb in enumerate(thumbs):
            sheet.paste(thumb, ((i % cols) * w, (i // cols) * h))
        sheet.save(os.path.join(out_dir, "formations-sheet.png"))
    std_by_index = {f["index"]: f["standard"] for f in report["formations"]}
    for t in report["transitions"]:
        draw_transition(cap, t, report["imageSize"], std_by_index,
                        os.path.join(out_dir, "transitions", f"transition-{t['from']:02d}-{t['to']:02d}.png"))
    print(f"formations: {len(report['formations'])}, transitions: {len(report['transitions'])} -> {out_dir}")


if __name__ == "__main__":
    main()
