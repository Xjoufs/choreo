"""只诊断、不调参、不改规则：第 1 名配置（含 v4 二次认领）开发集上剩余 B 类漏检的未认领链，逐条复算二次认领的门限。

范围：开发集 studio-05/06/10/case1/case3；studio-08 不进（只报告集，本轮任务只问开发集）；验证集与封存集不读。
输入（只读）：analysis/v4/grading_v4.json（第 1 名）、analysis/v4/analysis_v4.json（核对 B 类总数）、analysis/v4/replay/<开发集>.json、
analysis/replay/ 的 v3 链级导出与检测表、开发集真值。二次认领、漏检分类、评分全部调用现有函数（t1_identity.second_claim、
t1_v3.classify_missing、FastScorerV2），本文件只做逐条复算与汇总。
输出：analysis/v4/diag/diag_v4.json、top20.csv。

真值编号（任务说「按 points_v3 的归属」）：points_v3.json 只有逐视频计数、没有逐格归属，所以按 v3 评分本身的点归属规则在 B 格上取——
评分帧上该链的框盖住了哪位舞者的真值点、且该舞者记为漏检；一条链的 B 格分属几位舞者时取格数最多的为主编号，其余照列。

所有门限判断都在「第 1 名变体跑完之后的最终编号」上复算（二次认领是迭代到没有新认领为止，所以最终状态下每条未认领链都应被某条约束挡住；
复算若出现「可认领」即为不一致，脚本直接报错）。

python t1_v4_diag.py          测试：python -m unittest test_t1_v4_diag -v
"""
import csv
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_identity as ti  # noqa: E402

EPS = 1e-9
OUT = RUN / 'analysis' / 'v4' / 'diag'
FOCUS = (('studio-10', 38), ('studio-06', 469))
TOP_N = 20


# ---------- 纯函数（有测试） ----------

def _dist_px(box_a, box_b):
    pa, pb = ti._bottom(box_a), ti._bottom(box_b)
    return math.hypot(pa[0] - pb[0], pa[1] - pb[1])


def _pair(U, A, direction):
    """(间隔秒, 两端框底边中点距离像素)。前向：A 结束 → U 开始；后向：U 结束 → A 开始。与 second_claim 的取法相同。"""
    if direction == 'forward':
        return U['start'] - A['end'], _dist_px(A['last_box'], U['first_box'])
    return A['start'] - U['end'], _dist_px(U['last_box'], A['first_box'])


def _meets(gap, dist_px, params, median_h):
    return 0 < gap <= float(params['gap_t']) + EPS, dist_px <= float(params['gap_d']) * float(median_h) + EPS


def h1_overlaps(u, number, labels, by_id):
    """该编号已认领链里与未认领链 u 时间重叠 > 0 的，按重叠秒数从大到小。"""
    out = [{'chain': o, 'overlap_s': round(ti._span_overlap(by_id[u], by_id[o]), 3)}
           for o, n in labels.items() if n == number and o != u and ti._span_overlap(by_id[u], by_id[o]) > 0]
    return sorted(out, key=lambda r: (-r['overlap_s'], r['chain']))


def _h1_ok(u, number, labels, by_id, params):
    return all(ti._span_overlap(by_id[u], by_id[o]) <= float(params['overlap_max']) + EPS for o, n in labels.items() if n == number and o != u)


def _rivals(anchor, direction, labels, by_id, params, median_h):
    """这个断点（锚链 × 方向）上满足续接门限的未认领链（含被诊断的链本身）。"""
    A = by_id[anchor]
    out = []
    for v, n in labels.items():
        if n is not None:
            continue
        gap, d = _pair(by_id[v], A, direction)
        ok_gap, ok_dist = _meets(gap, d, params, median_h)
        if ok_gap and ok_dist:
            out.append(v)
    return sorted(out)


def rule1_side(u, number, labels, by_id, direction, params, median_h):
    """同编号在这个方向上最近的断点。没有任何同编号链在这一侧 → None。"""
    U = by_id[u]
    entries = []
    for a, n in labels.items():
        if n != number or a == u:
            continue
        gap, d = _pair(U, by_id[a], direction)
        if gap <= 0:
            continue
        ok_gap, ok_dist = _meets(gap, d, params, median_h)
        entries.append({'anchor': a, 'gap_s': round(gap, 3), 'distance_over_median_height': round(d / float(median_h), 3),
                        'gap_ok': ok_gap, 'distance_ok': ok_dist})
    if not entries:
        return None
    entries.sort(key=lambda e: (e['gap_s'], e['anchor']))
    within = [e for e in entries if e['gap_ok']]
    passing = [e for e in within if e['distance_ok']]
    rivals = {e['anchor']: _rivals(e['anchor'], direction, labels, by_id, params, median_h) for e in passing}
    return {'nearest': entries[0], 'within_gap_t': within, 'h3_rivals': rivals,
            'h3_blocked': bool(passing) and all(len(r) >= 2 for r in rivals.values())}


def rule1_found(u, labels, by_id, params, median_h):
    """u 在规则 1 门限下的全部（编号, 锚链, 方向, 间隔, 距离/中位框高），与 second_claim 的 found 相同。"""
    U = by_id[u]
    out = []
    for a, n in labels.items():
        if n is None or a == u:
            continue
        for direction in ('forward', 'backward'):
            gap, d = _pair(U, by_id[a], direction)
            ok_gap, ok_dist = _meets(gap, d, params, median_h)
            if ok_gap and ok_dist:
                out.append({'number': n, 'anchor': a, 'direction': direction, 'gap_s': round(gap, 3),
                            'distance_over_median_height': round(d / float(median_h), 3)})
    return sorted(out, key=lambda f: (f['gap_s'], f['anchor'], f['direction']))


def _side_status(side, status_of_number):
    if side is None:
        return 'no-anchor'
    near = side['nearest']
    if not near['gap_ok']:
        return 'gap-over'
    if not near['distance_ok']:
        return 'distance-over'
    if len(side['h3_rivals'].get(near['anchor'], [])) >= 2:
        return 'h3'
    return status_of_number


def rule1_status(u, number, labels, by_id, params, median_h):
    """规则 1 对编号 number 的逐条判定，次序与 second_claim 相同：门限 → H3 → H1 → H2。"""
    sides = {d: rule1_side(u, number, labels, by_id, d, params, median_h) for d in ('forward', 'backward')}
    found = rule1_found(u, labels, by_id, params, median_h)
    rivals = {(f['anchor'], f['direction']): _rivals(f['anchor'], f['direction'], labels, by_id, params, median_h) for f in found}
    after_h3 = [f for f in found if len(rivals[(f['anchor'], f['direction'])]) == 1]
    after_h1 = [f for f in after_h3 if _h1_ok(u, f['number'], labels, by_id, params)]
    numbers = sorted({f['number'] for f in after_h1})
    mine = [f for f in found if f['number'] == number]
    h1_blocked = not _h1_ok(u, number, labels, by_id, params)
    if not mine:
        status = 'no-anchor' if all(s is None for s in sides.values()) else 'over-threshold'
    elif not any(f in after_h3 for f in mine):
        status = 'h3'
    elif h1_blocked:
        status = 'h1'
    elif len(numbers) != 1:
        status = 'h2'
    else:
        status = 'claimable'
    for d, s in sides.items():
        if s is not None:
            s['status'] = _side_status(s, status)
    return {'forward': sides['forward'], 'backward': sides['backward'], 'h1_blocked': h1_blocked,
            'numbers_after_h3_h1': numbers, 'other_numbers_in_threshold': [f for f in found if f['number'] != number],
            'h3_rival_counts': {f"{f['anchor']}-{f['direction']}": len(rivals[(f['anchor'], f['direction'])]) for f in found},
            'status': status}


def rule2_status(u, labels, by_id, numbers, params):
    """规则 2（排他）：u 时间段内各编号的覆盖率、空着的编号（覆盖 < cover_min）。"""
    U = by_id[u]
    duration = U['end'] - U['start']
    raw = {}
    for k in numbers:
        spans = [(by_id[o]['start'], by_id[o]['end']) for o, n in labels.items() if n == k]
        raw[k] = ti._union_cover(spans, U['start'], U['end']) / duration if duration > 0 else 0.0
    free = [k for k in numbers if raw[k] < float(params['cover_min']) - EPS]
    out = {'duration_s': round(duration, 3), 'duration_ok': duration > 0 and duration >= float(params['min_len']) - EPS,
           'cover': {k: round(v, 4) for k, v in raw.items()}, 'free': free, 'free_count': len(free)}
    if len(free) == 1:
        out['h1_overlaps_of_free'] = h1_overlaps(u, free[0], labels, by_id)
    if not params.get('exclusion'):
        status = 'exclusion-off'
    elif not out['duration_ok']:
        status = 'too-short'
    elif not free:
        status = 'no-free-number'
    elif len(free) > 1:
        status = 'several-free'
    elif not _h1_ok(u, free[0], labels, by_id, params):
        status = 'h1'
    else:
        status = 'claimable'
    out['status'] = status
    return out


def number_timeline(labels, by_id, numbers, t0, t1):
    """整段 [t0, t1] 里每个编号：已认领链覆盖的时长占比、链数、最长一段没有任何该编号链的空窗。"""
    out = {}
    for k in numbers:
        spans = sorted((max(by_id[o]['start'], t0), min(by_id[o]['end'], t1)) for o, n in labels.items() if n == k)
        spans = [(s, e) for s, e in spans if e > s]
        merged = []
        for s, e in spans:
            if merged and s <= merged[-1][1] + EPS:
                merged[-1][1] = max(merged[-1][1], e)
            else:
                merged.append([s, e])
        bounds = [t0] + [v for s, e in merged for v in (s, e)] + [t1]
        gaps = [(bounds[i + 1] - bounds[i], bounds[i], bounds[i + 1]) for i in range(0, len(bounds), 2)]
        g = max(gaps, key=lambda x: (x[0], -x[1]))
        out[k] = {'cover': round(sum(e - s for s, e in merged) / (t1 - t0), 4), 'chains': len(spans),
                  'longest_gap_s': round(g[0], 3), 'longest_gap': [round(g[1], 3), round(g[2], 3)]}
    return out


def _inside(box, p):
    return box[0] <= p[0] <= box[2] and box[1] <= p[1] <= box[3]


def chain_cells(cid, label, checkpoints, start=None, end=None):
    """评分帧上链 cid 的框盖住了谁：盖住 label 本人的真值点 → right；只盖住别人 → wrong（记下是谁）；没盖住任何真值点 → no_point。
    checkpoints: [{pts, rows: [(链, 框)], visible: {舞者: (x, y)}}]；可只看 [start, end] 内的检查点。"""
    right = wrong = none = 0
    who = Counter()
    for cp in checkpoints:
        if start is not None and cp['pts'] < start - EPS or end is not None and cp['pts'] > end + EPS:
            continue
        boxes = [b for c, b in cp['rows'] if c == cid]
        if not boxes:
            continue
        inside = sorted(d for d, p in cp['visible'].items() if _inside(boxes[0], p))
        if label is not None and label in inside:
            right += 1
        elif inside:
            wrong += 1
            who.update(inside)
        else:
            none += 1
    return {'right': right, 'wrong': wrong, 'wrong_dancers': dict(sorted(who.items())), 'no_point': none}


def verdict(cells):
    if cells['right'] and not cells['wrong']:
        return 'right'
    if cells['wrong'] and not cells['right']:
        return 'wrong'
    if cells['right'] and cells['wrong']:
        return 'mixed'
    return 'no-evidence'


# ---------- 读数据、复算、写结果 ----------

def _load():
    import t1_grading as gr
    import t1_grading_v4 as gv4
    import t1_replay_v4 as rv
    g = json.loads((RUN / 'analysis' / 'v4' / 'grading_v4.json').read_text(encoding='utf-8'))
    top = next(r for r in g['rows'] if r.get('rank') == 1)
    top['t_high'] = math.inf if top['t_high'] == 'inf' else float(top['t_high'])
    plan, protocol = gr.load_inputs()
    dev = protocol['split']['development']
    assets = {a['asset_id']: a for a in plan['assets']}
    results = {}
    for a in dev:
        results.update(json.loads((RUN / 'analysis' / 'v4' / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    params = next(v for v in rv.VARIANTS if v['name'] == top['variant'])
    keys = {a: gv4.Key(assets[a], top['size'], top['grid'], results) for a in dev}
    return top, dev, params, keys, results


def _b_cells(k, top):
    """与 t1_grading_v4.breakdown 同一循环（只读），保留逐格明细。"""
    import t1_grading_v3 as gv3
    import t1_v3 as v3
    chains, shown = k.shown(top['variant'], top['t_high'])
    by_id = {c['id']: c for c in chains}
    w, h = k.truth['image_size']
    pts = [float(p) for p in k.dets['pts']]
    boxes = [[float(v) for v in b] for b in k.dets['bbox']]
    cor = k.rep['chain_of_row']
    chain_dancer = {c['id']: c['dancer'] for c in chains}
    chain_pts = defaultdict(list)
    for i, c in enumerate(cor):
        chain_pts[c].append(pts[i])
    order = np.argsort(pts)
    sorted_pts = np.asarray(pts)[order]
    truth_rows = {round(cp['pts'], 6): cp for cp in k.truth['checkpoints']}
    result = k.scorer.score(shown, [])
    frame_rows = defaultdict(list)
    for i, p in enumerate(pts):
        frame_rows[round(p, 6)].append(i)
    cells, checkpoints = [], []
    for cp in result['checkpoints']:
        if cp.get('skipped'):
            continue
        entry_all = truth_rows[round(cp['pts'], 6)]['dancers']
        if cp['frame_pts'] is not None:
            checkpoints.append({'pts': cp['pts'], 'rows': [(cor[i], boxes[i]) for i in frame_rows[round(cp['frame_pts'], 6)]],
                                'visible': {int(d): (e['point_xy_norm'][0] * w, e['point_xy_norm'][1] * h)
                                            for d, e in entry_all.items() if e['state'] == 'visible'}})
        for d, info in cp['dancers'].items():
            if info['outcome'] != 'missing':
                continue
            entry = entry_all[d]
            point = (entry['point_xy_norm'][0] * w, entry['point_xy_norm'][1] * h)
            lo = np.searchsorted(sorted_pts, cp['pts'] - v3.WINDOW - 1e-9)
            hi = np.searchsorted(sorted_pts, cp['pts'] + v3.WINDOW + 1e-9, side='right')
            window = [(pts[i], boxes[i], cor[i]) for i in order[lo:hi]]
            cls = v3.classify_missing(int(d), point, cp['pts'], cp['frame_pts'], window, chain_dancer, shown, chain_pts)
            rec = {'pts': cp['pts'], 'dancer': int(d), 'state': entry['state'], **cls}
            if cls['cls'] == 'B':
                rec['unclaimed_reason'] = gv3.unclaimed_reason(by_id[cls['chains'][0]], k.rep['params'])
            cells.append(rec)
    return chains, cells, checkpoints


def _claim_input(k, chains):
    rows = defaultdict(list)
    for i, c in enumerate(k.rep['chain_of_row']):
        rows[c].append(i)
    bbox = k.dets['bbox']
    return [dict(id=c['id'], start=c['start'], end=c['end'], dancer=c['dancer'], first_box=[float(v) for v in bbox[rows[c['id']][0]]],
                 last_box=[float(v) for v in bbox[rows[c['id']][-1]]]) for c in chains]


def _how(c):
    if c.get('reclaimed'):
        return 'reclaimed-' + c['reclaimed']['rule']
    if c.get('seed') is not None:
        return 'seed'
    return 'bridged' if c.get('bridged') else 'assigned'


def diagnose_chain(u, cells_of_u, ctx):
    by_id, labels, chains, params, median_h, numbers, checkpoints, rep_params = (
        ctx['by_id'], ctx['labels'], ctx['chains'], ctx['params'], ctx['median_h'], ctx['numbers'], ctx['checkpoints'], ctx['rep_params'])
    import t1_grading_v3 as gv3
    U = by_id[u]
    by_dancer = Counter(c['dancer'] for c in cells_of_u)
    ranked = sorted(by_dancer.items(), key=lambda kv: (-kv[1], kv[0]))
    per_number = {}
    for d, _n in ranked:
        overlaps = []
        for o in h1_overlaps(u, d, labels, by_id):
            oc = chains[o['chain']]
            inside = chain_cells(o['chain'], d, checkpoints, U['start'], U['end'])
            whole = chain_cells(o['chain'], d, checkpoints)
            overlaps.append(dict(o, start=oc['start'], end=oc['end'], how=_how(oc), cells_in_span=inside, cells_whole_chain=whole,
                                 verdict_in_span=verdict(inside), verdict_whole_chain=verdict(whole)))
        r1 = rule1_status(u, d, labels, by_id, params, median_h)
        for f in r1['other_numbers_in_threshold']:
            ov = h1_overlaps(u, f['number'], labels, by_id)
            f.update(h1_max_overlap_s=ov[0]['overlap_s'] if ov else 0.0, h1_blocked=not _h1_ok(u, f['number'], labels, by_id, params),
                     h3_rivals=r1['h3_rival_counts'][f"{f['anchor']}-{f['direction']}"])
        per_number[d] = {'b_cells': by_dancer[d], 'h1': {'blocked': not _h1_ok(u, d, labels, by_id, params), 'overlaps': overlaps},
                         'rule1': r1}
    return {'chain': u, 'start': U['start'], 'end': U['end'], 'duration_s': round(U['end'] - U['start'], 3),
            'b_cells': len(cells_of_u), 'b_cell_pts': sorted(c['pts'] for c in cells_of_u),
            'truth_number': ranked[0][0], 'b_cells_by_dancer': dict(ranked),
            'points_in_box_whole_chain': chain_cells(u, None, checkpoints)['wrong_dancers'],
            'unclaimed_reason': gv3.unclaimed_reason(chains[u], rep_params),
            'z': chains[u].get('z'), 'per_number': per_number,
            'rule2': rule2_status(u, labels, by_id, numbers, params)}


def main():
    top, dev, params, keys, results = _load()
    an = json.loads((RUN / 'analysis' / 'v4' / 'analysis_v4.json').read_text(encoding='utf-8'))
    checks = {}
    all_cells, ctxs = [], {}
    for a in dev:
        k = keys[a]
        chains, cells, checkpoints = _b_cells(k, top)
        res = results[f"{a}-{top['size']}.{top['grid']}"][top['variant']]
        median_h = float(res['median_height_px'])
        npz_median = float(np.median(k.dets['bbox'][:, 3] - k.dets['bbox'][:, 1]))
        if abs(median_h - npz_median) > 1e-3:
            raise SystemExit(f'{a} 中位框高不一致：{median_h} vs {npz_median}')
        numbers = list(k.rep['dancers'])
        final_in = _claim_input(k, chains)
        base_in = _claim_input(k, k.chains('off'))
        replayed, _ = ti.second_claim(base_in, numbers, params, median_h)
        expected = {int(c): int(res['labels'][c]) for c in res['reclaimed']}
        fixpoint, _ = ti.second_claim(final_in, numbers, params, median_h)
        checks[a] = {'replayed_claims_equal_v4': {int(c): int(n) for c, n in replayed.items()} == expected,
                     'final_state_is_fixpoint': fixpoint == {}, 'reclaimed_chains': len(expected), 'median_height_px': median_h}
        if not checks[a]['replayed_claims_equal_v4'] or not checks[a]['final_state_is_fixpoint']:
            raise SystemExit(f'{a} 复算与 v4 重放不一致：{checks[a]}')
        by_id = {c['id']: c for c in final_in}
        ctxs[a] = {'by_id': by_id, 'labels': {c['id']: c['dancer'] for c in final_in}, 'chains': {c['id']: c for c in chains},
                   'params': params, 'median_h': median_h, 'numbers': numbers, 'checkpoints': checkpoints, 'rep_params': k.rep['params']}
        ctxs[a]['timeline'] = number_timeline(ctxs[a]['labels'], by_id, numbers, 0.0, float(k.duration))
        for c in cells:
            all_cells.append(dict(c, video=a))
    by_class = Counter(c['cls'] for c in all_cells)
    reasons = Counter(c['unclaimed_reason'] for c in all_cells if c['cls'] == 'B')
    expect = an['missing_breakdown_top']
    if dict(by_class) != expect['by_class'] or dict(reasons) != expect['B_unclaimed_reason']:
        raise SystemExit(f'B 类复算与 analysis_v4 不一致：{dict(by_class)} {dict(reasons)}')
    checks['b_class_recount'] = {'by_class': dict(by_class), 'B_unclaimed_reason': dict(reasons), 'equals_analysis_v4': True}
    b_by_video_dancer = defaultdict(Counter)
    for c in all_cells:
        if c['cls'] == 'B':
            b_by_video_dancer[c['video']][c['dancer']] += 1
    cells_of = defaultdict(list)
    for c in all_cells:
        if c['cls'] == 'B':
            for ch in c['chains']:
                cells_of[(c['video'], ch)].append(c)
    order = sorted(cells_of, key=lambda vk: (-(ctxs[vk[0]]['by_id'][vk[1]]['end'] - ctxs[vk[0]]['by_id'][vk[1]]['start']), vk[0], vk[1]))
    top20 = order[:TOP_N]
    picked = list(FOCUS) + [vk for vk in top20 if vk not in FOCUS]
    out_chains = []
    for a, u in picked:
        if (a, u) not in cells_of:
            out_chains.append({'video': a, 'chain': u, 'in_b_class': False})
            continue
        d = diagnose_chain(u, cells_of[(a, u)], ctxs[a])
        if any(p['rule1']['status'] == 'claimable' for p in d['per_number'].values()) or d['rule2']['status'] == 'claimable':
            raise SystemExit(f'{a} 链 {u} 在最终状态下复算为可认领，与 second_claim 迭代到不动点矛盾')
        out_chains.append({'video': a, 'focus': (a, u) in FOCUS, 'rank_by_duration': order.index((a, u)) + 1, 'in_top20': (a, u) in top20, **d})
    summary = summarise([c for c in out_chains if c.get('in_top20')])
    out = {'schema': 'choreostage-t1-v4-unclaimed-diagnosis', 'row': top['name'], 'variant_params': params, 'development_split': dev,
           'b_chains_total': len(cells_of), 'b_cells_total': by_class.get('B', 0), 'top_n': TOP_N,
           'top20_b_cells': sum(len(cells_of[vk]) for vk in top20), 'checks': checks, 'summary': summary, 'chains': out_chains,
           'b_cells_by_video_dancer': {v: dict(sorted(b_by_video_dancer[v].items())) for v in dev if b_by_video_dancer[v]},
           'number_timeline': {a: {'duration_s': round(float(keys[a].duration), 3), 'numbers': ctxs[a]['timeline']} for a in dev},
           'truth_number_rule': '评分帧上该链框盖住、且记为漏检的舞者（v3 评分的点归属）；B 格分属多人时取格数最多者为主编号',
           'notes': ['门限在第 1 名变体的最终编号上复算；second_claim 迭代到不动点，最终状态复算无新认领（checks.final_state_is_fixpoint）',
                     'studio-08 只报告集不在本表；验证集、封存集未读取']}
    OUT.mkdir(parents=True, exist_ok=True)
    import t1_score as base
    base.write(OUT / 'diag_v4.json', out)
    write_csv(out_chains)
    print(json.dumps({'row': out['row'], 'checks': checks, 'summary': summary}, ensure_ascii=False, indent=1))


def summarise(chains):
    primary = [c['per_number'][c['truth_number']] for c in chains]
    h1_verdicts = Counter()
    for p in primary:
        if p['h1']['blocked']:
            worst = max(p['h1']['overlaps'], key=lambda o: o['overlap_s'])
            h1_verdicts[worst['verdict_in_span']] += 1
    return {'chains': len(chains), 'b_cells': sum(c['b_cells'] for c in chains),
            'rule1_status_primary': dict(Counter(p['rule1']['status'] for p in primary)),
            'h1_blocked_primary': sum(1 for p in primary if p['h1']['blocked']),
            'h1_longest_overlap_chain_verdict_in_span': dict(h1_verdicts),
            'rule2_status': dict(Counter(c['rule2']['status'] for c in chains)),
            'rule2_free_count': dict(sorted(Counter(c['rule2']['free_count'] for c in chains).items())),
            'unclaimed_reason': dict(Counter(c['unclaimed_reason'] for c in chains)),
            'by_video': dict(Counter(c['video'] for c in chains))}


def write_csv(chains):
    with (OUT / 'top20.csv').open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['rank_by_duration', 'focus', 'video', 'chain', 'start', 'end', 'duration_s', 'b_cells', 'truth_number', 'b_cells_by_dancer',
                    'h1_blocked', 'h1_overlaps(chain:s:verdict_in_span)', 'fwd_anchor', 'fwd_gap_s', 'fwd_dist_mh', 'fwd_status',
                    'bwd_anchor', 'bwd_gap_s', 'bwd_dist_mh', 'bwd_status', 'rule1_status', 'rule2_status', 'rule2_free_count', 'rule2_free',
                    'unclaimed_reason'])
        for c in chains:
            if not c.get('b_cells'):
                continue
            p = c['per_number'][c['truth_number']]
            side = [(s['nearest']['anchor'], s['nearest']['gap_s'], s['nearest']['distance_over_median_height'], s['status']) if s else ('', '', '', 'no-anchor')
                    for s in (p['rule1']['forward'], p['rule1']['backward'])]
            w.writerow([c['rank_by_duration'], c['focus'], c['video'], c['chain'], c['start'], c['end'], c['duration_s'], c['b_cells'], c['truth_number'],
                        json.dumps(c['b_cells_by_dancer']), p['h1']['blocked'],
                        ' '.join(f"{o['chain']}:{o['overlap_s']}:{o['verdict_in_span']}" for o in p['h1']['overlaps']),
                        *side[0], *side[1], p['rule1']['status'], c['rule2']['status'], c['rule2']['free_count'], ' '.join(map(str, c['rule2']['free'])),
                        c['unclaimed_reason']])


if __name__ == '__main__':
    main()
