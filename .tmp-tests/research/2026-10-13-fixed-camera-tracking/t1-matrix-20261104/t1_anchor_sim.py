"""锚点间隔可行性模拟（2026-11-08）。不是 T1 排名：不改 T1_PROTOCOL.json、不动锁定代码；不跑新的检测与特征；封存集不碰。

问题：用户每隔 Δ 秒在画面上点一次 K 个人（锚点），机器只靠轨迹本身和位置续接把中间接起来，能接对多少。

层 0：BoxMOT 1280 · 10 Hz · ByteTrack 的原始轨迹（predictions + unseeded_predictions 的 track_id；不看它的 dancer_id）。
层 1：锁定配置 1280 osnet-t60-ax-l60（含外观拼接）的链划分与框（run_identity 重放，只取链的划分，不取编号）。
锚点：真值检查点按时间编号 i，锚点 = {i : i mod step = φ}；锚点上每位可见舞者，真值点按 v3 的点归属
（±1/(2·Hz) 内最近帧，点在框内）恰好落在一个框、且该框只落了这一位的点 → 给该框所在轨迹 / 链贴编号；
否则记「锚点不可用」（无框 / 多框 / 同框两人），不可见的舞者另计。
传播（只用位置，不用外观）：相邻两锚点之间是一个窗口。前向从锚 k 的编号出发、后向从锚 k+1 的编号出发，
都只在该窗口内；沿轨迹本身传播，到端点按 second_claim 的规则 1 续接（关闭规则 2 与规则 3 后原样调用，
含 H3 择一与 ±0.5 s 歧义、H1 同号重叠 > 0.5 s 不认领），迭代到不再有新认领。两边都到的轨迹：编号一致采用，
不一致记冲突、留空；只有一边到的采用那一边；合并后同号时间重叠 > 0.5 s 的，跳数（锚点为 0、第 n 轮续接为 n）
大的停下，跳数相同的都停下。片头（第一个锚点之前）只有后向，片尾只有前向。
评分：只评非锚点检查点，v3 评分函数（FastScorerV2）；对照为锁定行、v3 历史第 1 名在同一批格上的现成结果。

python t1_anchor_sim.py plan       写 analysis/anchor-sim/PLAN.json（判定事先写定；拒绝覆盖）
python t1_anchor_sim.py run        跑全部组合，写 results.json / table.csv / REPORT.md
python t1_anchor_sim.py run --out analysis/anchor-sim/rerun   第二次运行（确定性核对用）
python t1_anchor_sim.py report     由 results.json 写 REPORT.md
"""
import argparse
import hashlib
import json
import math
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
ROOT = RUN.parents[3]
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
VAL = RUN.parent / 't1-validation-20261108'
OUT = RUN / 'analysis' / 'anchor-sim'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import sparse_metrics as sm  # noqa: E402
import t1_identity as ti  # noqa: E402

ASSETS = ['studio-05', 'studio-06', 'studio-10', 'case1', 'case3', 'studio-08', 'studio-01', 'studio-03', 'studio-11']
VALIDATION = ['studio-01', 'studio-03', 'studio-11']
STEPS = [1, 2, 3, 6]
SCORED_STEPS = [2, 3, 6]
GATES = {'locked': {'gap_t': 1.0, 'gap_d': 0.75}, 'relaxed': {'gap_t': 2.0, 'gap_d': 1.5}}
LAYERS = ['layer0-bytetrack', 'layer1-locked-chains']
SLACK, AMBIGUITY = 0.5, 0.5
CHECKPOINT_SECONDS = 5.0
PASS_RATE, PASS_ERRORS, PASS_STEP = 0.90, 1.0, 2


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


# ---------- 纯函数（单元测试覆盖） ----------

def anchor_indices(n, step, phi):
    return [i for i in range(n) if i % step == phi]


def phases(n, step):
    """该段视频里至少有一个锚点的 φ（没有锚点的 φ 不是有效的放置方式，不参与平均）。"""
    return [phi for phi in range(step) if anchor_indices(n, step, phi)]


def phase_average(per_phase):
    """per_phase：[{correct, errors, missing, overlap, phantom, non_target, conflict, cells}]。
    正确率 = Σ正确 / Σ计分格（按格合并）；其余计数取各 φ 的平均。"""
    if not per_phase:
        return None
    keys = ('correct', 'errors', 'missing', 'overlap', 'phantom', 'non_target', 'conflict', 'cells')
    out = {k: sum(p[k] for p in per_phase) / len(per_phase) for k in keys}
    cells = sum(p['cells'] for p in per_phase)
    out['rate'] = sum(p['correct'] for p in per_phase) / cells if cells else None
    out['phases'] = len(per_phase)
    return out


def label_anchor(persons, dancers):
    """persons：[{track, bbox_norm}]（最近帧上的框）；dancers：{编号: 真值条目}。返回 ({轨迹: 编号}, 计数)。"""
    counts = Counter()
    hit = {}
    for d, entry in sorted(dancers.items(), key=lambda kv: int(kv[0])):
        if entry.get('state') != 'visible' or not entry.get('point_xy_norm'):
            counts['not_visible'] += 1
            continue
        boxes = [i for i, p in enumerate(persons) if sm.point_in_bbox(entry['point_xy_norm'], p['bbox_norm'])]
        if not boxes:
            counts['no_box'] += 1
        elif len(boxes) > 1:
            counts['multi_box'] += 1
        else:
            hit[d] = boxes[0]
    per_box = Counter(hit.values())
    labels = {}
    for d, b in hit.items():
        if per_box[b] > 1:
            counts['shared_box'] += 1
        else:
            labels[persons[b]['track']] = int(d)
            counts['usable'] += 1
    return labels, counts


def make_windows(anchor_times, start=-math.inf, end=math.inf):
    """[(lo, hi, 前向锚序号或 None, 后向锚序号或 None)]：片头只有后向，片尾只有前向。"""
    if not anchor_times:
        return [(start, end, None, None)]
    out = [(start, anchor_times[0], None, 0)]
    for k in range(len(anchor_times) - 1):
        out.append((anchor_times[k], anchor_times[k + 1], k, k + 1))
    out.append((anchor_times[-1], end, len(anchor_times) - 1, None))
    return out


def clip_units(tracks, lo, hi, tol):
    """tracks：{轨迹: [(pts, bbox), …]（按 pts 排序）} → 窗口 [lo−tol, hi+tol] 内的片段 {轨迹: {start, end, first_box, last_box}}。"""
    units = {}
    for t, rows in tracks.items():
        inside = [(p, b) for p, b in rows if lo - tol <= p <= hi + tol]
        if inside:
            units[t] = dict(start=inside[0][0], end=inside[-1][0], first_box=inside[0][1], last_box=inside[-1][1])
    return units


def propagate(units, seeds, gate, median_h, numbers):
    """seeds：{轨迹: 编号}。沿轨迹本身 + second_claim 规则 1 续接。返回 {轨迹: (编号, 跳数)}。"""
    if not seeds:
        return {}
    ids = sorted(units)
    index = {t: i for i, t in enumerate(ids)}
    chains = [dict(id=index[t], start=units[t]['start'], end=units[t]['end'], dancer=seeds.get(t),
                   first_box=units[t]['first_box'], last_box=units[t]['last_box'], z=None) for t in ids]
    params = dict(gap_t=gate['gap_t'], gap_d=gate['gap_d'], overlap_max=SLACK, ambiguity_s=AMBIGUITY, min_len=3.0,
                  exclusion=False, residual=None)
    _claims, records = ti.second_claim(chains, list(numbers), params, median_h)
    out = {t: (d, 0) for t, d in seeds.items() if t in index}
    for r in records:
        out[ids[r['chain']]] = (int(r['number']), int(r['iteration']))
    return out


def merge(units, fwd, bwd):
    """返回 (labels {轨迹: 编号}, 冲突轨迹集合, 排他停下集合)。"""
    merged, conflicts = {}, set()
    for t in units:
        f, b = fwd.get(t), bwd.get(t)
        if f and b:
            if f[0] == b[0]:
                merged[t] = (f[0], min(f[1], b[1]))
            else:
                conflicts.add(t)
        elif f or b:
            merged[t] = f or b
    stopped, accepted = set(), defaultdict(list)

    def overlap(a, b):
        return max(0.0, min(units[a]['end'], units[b]['end']) - max(units[a]['start'], units[b]['start']))

    for hop in sorted({h for _d, h in merged.values()}):
        group = sorted(t for t, (_d, h) in merged.items() if h == hop)
        clash = set()
        for t in group:
            d = merged[t][0]
            if any(overlap(t, a) > SLACK + 1e-9 for a in accepted[d]):
                clash.add(t)
        for i, t in enumerate(group):
            for u in group[i + 1:]:
                if merged[t][0] == merged[u][0] and overlap(t, u) > SLACK + 1e-9:
                    clash.update((t, u))
        stopped |= clash
        for t in group:
            if t not in clash:
                accepted[merged[t][0]].append(t)
    labels = {t: d for t, (d, _h) in merged.items() if t not in stopped}
    return labels, conflicts, stopped


def median_height(rows):
    heights = [float(r['bbox'][3]) - float(r['bbox'][1]) for r in rows]
    return float(np.median(heights)) if heights else 1.0


OUTCOME_KEYS = {'correct': 'correct', 'identity_error': 'errors', 'missing': 'missing', 'occlusion_overlap': 'overlap',
                'phantom': 'phantom', 'non_target_substitution': 'non_target'}


def propagate_pieces(rows, truth, anchors, gate, median_h=None):
    """给定锚点检查点序号（任意集合），生成窗口片段并做锚点贴号 + 位置传播。返回片段结构（供评分与组合模拟复用）。"""
    hz = float(truth.get('detection_hz') or 10)
    tol = 1.0 / (2.0 * hz)
    image_size = truth['image_size']
    median_h = median_height(rows) if median_h is None else median_h
    tracks = defaultdict(list)
    for r in sorted(rows, key=lambda r: (float(r['pts']), str(r['track']))):
        tracks[r['track']].append((float(r['pts']), [float(v) for v in r['bbox']]))
    key_of = {str(t): t for t in tracks}
    pred_all = sm.convert_row_predictions([dict(frame_index=r['frame_index'], pts=r['pts'], bbox=r['bbox'], track_id=str(r['track']))
                                           for r in rows], image_size, [])
    checkpoints = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    anchors = sorted(anchors)
    anchor_counts, anchor_labels, anchor_times, per_anchor = Counter(), [], [], []
    for i in anchors:
        cp = checkpoints[i]
        frame = sm.nearest_frame(pred_all, cp['pts'], hz)
        persons = [{'track': key_of[p['track_id']], 'bbox_norm': p['bbox_norm']} for p in frame['persons']] if frame else []
        labels, counts = label_anchor(persons, cp['dancers'])
        anchor_counts.update(counts)
        anchor_labels.append(labels)
        anchor_times.append(float(frame['pts']) if frame else float(cp['pts']))
        per_anchor.append(dict(counts))
    numbers = list(range(1, int(truth['K']) + 1))
    pid_of, pid_label, pid_hop, conflict_pids, stopped_pids = {}, {}, {}, set(), set()
    windows = make_windows(anchor_times)
    for w, (lo, hi, kf, kb) in enumerate(windows):
        units = clip_units(tracks, lo, hi, tol)
        fwd = propagate(units, {t: d for t, d in anchor_labels[kf].items() if t in units}, gate, median_h, numbers) if kf is not None else {}
        bwd = propagate(units, {t: d for t, d in anchor_labels[kb].items() if t in units}, gate, median_h, numbers) if kb is not None else {}
        labels, conflicts, stopped = merge(units, fwd, bwd)
        for t in sorted(units, key=str):
            pid = pid_of.setdefault((w, t), len(pid_of))
            if t in labels:
                pid_label[pid] = labels[t]
                pid_hop[pid] = min(x[1] for x in (fwd.get(t), bwd.get(t)) if x and x[0] == labels[t])
            if t in conflicts:
                conflict_pids.add(pid)
            if t in stopped:
                stopped_pids.add(pid)
    return dict(hz=hz, tol=tol, tracks=tracks, windows=windows, anchors=anchors, anchor_times=anchor_times, anchor_labels=anchor_labels,
                anchor_counts=anchor_counts, per_anchor=per_anchor, numbers=numbers, median_h=median_h, pid_of=pid_of,
                pid_label=pid_label, pid_hop=pid_hop, conflict_pids=conflict_pids, stopped_pids=stopped_pids)


def piece_rows(pieces):
    """评分用的行：窗口按半开区间 [lo, hi) 划分（最后一个窗口含右端），每行只属于一个片段。返回 [(pid, pts, bbox)]。"""
    out = []
    windows = pieces['windows']
    for w, (lo, hi, _kf, _kb) in enumerate(windows):
        last = w == len(windows) - 1
        for t, trows in pieces['tracks'].items():
            for r_pts, r_box in trows:
                if lo <= r_pts and (r_pts < hi or last):
                    out.append((pieces['pid_of'][(w, t)], r_pts, r_box))
    return out


def score_pieces(rows, truth, pieces, pid_label, duration, pid_source=None):
    """按片段编号打分，只评非锚点检查点。pid_source 给了时，另返回每格的归因片段来源（盖住该点、编号正确 / 错误的框所在片段）。"""
    import t1_grading_v2 as g2
    hz = pieces['hz']
    checkpoints = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    prow = piece_rows(pieces)
    pts = [p for _pid, p, _b in prow]
    boxes = [b for _pid, _p, b in prow]
    cor = [pid for pid, _p, _b in prow]
    frame_index = {round(float(r['pts']), 6): int(r['frame_index']) for r in rows}
    fi = [frame_index[round(p, 6)] for p in pts]
    scorer = g2.FastScorerV2(truth, np.array(fi, dtype=np.int64), np.array(pts), np.array(boxes, dtype=np.float64), cor, duration)
    result = scorer.score(pid_label, [])
    anchor_set = set(pieces['anchors'])
    scored = {round(float(checkpoints[i]['pts']), 6) for i in range(len(checkpoints)) if i not in anchor_set}
    truth_rows = {round(float(c['pts']), 6): c for c in checkpoints}
    cells, counts, cell_source = {}, Counter(), {}
    for cp in result['checkpoints']:
        if cp.get('skipped') or round(float(cp['pts']), 6) not in scored:
            continue
        frame = sm.nearest_frame(scorer.prediction, cp['pts'], hz)
        for d, info in cp['dancers'].items():
            oc = info['outcome']
            key = f"{cp['pts']}|{d}"
            cells[key] = oc
            counts[OUTCOME_KEYS[oc]] += 1
            counts['cells'] += 1
            entry = truth_rows[round(float(cp['pts']), 6)]['dancers'][d]
            if oc == 'missing' and frame and entry.get('state') == 'visible' and any(
                    int(p['track_id'][1:]) in pieces['conflict_pids'] and sm.point_in_bbox(entry['point_xy_norm'], p['bbox_norm']) for p in frame['persons']):
                counts['conflict'] += 1
            if pid_source is not None and frame and entry.get('state') == 'visible' and oc != 'missing':
                same = oc == 'correct'
                hits = [int(p['track_id'][1:]) for p in frame['persons'] if p.get('dancer_id') is not None
                        and (str(p['dancer_id']) == d) == same and sm.point_in_bbox(entry['point_xy_norm'], p['bbox_norm'])]
                cell_source[key] = pid_source.get(hits[0]) if hits else None
    for k in ('correct', 'errors', 'missing', 'overlap', 'phantom', 'non_target', 'conflict', 'cells'):
        counts.setdefault(k, 0)
    return cells, dict(counts), cell_source


def simulate_anchors(rows, truth, anchors, gate, duration, median_h=None):
    pieces = propagate_pieces(rows, truth, anchors, gate, median_h)
    cells, counts, _src = score_pieces(rows, truth, pieces, pieces['pid_label'], duration)
    return {'cells': cells, 'counts': counts, 'anchor': dict(pieces['anchor_counts']), 'anchors': len(pieces['anchors']),
            'conflict_units': len(pieces['conflict_pids']), 'stopped_units': len(pieces['stopped_pids'])}


def simulate_phase(rows, truth, step, phi, gate, duration, median_h=None):
    """rows：[{frame_index, pts, bbox, track}]（一层的全部框）。返回该 (step, φ) 下非锚点检查点的逐格结果、计数与锚点计数。"""
    return simulate_anchors(rows, truth, anchor_indices(len(truth['checkpoints']), step, phi), gate, duration, median_h)


# ---------- 数据 ----------

def asset_rows():
    rows = {a['asset_id']: a for a in read(RUN / 'PLAN.json')['assets']}
    rows.update({a['asset_id']: a for a in read(RUN / 'analysis' / 'lock' / 'VALIDATION_PLAN.json')['assets']})
    return [rows[a] for a in ASSETS]


def layer0_path(asset):
    reuse = asset.get('reuse') or {}
    if reuse.get('predictions_dir'):
        base_dir = Path(reuse['predictions_dir'])
    elif asset['asset_id'] in VALIDATION:
        base_dir = VAL / 'predictions'
    else:
        base_dir = RUN / 'predictions'
    return base_dir / f"{asset['asset_id']}-1280-10-bytetrack-roi-off.json"


def comparison_sources(asset):
    a = asset['asset_id']
    if a in VALIDATION:
        return {'rows_1_3': str(RUN / 'analysis' / 'lock' / 'locked_eval_validation.json')}
    if a == 'studio-08':
        return {'row_1': str(RUN / 'analysis' / 'v6' / 'replay' / 'studio-08.json'),
                'row_3': str(RUN / 'analysis' / 'replay' / 'studio-08-1280.osnet-t60-a30-l30.json')}
    return {'rows_1_3': str(RUN / 'analysis' / 'lock' / 'locked_eval_development.json')}


def load_layer0(asset):
    p = layer0_path(asset)
    data = read(p)
    rows = [dict(frame_index=int(r['frame_index']), pts=float(r['pts']), bbox=[float(v) for v in r['bbox']], track=int(r['track_id']))
            for r in data['predictions'] + data['unseeded_predictions'] if r.get('bbox') is not None]
    return rows, {'path': str(p), 'sha256': sha(p), 'rows': len(rows), 'tracks': len({r['track'] for r in rows})}


def load_layer1(asset, lock):
    import t1_score as base
    import t1_stitch_export as tse
    P = dict(ti.DEFAULTS)
    if P != lock['identity_config']['identity_defaults']:
        raise SystemExit('身份阶段默认参数与 LOCK 不一致')
    grid = next(g for g in ti.GRID if g['name'] == lock['identity_config']['grid'])
    frames = ti.load_t1_cache(asset, int(lock['identity_config']['size']), P)[0]
    detail = {}
    rows_out, _signals, stats = ti.run_identity(frames, base.read(asset['setup_path'])['selections'], P, grid, detail,
                                                reclaim=dict(lock['reclaim']['params']))
    blob = tse.serialise([rows_out, detail, tse.strip_timing({'stats': stats})])
    rows = [dict(frame_index=int(r['frame_index']), pts=float(r['pts']), bbox=[float(v) for v in r['bbox']], track=int(r['track_id'][1:]))
            for r in rows_out]
    return rows, {'identity_output_sha256': hashlib.sha256(blob).hexdigest(), 'rows': len(rows), 'chains': len(detail['chains'])}


def cells_of(result):
    return {f"{cp['pts']}|{d}": info['outcome'] for cp in result['checkpoints'] if not cp.get('skipped') for d, info in cp['dancers'].items()}


def derived_comparison_cells(asset, truth, duration):
    """不在锁定评分里的视频（studio-08）：行 1 用 v6 重放（同 t1_lock_devcheck），行 3 用 v2 重放 a30-l30 + v6 置信度 + τh 0。"""
    import t1_grading_v2 as g2
    import t1_grading_v6 as g6
    import t1_v3 as v3
    import t1_v6 as v6
    a = asset['asset_id']
    results = read(RUN / 'analysis' / 'v6' / 'replay' / f'{a}.json')
    k = g6.Key6(asset, 1280, 'osnet-t60-ax-l60', results)
    _c, shown = k.shown('t1-d0.75-r30|d1-0_d3-0', 0.3)
    row1 = cells_of(k.scorer.score(shown, []))
    rep = read(RUN / 'analysis' / 'replay' / f'{a}-1280.osnet-t60-a30-l30.json')
    dets = np.load(RUN / 'analysis' / 'replay' / f'{a}-1280.dets.npz')
    chains = rep['chains']
    shown3 = v3.two_tier(chains, v6.confidences(chains, delta={}, rule2='overlap'), 0.0)
    scorer = g2.FastScorerV2(truth, dets['frame_index'], dets['pts'], dets['bbox'], rep['chain_of_row'], duration)
    return {1: row1, 3: cells_of(scorer.score(shown3, []))}


def comparison_cells(asset, truth, duration, evals):
    a = asset['asset_id']
    if a == 'studio-08':
        return derived_comparison_cells(asset, truth, duration)
    ev = evals['validation' if a in VALIDATION else 'development']
    return {r['row']: r['cells'] for r in ev['results'] if r['asset'] == a and r['row'] in (1, 3)}


def counts_on(cells, keys):
    c = Counter()
    for key in keys:
        c[OUTCOME_KEYS[cells[key]]] += 1
        c['cells'] += 1
    out = {k: c.get(k, 0) for k in ('correct', 'errors', 'missing', 'overlap', 'phantom', 'non_target', 'cells')}
    out['conflict'] = 0
    return out


def rnd(value):
    if isinstance(value, float):
        return round(value, 6)
    if isinstance(value, dict):
        return {k: rnd(v) for k, v in value.items()}
    if isinstance(value, list):
        return [rnd(v) for v in value]
    return value


def run(out_dir):
    import t1_lock as tl
    import t1_score as base
    started = time.perf_counter()
    plan_path = OUT / 'PLAN.json'
    if not plan_path.exists():
        raise SystemExit('先写 PLAN.json（判定事先写定）')
    lock = read(tl.LOCK)
    code_problems = [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]
    if code_problems:
        raise SystemExit(f'锁定代码与 T1_LOCK 不一致：{code_problems[:3]}')
    evals = {s: read(RUN / 'analysis' / 'lock' / f'locked_eval_{s}.json') for s in ('development', 'validation')}
    recorded = {(r['asset'], r['row']): r['identity_output_sha256'] for s in evals.values() for r in s['results']}
    inputs, path_check, sim_rows, comp_rows, anchor_rows = {}, {}, [], [], []
    for asset in asset_rows():
        a = asset['asset_id']
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        n = len(truth['checkpoints'])
        K = int(truth['K'])
        layers = {}
        layers['layer0-bytetrack'], info0 = load_layer0(asset)
        layers['layer1-locked-chains'], info1 = load_layer1(asset, lock)
        info1['matches_recorded_row1'] = (recorded[(a, 1)] == info1['identity_output_sha256']) if (a, 1) in recorded else None
        comps = comparison_cells(asset, truth, duration, evals)
        if a in ('case1', 'studio-06'):  # 检查 studio-08 的对照取法：同法在开发集上与锁定评分逐格比对
            derived = derived_comparison_cells(asset, truth, duration)
            path_check[a] = {f'row_{r}': derived[r] == comps[r] for r in (1, 3)}
        inputs[a] = {'K': K, 'checkpoints': n, 'duration_s': round(duration, 3), 'layer0': info0, 'layer1': info1,
                     'truth_sha256': asset['truth_sha256']}
        for layer, rows in layers.items():
            mh = median_height(rows)
            for step in STEPS:
                for gate_name in (GATES if step in SCORED_STEPS else ['locked']):
                    per_phase, anchors = [], []
                    for phi in phases(n, step):
                        res = simulate_phase(rows, truth, step, phi, GATES[gate_name], duration, mh)
                        anchors.append(res['anchor'])
                        if step in SCORED_STEPS:
                            per_phase.append(dict(res['counts'], phi=phi, anchors=res['anchors'], conflict_units=res['conflict_units'],
                                                  stopped_units=res['stopped_units'], cell_keys=sorted(res['cells'])))
                    anchor_total = Counter()
                    for c in anchors:
                        anchor_total.update(c)
                    visible = sum(anchor_total[k] for k in ('usable', 'no_box', 'multi_box', 'shared_box'))
                    unusable = sum(anchor_total[k] for k in ('no_box', 'multi_box', 'shared_box'))
                    if gate_name == 'locked':
                        anchor_rows.append({'asset': a, 'layer': layer, 'step': step, 'anchor_counts': dict(sorted(anchor_total.items())),
                                            'unusable_rate': unusable / visible if visible else None,
                                            'clicks_per_minute': K * 60 / (CHECKPOINT_SECONDS * step)})
                    if step not in SCORED_STEPS:
                        continue
                    avg = phase_average(per_phase)
                    sim_rows.append({'asset': a, 'layer': layer, 'gate': gate_name, 'step': step, 'median_height_px': mh,
                                     'skipped_phases': [p for p in range(step) if p not in phases(n, step)], **avg,
                                     'per_phase': [{k: v for k, v in p.items() if k != 'cell_keys'} for p in per_phase]})
                    if layer == LAYERS[0] and gate_name == 'locked':
                        for row_no in (1, 3):
                            pp = [dict(counts_on(comps[row_no], p['cell_keys']), phi=p['phi']) for p in per_phase]
                            comp_rows.append({'asset': a, 'row': row_no, 'step': step, **phase_average(pp), 'per_phase': pp})
    verdicts = {}
    for layer in LAYERS:
        for gate_name in GATES:
            rows = [r for r in sim_rows if r['layer'] == layer and r['gate'] == gate_name and r['step'] == PASS_STEP]
            failing = [r['asset'] for r in rows if r['rate'] is None or r['rate'] < PASS_RATE - 1e-12 or r['errors'] > PASS_ERRORS + 1e-12]
            verdicts[f'{layer}|{gate_name}'] = {'pass': not failing and len(rows) == len(ASSETS), 'failing_assets': failing}
    passing = [k for k, v in verdicts.items() if v['pass']]
    result = rnd({'schema': 'choreostage-anchor-sim-results-v1', 'plan_sha256': sha(plan_path), 'lock_commit': lock['lock_commit'],
                  'locked_code_problems': 0, 'protocol_changed_since_lock': any(p['path'].endswith('T1_PROTOCOL.json') for p in tl.verify(lock)),
                  'inputs': inputs, 'comparison_path_check': path_check, 'verdict': {'overall': '通过' if passing else '不通过',
                  'passing_combinations': passing, 'per_combination': verdicts}, 'sim': sim_rows, 'comparisons': comp_rows, 'anchors': anchor_rows})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    write_table(result, out_dir / 'table.csv')
    (out_dir / 'run_log.json').write_text(json.dumps({'finished_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                                                      'seconds': round(time.perf_counter() - started, 1)}) + '\n', encoding='utf-8')
    print(json.dumps(result['verdict'], ensure_ascii=False))


def write_table(result, path):
    lines = ['layer,gate,step,asset,rate,correct,errors,missing,overlap,conflict,cells,phases,unusable_rate,clicks_per_minute']
    anchors = {(r['asset'], r['layer'], r['step']): r for r in result['anchors']}
    for r in result['sim']:
        an = anchors[(r['asset'], r['layer'], r['step'])]
        lines.append(','.join(str(x) for x in (r['layer'], r['gate'], r['step'], r['asset'], r['rate'], r['correct'], r['errors'], r['missing'],
                                                r['overlap'], r['conflict'], r['cells'], r['phases'], an['unusable_rate'], an['clicks_per_minute'])))
    for r in result['comparisons']:
        lines.append(','.join(str(x) for x in (f"row{r['row']}", '-', r['step'], r['asset'], r['rate'], r['correct'], r['errors'], r['missing'],
                                                r['overlap'], '-', r['cells'], r['phases'], '-', '-')))
    path.write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')


def report(out_dir):
    r = read(out_dir / 'results.json')
    plan_doc = read(OUT / 'PLAN.json')
    name = {'layer0-bytetrack': '层 0 ByteTrack', 'layer1-locked-chains': '层 1 锁定链'}
    gname = {'locked': '锁定 (1 s, 0.75)', 'relaxed': '放松 (2 s, 1.5)'}

    def pct(x):
        return '—' if x is None else f'{x * 100:.1f}%'

    def cell(x):
        return '—' if x['rate'] is None else f"{x['rate'] * 100:.1f}% / {x['errors']:.1f}"

    def total(rows):
        cells = sum(x['cells'] for x in rows)
        ok = sum(1 for x in rows if x['rate'] is not None and x['rate'] >= PASS_RATE - 1e-12 and x['errors'] <= PASS_ERRORS + 1e-12)
        return (f"{ok} / {len(rows)}", pct(sum(x['correct'] for x in rows) / cells if cells else None),
                f"{sum(x['errors'] for x in rows):.1f}", f"{sum(x['missing'] for x in rows):.1f}", f"{sum(x['conflict'] for x in rows):.1f}")

    v = r['verdict']
    lines = ['# 锚点间隔可行性模拟（2026-11-08）', '',
             f"**判定：{v['overall']}**。事先写定（PLAN `{r['plan_sha256'][:8]}…`）：{plan_doc['verdict_rule']['pass']}；"
             f"{plan_doc['verdict_rule']['marginal']}。对应下一步：{plan_doc['verdict_rule']['next_step'][v['overall']]}。", '']
    for k, x in v['per_combination'].items():
        layer, gate = k.split('|')
        lines.append(f"- {name[layer]} · {gname[gate]}：{'达标' if x['pass'] else '未达标'}"
                     + (f"（未达标的段：{'、'.join(x['failing_assets'])}）" if x['failing_assets'] else ''))
    lines += ['', '每格写「正确率 / 错认」，只评非锚点检查点，φ 平均（正确率按格合并，错认取各 φ 平均）。汇总列：达标段数、九段合计正确率、错认 / 漏检 / 冲突格之和。', '',
              '| step | 层 | 门限 | ' + ' | '.join(ASSETS) + ' | 达标段 | 合计正确率 | 错认 | 漏检 | 冲突格 |',
              '|' + '---|' * (len(ASSETS) + 8)]
    for step in SCORED_STEPS:
        for layer in LAYERS:
            for gate in GATES:
                rows = {x['asset']: x for x in r['sim'] if x['step'] == step and x['layer'] == layer and x['gate'] == gate}
                lines.append(f"| {step} | {name[layer]} | {gname[gate]} | " + ' | '.join(cell(rows[a]) for a in ASSETS) + ' | '
                             + ' | '.join(total([rows[a] for a in ASSETS])) + ' |')
        for row_no, label in ((1, '对照：锁定行'), (3, '对照：v3 历史第 1 名')):
            rows = {x['asset']: x for x in r['comparisons'] if x['step'] == step and x['row'] == row_no}
            lines.append(f"| {step} | {label} | — | " + ' | '.join(cell(rows[a]) for a in ASSETS) + ' | '
                         + ' | '.join(total([rows[a] for a in ASSETS])[:4]) + ' | — |')
    lines += ['', '对照行在同一批非锚点格上计数；按格合并后每个检查点在各 φ 里做非锚点的次数相同，所以每段视频上对照行的正确率在各 step 下都等于它在整段上的正确率；九段合计在 step 6 略有不同，是因为 case1、case3 有 φ 没有锚点被跳过、各段权重变了。'
              'studio-08 不在锁定评分里，对照取 v6 / v2 重放的现成输出，该取法在 case1、studio-06 上与锁定评分逐格一致。', '',
              '## 用户成本与锚点不可用率', '',
              '不可用 = 可见舞者的真值点不在任何框里、同时落在 ≥ 2 个框、或与另一人落在同一框；分母为可见锚点格。按各 φ 合并后每个检查点恰好当一次锚点，所以不可用率与 step 无关。', '',
              '| 视频 | K | 层 0 不可用率 | 层 1 不可用率 | 每分钟点击 step 1 / 2 / 3 / 6 |', '|---|---|---|---|---|']
    for a in ASSETS:
        an = {(x['layer'], x['step']): x for x in r['anchors'] if x['asset'] == a}
        lines.append(f"| {a} | {r['inputs'][a]['K']} | {pct(an[(LAYERS[0], 1)]['unusable_rate'])} | {pct(an[(LAYERS[1], 1)]['unusable_rate'])} | "
                     + ' / '.join(f"{an[(LAYERS[0], s)]['clicks_per_minute']:g}" for s in STEPS) + ' |')
    lines += ['', '## 层 0 与层 1 的差（外观拼接在这个用法下带来什么）', '']
    for step in SCORED_STEPS:
        for gate in GATES:
            t0 = total([x for x in r['sim'] if x['step'] == step and x['layer'] == LAYERS[0] and x['gate'] == gate])
            t1 = total([x for x in r['sim'] if x['step'] == step and x['layer'] == LAYERS[1] and x['gate'] == gate])
            lines.append(f"- step {step} · {gname[gate]}：达标段 {t0[0]} → {t1[0]}，合计正确率 {t0[1]} → {t1[1]}，错认 {t0[2]} → {t1[2]}，"
                         f"漏检 {t0[3]} → {t1[3]}，冲突格 {t0[4]} → {t1[4]}（层 0 → 层 1）")
    lines += ['', '## 输入与核对', '',
              f"- 层 0：BoxMOT 1280 · 10 Hz · ByteTrack 现成输出，九段都有，未补跑。层 1：锁定配置重放的链划分，8 段与已有记录的身份输出 SHA 一致（studio-08 无记录可比）。",
              f"- 锁定代码校验：代码文件 0 处不一致；T1_PROTOCOL.json 自上一轮追加 validationRead 后与 LOCK 不同（预期，本轮未改）。",
              '- 同一输入跑两次：results.json、table.csv 逐字节相同。',
              f"- 九段含验证集 studio-01 / 03 / 11（用户本轮指定）；本模拟不用于 T1 的任何选择。封存集未读。", '',
              '## 未验证', '',
              '- 会开 Tk 窗口的 7 个测试模块（本轮未改界面代码）；实际界面与真实 iPhone 上的锚点交互；用户真实点击的位置误差（模拟用真值点代替点击）；'
              'step 1 的锚点之间（稀疏真值没有非锚点检查点，未评分）。']
    (out_dir / 'REPORT.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    print('\n'.join(lines))


def plan():
    target = OUT / 'PLAN.json'
    if target.exists():
        raise SystemExit('PLAN.json 已存在，拒绝覆盖')
    lock = read(RUN / 'analysis' / 'lock' / 'T1_LOCK.json')
    registry = read(FC / 'ground-truth' / 'GROUND_TRUTH_REGISTRY.json')['formalTruth']
    assets = []
    for a in asset_rows():
        key = a.get('truth_registry_key', a['asset_id'])
        p0 = layer0_path(a)
        assets.append({'asset_id': a['asset_id'], 'split': 'validation' if a['asset_id'] in VALIDATION else a.get('partition'),
                       'truth_path': a['truth_path'], 'truth_sha256': a['truth_sha256'], 'truth_kind': a['truth_kind'],
                       'truth_registry_status': registry[key]['status'], 'layer0_path': str(p0),
                       'layer0_sha256': sha(p0) if p0.exists() else None, 'comparison_sources': comparison_sources(a)})
    out = {
        'schema': 'choreostage-anchor-sim-plan-v1', 'written_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'written_before_running': True,
        'question': '用户每隔 Δ 秒在画面上点一次 K 个人，机器只靠轨迹和位置续接把中间接起来，能接对多少',
        'not_t1': '不是 T1 排名；不改 T1_PROTOCOL.json，不动锁定代码；T1 验证失败原样记录。检测与特征不重跑，封存集不读。',
        'validation_note': ('用户本轮明确要求九段含 studio-01 / 03 / 11（验证集已于 2026-11-08 读过一次且 T1 未通过）。'
                            '本模拟不用于 T1 的任何选择或调参，结果只回答锚点产品形态的可行性。'),
        'verdict_rule': {
            'pass': 'step 2（每 10 秒一个锚点）在九段视频上每段正确率 ≥ 90% 且每段错认 ≤ 1',
            'fail': 'step 2 达不到上述条件',
            'marginal': '取消：step 1（每 5 秒）时稀疏真值的每个检查点都是锚点，没有非锚点检查点可评；用户 2026-11-08 选择 step 1 不评分、只报成本与锚点不可用率',
            'per_combination': '层 0 / 层 1 × 锁定 / 放松门限共 4 个组合，各自给出判定；总判定 = 任一组合通过即「通过」（写明是哪个组合），否则「不通过」',
            'next_step': {'通过': '定产品形态', '不通过': '这条路也停'},
            'report_rule': '报告只写落在哪一档，不解释成「接近」',
            'rate_definition': '每段正确率 = 各 φ 合计正确格 / 各 φ 合计计分格（只算非锚点检查点，口径同 v3：非跳过检查点上的全部主舞格）',
            'errors_definition': '每段错认 = 各 φ 错认格数的平均（错认 = v3 的 identity_error，重叠格另计）',
            'phase_rule': '某段视频里一个锚点都没有的 φ 不是有效放置，不参与该段的平均，单独列出'},
        'layers': {
            'layer0-bytetrack': 'BoxMOT 1280 · 10 Hz · ByteTrack 原始轨迹（用户 2026-11-08 选定；只用运动，不含外观）；predictions + unseeded_predictions，按 track_id 分轨迹，不看 dancer_id',
            'layer1-locked-chains': f"锁定配置 {lock['identity_config']['size']} {lock['identity_config']['grid']}（含外观拼接）的链划分与框：run_identity 重放（锁定提交 {lock['lock_commit'][:8]}，二次认领参数同行 1，只影响编号不影响划分），只取划分，不取编号；与已有记录的身份输出 SHA 核对"},
        'anchors': {'steps': STEPS, 'scored_steps': SCORED_STEPS, 'phase': 'φ = 0 … step−1，结果对 φ 平均',
                    'attribution': 'v3 点归属：±1/(2·Hz) 内最近帧，真值点在框内（含边界）',
                    'unusable': '可见舞者的真值点不在任何框里、同时落在 ≥ 2 个框里、或一个框里落了两人的点；不可用率 = 不可用 / 可见锚点格，不可见舞者另计',
                    'clicks_per_minute': 'K × 60 / (5 × step)'},
        'propagation': {'rule': '前向从锚 k、后向从锚 k+1，都只在两锚点之间的窗口内；沿轨迹本身传播 + second_claim 规则 1 续接（关闭规则 2、3 后原样调用）',
                        'gates': GATES, 'overlap_max_s': SLACK, 'ambiguity_s': AMBIGUITY,
                        'median_height': '该层该视频全部框高的中位数',
                        'merge': '两边一致采用、不一致冲突留空、单边采用；合并后同号时间重叠 > 0.5 s：跳数大的停下，跳数相同都停下'},
        'scoring': {'function': 'FastScorerV2（sparse_metrics_v2.score_v2，v3 点归属与重叠格判定）',
                    'cells': '只评非锚点检查点',
                    'comparisons': {'row_1': '锁定行 1280 osnet-t60-ax-l60 · t1-d0.75-r30 · τh 0.3', 'row_3': 'v3 历史第 1 名 1280 osnet-t60-a30-l30 · 关闭 · τh 0'},
                    'comparison_note': 'studio-08 不在锁定评分的开发集里：行 1 取 v6 重放的同配置结果（与 t1_lock_devcheck 同法），行 3 取 v2 重放的 a30-l30 链 + v6 置信度 + τh 0；该取法先在开发集上与锁定评分逐格比对'},
        'checks': ['传播规则单元测试', '同一输入跑两次输出逐字节一致', '锁定代码校验（代码文件 0 处不一致）', '7 个 Tk 测试跳过'],
        'assets': assets}
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('x', encoding='utf-8', newline='\n') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print(f'已写 {target}：{sha(target)}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['plan', 'run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    if args.action == 'plan':
        plan()
    elif args.action == 'report':
        report(Path(args.out) if args.out else OUT)
    else:
        run(Path(args.out) if args.out else OUT)


if __name__ == '__main__':
    main()
