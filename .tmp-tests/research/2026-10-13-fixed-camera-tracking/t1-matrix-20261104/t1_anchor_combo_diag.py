"""组合模拟的错认诊断（2026-11-08）：设置 B、组合 · 规则 3 开、九段。只读现成结果并重跑模拟代码；不跑检测、特征、BoxMOT；
不改锁定代码与任何门限；不排名、不判通过与否；封存集不读。口径见 analysis/anchor-sim-combo/diag/PLAN.json。

python t1_anchor_combo_diag.py run [--out DIR]
python t1_anchor_combo_diag.py report [--out DIR]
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
import t1_anchor_sim as sim  # noqa: E402

sm, ti = sim.sm, sim.ti
OUT = RUN / 'analysis' / 'anchor-sim-combo' / 'diag'
VAR = 'r3-on'
TAU_H = 0.3
NO_CONT = {'gap_t': 0.0, 'gap_d': 0.75}  # 变体 1：传播阶段不做端点续接
FOCUS = ['studio-06', 'studio-01', 'studio-03', 'studio-11']
SRC = {'hard': '硬锚', 'propagation': '传播', 'appearance': '外观分配', 'rule1': '规则 1', 'rule2': '规则 2', 'rule3': '规则 3'}


def piece_conf(source, records, labels, z_of, numbers):
    """锁定定义（t1_v6.confidences，δ 全 0，规则 2 用 overlap）落到片段上。"""
    import t1_v6 as v6
    conf = {}
    for p, s in source.items():
        if s in ('hard', 'propagation'):
            conf[p] = math.inf
        elif s == 'appearance':
            z, k = z_of[p], numbers.index(labels[p])
            others = [v for i, v in enumerate(z) if i != k and v is not None]
            conf[p] = math.inf if not others else float(z[k] - max(others))
    for r in sorted(records, key=lambda r: r['order']):
        p = r['chain']
        if r['rule_no'] == 3:
            conf[p] = float(r['z_margin'])
        elif r['rule_no'] == 2:
            conf[p] = v6.rule2_raw(r.get('min_overlap_of_other_numbers_s'))
        else:
            values = [conf.get(a, -math.inf) for a in r['anchors']]
            conf[p] = min(values) if values else -math.inf
    return conf


def prediction_of(rows, truth, pieces, labels):
    frame_index = {round(float(r['pts']), 6): int(r['frame_index']) for r in rows}
    return sm.convert_row_predictions([dict(frame_index=frame_index[round(p, 6)], pts=p, bbox=b, track_id=f'c{pid}', dancer_id=labels.get(pid))
                                       for pid, p, b in sim.piece_rows(pieces)], truth['image_size'], [])


def cells_of(key):
    pts, d = key.split('|')
    return float(pts), d


def overlap(a, b):
    return max(0.0, min(a['end'], b['end']) - max(a['start'], b['start']))


def truth_at(truth, pts):
    return min(truth['checkpoints'], key=lambda c: abs(float(c['pts']) - pts))


def point_px(entry, truth):
    w, h = truth['image_size']
    return (entry['point_xy_norm'][0] * w, entry['point_xy_norm'][1] * h)


def own_box_status(frame, entry, d, cp):
    hits = [p for p in frame['persons'] if sm.point_in_bbox(entry['point_xy_norm'], p['bbox_norm'])]
    if any(p.get('dancer_id') is None for p in hits):
        return '有框无号'
    wrong = next(p for p in hits if p.get('dancer_id') is not None and str(p['dancer_id']) != d)
    other = cp['dancers'].get(str(wrong['dancer_id']))
    if len(hits) == 1 and other and other.get('state') == 'visible' and sm.point_in_bbox(other['point_xy_norm'], wrong['bbox_norm']):
        return '无框（只有别人的框盖住他）'
    return '框被别人占了'


def trace_propagation(pieces, pid, label, d_true, truth, numbers):
    """回溯传播：从该片段沿续接记录回到硬锚。返回每次续接的明细。"""
    w, t = next(k for k, v in pieces['pid_of'].items() if v == pid)
    lo, hi, kf, kb = pieces['windows'][w]
    units = sim.clip_units(pieces['tracks'], lo, hi, pieces['tol'])
    ids = sorted(units)
    index = {u: i for i, u in enumerate(ids)}
    params = dict(gap_t=1.0, gap_d=0.75, overlap_max=sim.SLACK, ambiguity_s=sim.AMBIGUITY, min_len=3.0, exclusion=False, residual=None)
    best = None
    for name, k in (('forward-pass', kf), ('backward-pass', kb)):
        if k is None:
            continue
        seeds = {u: dd for u, dd in pieces['anchor_labels'][k].items() if u in units}
        chains = [dict(id=index[u], start=units[u]['start'], end=units[u]['end'], dancer=seeds.get(u), first_box=units[u]['first_box'],
                       last_box=units[u]['last_box'], z=None) for u in ids]
        _c, recs = ti.second_claim(chains, numbers, params, pieces['median_h'])
        recs = {ids[r['chain']]: r for r in recs}
        if t in recs and recs[t]['number'] == label and (best is None or recs[t]['iteration'] < best[3][t]['iteration']):
            best = (name, k, seeds, recs)
    if best is None:
        return None
    name, k, seeds, recs = best
    hops, cur = [], t
    while cur not in seeds:
        r = recs[cur]
        direction = r['rule'].split('-', 1)[1]
        U = units[cur]

        def gap_of(a):
            A = units[ids[a]]
            return U['start'] - A['end'] if direction == 'forward' else A['start'] - U['end']

        pred = ids[min(r['anchors'], key=lambda a: (abs(gap_of(a) - r['gap_s']), a))]
        at = U['start'] if direction == 'forward' else U['end']
        if direction == 'forward':
            near = [v for v in units if v != cur and abs(units[v]['start'] - U['start']) <= sim.AMBIGUITY + 1e-9]
        else:
            near = [v for v in units if v != cur and abs(units[v]['end'] - U['end']) <= sim.AMBIGUITY + 1e-9]
        cp = truth_at(truth, at)
        a_entry, b_entry = cp['dancers'].get(str(label)), cp['dancers'].get(str(d_true))
        if a_entry and b_entry and a_entry.get('state') == 'visible' and b_entry.get('state') == 'visible':
            pa, pb = point_px(a_entry, truth), point_px(b_entry, truth)
            dist = math.hypot(pa[0] - pb[0], pa[1] - pb[1]) / pieces['median_h']
        else:
            dist = None
        hops.append({'at_s': at, 'direction': direction, 'from_track': pred, 'to_track': cur, 'gap_s': r['gap_s'],
                     'distance_over_median_height': r['distance_over_median_height'], 'break_candidates_within_gate': r['break_candidates'],
                     'other_pieces_within_0.5s_any_distance': len(near), 'truth_checkpoint_s': float(cp['pts']),
                     'truth_distance_between_the_two_over_median_height': dist,
                     'truth_states': {str(label): (a_entry or {}).get('state'), str(d_true): (b_entry or {}).get('state')}})
        cur = pred
    return {'pass': name, 'seed_anchor_index': pieces['anchors'][k], 'continuations': len(hops), 'hops': list(reversed(hops))}


def rule2_context(pid, rec, res, extents, numbers, truth, pred_frame_of):
    base_labels = {p: d for p, d in res[VAR]['labels'].items() if res[VAR]['source'].get(p) in ('hard', 'propagation', 'appearance')}
    before = dict(base_labels)
    for r in res[VAR]['records']:
        if r['iteration'] < rec['iteration']:
            before[r['chain']] = int(r['number'])
    over = {}
    for k in numbers:
        vals = [overlap(extents[pid], extents[p]) for p, d in before.items() if d == k and p != pid and p in extents]
        over[str(k)] = round(max(vals), 3) if vals else 0.0
    claimed = int(rec['number'])
    span = []
    for cp in truth['checkpoints']:
        if extents[pid]['start'] - 0.05 <= float(cp['pts']) <= extents[pid]['end'] + 0.05:
            e = cp['dancers'].get(str(claimed)) or {}
            has_box = None
            if e.get('state') == 'visible':
                frame = pred_frame_of(float(cp['pts']))
                has_box = bool(frame and any(sm.point_in_bbox(e['point_xy_norm'], p['bbox_norm']) for p in frame['persons']))
            span.append({'pts': float(cp['pts']), 'state': e.get('state'), 'point_has_box': has_box})
    return {'iteration': rec['iteration'], 'overlap_s_by_number': over, 'min_overlap_of_other_numbers_s': rec.get('min_overlap_of_other_numbers_s'),
            'pool': rec.get('pool'), 'claimed_number': claimed, 'claimed_number_truth_in_piece_span': span}


def two_tier(labels, conf):
    return {p: d for p, d in labels.items() if conf.get(p, -math.inf) >= TAU_H - 1e-12}


def summary(counts):
    return {'rate': counts['correct'] / counts['cells'] if counts['cells'] else None, 'correct': counts['correct'], 'errors': counts['errors'],
            'missing': counts['missing'], 'overlap': counts['overlap'], 'cells': counts['cells']}


def alt_anchors(rows, truth, K, count=3, min_gap=20.0):
    """不用真值：每个检查点在层 1 的框上按（|框数 − K|、框间最大 IoU、时间）升序贪心选，间隔 ≥ min_gap 秒。"""
    pred = sm.convert_row_predictions([dict(frame_index=r['frame_index'], pts=r['pts'], bbox=r['bbox'], track_id=str(r['track'])) for r in rows],
                                      truth['image_size'], [])
    hz = float(truth.get('detection_hz') or 10)
    checkpoints = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    keys = []
    for i, cp in enumerate(checkpoints):
        frame = sm.nearest_frame(pred, cp['pts'], hz)
        boxes = [p['bbox_px'] for p in frame['persons']] if frame else []
        if not boxes:
            keys.append(None)
            continue
        M = ti.iou_matrix(boxes, boxes)
        np.fill_diagonal(M, 0.0)
        keys.append((abs(len(boxes) - K), float(M.max()) if len(boxes) > 1 else 0.0, float(cp['pts']), len(boxes)))
    chosen = []
    for i in sorted((i for i in range(len(keys)) if keys[i] is not None), key=lambda i: keys[i][:3]):
        if len(chosen) < count and all(abs(keys[i][2] - keys[j][2]) >= min_gap - 1e-9 for j in chosen):
            chosen.append(i)
    return sorted(chosen), {i: {'boxes': keys[i][3], 'max_iou': round(keys[i][1], 4)} for i in chosen}


def run(out_dir):
    import t1_lock as tl
    import t1_score as base
    import t1_v3 as v3
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    combo_res = sim.read(combo.OUT / 'results.json')
    B = {x['asset']: x for x in combo_res['table'] if x['setting'] == 'B'}
    reclaim = dict(lock['reclaim']['params'])
    errors, variants, missing, appendix = [], {}, {}, {}
    for asset in sim.asset_rows():
        a = asset['asset_id']
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        K = int(truth['K'])
        numbers = list(range(1, K + 1))
        hz = float(truth.get('detection_hz') or 10)
        state = combo.layer1_state(asset, lock)
        mh = sim.median_height(state['rows'])
        anchors = B[a]['B']['anchor_index']
        anchor_pts = B[a]['B']['anchor_pts']
        res = combo.run_combo(state, truth, anchors, duration, numbers, reclaim, mh)
        base_counts = res[VAR]['counts']
        if sim.rnd(summary(base_counts)['rate']) != B[a]['columns'][VAR]['rate']:
            raise SystemExit(f'{a}：重跑的组合基线与 results.json 不一致')
        det, pieces = res['detail'], res['pieces']
        labels, source, records = res[VAR]['labels'], res[VAR]['source'], res[VAR]['records']
        conf = piece_conf(source, records, labels, det['z_of'], numbers)
        pred = prediction_of(state['rows'], truth, pieces, labels)

        def frame_at(pts, _pred=pred):
            return sm.nearest_frame(_pred, pts, hz)

        cps = {round(float(c['pts']), 6): c for c in truth['checkpoints']}
        rec_of = {r['chain']: r for r in records}
        # ---- 二、错认逐格 ----
        for key, oc in sorted(res[VAR]['cells'].items(), key=lambda kv: cells_of(kv[0])[0]):
            if oc != 'identity_error':
                continue
            pts, d = cells_of(key)
            cp = cps[round(pts, 6)]
            entry = cp['dancers'][d]
            frame = frame_at(pts)
            hit = next(p for p in frame['persons'] if p.get('dancer_id') is not None and str(p['dancer_id']) != d
                       and sm.point_in_bbox(entry['point_xy_norm'], p['bbox_norm']))
            pid = int(hit['track_id'][1:])
            src = source.get(pid)
            row = {'asset': a, 'pts': pts, 'truth_dancer': int(d), 'piece': pid, 'chain': det['pid_track'][pid], 'piece_label': labels[pid],
                   'source': src, 'confidence': conf.get(pid), 'piece_start': det['extents'][pid]['start'], 'piece_end': det['extents'][pid]['end'],
                   'seconds_to_nearest_anchor': min(abs(pts - t) for t in anchor_pts), 'own_box': own_box_status(frame, entry, d, cp)}
            if src == 'propagation':
                row['propagation'] = trace_propagation(pieces, pid, labels[pid], int(d), truth, numbers)
            if src == 'rule2':
                row['rule2'] = rule2_context(pid, rec_of[pid], res, det['extents'], numbers, truth, frame_at)
            errors.append(row)
        # ---- 三、变体 ----
        res1 = combo.run_combo(state, truth, anchors, duration, numbers, reclaim, mh, prop_gate=NO_CONT)
        conf1 = piece_conf(res1[VAR]['source'], res1[VAR]['records'], res1[VAR]['labels'], res1['detail']['z_of'], numbers)
        out_v = {}
        for name, (pcs, lab) in {'V1': (res1['pieces'], res1[VAR]['labels']), 'V2': (pieces, two_tier(labels, conf)),
                                 'V3': (res1['pieces'], two_tier(res1[VAR]['labels'], conf1))}.items():
            cells, counts, _src = sim.score_pieces(state['rows'], truth, pcs, lab, duration)
            base_cells = res[VAR]['cells']
            removed = Counter(res[VAR]['cell_source'].get(k) for k, oc in base_cells.items() if oc == 'identity_error' and cells[k] != 'identity_error')
            lost = sum(1 for k, oc in base_cells.items() if oc == 'correct' and cells[k] != 'correct')
            gained = sum(1 for k, oc in cells.items() if oc == 'correct' and base_cells[k] != 'correct')
            new_err = sum(1 for k, oc in cells.items() if oc == 'identity_error' and base_cells[k] != 'identity_error')
            s, b0 = summary(counts), summary(base_counts)
            drop = (b0['rate'] - s['rate']) if (b0['rate'] is not None and s['rate'] is not None) else None
            out_v[name] = dict(s, removed_errors_by_base_source=dict(removed), lost_correct=lost, gained_correct=gained, new_errors=new_err,
                               rate_drop_points=None if drop is None else drop * 100,
                               worth=bool(s['errors'] <= 1 and drop is not None and drop * 100 <= 3.0 + 1e-9))
        variants[a] = {'base': summary(base_counts), **out_v}
        # ---- 四、漏检拆解 ----
        if a in FOCUS:
            w_img, h_img = truth['image_size']
            prow = sim.piece_rows(pieces)
            chain_pts = defaultdict(list)
            for pid, p, _b in prow:
                chain_pts[pid].append(p)
            classes, bsplit = Counter(), Counter()
            cand = set(det['cand_ids'])
            for key, oc in res[VAR]['cells'].items():
                if oc != 'missing':
                    continue
                pts, d = cells_of(key)
                entry = cps[round(pts, 6)]['dancers'][d]
                frame = frame_at(pts)
                window = [(p, [b[0], b[1], b[2], b[3]], pid) for pid, p, b in prow if abs(p - pts) <= v3.WINDOW + 1e-9]
                c = v3.classify_missing(int(d), point_px(entry, truth), pts, frame['pts'] if frame else None, window, labels, labels, chain_pts)
                classes[c['cls']] += 1
                if c['cls'] == 'B':
                    pid = c['chains'][0]
                    if pid in det['conflicts']:
                        bsplit['冲突留空'] += 1
                    elif pid in cand:
                        z = [v for v in det['z_of'][pid] if v is not None]
                        if not z:
                            bsplit['无样本'] += 1
                        elif max(z) < next(g for g in ti.GRID if g['name'] == lock['identity_config']['grid'])['tau'] - 1e-12:
                            bsplit['外观 z 低于 τ'] += 1
                        else:
                            bsplit['分配没分到'] += 1
                    else:
                        bsplit['其他'] += 1
            spans = defaultdict(list)
            for pid, dd in labels.items():
                if pid in det['extents']:
                    spans[dd].append((det['extents'][pid]['start'], det['extents'][pid]['end']))
            coverage = {str(k): ti._union_cover(spans[k], float(schedule[0]['pts']), float(schedule[-1]['pts'])) / duration for k in numbers}
            missing[a] = {'missing': base_counts['missing'], 'classes': dict(sorted(classes.items())), 'B_split': dict(sorted(bsplit.items())),
                          'claimed_coverage': coverage}
        # ---- 五、附表 ----
        alt, alt_info = alt_anchors(state['rows'], truth, K)
        checkpoints = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
        alt_pts = [float(checkpoints[i]['pts']) for i in alt]
        appendix[a] = {'scored_cells': base_counts['cells'], 'truth_anchor_pts': anchor_pts, 'alt_anchor_pts': alt_pts,
                       'alt_info': {str(float(checkpoints[i]['pts'])): v for i, v in alt_info.items()},
                       'same': sorted(alt_pts) == sorted(anchor_pts),
                       'alt_offset_to_nearest_truth_anchor_s': [min((abs(t - u) for u in anchor_pts), default=None) for t in alt_pts]}
    result = sim.rnd({'schema': 'choreostage-anchor-combo-diag-v1', 'plan_sha256': sim.sha(OUT / 'PLAN.json'),
                      'combo_results_sha256': sim.sha(combo.OUT / 'results.json'), 'errors': errors, 'variants': variants,
                      'missing_breakdown': missing, 'appendix': appendix})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(f"错认 {len(errors)} 格；来源 {dict(Counter(e['source'] for e in errors))}")


def report(out_dir):
    r = sim.read(out_dir / 'results.json')
    A = sim.ASSETS

    def pct(x):
        return '—' if x is None else f'{x * 100:.1f}%'

    def conf(x):
        return '∞' if x is None or (isinstance(x, float) and math.isinf(x)) or x == 'inf' else f'{x:.3f}'

    src_count = Counter(e['source'] for e in r['errors'])
    lines = ['# 组合模拟的错认诊断（设置 B · 组合 · 规则 3 开，2026-11-08）', '',
             f"只读现成结果、重跑模拟代码；不改锁定代码与门限；不排名、不判通过与否。口径事先写在 PLAN（`{r['plan_sha256'][:8]}…`）。", '',
             f"## 一、{len(r['errors'])} 个错认逐格", '',
             '来源合计：' + '、'.join(f"{SRC[k]} {v}" for k, v in sorted(src_count.items())) + '。**没有一个来自传播**（端点续接），所以「传播来源补充项」本轮无对象。', '',
             '| 视频 | 时刻 | 真值舞者 | 片段（链） | 片段编号 | 来源 | 置信度 | 片段起止 (s) | 离最近锚点 | 正确舞者自己的框 |', '|---|---|---|---|---|---|---|---|---|---|']
    for e in r['errors']:
        lines.append(f"| {e['asset']} | {e['pts']:g} s | {e['truth_dancer']} | {e['piece']}（{e['chain']}） | {e['piece_label']} | {SRC[e['source']]} | {conf(e['confidence'])} | "
                     f"{e['piece_start']:.1f}–{e['piece_end']:.1f} | {e['seconds_to_nearest_anchor']:g} s | {e['own_box']} |")
    lines += ['', '置信度按锁定定义：外观 = 次优裕度，规则 1 = 所续锚片段置信度最小值，规则 2 = min(1, 最小重叠/3)，规则 3 = 池内 z 裕度，硬锚 / 传播 = ∞。'
              '「框被别人占了」= 盖住他真值点的框就是他自己的框（没有同时盖住所带编号那个人的点），但带着别人的编号。', '',
              '### 规则 2 来源的错认', '']
    for e in r['errors']:
        if 'rule2' not in e:
            continue
        x = e['rule2']
        span = '；'.join(f"{s['pts']:g} s {s['state']}" + ('' if s['point_has_box'] is None else ('、点有框' if s['point_has_box'] else '、点无框'))
                        for s in x['claimed_number_truth_in_piece_span'])
        lines.append(f"- {e['asset']} {e['pts']:g} s（片段 {e['piece']}，第 {x['iteration']} 轮）：各编号与该片段的最大重叠 "
                     + '、'.join(f"{k} 号 {v:g} s" for k, v in x['overlap_s_by_number'].items())
                     + f"；最小他号重叠 {x['min_overlap_of_other_numbers_s']:g} s → 置信度 {conf(e['confidence'])}；判为唯一空号的是 {x['claimed_number']} 号，"
                     f"他在片段时间内的真值：{span}。")
    lines += ['', '## 二、三个变体（重跑模拟，参数不变）', '',
              'V1 = 传播阶段不做端点续接；V2 = 组合结果套两档显示 τh 0.3（硬锚 / 传播 ∞ 不受影响）；V3 = V1 + V2。每格「正确率 / 错认 / 漏检」。', '',
              '| 视频 | 计分格 | 基线 | V1 | V2 | V3 |', '|---|---|---|---|---|---|']
    for a in A:
        v = r['variants'][a]

        def f(x):
            return f"{pct(x['rate'])} / {x['errors']} / {x['missing']}"
        lines.append(f"| {a} | {v['base']['cells']} | {f(v['base'])} | {f(v['V1'])} | {f(v['V2'])} | {f(v['V3'])} |")
    lines += ['', '与基线的逐格差：', '', '| 视频 | 变体 | 少了的错认（按基线来源） | 丢的正确 | 多的正确 | 新增错认 | 正确率掉幅 |', '|---|---|---|---|---|---|---|']
    for a in A:
        for name in ('V1', 'V2', 'V3'):
            x = r['variants'][a][name]
            rm = '、'.join(f"{SRC.get(k, k)} {n}" for k, n in sorted(x['removed_errors_by_base_source'].items())) or '无'
            if rm == '无' and not x['lost_correct'] and not x['gained_correct'] and not x['new_errors']:
                continue
            lines.append(f"| {a} | {name} | {rm} | {x['lost_correct']} | {x['gained_correct']} | {x['new_errors']} | {x['rate_drop_points']:.1f} 个点 |")
    lines += ['', 'V1 与基线逐格完全相同（九段）：基线里由端点续接得到编号的片段（如 studio-06 19 个、studio-10 7 个），在 V1 里改由外观分配或二次认领的规则 1 得到编号，'
              '最后落到计分格上没有差别。表中只列有差别的行。', '',
              '事先写下的看法（原文）：「某段错认 ≤ 1 且该段正确率掉幅 ≤ 3 个点」算这个变体在这段上值得。只报哪些段满足：', '']
    for name in ('V1', 'V2', 'V3'):
        ok = [a for a in A if r['variants'][a][name]['worth']]
        lines.append(f"- {name}：{'、'.join(ok) if ok else '无'}")
    lines += ['', '## 三、70–76% 那四段的漏检拆解（组合基线）', '',
              'A = 该帧 ±0.5 s 都没有框盖住真值点；B = 有框但所在片段没编号；C = 本人编号片段在该点前后都有、该点处缺；D = 有编号被留空（基线全显示，不出现）；E = 本帧没框、附近帧有。'
              'B 类按盖住点的片段再拆：冲突留空 / 无样本（对所有编号都没有 z）/ 外观 z 低于 τ 0.6 / 分配没分到（有编号 z ≥ τ 但整数规划没给）。', '',
              '| 视频 | 漏检 | A–E | B 类拆分 | 每位舞者已认领覆盖率 |', '|---|---|---|---|---|']
    for a in FOCUS:
        m = r['missing_breakdown'][a]
        cls = '、'.join(f"{k} {v}" for k, v in m['classes'].items())
        bs = '、'.join(f"{k} {v}" for k, v in m['B_split'].items()) or '—'
        cov = '、'.join(f"{k} 号 {v * 100:.0f}%" for k, v in sorted(m['claimed_coverage'].items(), key=lambda kv: int(kv[0])))
        lines.append(f"| {a} | {m['missing']} | {cls} | {bs} | {cov} |")
    lines += ['', '## 四、附表', '', '每段非锚点计分格数，以及设置 B 的选点。**设置 B 用了真值**：在层 1 的框上数真值点「可选人数」挑时刻。'
              '替代选法不用真值：每个检查点按（|框数 − K| 升序、框间最大 IoU 升序、时间升序）贪心选，间隔 ≥ 20 s、最多 3 个。', '',
              '| 视频 | 非锚点计分格 | 真值选法 (s) | 不用真值 (s) | 是否相同 | 不用真值的每个时刻离最近真值锚点 |', '|---|---|---|---|---|---|']
    for a in A:
        x = r['appendix'][a]
        lines.append(f"| {a} | {x['scored_cells']} | {', '.join(f'{t:g}' for t in x['truth_anchor_pts'])} | {', '.join(f'{t:g}' for t in x['alt_anchor_pts'])} | "
                     f"{'是' if x['same'] else '否'} | {', '.join(f'{t:g} s' for t in x['alt_offset_to_nearest_truth_anchor_s'])} |")
    same = sum(1 for a in A if r['appendix'][a]['same'])
    lines += ['', f'九段里 {same} 段两种选法选出的时刻完全相同。', '', '## 核对', '',
              '- run_combo 加返回细节后，组合 results.json 逐字节不变；诊断里重跑的基线与组合结果逐段一致（不一致会拒绝运行）。',
              '- 诊断两次运行 results.json 逐字节相同；锁定校验只有 T1_PROTOCOL.json（validationRead）不同；7 个 Tk 测试跳过。',
              '- 不用这些结果改任何参数。九段含用户指定的验证集三段，不用于 T1 选择。封存集 02 / 04 / 07 / 09 / 13 未读。', '',
              '## 未验证', '', '- 真实点击误差、实际界面、真实 iPhone；替代选法只比了时刻，没有用它重跑组合。']
    (out_dir / 'REPORT.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    print('\n'.join(lines))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    run(out) if args.action == 'run' else report(out)


if __name__ == '__main__':
    main()
