"""协议 v3：72 组配置 × τh 网格（7 个值，τl 不再使用）下显示 / 留空两档重排，并拆解第 1 名与同配置 τh 0 的漏检。

只读链级导出（analysis/replay/，VERIFY = REPRODUCED）、冻结真值与评估帧表；不重放、不重跑；判定用 sparse_metrics_v2.score_v2，
不发任何复核信号（v3 没有复核），所以全部错认都是未提示错认。结果写 analysis/v3/，v1、v2 与复核相关文件不动。

python t1_grading_v3.py
"""
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_grading as gr  # noqa: E402
import t1_grading_answerfix as gaf  # noqa: E402
import t1_grading_v2 as g2  # noqa: E402
import t1_score as base  # noqa: E402
import t1_v3 as v3  # noqa: E402

OUT = RUN / 'analysis' / 'v3'
CLASSES = ('A', 'B', 'C', 'D', 'E', 'X')


def summarise(result):
    m = result['metrics']
    return {'correct': m['correct_checkpoints'], 'identity_errors': m['identity_error_checkpoints'],
            'errors': m['unflagged_identity_errors'], 'missing': m['missing_checkpoints'],
            'overlap': m['occlusion_overlap_checkpoints'], 'phantom': m['phantom_checkpoints'],
            'non_target': m['non_target_substitution_checkpoints']}


def tname(v):
    return 'inf' if math.isinf(v) else v


def main():
    plan, protocol = gr.load_inputs()
    if protocol.get('scoringRevision') != 'v3':
        raise SystemExit('T1_PROTOCOL.json 不是 v3')
    dev = protocol['split']['development']
    report_only = protocol['split']['developmentLowResolution']
    floor, cap = int(protocol['coverageFloor']['minimumCorrect']), int(protocol['hardCap']['max'])
    replay = RUN / 'analysis' / 'replay'
    grids = sorted({p.name.split('.', 1)[1].rsplit('.', 1)[0] for p in replay.glob('*.*-*-*-*.json')})
    sizes = (640, 960, 1280)
    points, started = [], time.perf_counter()
    contexts = {}
    for asset in [a for a in plan['assets'] if a['asset_id'] in dev + report_only]:
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        for size in sizes:
            dets = np.load(replay / f"{asset['asset_id']}-{size}.dets.npz")
            for g in grids:
                ctx = gaf.load_context(asset['asset_id'], size, g, truth, dets, duration)
                memo = {}
                for th in gr.T_HIGH:
                    shown = v3.two_tier(ctx['chains'], ctx['conf'], th)
                    sig = tuple(sorted(shown.items()))
                    if sig not in memo:
                        memo[sig] = summarise(ctx['scorer'].score(shown, []))
                    points.append(dict(memo[sig], asset=asset['asset_id'], size=size, grid=g, t_high=th))
        print(json.dumps({'asset': asset['asset_id'], 'points': len(points), 'seconds': round(time.perf_counter() - started)}), flush=True)
    index = {(p['asset'], p['size'], p['grid'], p['t_high']): p for p in points}
    rows = []
    for size in sizes:
        for g in grids:
            for th in gr.T_HIGH:
                per = {a: index[(a, size, g, th)] for a in dev}
                worst = max(dev, key=lambda a: (per[a]['errors'], per[a]['identity_errors']))
                r = {'size': size, 'grid': g, 't_high': th, 'name': f'{size} {g} τh {th:g}' if math.isfinite(th) else f'{size} {g} τh ∞',
                     **{k: sum(per[a][k] for a in dev) for k in ('correct', 'identity_errors', 'errors', 'missing', 'overlap', 'phantom', 'non_target')},
                     'worst_errors': per[worst]['errors'], 'worst_video': worst,
                     'per_video': {a: per[a] for a in dev},
                     'report_only': {a: index[(a, size, g, th)] for a in report_only}}
                r['scored'] = r['correct'] + r['identity_errors'] + r['missing'] + r['overlap'] + r['non_target']
                rows.append(r)
    ranked = v3.rank_v3(rows, floor, cap)
    ranked_v2 = v3.rank_v2_rule(rows, floor)
    v2_rank = {r['name']: i for i, r in enumerate(ranked_v2, 1)}
    v3_rank = {r['name']: i for i, r in enumerate(ranked, 1)}
    for r in rows:
        r['v3_rank'] = v3_rank.get(r['name'])
        r['v2_rule_rank'] = v2_rank.get(r['name'])
        r['passes_floor'] = r['correct'] >= floor
        r['passes_cap'] = r['worst_errors'] <= cap
    distinct, seen = [], set()
    for r in ranked:
        if (r['size'], r['grid']) not in seen:
            seen.add((r['size'], r['grid']))
            distinct.append(r)
    OUT.mkdir(parents=True, exist_ok=True)
    out = {'schema': 'choreostage-t1-grading-v3', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'protocol_version': protocol['protocolVersion'],
           'scoring_revision': 'v3', 'development_split': dev, 'report_only': report_only, 'coverage_floor': floor, 'hard_cap': cap,
           't_high_grid': [tname(t) for t in gr.T_HIGH], 'rows': [dict(r, t_high=tname(r['t_high'])) for r in rows],
           'passes_floor': sum(r['passes_floor'] for r in rows), 'passes_cap': sum(r['passes_cap'] for r in rows), 'eligible': len(ranked),
           'top5_dev_candidates_not_selected': [r['name'] for r in ranked[:5]],
           'top8_configs_dev_candidates_not_selected': [r['name'] for r in distinct[:8]],
           'v2_rule_top5_on_same_rows': [r['name'] for r in ranked_v2[:5]]}
    (OUT / 'points_v3.json').write_text(json.dumps([dict(p, t_high=tname(p['t_high'])) for p in points], ensure_ascii=False), encoding='utf-8')
    (OUT / 'grading_v3.json').write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    print(json.dumps({k: out[k] for k in ('passes_floor', 'passes_cap', 'eligible', 'top5_dev_candidates_not_selected',
                                          'top8_configs_dev_candidates_not_selected', 'v2_rule_top5_on_same_rows')}, ensure_ascii=False, indent=1))
    if ranked:
        top = ranked[0]
        breakdown = {'rows': []}
        for th in sorted({top['t_high'], 0.0}, reverse=True):
            breakdown['rows'].append(missing_breakdown(plan, dev, top['size'], top['grid'], th))
        (OUT / 'missing_breakdown.json').write_text(json.dumps(breakdown, ensure_ascii=False, indent=1), encoding='utf-8')
        for b in breakdown['rows']:
            print(json.dumps({k: b[k] for k in ('name', 'missing', 'by_class', 'by_video_class', 'A_by_state', 'D_by_sub')}, ensure_ascii=False))


def unclaimed_reason(chain, params):
    """链为什么没被全局分配认领（只读导出里的 z 与参数，复现 solve 里的变量筛选条件）。"""
    z = [v for v in (chain.get('z') or []) if v is not None]
    if not z:
        return 'no-appearance'
    best = max(z)
    if best < params['tau']:
        return 'z-below-tau'
    others = sorted(z)[:-1]
    if params.get('assign_margin') is not None and others and best - max(others) < params['assign_margin']:
        return 'margin-below-assign-margin'
    return 'lost-in-milp'


def missing_breakdown(plan, dev, size, g, th):
    replay = RUN / 'analysis' / 'replay'
    cells = []
    for asset in [a for a in plan['assets'] if a['asset_id'] in dev]:
        truth = base.load_truth(asset)
        w, h = truth['image_size']
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        dets = np.load(replay / f"{asset['asset_id']}-{size}.dets.npz")
        ctx = gaf.load_context(asset['asset_id'], size, g, truth, dets, duration)
        pts = [float(p) for p in dets['pts']]
        boxes = [[float(v) for v in b] for b in dets['bbox']]
        chain_of_row = ctx['chain_of_row']
        chain_dancer = {c['id']: c['dancer'] for c in ctx['chains']}
        chain_pts = defaultdict(list)
        for i, c in enumerate(chain_of_row):
            chain_pts[c].append(pts[i])
        shown = v3.two_tier(ctx['chains'], ctx['conf'], th)
        result = ctx['scorer'].score(shown, [])
        truth_rows = {round(cp['pts'], 6): cp for cp in truth['checkpoints']}
        order = np.argsort(pts)
        sorted_pts = np.asarray(pts)[order]
        for cp in result['checkpoints']:
            if cp.get('skipped'):
                continue
            for d, info in cp['dancers'].items():
                if info['outcome'] != 'missing':
                    continue
                entry = truth_rows[round(cp['pts'], 6)]['dancers'][d]
                point = (entry['point_xy_norm'][0] * w, entry['point_xy_norm'][1] * h)
                lo, hi = np.searchsorted(sorted_pts, cp['pts'] - v3.WINDOW - 1e-9), np.searchsorted(sorted_pts, cp['pts'] + v3.WINDOW + 1e-9, side='right')
                window = [(pts[i], boxes[i], chain_of_row[i]) for i in order[lo:hi]]
                cls = v3.classify_missing(int(d), point, cp['pts'], cp['frame_pts'], window, chain_dancer, shown, chain_pts)
                extra = {}
                if cls['cls'] == 'B':
                    c0 = cls['chains'][0]
                    box = next(b for p, b, c in window if c == c0 and abs(p - cp['pts']) <= v3.TOL + 1e-9 or (c == c0 and abs(p - cp['frame_pts']) < 1e-6))
                    torso = ((box[0] + box[2]) / 2.0, box[1] + 0.4 * (box[3] - box[1]))
                    vis = {int(k): (e['point_xy_norm'][0] * w, e['point_xy_norm'][1] * h)
                           for k, e in truth_rows[round(cp['pts'], 6)]['dancers'].items() if e['state'] == 'visible'}
                    inside = sorted((math.hypot(x - torso[0], y - torso[1]), k) for k, (x, y) in vis.items()
                                    if box[0] <= x <= box[2] and box[1] <= y <= box[3])
                    extra['box_on_dancer'] = bool(inside and inside[0][1] == int(d))
                    extra['unclaimed_reason'] = unclaimed_reason(ctx['by_id'][c0], ctx['rep']['params'])
                record = {'video': asset['asset_id'], 'pts': cp['pts'], 'dancer': int(d), 'state': entry['state'], **cls, **extra,
                          'chain_ranges': [{'chain': c, 'start': ctx['by_id'][c]['start'], 'end': ctx['by_id'][c]['end'], 'dancer': chain_dancer[c],
                                            'last_before': max((p for p in chain_pts[c] if p < cp['pts'] - v3.TOL), default=None),
                                            'first_after': min((p for p in chain_pts[c] if p > cp['pts'] + v3.TOL), default=None)}
                                           for c in cls['chains']]}
                cells.append(record)
    by_class = Counter(c['cls'] for c in cells)
    by_video_class = defaultdict(Counter)
    for c in cells:
        by_video_class[c['video']][c['cls']] += 1

    def pick(cls_name, n=5):
        group = [c for c in cells if c['cls'] == cls_name]
        if len(group) <= n:
            return group
        return [group[int(round(i))] for i in np.linspace(0, len(group) - 1, n)]

    name = f'{size} {g} τh {th:g}' if math.isfinite(th) else f'{size} {g} τh ∞'
    return {'name': name, 'size': size, 'grid': g, 't_high': tname(th), 'missing': len(cells),
            'by_class': {k: by_class.get(k, 0) for k in CLASSES},
            'by_video_class': {v: {k: by_video_class[v].get(k, 0) for k in CLASSES} for v in dev},
            'A_by_state': dict(Counter(c['state'] for c in cells if c['cls'] == 'A')),
            'D_by_sub': dict(Counter(c['sub'] for c in cells if c['cls'] == 'D')),
            'B_box_on_dancer': dict(Counter('on-dancer' if c['box_on_dancer'] else 'nearer-to-someone-else' for c in cells if c['cls'] == 'B')),
            'B_unclaimed_reason': dict(Counter(c['unclaimed_reason'] for c in cells if c['cls'] == 'B')),
            'B_distinct_chains': len({(c['video'], c['chains'][0]) for c in cells if c['cls'] == 'B'}),
            'samples_B': pick('B'), 'samples_C': pick('C'), 'cells': cells}


if __name__ == '__main__':
    main()
