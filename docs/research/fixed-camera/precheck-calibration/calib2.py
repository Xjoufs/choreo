"""无真值遮挡/人数代理（只读 1280 检测缓存）：
C = 框中心落在另一个框内的框占比（代理 multi_box）；U = max(0, K−框数)/K 的均值（代理 shared_box/no_box）；X = max(0, 框数−K)/K 的均值（多余的人）。
按 10 Hz 全部帧算，另给只按 5 s 检查点算的版本。"""
import json, sys
from pathlib import Path
import numpy as np
RUN = Path(r"C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\t1-matrix-20261104")
sys.path.insert(0, str(RUN))
import t1_anchor_sim as sim
ti = sim.ti
sealed_plan = sim.read(RUN.parent / 't1-sealed-20261109' / 'ACCEPT_PLAN.json')
prev = json.load(open(sys.argv[1], encoding='utf-8'))
assets = [(a, 'dev') for a in sim.asset_rows()] + [(a, 'sealed') for a in sealed_plan['assets']]
P = dict(ti.DEFAULTS)

def inside(cx, cy, b):
    return b[0] <= cx <= b[2] and b[1] <= cy <= b[3]

def stats(frames, K, pts_filter=None):
    C, U, X, n = [], [], [], 0
    for f in frames:
        if pts_filter is not None and not pts_filter(f['pts']):
            continue
        boxes = [[float(v) for v in d['bbox']] for d in f['dets']]
        k = len(boxes)
        if k:
            c = 0
            for i, b in enumerate(boxes):
                cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
                if any(inside(cx, cy, o) for j, o in enumerate(boxes) if j != i):
                    c += 1
            C.append(c / k)
        U.append(max(0, K - k) / K)
        X.append(max(0, k - K) / K)
        n += 1
    return dict(C=round(float(np.mean(C)), 4) if C else None, U=round(float(np.mean(U)), 4), X=round(float(np.mean(X)), 4), frames=n)

out = {}
for asset, kind in assets:
    a = asset['asset_id']
    K = prev[a]['K']
    frames = ti.load_t1_cache(asset, 1280, P)[0]
    allf = stats(frames, K)
    cps = stats(frames, K, lambda p: abs(p / 5.0 - round(p / 5.0)) < 0.051)
    out[a] = dict(K=K, all=allf, checkpoints=cps, truth_unusable=prev[a]['truth_unusable_rate'], S_p10=prev[a]['S_p10'], S_median=prev[a]['S_median'])
    print(f"{a:10s} K={K:2d} frames={allf['frames']:5d}  C={allf['C']:.3f} U={allf['U']:.3f} X={allf['X']:.3f} | cp: C={cps['C']} U={cps['U']} X={cps['X']} | unusable={prev[a]['truth_unusable_rate']}", flush=True)
Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
