"""预检标定（只读现成检测/特征；不改任何研究代码；不碰结果文件）。
1) 无真值遮挡率 O（锚点时刻 / 全部检查点）vs 真值"锚点不可用率"
2) 服装可分度 S：留一锚点，查询 = 该舞者在该锚点的样本，库 = 其余锚点的样本；裕度 = z(自己) − max z(别人)
"""
import json, sys
from pathlib import Path
from collections import Counter, defaultdict
import numpy as np

RUN = Path(r"C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\t1-matrix-20261104")
sys.path.insert(0, str(RUN))
import t1_anchor_sim as sim
import t1_anchor_combo_diag as dg
import t1_sealed_runner as sr
import t1_anchor_combo_r3 as r3
import t1_lock as tl
import t1_score as base
ti, sm = sim.ti, sim.sm

lock = sim.read(tl.LOCK)
sealed_plan = sim.read(RUN.parent / 't1-sealed-20261109' / 'ACCEPT_PLAN.json')
sealed_anchor = sim.read(RUN / 'analysis' / 'sealed-acceptance' / 'T2_LOCK_SUPPLEMENT_anchor_times.json')
sealed_times = {a: x['anchor_times'] for a, x in (sealed_anchor.get('assets') or sealed_anchor).items()} if 'assets' in sealed_anchor else None
if sealed_times is None:
    sealed_times = {k: v['anchor_times'] for k, v in sealed_anchor.items() if isinstance(v, dict) and 'anchor_times' in v}

assets = [(a, 'dev') for a in sim.asset_rows()] + [(a, 'sealed') for a in sealed_plan['assets']]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('calib_out.json')
results = {}

def boxes_at(rows, pts, hz, image_size):
    pred = sm.convert_row_predictions([dict(frame_index=r['frame_index'], pts=r['pts'], bbox=r['bbox'], track_id=str(r['track'])) for r in rows], image_size, [])
    f = sm.nearest_frame(pred, pts, hz)
    return [p['bbox_px'] for p in f['persons']] if f else []

def overlap_rate(boxes, thr=0.3):
    if len(boxes) < 2:
        return 0.0 if boxes else None
    M = ti.iou_matrix(boxes, boxes); np.fill_diagonal(M, 0.0)
    return float((M.max(axis=1) > thr).mean())

for asset, kind in assets:
    a = asset['asset_id']
    truth = base.load_truth(asset)
    state = sr.base_state(asset, lock)
    ctx = sr.make_ctx(asset, truth, state)
    rows, frames, P, app = state['rows'], state['frames'], state['P'], state['app']
    K, hz, image_size = ctx['K'], ctx['hz'], truth['image_size']
    cps = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    if kind == 'sealed':
        times = sealed_times[a]
        anchors = sr.anchor_indices_for(truth, times)
    else:
        anchors, _ = dg.alt_anchors(rows, truth, K)
        times = [float(cps[i]['pts']) for i in anchors]
    # --- 1) 无真值遮挡率
    o_anchor = [overlap_rate(boxes_at(rows, t, hz, image_size)) for t in times]
    o_all = [overlap_rate(boxes_at(rows, float(c['pts']), hz, image_size)) for c in cps]
    o_all = [x for x in o_all if x is not None]
    # 真值不可用率（全部检查点各当一次锚点，层 1 短轨迹行）
    p_all = sim.propagate_pieces(rows, truth, list(range(len(cps))), r3.NO_CONT, ctx['mh'])
    tot = Counter()
    for c in p_all['per_anchor']:
        tot.update(c)
    visible = sum(tot[k] for k in ('usable', 'no_box', 'multi_box', 'shared_box'))
    unusable = sum(tot[k] for k in ('no_box', 'multi_box', 'shared_box'))
    # --- 2) 服装可分度（留一锚点）
    p0 = sim.propagate_pieces(rows, truth, anchors, r3.NO_CONT, ctx['mh'])
    by_track = defaultdict(list)
    for r in rows:
        by_track[r['track']].append(r)
    refs = {}  # (anchor_i, dancer) -> refs within ±2 s of anchor on that track
    for i, (at, lab) in enumerate(zip(p0['anchor_times'], p0['anchor_labels'])):
        for t, d in lab.items():
            refs[(i, int(d))] = [r['ref'] for r in by_track[t] if abs(r['pts'] - at) <= 2.0 + 1e-9]
    margins, detail = [], []
    numbers = ctx['numbers']
    for (i, d), q in refs.items():
        qs = ti.Samples(frames, q, P['sample_max'])
        gal = {}
        for e in numbers:
            lists = [refs[(j, e)] for (j, ee) in refs if ee == e and j != i and refs[(j, e)]]
            gal[e] = ti.merge_samples(frames, lists, P) if lists else None
        if gal.get(d) is None:
            continue
        z_self = app.z(qs, gal[d])
        others = [app.z(qs, gal[e]) for e in numbers if e != d and gal[e] is not None]
        others = [z for z in others if z is not None]
        if z_self is None or not others:
            continue
        m = float(z_self - max(others))
        margins.append(m)
        detail.append({'anchor': float(p0['anchor_times'][i]), 'dancer': d, 'z_self': round(float(z_self), 3), 'z_best_other': round(float(max(others)), 3), 'margin': round(m, 3)})
    results[a] = {
        'kind': kind, 'K': K, 'duration_s': round(ctx['duration'], 1), 'anchor_times': [float(t) for t in times],
        'O_anchor_mean': None if not [x for x in o_anchor if x is not None] else round(float(np.mean([x for x in o_anchor if x is not None])), 4),
        'O_all_mean': round(float(np.mean(o_all)), 4) if o_all else None,
        'truth_unusable_rate': round(unusable / visible, 4) if visible else None,
        'truth_unusable_parts': dict(tot),
        'S_min': round(min(margins), 3) if margins else None,
        'S_median': round(float(np.median(margins)), 3) if margins else None,
        'S_p10': round(float(np.percentile(margins, 10)), 3) if margins else None,
        'S_neg_share': round(float(np.mean([m < 0 for m in margins])), 3) if margins else None,
        'S_pairs': len(margins), 'S_detail': detail,
    }
    r = results[a]
    print(f"{a:10s} {kind:6s} K={K:2d} dur={r['duration_s']:6.1f} anchors={times} O_anchor={r['O_anchor_mean']} O_all={r['O_all_mean']} unusable={r['truth_unusable_rate']} S_min={r['S_min']} S_p10={r['S_p10']} S_med={r['S_median']} neg={r['S_neg_share']} n={r['S_pairs']}", flush=True)

OUT.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding='utf-8')
print('written', OUT)
