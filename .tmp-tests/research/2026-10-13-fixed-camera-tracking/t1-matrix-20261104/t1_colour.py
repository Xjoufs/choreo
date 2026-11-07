"""关键点分区衣着颜色描述子：给每个检测算躯干 / 大腿 / 小腿三个区域的 HSV 直方图，供续接阶段与 OSNet 融合。

区域来自检测自带的 17 个 COCO 关键点（源图像素坐标）：
- torso：左右肩 + 左右髋围成的四边形，各顶点向质心收 15%；
- upper：髋→膝的两条线段各取一条宽 0.5×髋宽的带，合成一个直方图；
- lower：膝→踝同理，宽 0.4×髋宽。
关键点置信度 < 0.3 的区域记为无效（比较时跳过并重新归一权重）。
直方图：饱和度 < 40 的像素按明度 8 格记「无彩色」，其余按 H 8 × S 4 × V 4 记 → 136 维，L1 归一；
相似度 = Σ_r w_r · 直方图交集（torso 0.5 / upper 0.3 / lower 0.2），只对两边都有效的区域求和再除以权重和。

python t1_colour.py extract <asset> <size>    -> colour/<asset>-<size>.npz（只存直方图，不落盘任何画面）
python t1_colour.py oracle  <asset> <size>    -> 用真值框做可分性测试：OSNet / colour / 融合
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
BASE = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking'
RUN = BASE / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(FC))
sys.path.insert(0, str(RUN))
import policy as P  # noqa: E402
import t1_score as base  # noqa: E402
import sparse_metrics as sm  # noqa: E402

REGION_WEIGHTS = np.array([0.5, 0.3, 0.2], dtype=np.float32)
DIM = 8 + 8 * 4 * 4
KP_CONF = 0.3
L_SHO, R_SHO, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK = 5, 6, 11, 12, 13, 14, 15, 16


def histogram(hsv_pixels):
    """hsv_pixels: (N, 3) uint8 → 136 维 L1 归一直方图；N == 0 → None。"""
    if hsv_pixels.shape[0] == 0:
        return None
    h, s, v = hsv_pixels[:, 0].astype(np.int32), hsv_pixels[:, 1].astype(np.int32), hsv_pixels[:, 2].astype(np.int32)
    achromatic = s < 40
    out = np.zeros(DIM, dtype=np.float32)
    np.add.at(out, np.minimum(v[achromatic] * 8 // 256, 7), 1.0)
    c = ~achromatic
    index = 8 + (np.minimum(h[c] * 8 // 180, 7) * 16 + np.minimum((s[c] - 40) * 4 // 216, 3) * 4 + np.minimum(v[c] * 4 // 256, 3))
    np.add.at(out, index, 1.0)
    return out / out.sum()


def polygon_pixels(hsv, polygon):
    """polygon: (k, 2) 源图坐标 → 多边形内像素 (N, 3)。"""
    poly = np.round(polygon).astype(np.int32)
    x0, y0 = max(int(poly[:, 0].min()), 0), max(int(poly[:, 1].min()), 0)
    x1, y1 = min(int(poly[:, 0].max()) + 1, hsv.shape[1]), min(int(poly[:, 1].max()) + 1, hsv.shape[0])
    if x1 - x0 < 2 or y1 - y0 < 2:
        return np.zeros((0, 3), dtype=np.uint8)
    mask = np.zeros((y1 - y0, x1 - x0), dtype=np.uint8)
    cv2.fillPoly(mask, [poly - [x0, y0]], 1)
    return hsv[y0:y1, x0:x1][mask.astype(bool)]


def band(a, b, half_width):
    """线段 a→b 两侧各 half_width 的四边形。"""
    d = b - a
    n = np.array([-d[1], d[0]], dtype=np.float32)
    norm = np.linalg.norm(n)
    n = n / norm * half_width if norm > 1e-6 else np.array([half_width, 0.0], dtype=np.float32)
    return np.stack([a + n, b + n, b - n, a - n])


def describe(hsv, keypoints):
    """返回 (3, DIM) 直方图与 (3,) 有效标记。"""
    kp = np.asarray(keypoints, dtype=np.float32)
    ok = kp[:, 2] >= KP_CONF
    hists, valid = np.zeros((3, DIM), dtype=np.float32), np.zeros(3, dtype=bool)
    hip_width = float(np.linalg.norm(kp[L_HIP, :2] - kp[R_HIP, :2])) if ok[L_HIP] and ok[R_HIP] else 0.0
    if ok[[L_SHO, R_SHO, L_HIP, R_HIP]].all():
        quad = kp[[L_SHO, R_SHO, R_HIP, L_HIP], :2]
        centre = quad.mean(axis=0)
        h = histogram(polygon_pixels(hsv, centre + (quad - centre) * 0.85))
        if h is not None:
            hists[0], valid[0] = h, True
    for region, (a_idx, b_idx), width in ((1, (L_HIP, L_KNEE), 0.25), (1, (R_HIP, R_KNEE), 0.25),
                                          (2, (L_KNEE, L_ANK), 0.2), (2, (R_KNEE, R_ANK), 0.2)):
        if hip_width <= 0 or not (ok[a_idx] and ok[b_idx]):
            continue
        pixels = polygon_pixels(hsv, band(kp[a_idx, :2], kp[b_idx, :2], max(width * hip_width, 2.0)))
        h = histogram(pixels)
        if h is None:
            continue
        if valid[region]:
            hists[region] = (hists[region] + h) / 2.0
        else:
            hists[region], valid[region] = h, True
    return hists, valid


BOX_REGIONS = ((0.20, 0.50, 0.25, 0.75), (0.50, 0.72, 0.25, 0.75), (0.72, 0.95, 0.25, 0.75))  # (y0, y1, x0, x1) 占框比例


def describe_box(hsv, bbox):
    """没有关键点的检测器用：按框高比例切躯干 / 大腿 / 小腿三条水平带（中间一半宽度）。"""
    x1, y1, x2, y2 = [float(v) for v in bbox]
    w, h = x2 - x1, y2 - y1
    hists, valid = np.zeros((3, DIM), dtype=np.float32), np.zeros(3, dtype=bool)
    for region, (fy0, fy1, fx0, fx1) in enumerate(BOX_REGIONS):
        quad = np.array([[x1 + fx0 * w, y1 + fy0 * h], [x1 + fx1 * w, y1 + fy0 * h],
                         [x1 + fx1 * w, y1 + fy1 * h], [x1 + fx0 * w, y1 + fy1 * h]], dtype=np.float32)
        hist = histogram(polygon_pixels(hsv, quad))
        if hist is not None:
            hists[region], valid[region] = hist, True
    return hists, valid


def describe_detection(hsv, det):
    """检测器无关入口：有 COCO-17 关键点用关键点分区，否则用框比例分区。"""
    keypoints = det.get('keypoints')
    if keypoints is not None and len(keypoints) == 17:
        return describe(hsv, keypoints)
    return describe_box(hsv, det['bbox'])


def similarity(h_a, v_a, h_b, v_b):
    both = v_a & v_b
    if not both.any():
        return 0.0
    inter = np.minimum(h_a, h_b).sum(axis=1)
    return float((inter * REGION_WEIGHTS)[both].sum() / REGION_WEIGHTS[both].sum())


def source_capture(asset):
    policy = P.read_json(FC / 'SUITE_POLICY.json')
    source = P.verify_asset(policy, asset, 'tracking', persist_frames=False)
    return cv2.VideoCapture(str(P.host_path(source['sourcePath']))), source


def detections_file(asset, size):
    plan = base.read(RUN / 'PLAN.json')
    row = next(a for a in plan['assets'] if a['asset_id'] == asset)
    reuse = row.get('reuse')
    return (Path(reuse['features_dir']) if reuse else RUN / 'features') / f'{asset}-{size}.json', row


def extract(asset, size, only_frames=None):
    path, _row = detections_file(asset, size)
    data = base.read(path)
    frames = {f['frame_index']: f for f in data['frames'] if f['detections']}
    wanted = set(frames) if only_frames is None else set(only_frames) & set(frames)
    capture, source = source_capture(asset)
    out_frame, out_det, out_hist, out_valid = [], [], [], []
    try:
        index, done = -1, 0
        last = max(wanted) if wanted else -1
        while index < last:
            if not capture.grab():
                raise ValueError('decode shorter than detections')
            index += 1
            if index not in wanted:
                continue
            ok, pixels = capture.retrieve()
            if not ok or pixels.shape[:2] != (source['height'], source['width']):
                raise ValueError('decoded dimensions mismatch')
            hsv = cv2.cvtColor(pixels, cv2.COLOR_BGR2HSV)
            for j, det in enumerate(frames[index]['detections']):
                hists, valid = describe_detection(hsv, det)
                out_frame.append(index); out_det.append(j); out_hist.append(hists); out_valid.append(valid)
            done += 1
    finally:
        capture.release()
    return (np.asarray(out_frame, dtype=np.int32), np.asarray(out_det, dtype=np.int32),
            np.stack(out_hist).astype(np.float16) if out_hist else np.zeros((0, 3, DIM), np.float16),
            np.stack(out_valid) if out_valid else np.zeros((0, 3), bool))


def save_extract(asset, size):
    out = RUN / 'colour' / f'{asset}-{size}.npz'
    out.parent.mkdir(exist_ok=True)
    frame, det, hist, valid = extract(asset, size)
    np.savez_compressed(out, frame=frame, det=det, hist=hist, valid=valid)
    print(json.dumps({'asset': asset, 'size': size, 'detections': int(len(frame)), 'valid_regions': valid.sum(axis=0).tolist(), 'out': str(out)}))


def load_colour(path):
    z = np.load(path)
    return {(int(f), int(d)): (h.astype(np.float32), v) for f, d, h, v in zip(z['frame'], z['det'], z['hist'], z['valid'])}


def oracle(asset, size):
    """真值框上的可分性：同一舞者 vs 其他舞者的最近邻分数与 margin ≥ 0.08 的比例。"""
    path, row = detections_file(asset, size)
    truth = base.load_truth(row)
    data = base.read(path)
    frames = {f['frame_index']: f for f in data['frames']}
    inside = lambda p, b: b[0] <= p[0] <= b[2] and b[1] <= p[1] <= b[3]
    picks = []  # (pts, dancer, frame_index, det_index)
    for cp in truth['checkpoints']:
        fr = frames.get(cp['source_frame_index']) or min(frames.values(), key=lambda x: abs(x['pts'] - cp['pts']))
        dets = [(j, d) for j, d in enumerate(fr['detections']) if d['score'] >= 0.3]
        for dancer, e in cp['dancers'].items():
            if e['state'] != 'visible':
                continue
            hits = [j for j, d in dets if inside(e['point_xy_px'], d['bbox'])]
            if len(hits) == 1:
                picks.append((cp['pts'], dancer, fr['frame_index'], hits[0]))
    frame, det, hist, valid = extract(asset, size, only_frames={p[2] for p in picks})
    colour = {(int(f), int(d)): (h.astype(np.float32), v) for f, d, h, v in zip(frame, det, hist, valid)}
    osnet = {}
    for f_index in {p[2] for p in picks}:
        for j, d in enumerate(frames[f_index]['detections']):
            vec = np.asarray(d['embedding'], dtype=np.float32)
            osnet[(f_index, j)] = vec / np.linalg.norm(vec)
    report = {}
    for name, alpha in (('osnet', 1.0), ('colour', 0.0), ('fused50', 0.5), ('fused30', 0.3)):
        same, other = [], []
        for i, (pts, d, f, j) in enumerate(picks):
            best = {}
            for k, (pts2, d2, f2, j2) in enumerate(picks):
                if k == i or abs(pts2 - pts) < 1e-6:
                    continue
                s = alpha * float(osnet[(f, j)] @ osnet[(f2, j2)]) + (1 - alpha) * similarity(*colour[(f, j)], *colour[(f2, j2)])
                best[d2] = max(best.get(d2, -1.0), s)
            if d in best and len(best) > 1:
                same.append(best[d]); other.append(max(v for k2, v in best.items() if k2 != d))
        same, other = np.array(same), np.array(other)
        report[name] = {'samples': int(len(same)), 'nn_correct': int((same > other).sum()), 'margin_0.08': int((same - other >= 0.08).sum()),
                        'margin_0.04': int((same - other >= 0.04).sum()), 'same_median': round(float(np.median(same)), 3), 'other_median': round(float(np.median(other)), 3)}
    print(json.dumps({'asset': asset, 'size': size, 'picks': len(picks), 'report': report}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    mode, asset, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
    (save_extract if mode == 'extract' else oracle)(asset, size)
