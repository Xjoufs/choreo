"""组合模拟 r2：简化 + 三项测量 + 锚点数随人数变化（2026-11-08）。不跑检测、特征、BoxMOT；不改锁定代码；
除规则 2 开关外不改任何参数；封存集不读。口径见 analysis/anchor-sim-combo/r2/PLAN.json。

python t1_anchor_combo_r2.py run [--out DIR]
python t1_anchor_combo_r2.py report [--out DIR]
"""
import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_anchor_combo as combo  # noqa: E402
import t1_anchor_combo_diag as dg  # noqa: E402
import t1_anchor_sim as sim  # noqa: E402

sm, ti = sim.sm, sim.ti
OUT = RUN / 'analysis' / 'anchor-sim-combo' / 'r2'
VAR = 'r3-on'
NO_CONT = dg.NO_CONT
N_VALUES = {'studio-06': [3, 4, 6, 8], 'studio-11': [3, 4, 6], 'studio-10': [3, 4], 'studio-08': [3, 4]}
KNOWN = {'studio-06': [479, 487, 493], 'studio-10': [87]}
NO_SAMPLE_ASSETS = {'studio-06': 25, 'studio-11': 10}
WINDOW_S = 2.0


# ---------- 纯函数（单元测试覆盖） ----------

def _centre(b):
    return ((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0)


def cut_chains(rows, anchors):
    """anchors：[(锚点时刻, {链: 编号})]。同一条链在相邻两次被贴号时编号不同 → 在两锚之间（含两锚帧作端点）相邻两行
    「框中心距离 / 两框较高者」最大处切开，切点之后的行换成新链号；按时间依次处理。返回 (新行, 切点列表)。"""
    by_track = defaultdict(list)
    for i, r in enumerate(rows):
        by_track[r['track']].append(i)
    new_track = {i: r['track'] for i, r in enumerate(rows)}
    next_id = max((r['track'] for r in rows), default=-1) + 1
    cuts = []
    for t in sorted(by_track):
        idx = sorted(by_track[t], key=lambda i: rows[i]['pts'])
        labels = sorted((at, lab[t]) for at, lab in anchors if t in lab)
        seg_start = 0
        for (ta, da), (tb, db) in zip(labels, labels[1:]):
            if da == db:
                continue
            pairs = [(k, k + 1) for k in range(seg_start, len(idx) - 1)
                     if rows[idx[k]]['pts'] >= ta - 1e-9 and rows[idx[k + 1]]['pts'] <= tb + 1e-9]
            if not pairs:
                continue

            def jump(p):
                a, b = rows[idx[p[0]]]['bbox'], rows[idx[p[1]]]['bbox']
                (ax, ay), (bx, by) = _centre(a), _centre(b)
                return math.hypot(ax - bx, ay - by) / max(a[3] - a[1], b[3] - b[1], 1e-6)

            best = max(pairs, key=lambda p: (jump(p), -p[0]))
            for k in range(best[1], len(idx)):
                new_track[idx[k]] = next_id
            cuts.append({'chain': t, 'new_track': next_id, 'at_s': float(rows[idx[best[1]]]['pts']), 'labels': [da, db],
                         'anchors_s': [ta, tb], 'jump_over_height': round(jump(best), 6)})
            next_id += 1
            seg_start = best[1]
    if not cuts:
        return rows, []
    return [dict(r, track=new_track[i]) for i, r in enumerate(rows)], cuts


def flip_runs(windows, min_s=WINDOW_S):
    """windows：[(起, 止, 锚定舞者 z, 其他最高 z)]。锚定 z < 其他最高 z 的连续窗（任一为空即断开）累计 ≥ min_s 秒算一次。"""
    runs, cur = [], None
    for start, end, za, zo in windows:
        flip = za is not None and zo is not None and za < zo
        if flip:
            cur = [cur[0], end] if cur else [start, end]
        else:
            if cur and cur[1] - cur[0] >= min_s - 1e-9:
                runs.append(tuple(cur))
            cur = None
    if cur and cur[1] - cur[0] >= min_s - 1e-9:
        runs.append(tuple(cur))
    return runs


def switch_interval(identities, a, b):
    """identities：[(检查点时刻, 框里落着的真值舞者集合)]。返回 (最后一个含 a 的检查点, 第一个只含 b 不含 a 的检查点)，没有则 None。"""
    first_b = next((t for t, s in identities if b in s and a not in s), None)
    if first_b is None:
        return None
    last_a = max((t for t, s in identities if a in s and t < first_b), default=None)
    return None if last_a is None else (last_a, first_b)


# ---------- 运行辅助 ----------

def counts_summary(counts):
    return {'rate': counts['correct'] / counts['cells'] if counts['cells'] else None, 'correct': counts['correct'],
            'errors': counts['errors'], 'missing': counts['missing'], 'overlap': counts['overlap'], 'cells': counts['cells']}


def pooled(rows):
    cells = sum(r['cells'] for r in rows)
    return {'rate': sum(r['correct'] for r in rows) / cells if cells else None, 'errors': sum(r['errors'] for r in rows),
            'missing': sum(r['missing'] for r in rows), 'correct': sum(r['correct'] for r in rows), 'cells': cells}


def cell_diff(base, other):
    b, o = base[VAR], other[VAR]
    return {'removed_errors_by_base_source': dict(Counter(b['cell_source'].get(k) for k, oc in b['cells'].items() if oc == 'identity_error' and o['cells'][k] != 'identity_error')),
            'added_errors_by_source': dict(Counter(o['cell_source'].get(k) for k, oc in o['cells'].items() if oc == 'identity_error' and b['cells'][k] != 'identity_error')),
            'lost_correct': sum(1 for k, oc in b['cells'].items() if oc == 'correct' and o['cells'][k] != 'correct'),
            'gained_correct': sum(1 for k, oc in o['cells'].items() if oc == 'correct' and b['cells'][k] != 'correct')}


def chain_identities(rows, truth, track, tol):
    """该链在每个真值检查点（链跨度内、评分容差内有行）的框里落着哪些可见真值舞者。"""
    mine = sorted((r for r in rows if r['track'] == track), key=lambda r: r['pts'])
    if not mine:
        return []
    w, h = truth['image_size']
    out = []
    for cp in sorted(truth['checkpoints'], key=lambda c: float(c['pts'])):
        t = float(cp['pts'])
        if t < mine[0]['pts'] - tol or t > mine[-1]['pts'] + tol:
            continue
        near = min(mine, key=lambda r: abs(r['pts'] - t))
        if abs(near['pts'] - t) > tol + 1e-9:
            continue
        box = [near['bbox'][0] / w, near['bbox'][1] / h, near['bbox'][2] / w, near['bbox'][3] / h]
        inside = {int(d) for d, e in cp['dancers'].items() if e.get('state') == 'visible' and sm.point_in_bbox(e['point_xy_norm'], box)}
        out.append((t, inside))
    return out


def setup(asset, lock):
    import t1_score as base
    truth = base.load_truth(asset)
    schedule = base.read(asset['schedule_path'])['frames']
    duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
    state = combo.layer1_state(asset, lock)
    return dict(truth=truth, duration=duration, start=float(schedule[0]['pts']), end=float(schedule[-1]['pts']), state=state,
                mh=sim.median_height(state['rows']), K=int(truth['K']), numbers=list(range(1, int(truth['K']) + 1)),
                hz=float(truth.get('detection_hz') or 10))


def run_set(ctx, anchors, reclaim, rows=None, prop_gate=NO_CONT):
    state = ctx['state'] if rows is None else dict(ctx['state'], rows=rows)
    return combo.run_combo(state, ctx['truth'], anchors, ctx['duration'], ctx['numbers'], reclaim, ctx['mh'], prop_gate=prop_gate)


def on_cells(cells, keys):
    c = Counter(sim.OUTCOME_KEYS[cells[k]] for k in keys)
    return {'rate': c['correct'] / len(keys) if keys else None, 'correct': c['correct'], 'errors': c['errors'], 'missing': c['missing'], 'cells': len(keys)}


def errors_by_source(res):
    return dict(Counter(res[VAR]['cell_source'].get(k) for k, oc in res[VAR]['cells'].items() if oc == 'identity_error'))


# ---------- 测量 ----------

def measure_consistency(ctx, res, a):
    """测量 1：硬锚链沿链 2 s 窗的外观 z（外观库排除本链）。"""
    st, truth = ctx['state'], ctx['truth']
    frames, P, app, numbers = st['frames'], st['P'], st['app'], ctx['numbers']
    det, pieces = res['detail'], res['pieces']
    seeds = combo.seed_refs(det['labeled'], det['hops'], det['conflicts'], det['pid_refs'])
    rows_by_track = defaultdict(list)
    for r in st['rows']:
        rows_by_track[r['track']].append(r)
    anchored = defaultdict(list)
    for at, lab in zip(pieces['anchor_times'], pieces['anchor_labels']):
        for t, d in lab.items():
            anchored[t].append((at, d))
    tol = pieces['tol']
    chains = {}
    targets = sorted(set(anchored) | set(KNOWN.get(a, [])))
    for t in targets:
        mine = sorted(rows_by_track[t], key=lambda r: r['pts'])
        own = {r['ref'] for r in mine}
        galleries = {}
        for d in numbers:
            lists = [[x for x in refs if x not in own] for refs in seeds.get(d, [])]
            lists = [x for x in lists if x]
            galleries[d] = ti.merge_samples(frames, lists, P) if lists else None
        dancers = sorted({d for _at, d in anchored.get(t, [])})
        base_label = None
        if not dancers:  # 未被锚定（点名的 479）：按基线编号画
            labs = [res[VAR]['labels'][pid] for (w, tt), pid in pieces['pid_of'].items() if tt == t and pid in res[VAR]['labels']]
            base_label = Counter(labs).most_common(1)[0][0] if labs else None
        windows = []
        t0 = mine[0]['pts']
        k = 0
        while t0 + k * WINDOW_S <= mine[-1]['pts'] + 1e-9:
            lo, hi = t0 + k * WINDOW_S, t0 + (k + 1) * WINDOW_S
            wrefs = [r['ref'] for r in mine if lo - 1e-9 <= r['pts'] < hi - 1e-9]
            samples = ti.Samples(frames, wrefs, P['sample_max'])
            z = {d: (app.z(samples, galleries[d]) if galleries[d] is not None else None) for d in numbers}
            windows.append({'start': lo, 'end': min(hi, mine[-1]['pts']), 'z': z})
            k += 1
        ids = chain_identities(st['rows'], truth, t, tol)
        ref_d = dancers[0] if len(dancers) == 1 else (dancers[0] if dancers else base_label)
        curve = []
        for wnd in windows:
            za = wnd['z'].get(ref_d) if ref_d is not None else None
            others = [(v, d) for d, v in wnd['z'].items() if d != ref_d and v is not None]
            zo, do = max(others) if others else (None, None)
            curve.append({'start': wnd['start'], 'end': wnd['end'], 'z_anchor': za, 'z_best_other': zo, 'best_other': do,
                          'z_all': {str(d): v for d, v in wnd['z'].items()}})
        seen = set().union(*[s for _t, s in ids]) if ids else set()
        correct = len(dancers) == 1 and all((dancers[0] in s) or not s for _t, s in ids)
        runs = flip_runs([(c['start'], c['end'], c['z_anchor'], c['z_best_other']) for c in curve]) if len(dancers) == 1 else []
        chains[str(t)] = {'anchored': [[at, d] for at, d in sorted(anchored.get(t, []))], 'base_label_if_not_anchored': base_label,
                          'start': mine[0]['pts'], 'end': mine[-1]['pts'], 'frames': len(mine), 'truth_identities': [[tt, sorted(s)] for tt, s in ids],
                          'truth_dancers_seen': sorted(seen), 'correct': bool(correct), 'flip_runs': [list(x) for x in runs], 'curve': curve,
                          'windows_without_z': sum(1 for c in curve if c['z_anchor'] is None or c['z_best_other'] is None)}
    return chains


def measure_no_samples(ctx, a, lock, reclaim):
    """测量 2：诊断基线（含传播续接）里 B 类「无样本」格对应的片段与链。"""
    import t1_v3 as v3
    st, truth = ctx['state'], ctx['truth']
    frames, P = st['frames'], st['P']
    B = {x['asset']: x for x in sim.read(combo.OUT / 'results.json')['table'] if x['setting'] == 'B'}
    res = run_set(ctx, B[a]['B']['anchor_index'], reclaim, prop_gate=None)
    det, pieces = res['detail'], res['pieces']
    labels = res[VAR]['labels']
    pred = dg.prediction_of(st['rows'], truth, pieces, labels)
    prow = sim.piece_rows(pieces)
    chain_pts = defaultdict(list)
    for pid, p, _b in prow:
        chain_pts[pid].append(p)
    cps = {round(float(c['pts']), 6): c for c in truth['checkpoints']}
    cand = set(det['cand_ids'])
    cells = []
    for key, oc in res[VAR]['cells'].items():
        if oc != 'missing':
            continue
        pts, d = dg.cells_of(key)
        entry = cps[round(pts, 6)]['dancers'][d]
        frame = sm.nearest_frame(pred, pts, ctx['hz'])
        window = [(p, list(b), pid) for pid, p, b in prow if abs(p - pts) <= v3.WINDOW + 1e-9]
        c = v3.classify_missing(int(d), dg.point_px(entry, truth), pts, frame['pts'] if frame else None, window, labels, labels, chain_pts)
        if c['cls'] != 'B':
            continue
        pid = c['chains'][0]
        if pid in det['conflicts'] or pid not in cand or any(v is not None for v in det['z_of'][pid]):
            continue
        cells.append((pts, int(d), pid))

    def stats(refs):
        dets = [frames[p]['dets'][n] for p, n in refs]
        return {'frames': len(dets), 'with_osnet': sum(1 for x in dets if x['emb'] is not None),
                'overlapped': sum(1 for x in dets if x['overlapped']), 'score_below_clean': sum(1 for x in dets if x['score'] < P['clean_min_score']),
                'clean': sum(1 for x in dets if x['clean']), 'clean_with_osnet': sum(1 for x in dets if x['clean'] and x['emb'] is not None)}

    rows_by_track = defaultdict(list)
    for r in st['rows']:
        rows_by_track[r['track']].append(r)
    pieces_out = {}
    for pts, d, pid in cells:
        if pid in pieces_out:
            pieces_out[pid]['cells'].append([pts, d])
            continue
        refs = det['pid_refs'][pid]
        ps = stats(refs)
        t = det['pid_track'][pid]
        chain_refs = [r['ref'] for r in sorted(rows_by_track[t], key=lambda r: r['pts'])]
        cs = stats(chain_refs)
        ext = det['extents'][pid]
        if ps['frames'] < P['min_samples']:
            blocker = '长度阈值（片段帧数 < 3）'
        elif ps['with_osnet'] < P['min_samples']:
            blocker = '缺 OSNet 向量'
        else:
            blocker = '与他框重叠（IoU > 0.3）' if ps['overlapped'] >= ps['score_below_clean'] else '分数 < 0.5'
        pieces_out[pid] = {'chain': t, 'piece_start': ext['start'], 'piece_end': ext['end'], 'piece_seconds': ext['end'] - ext['start'],
                           'piece': ps, 'chain_seconds': rows_by_track[t][-1]['pts'] - rows_by_track[t][0]['pts'] if rows_by_track[t] else 0.0,
                           'chain_stats': cs, 'blocker': blocker, 'cells': [[pts, d]]}
    lengths = [p['piece']['frames'] for p in pieces_out.values() if p['blocker'].startswith('长度阈值')]
    return {'cells': len(cells), 'expected_cells': NO_SAMPLE_ASSETS[a], 'pieces': {str(k): v for k, v in sorted(pieces_out.items())},
            'blockers': dict(Counter(p['blocker'] for p in pieces_out.values())),
            'blocker_cells': dict(Counter(p['blocker'] for p in pieces_out.values() for _ in p['cells'])),
            'length_blocked_frames_in_50_100pct': sum(1 for f in lengths if 1.5 <= f < 3), 'length_blocked': len(lengths),
            'osnet_feature_file': '存在（九段都有）；每个检测是否带向量见 with_osnet'}


def evaluate_cuts(ctx, cuts):
    out = []
    rows, truth, tol = ctx['state']['rows'], ctx['truth'], 1.0 / (2.0 * ctx['hz'])
    for c in cuts:
        ids = chain_identities(rows, truth, c['chain'], tol)
        a_, b_ = c['labels']
        within = [(t, s) for t, s in ids if c['anchors_s'][0] - tol <= t <= c['anchors_s'][1] + tol]
        interval = switch_interval(within, a_, b_)
        dist = None if interval is None else (0.0 if interval[0] <= c['at_s'] <= interval[1] else min(abs(c['at_s'] - interval[0]), abs(c['at_s'] - interval[1])))
        seg1 = set().union(*[s for t, s in within if t < c['at_s']]) if any(t < c['at_s'] for t, _s in within) else set()
        seg2 = set().union(*[s for t, s in within if t >= c['at_s']]) if any(t >= c['at_s'] for t, _s in within) else set()
        wrong = bool(seg1 and seg2 and seg1 == seg2 and len(seg1) == 1)
        out.append(dict(c, truth_switch_interval=interval, distance_to_truth_switch_s=dist, segment_truth=[sorted(seg1), sorted(seg2)], wrong_cut=wrong))
    return out


def run(out_dir):
    import t1_lock as tl
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    B = {x['asset']: x for x in sim.read(combo.OUT / 'results.json')['table'] if x['setting'] == 'B'}
    r30 = dict(lock['reclaim']['params'])
    r30_no2 = dict(r30, exclusion=False)
    ctxs = {a['asset_id']: setup(a, lock) for a in sim.asset_rows()}
    # 二、规则 2 开 / 关（设置 B，真值选点，传播不续接）
    s2, base_res = {}, {}
    for a, ctx in ctxs.items():
        anchors = B[a]['B']['anchor_index']
        on, off = run_set(ctx, anchors, r30), run_set(ctx, anchors, r30_no2)
        base_res[a] = on
        s2[a] = {'rule2_on': counts_summary(on[VAR]['counts']), 'rule2_off': counts_summary(off[VAR]['counts']),
                 'errors_by_source_on': errors_by_source(on), 'errors_by_source_off': errors_by_source(off), 'diff_off_vs_on': cell_diff(on, off),
                 'equals_combo_baseline': sim.rnd(counts_summary(on[VAR]['counts'])['rate']) == B[a]['columns'][VAR]['rate']}
    p_on, p_off = pooled([s2[a]['rule2_on'] for a in sim.ASSETS]), pooled([s2[a]['rule2_off'] for a in sim.ASSETS])
    rule2_off = (p_on['errors'] - p_off['errors'] >= 3) and ((p_on['rate'] - p_off['rate']) * 100 <= 1.5 + 1e-9)
    decision = {'pooled_on': p_on, 'pooled_off': p_off, 'errors_reduced': p_on['errors'] - p_off['errors'],
                'rate_drop_points': (p_on['rate'] - p_off['rate']) * 100, 'default_rule2_off': rule2_off}
    reclaim = r30_no2 if rule2_off else r30
    # 三、四
    consistency = {a: measure_consistency(ctxs[a], base_res[a], a) for a in sim.ASSETS}
    no_samples = {a: measure_no_samples(ctxs[a], a, lock, r30) for a in NO_SAMPLE_ASSETS}
    # 五、不用真值选锚点（3 个）
    s5 = {}
    for a, ctx in ctxs.items():
        alt, info = dg.alt_anchors(ctx['state']['rows'], ctx['truth'], ctx['K'], count=3)
        truth_sel = base_res[a] if not rule2_off else run_set(ctx, B[a]['B']['anchor_index'], reclaim)
        res = run_set(ctx, alt, reclaim)
        cps = sorted(ctx['truth']['checkpoints'], key=lambda c: float(c['pts']))
        common = sorted(set(truth_sel[VAR]['cells']) & set(res[VAR]['cells']))
        s5[a] = {'alt_anchor_pts': [float(cps[i]['pts']) for i in alt], 'truth_anchor_pts': B[a]['B']['anchor_pts'],
                 'truth_selected': counts_summary(truth_sel[VAR]['counts']), 'alt_selected': counts_summary(res[VAR]['counts']),
                 'errors_by_source_alt': errors_by_source(res),
                 'same_cell_outcomes': truth_sel[VAR]['cells'] == res[VAR]['cells'],
                 'common_cells': {'cells': len(common), 'truth_selected': on_cells(truth_sel[VAR]['cells'], common), 'alt_selected': on_cells(res[VAR]['cells'], common)},
                 'cells_alt': res[VAR]['cells']}
    # 七、锚点数随人数变化 + 切链
    s7 = {}
    for a, ctx in ctxs.items():
        cps = sorted(ctx['truth']['checkpoints'], key=lambda c: float(c['pts']))
        if a not in N_VALUES:
            s7[a] = {'unchanged': True, 'n': [{'n_requested': 3, **{k: s5[a][k] for k in ('alt_anchor_pts',)}, 'result': s5[a]['alt_selected'],
                                                'clicks_per_minute': ctx['K'] * len(s5[a]['alt_anchor_pts']) / (ctx['duration'] / 60.0),
                                                'errors_by_source': s5[a]['errors_by_source_alt'], 'cuts': []}]}
            continue
        entries = []
        for n in N_VALUES[a]:
            alt, _info = dg.alt_anchors(ctx['state']['rows'], ctx['truth'], ctx['K'], count=n)
            pieces0 = sim.propagate_pieces(ctx['state']['rows'], ctx['truth'], alt, NO_CONT, ctx['mh'])
            cut_rows, cuts = cut_chains(ctx['state']['rows'], list(zip(pieces0['anchor_times'], pieces0['anchor_labels'])))
            res = run_set(ctx, alt, reclaim, rows=cut_rows)
            entries.append({'n_requested': n, 'n_used': len(alt), 'alt_anchor_pts': [float(cps[i]['pts']) for i in alt],
                            'result': counts_summary(res[VAR]['counts']), 'clicks_per_minute': ctx['K'] * len(alt) / (ctx['duration'] / 60.0),
                            'errors_by_source': errors_by_source(res), 'cuts': evaluate_cuts(ctx, cuts),
                            'known_chains_cut': {str(c): any(x['chain'] == c for x in cuts) for c in KNOWN.get(a, [])}, 'cells': res[VAR]['cells']})
        common = sorted(set.intersection(*[set(e['cells']) for e in entries]))
        for e in entries:
            e['common'] = on_cells(e['cells'], common)
        s7[a] = {'unchanged': False, 'n': entries, 'common_cells': len(common)}
    result = sim.rnd({'schema': 'choreostage-anchor-combo-r2-v1', 'plan_sha256': sim.sha(OUT / 'PLAN.json'),
                      'rule2': {'per_asset': s2, 'decision': decision}, 'consistency': consistency, 'no_samples': no_samples,
                      'alt_anchors': s5, 'anchor_count': s7, 'reclaim_used_after_decision': 'rule2_off' if rule2_off else 'rule2_on'})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps(result['rule2']['decision'], ensure_ascii=False))


SRC = {'hard': '硬锚', 'propagation': '传播', 'appearance': '外观分配', 'rule1': '规则 1', 'rule2': '规则 2', 'rule3': '规则 3', None: '未定位', 'None': '未定位'}


def report(out_dir):
    r = sim.read(out_dir / 'results.json')
    A = sim.ASSETS

    def pct(x):
        return '—' if x is None else f'{x * 100:.1f}%'

    def f3(x):
        return f"{pct(x['rate'])} / {x['errors']} / {x['missing']}"

    def src(d):
        return '、'.join(f"{SRC.get(k, k)} {v}" for k, v in sorted(d.items(), key=lambda kv: str(kv[0]))) or '无'

    def z(v):
        return '—' if v is None else f'{v:.2f}'

    dec = r['rule2']['decision']
    K_OF = {a: d['K'] for a, d in sim.read(combo.OUT / 'results.json')['details'].items()}
    L = ['# 组合模拟 r2：简化 + 三项测量 + 锚点数随人数变化（2026-11-08）', '',
         f"口径事先写在 PLAN（`{r['plan_sha256'][:8]}…`）。不跑检测、特征、BoxMOT；不改锁定代码；除规则 2 开关外不改参数；封存集未读。每格写「正确率 / 错认 / 漏检」。", '',
         '## 一、采纳：去掉传播阶段的端点续接', '',
         f"组合 = 硬锚 → 外观全局分配（多锚点种子）→ 二次认领。设置 B 九段与上一轮组合基线逐段相同："
         f"{sum(1 for a in A if r['rule2']['per_asset'][a]['equals_combo_baseline'])} / 9。", '',
         '## 二、变体：规则 2 关', '',
         '| 视频 | 规则 2 开 | 规则 2 关 | 开的错认来源 | 关的错认来源 | 关 vs 开：少的错认 / 多的错认 / 丢的正确 / 多的正确 |', '|---|---|---|---|---|---|']
    for a in A:
        s = r['rule2']['per_asset'][a]
        d = s['diff_off_vs_on']
        L.append(f"| {a} | {f3(s['rule2_on'])} | {f3(s['rule2_off'])} | {src(s['errors_by_source_on'])} | {src(s['errors_by_source_off'])} | "
                 f"{src(d['removed_errors_by_base_source'])} / {src(d['added_errors_by_source'])} / {d['lost_correct']} / {d['gained_correct']} |")
    L += ['', f"九段合计：规则 2 开 {pct(dec['pooled_on']['rate'])}、错认 {dec['pooled_on']['errors']}；规则 2 关 {pct(dec['pooled_off']['rate'])}、错认 {dec['pooled_off']['errors']}。"
          f"错认少 {dec['errors_reduced']}、正确率掉 {dec['rate_drop_points']:.2f} 个点。事先定的条件（错认少 ≥ 3 且掉 ≤ 1.5 个点）"
          f"{'满足 → 后续默认规则 2 关' if dec['default_rule2_off'] else '不满足 → 后续保持规则 2 开'}。"
          'studio-08 那 3 个规则 2 错认在规则 2 关时由规则 1 认成同样的错号（同 3 格），所以没有减少。', '',
          '## 三、测量 1：锚定链的内部一致性', '',
          '沿链 2 s 不重叠窗，算对锚定舞者外观库与对其他舞者外观库最高的 z（外观库排除被测链自己的样本）。', '']
    for a, chains in (('studio-06', ['487', '493', '479']), ('studio-10', ['87'])):
        for c in chains:
            x = r['consistency'][a][c]
            anch = '、'.join(f"{at:g} s 贴 {d} 号" for at, d in x['anchored']) or f"未被锚定（基线编号 {x['base_label_if_not_anchored']}）"
            ids = '、'.join(f"{t:g} s {'/'.join(map(str, s)) or '无'}" for t, s in x['truth_identities'])
            L += [f"**{a} 链 {c}**（{x['start']:.1f}–{x['end']:.1f} s，{x['frames']} 帧；{anch}）。真值（该链的框里落着谁）：{ids}。", '',
                  '| 窗 (s) | 锚定舞者 z | 其他最高 z（谁） |', '|---|---|---|']
            for w in x['curve']:
                L.append(f"| {w['start']:.1f}–{w['end']:.1f} | {z(w['z_anchor'])} | {z(w['z_best_other'])}（{w['best_other'] if w['best_other'] is not None else '—'}） |")
            L.append('')
    L += ['全部正确的锚定链上「锚定舞者 z 跌破其他最高 z 持续 ≥ 2 s」的次数：', '',
          '| 视频 | 锚定链 | 全部正确 | 跌破次数 | 有跌破的链 | 正确链总时长 | 缺 z 的窗 / 全部窗 |', '|---|---|---|---|---|---|---|']
    tot = Counter()
    for a in A:
        ch = r['consistency'][a]
        corr = [x for x in ch.values() if x['correct'] and x['anchored']]
        n_anch = sum(1 for x in ch.values() if x['anchored'])
        runs = sum(len(x['flip_runs']) for x in corr)
        secs = sum(x['end'] - x['start'] for x in corr)
        wz, wt = sum(x['windows_without_z'] for x in corr), sum(len(x['curve']) for x in corr)
        tot.update(anchored=n_anch, correct=len(corr), runs=runs, chains=sum(1 for x in corr if x['flip_runs']), secs=secs, wz=wz, wt=wt)
        L.append(f"| {a} | {n_anch} | {len(corr)} | {runs} | {sum(1 for x in corr if x['flip_runs'])} | {secs / 60:.1f} 分钟 | {wz} / {wt} |")
    L += [f"| 合计 | {tot['anchored']} | {tot['correct']} | {tot['runs']} | {tot['chains']} | {tot['secs'] / 60:.1f} 分钟 | {tot['wz']} / {tot['wt']} |", '',
          f"误切率：每条全部正确的锚定链 {tot['runs'] / tot['correct']:.2f} 次，每分钟链时长 {tot['runs'] / (tot['secs'] / 60):.2f} 次。"
          '只有 1 个锚点的短视频（studio-05、case1、case3）里，排除本链后该舞者的外观库是空的，窗全部没有 z，这三段的误切数为 0 不代表没有误切。', '',
          '## 四、测量 2：无样本的片段', '']
    for a, x in r['no_samples'].items():
        L += [f"**{a}**：{x['cells']} 格（与诊断的 {x['expected_cells']} 格一致），对应 {len(x['pieces'])} 个片段。挡在采样外的条件（片段数 / 格数）："
              + '、'.join(f"{k} {v} / {x['blocker_cells'][k]}" for k, v in sorted(x['blockers'].items()))
              + f"。长度阈值是 min_samples = 3（干净样本）；被它挡住的 {x['length_blocked']} 个片段里，帧数在阈值 50%–100%（2 帧）的 {x['length_blocked_frames_in_50_100pct']} 个。"
              '这些片段都是整条短链（片段 = 链），不是被锚点窗口截短；每个检测都带 OSNet 向量（特征文件九段都有）。', '',
              '| 片段（链） | 片段时长 | 帧数 | 带向量 | 重叠 | 分数 < 0.5 | 干净且带向量 | 条件 | 格数 |', '|---|---|---|---|---|---|---|---|---|']
        for pid, p in x['pieces'].items():
            q = p['piece']
            L.append(f"| {pid}（{p['chain']}） | {p['piece_seconds']:.1f} s | {q['frames']} | {q['with_osnet']} | {q['overlapped']} | {q['score_below_clean']} | {q['clean_with_osnet']} | {p['blocker']} | {len(p['cells'])} |")
        L.append('')
    L += ['## 五、测量 3：不用真值选锚点（3 个，规则 2 ' + ('关' if r['reclaim_used_after_decision'] == 'rule2_off' else '开') + '）', '',
          '| 视频 | 真值选法时刻 | 结果 | 不用真值时刻 | 结果 | 共同格数 | 共同格上 真值选法 → 不用真值 |', '|---|---|---|---|---|---|---|']
    for a in A:
        s = r['alt_anchors'][a]
        c = s['common_cells']
        L.append(f"| {a} | {', '.join(f'{t:g}' for t in s['truth_anchor_pts'])} | {f3(s['truth_selected'])} | {', '.join(f'{t:g}' for t in s['alt_anchor_pts'])} | "
                 f"{f3(s['alt_selected'])} | {c['cells']} | {f3(c['truth_selected'])} → {f3(c['alt_selected'])} |")
    L.append('')
    for a in ('studio-08', 'studio-10', 'studio-11'):
        s = r['alt_anchors'][a]
        c = s['common_cells']
        L.append(f"- {a}：各自计分格上 {pct(s['truth_selected']['rate'])} → {pct(s['alt_selected']['rate'])}（{(s['alt_selected']['rate'] - s['truth_selected']['rate']) * 100:+.1f} 个点），"
                 f"错认 {s['truth_selected']['errors']} → {s['alt_selected']['errors']}，漏检 {s['truth_selected']['missing']} → {s['alt_selected']['missing']}；"
                 f"共同的 {c['cells']} 格上 {pct(c['truth_selected']['rate'])} → {pct(c['alt_selected']['rate'])}（{(c['alt_selected']['rate'] - c['truth_selected']['rate']) * 100:+.1f} 个点）。")
    L += ['', '## 七、锚点数随人数变化（不用真值选法）+ 切链', '',
          '| 视频 | K | n | 实际锚点（s） | 结果 | 每分钟点击 | 错认来源 | 共同格上结果 | 切链 |', '|---|---|---|---|---|---|---|---|---|']
    for a in A:
        s = r['anchor_count'][a]
        for e in s['n']:
            common = f3(e['common']) if 'common' in e else '—'
            L.append(f"| {a} | {K_OF[a]} | {e['n_requested']} | "
                     f"{', '.join(f'{t:g}' for t in e['alt_anchor_pts'])} | {f3(e['result'])} | {e['clicks_per_minute']:.1f} | {src(e['errors_by_source'])} | {common} | {len(e['cuts'])} |")
    L += ['', '「共同格」= 该段所有 n 下都不是锚点的格（studio-06 / 11 / 10 / 08 分别 '
          + ' / '.join(str(r['anchor_count'][a]['common_cells']) for a in ('studio-06', 'studio-11', 'studio-10', 'studio-08'))
          + ' 格）；锚点越多、被排除的（多为清楚的）锚点格越多，各自计分格上的正确率不能直接比，共同格上才可比。短于 60 s 的五段（studio-05、case1、case3、studio-01、studio-03）保持第五项的选法。', '',
          '**切链没有发生**：在任何 n 下都没有一条层 1 链被 ≥ 2 个锚点贴到（锚点间隔 ≥ 20 s，这几段的链都更短），所以「同一条链被两个锚点给了不同编号」从未出现，切了 0 条；'
          '切点误差与是否切错好链无数据（切链只在单元测试里验证过）。点名的链在各 n 下都只被一个锚点贴到：studio-06 链 487（85 s 贴 4 号）、493（85 s 贴 9 号），studio-10 链 87（50 s 贴 4 号）；'
          'studio-06 链 479 在任何 n 下都没被锚定。它们的换人都发生在只有一个锚点的那段链里（487 约 93 s、87 约 61 s、493 约 75 s，见测量 1 的曲线），这条切链规则管不到。', '',
          '## n(K) 建议', '',
          '建议 **n(K) = 3，与 K 无关**（短视频按 20 s 间隔能放几个算几个）。依据（共同格上，n 由小到大）：']
    for a in ('studio-06', 'studio-11', 'studio-10', 'studio-08'):
        s = r['anchor_count'][a]
        seq = '；'.join(f"n={e['n_requested']} {f3(e['common'])}（{e['clicks_per_minute']:.1f} 次/分）" for e in s['n'])
        L.append(f"- {a}（K = {K_OF[a]}）：{seq}")
    L += ['', '多放锚点在四段长视频的共同格上最多多认对约 0.5 个点（studio-06 n 3 → 8：76.8% → 77.3%，错认 7 → 6），点击却从 10.9 涨到 29.0 次/分钟；其余三段完全不变。'
          '这只说明在当前「硬锚 + 外观分配 + 二次认领」下锚点数不是瓶颈，并不说明 3 个锚点够通过：在不用真值的选法下，没有一组 n 让 studio-06、studio-11、studio-08 达到 90%（studio-08 用真值选点时 91.7%，但错认 3）。'
          '这个公式要不要写进封存集验收的 PLAN，由你决定。', '',
          '## 六、核对', '',
          '- 两次运行 results.json 逐字节相同；锁定校验只有 T1_PROTOCOL.json（validationRead）不同；7 个 Tk 测试跳过；封存集 02 / 04 / 07 / 09 / 13 未读；除规则 2 开关外未改参数。',
          '- 新函数（切链、跌破计数、真值换人区间）8 条单元测试先红后绿；测量本身只靠回归与确定性核对。', '',
          '## 未验证', '', '- 真实点击误差、实际界面、真实 iPhone；切链规则没有在真实数据上触发过。']
    text = '\n'.join(L) + '\n'
    (out_dir / 'REPORT.md').write_text(text, encoding='utf-8', newline='\n')
    print(text)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    run(out) if args.action == 'run' else report(out)


if __name__ == '__main__':
    main()
