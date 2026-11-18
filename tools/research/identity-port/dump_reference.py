"""把冻结设计（r3 之后）在开发集上的输入、中间量与最终编号导出成对拍基准，供 App 内 TypeScript 移植逐格核对。

只读开发集（studio-05/10/06、case1、case3）与 studio-08；不读验证集、封存集。不改研究代码与任何研究结果文件。
流程与 t1_sealed_runner.run_asset 相同，唯一可换的是外观模式与检测尺寸（--grid / --size）：
手机端没有 OSNet，用颜色描述子（grid = colour-t60-ax-l60），检测输入 960。

python dump_reference.py [--assets a,b] [--size 960] [--grid colour-t60-ax-l60] [--out DIR] [--table]
  -> <out>/<asset>.json（输入 + 期望输出）、<out>/<asset>.hist.bin（float32 LE，每个带颜色描述子的检测 3 + 408 个数）
     expected 另含：
       precheck    预检量（同一外观模式与尺寸）：S / pairs / margins 按 calib.py 第 2 部分的定义、C / U / X 按 calib2.py 的定义（全部 10 Hz 帧），
                   在本文件内重算，不运行 calib.py（它会读验证集与封存集）
       cut_check   一致性切分逐链的 2 s 窗 z、触发段与切点（variant1 的 checked，去掉真值相关字段）
       forced_cut  同一流程但把切分触发门限放宽到 FORCED_CUT（只为让切分 → 重跑这条路径有对拍数据；不是冻结设计的结果，不计分）
  --table：另跑 osnet / colour × 960 / 1280 四格，只输出开发集计分对照（不写基准文件）
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
RUN = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking' / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import t1_sealed_runner as sr  # noqa: E402
import t1_anchor_combo_r2 as r2  # noqa: E402
import t1_anchor_combo_r3 as r3  # noqa: E402
import t1_anchor_combo_r3s as r3s  # noqa: E402
import t1_anchor_sim as sim  # noqa: E402
import t1_colour as tcol  # noqa: E402
import t1_lock as tl  # noqa: E402
import t1_score as base  # noqa: E402

ti = sim.ti
# 只用于 forced_cut 对拍：冻结门限是 za_max 0 / zo_min 0.5 / min_windows 2，开发集上一刀都不切，切分路径没有对拍数据
FORCED_CUT = dict(za_max=0.5, zo_min=0.2, min_windows=2)
ALLOWED = ['studio-05', 'studio-10', 'studio-06', 'studio-08', 'case1', 'case3']
VAR = 'r3-on'


def plan_assets():
    rows = {a['asset_id']: a for a in base.read(RUN / 'PLAN.json')['assets']}
    return {a: rows[a] for a in ALLOWED}


def raw_inputs(asset_row, size):
    """与 ti.load_t1_cache 相同的读取顺序，但保留 prepare_frames 之前的原始检测与颜色描述子。"""
    reuse = asset_row.get('reuse')
    det_path = (Path(reuse['features_dir']) if reuse else RUN / 'features') / f"{asset_row['asset_id']}-{size}.json"
    data = base.read(det_path)
    by_index = {f['frame_index']: f for f in data['frames']}
    schedule = base.read(asset_row['schedule_path'])['frames']
    raw = [dict(frame_index=s['frame_index'], pts=s['pts'], detections=(by_index.get(s['frame_index']) or {}).get('detections', []))
           for s in schedule]
    colour_path = RUN / 'colour' / f"{asset_row['asset_id']}-{size}.npz"
    colour = tcol.load_colour(colour_path) if colour_path.exists() else {}
    return raw, colour


def run_flow(asset_row, size, grid_name, lock):
    P = dict(ti.DEFAULTS)
    grid = next(g for g in ti.GRID if g['name'] == grid_name)
    raw, colour = raw_inputs(asset_row, size)
    frames = ti.prepare_frames(raw, colour, P)
    tracks, _track_of = ti.build_tracklets(frames, P)
    calibration, cal_counts = ti.calibrate(frames, tracks, P)
    app = ti.Appearance(calibration, grid['mode'], P['alpha'], P['topq'], P['min_samples'])
    rows = [dict(frame_index=frames[p]['frame_index'], pts=frames[p]['pts'], bbox=[float(v) for v in frames[p]['dets'][n]['bbox']], track=t, ref=(p, n))
            for t, refs in enumerate(tracks) for p, n in refs]
    state = dict(frames=frames, app=app, P=P, grid=grid, rows=rows)
    truth = base.load_truth(asset_row)
    ctx = sr.make_ctx(asset_row, truth, state)
    candidates = [float(c['pts']) for c in sorted(truth['checkpoints'], key=lambda c: float(c['pts']))]
    times = sr.select_anchor_times(rows, candidates, truth['image_size'], ctx['K'], ctx['hz'])
    anchors = sr.anchor_indices_for(truth, times)
    p0 = sim.propagate_pieces(rows, truth, anchors, sr.NO_CONT, ctx['mh'])
    selections = r3s.anchor_selections(rows, p0['anchor_times'], p0['anchor_labels'])
    state2, info = r3s.seeded_state(ctx, selections)
    ctx2 = dict(ctx, state=state2)
    reclaim = dict(lock['reclaim']['params'])
    base_res = r2.run_set(ctx2, anchors, reclaim)
    rows_v1, cuts, skipped, _checked = r3.variant1(ctx2, base_res, anchors)
    frozen = r2.run_set(ctx2, anchors, reclaim, rows=rows_v1) if cuts else base_res
    final_rows = rows_v1 if cuts else state2['rows']
    forced = forced_cut_flow(ctx2, base_res, anchors, reclaim, state2['rows'])
    return dict(rows=rows, app=app, checked=_checked, forced=forced,
                P=P, grid=grid, raw=raw, colour=colour, frames=frames, tracks=tracks, calibration=calibration, cal_counts=cal_counts,
                truth=truth, ctx=ctx, candidates=candidates, times=times, anchors=anchors, p0=p0, selections=selections,
                seeded_rows=state2['rows'], info=info, reclaim=reclaim, base_res=base_res, cuts=cuts, skipped=skipped,
                frozen=frozen, final_rows=final_rows)


def forced_cut_flow(ctx2, base_res, anchors, reclaim, seeded_rows):
    """放宽触发门限再跑 variant1 → run_set（运行期替换 r3.trigger_runs 的门限参数，研究文件不改；跑完恢复）。"""
    original = r3.trigger_runs
    r3.trigger_runs = lambda windows, anchor_times=(): original(windows, anchor_times, **FORCED_CUT)
    try:
        rows_v1, cuts, skipped, checked = r3.variant1(ctx2, base_res, anchors)
    finally:
        r3.trigger_runs = original
    res = r2.run_set(ctx2, anchors, reclaim, rows=rows_v1) if cuts else base_res
    return dict(cuts=cuts, skipped=skipped, checked=checked, res=res, rows=rows_v1 if cuts else seeded_rows)


def cuts_out(cuts):
    return [{k: c[k] for k in ('chain', 'label', 'anchor_s', 'cut_s', 'side', 'new_tracks')} for c in cuts]


def checked_out(checked):
    return {str(t): {'anchor': [float(x['anchor'][0]), int(x['anchor'][1])],
                     'windows': [[float(w['start']), float(w['end']), w['z_anchor'], w['z_other']] for w in x['windows']],
                     'runs': [[float(a), float(b)] for a, b in x['runs']], 'cuts': [float(c) for c in x['cuts']]}
            for t, x in sorted(checked.items())}


def precheck(r):
    """calib2.stats（全部帧）与 calib.py 第 2 部分（留一锚点的服装可分度），用本次流程的外观模式与检测尺寸重算。"""
    from collections import defaultdict
    frames, rows, P, app, K, numbers = r['frames'], r['rows'], r['P'], r['app'], r['ctx']['K'], r['ctx']['numbers']
    C, U, X = [], [], []
    for f in frames:
        boxes = [[float(v) for v in d['bbox']] for d in f['dets']]
        k = len(boxes)
        if k:
            c = 0
            for i, b in enumerate(boxes):
                cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
                if any(o[0] <= cx <= o[2] and o[1] <= cy <= o[3] for j, o in enumerate(boxes) if j != i):
                    c += 1
            C.append(c / k)
        U.append(max(0, K - k) / K)
        X.append(max(0, k - K) / K)
    p0 = r['p0']
    by_track = defaultdict(list)
    for row in rows:
        by_track[row['track']].append(row)
    refs = {}
    for i, (at, lab) in enumerate(zip(p0['anchor_times'], p0['anchor_labels'])):
        for t, d in lab.items():
            refs[(i, int(d))] = [row['ref'] for row in by_track[t] if abs(row['pts'] - at) <= 2.0 + 1e-9]
    margins = []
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
        margins.append(float(z_self - max(others)))
    return {'S': float(np.percentile(margins, 10)) if margins else None, 'pairs': len(margins), 'margins': margins,
            'C': float(np.mean(C)) if C else None, 'U': float(np.mean(U)) if U else None, 'X': float(np.mean(X)) if X else None,
            'frames': len(frames)}


def window_of(windows, pts):
    for w, (lo, hi, _kf, _kb) in enumerate(windows):
        if lo <= pts and (pts < hi or w == len(windows) - 1):
            return w
    return None


def row_labels(res, rows):
    pieces, labels, source = res['pieces'], res[VAR]['labels'], res[VAR]['source']
    out = []
    for r in rows:
        w = window_of(pieces['windows'], float(r['pts']))
        pid = pieces['pid_of'].get((w, r['track'])) if w is not None else None
        d = labels.get(pid) if pid is not None else None
        out.append([int(r['ref'][0]), int(r['ref'][1]), None if d is None else int(d), None if d is None else source.get(pid)])
    return sorted(out, key=lambda x: (x[0], x[1]))


def piece_table(res):
    """{pid: [窗口, 链, 起, 止]} 与各阶段编号，便于移植时逐阶段定位差异。"""
    pieces, det = res['pieces'], res['detail']
    track = {pid: (w, t) for (w, t), pid in pieces['pid_of'].items()}
    return {
        'pieces': {str(pid): [int(track[pid][0]), int(track[pid][1]), float(e['start']), float(e['end'])] for pid, e in sorted(det['extents'].items())},
        'hard': {str(p): int(d) for p, d in sorted(det['labeled'].items())},
        'conflicts': sorted(int(p) for p in det['conflicts']),
        'candidates': [int(p) for p in det['cand_ids']],
        'mask': sorted([int(det['cand_ids'][c]), int(k)] for c, k in det['mask']),
        'z': {str(p): z for p, z in sorted(det['z_of'].items())},
        'appearance': {str(p): int(d) for p, d in sorted(det['cand_assignment'].items())},
        'second_claim': [{'chain': int(r['chain']), 'number': int(r['number']), 'rule': int(r['rule_no']), 'iteration': int(r['iteration'])}
                         for r in res[VAR]['records']],
        'labels': {str(p): int(d) for p, d in sorted(res[VAR]['labels'].items())},
    }


def clicks_of(truth, anchors):
    cps = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    out = []
    for i in anchors:
        cp = cps[i]
        points = []
        for d, entry in sorted(cp['dancers'].items(), key=lambda kv: int(kv[0])):
            if entry.get('state') == 'visible' and entry.get('point_xy_norm'):
                points.append({'dancer': int(d), 'x': float(entry['point_xy_norm'][0]), 'y': float(entry['point_xy_norm'][1])})
        out.append({'pts': float(cp['pts']), 'points': points})
    return out


def write_fixture(asset, size, r, out_dir):
    hist_rows, frames_out = [], []
    for raw in r['raw']:
        dets = []
        for j, d in enumerate(raw['detections']):
            hv = r['colour'].get((raw['frame_index'], j))
            h = -1
            if hv is not None:
                h = len(hist_rows)
                hist_rows.append(np.concatenate([np.asarray(hv[1], dtype=np.float32), np.asarray(hv[0], dtype=np.float32).reshape(-1)]))
            dets.append({'bbox': [float(v) for v in d['bbox']], 'score': float(d['score']), 'h': h})
        frames_out.append({'frame_index': int(raw['frame_index']), 'pts': float(raw['pts']), 'dets': dets})
    hist = np.stack(hist_rows).astype('<f4') if hist_rows else np.zeros((0, 3 + 3 * tcol.DIM), dtype='<f4')
    (out_dir / f'{asset}.hist.bin').write_bytes(hist.tobytes())
    truth, ctx = r['truth'], r['ctx']
    counts = r['frozen'][VAR]['counts']
    fixture = {
        'schema': 'choreostage-identity-port-reference-v1', 'asset': asset, 'size': size, 'grid': r['grid'], 'P': r['P'], 'reclaim': r['reclaim'],
        'K': ctx['K'], 'image_size': [float(v) for v in truth['image_size']], 'hz': ctx['hz'], 'candidates': r['candidates'],
        'hist': {'file': f'{asset}.hist.bin', 'rows': int(hist.shape[0]), 'width': int(hist.shape[1]), 'layout': 'valid[3], hist[3][136]'},
        'frames': frames_out, 'clicks': clicks_of(truth, r['anchors']),
        'expected': {
            'prepared': [[[int(d['index']), bool(d['overlapped']), bool(d['clean'])] for d in f['dets']] for f in r['frames']],
            'tracklets': [[[int(p), int(n)] for p, n in refs] for refs in r['tracks']],
            'calibration': {m: [float(v) for v in pair] for m, pair in r['calibration'].items()}, 'calibration_counts': r['cal_counts'],
            'median_height': float(ctx['mh']), 'anchor_times': [float(t) for t in r['times']],
            'anchor_frame_times': [float(t) for t in r['p0']['anchor_times']],
            'anchor_labels': [{str(t): int(d) for t, d in lab.items()} for lab in r['p0']['anchor_labels']],
            'selections': r['selections'], 'seeded': r['info'],
            'chains': chains_of(r['seeded_rows']), 'base': piece_table(r['base_res']),
            'cuts': [{k: c[k] for k in ('chain', 'label', 'anchor_s', 'cut_s', 'side', 'new_tracks')} for c in r['cuts']],
            'cut_check_skipped': [int(t) for t in r['skipped']],
            'final_chains': chains_of(r['final_rows']), 'final': piece_table(r['frozen']),
            'row_labels': row_labels(r['frozen'], r['final_rows']),
            'precheck': precheck(r), 'cut_check': checked_out(r['checked']),
            'forced_cut': {'params': FORCED_CUT, 'cuts': cuts_out(r['forced']['cuts']),
                           'cut_check_skipped': [int(t) for t in r['forced']['skipped']],
                           'cut_check': checked_out(r['forced']['checked']),
                           'final_chains': chains_of(r['forced']['rows']), 'final': piece_table(r['forced']['res']),
                           'row_labels': row_labels(r['forced']['res'], r['forced']['rows'])},
            'score': {k: counts[k] for k in ('correct', 'errors', 'missing', 'overlap', 'cells')},
        },
    }
    (out_dir / f'{asset}.json').write_text(json.dumps(sim.rnd(fixture) if False else fixture, ensure_ascii=False, default=_jsonable) + '\n',
                                            encoding='utf-8', newline='\n')
    return counts


def chains_of(rows):
    out = {}
    for r in rows:
        out.setdefault(int(r['track']), []).append([int(r['ref'][0]), int(r['ref'][1])])
    return [sorted(out[t]) for t in sorted(out)]


def _jsonable(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    raise TypeError(type(o))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--assets', default=','.join(ALLOWED))
    ap.add_argument('--size', type=int, default=960)
    ap.add_argument('--grid', default='colour-t60-ax-l60')
    ap.add_argument('--out', default=str(ROOT / '.tmp-tests' / 'identity-port' / 'fixtures'))
    ap.add_argument('--table', action='store_true')
    args = ap.parse_args()
    assets = [a for a in args.assets.split(',') if a]
    if any(a not in ALLOWED for a in assets):
        raise SystemExit(f'只允许开发集与 studio-08：{ALLOWED}')
    lock = sim.read(tl.LOCK)
    rows = plan_assets()
    if args.table:
        table = {}
        for grid in ('osnet-t60-ax-l60', 'colour-t60-ax-l60'):
            for size in (1280, 960):
                for a in assets:
                    c = run_flow(rows[a], size, grid, lock)['frozen'][VAR]['counts']
                    table.setdefault(f'{grid}@{size}', {})[a] = {k: c[k] for k in ('correct', 'errors', 'missing', 'overlap', 'cells')}
                    print(grid, size, a, table[f'{grid}@{size}'][a], flush=True)
        out = Path(args.out)
        out.mkdir(parents=True, exist_ok=True)
        (out / 'dev_table.json').write_text(json.dumps(table, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
        return
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for a in assets:
        r = run_flow(rows[a], args.size, args.grid, lock)
        c = write_fixture(a, args.size, r, out)
        print(a, args.size, args.grid, 'anchors', r['times'], 'cuts', len(r['cuts']), 'forced cuts', len(r['forced']['cuts']),
              {k: c[k] for k in ('correct', 'errors', 'missing', 'overlap', 'cells')}, flush=True)


if __name__ == '__main__':
    main()
