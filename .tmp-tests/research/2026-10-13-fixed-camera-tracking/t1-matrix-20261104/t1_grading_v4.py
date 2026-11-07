"""本轮评分与分析：基础配置 × (off + 12 个二次认领变体) × τh（沿用 v3 的 7 个值），按协议 v3 的规则排名。

输入：analysis/v4/ALIGN_v4.json（必须 ALIGNED）、analysis/v4/replay/<asset>.json（二次认领结果）、v3 链级导出 analysis/replay/。
评分：sparse_metrics_v2.score_v2，两档（t1_v3.two_tier），不发复核信号；二次认领链的置信度见 t1_v4.confidences。
输出：analysis/v4/grading_v4.json、points_v4.json、table_v4.csv、analysis_v4.json。v1 / v2 / v3 文件不动。

python t1_grading_v4.py
"""
import copy
import csv
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_answers as ta  # noqa: E402
import t1_grading as gr  # noqa: E402
import t1_grading_v2 as g2  # noqa: E402
import t1_grading_v3 as gv3  # noqa: E402
import t1_score as base  # noqa: E402
import t1_v3 as v3  # noqa: E402
import t1_v4 as v4  # noqa: E402

OUT = RUN / 'analysis' / 'v4'
REPLAY = RUN / 'analysis' / 'replay'
V3_TOP = (1280, 'osnet-t60-a30-l30', 'off', 0.0)
WATCH = {('studio-10', 1280, 'osnet-t60-a30-l30'): 38, ('studio-06', 1280, 'osnet-t60-a30-l30'): 469}
FUSED = (1280, 'fused-t60-ax-l60')


def tname(t):
    return 'inf' if math.isinf(t) else t


def row_name(size, g, variant, th):
    return f'{size} {g} · {variant} · τh {"∞" if math.isinf(th) else f"{th:g}"}'


def apply_variant(chains, result):
    out = copy.deepcopy(chains)
    if result is None:
        return out
    for c in out:
        k = str(c['id'])
        if k in result['reclaimed']:
            c['dancer'] = result['labels'][k]
            c['reclaimed'] = result['reclaimed'][k]
    return out


class Key:
    """一段视频 × 分辨率 × 配置：v3 导出、检测表、真值、评分器。"""

    def __init__(self, asset, size, g, results):
        self.asset, self.size, self.g = asset, size, g
        self.truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        self.duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        self.dets = np.load(REPLAY / f"{asset['asset_id']}-{size}.dets.npz")
        self.rep = json.loads((REPLAY / f"{asset['asset_id']}-{size}.{g}.json").read_text(encoding='utf-8'))
        self.results = results.get(f"{asset['asset_id']}-{size}.{g}", {})
        self.scorer = g2.FastScorerV2(self.truth, self.dets['frame_index'], self.dets['pts'], self.dets['bbox'], self.rep['chain_of_row'], self.duration)

    def chains(self, variant):
        return apply_variant(self.rep['chains'], None if variant == 'off' else self.results[variant])

    def shown(self, variant, th):
        chains = self.chains(variant)
        return chains, v3.two_tier(chains, v4.confidences(chains), th)


def main():
    align = base.read(OUT / 'ALIGN_v4.json')
    if align['status'] != 'ALIGNED':
        raise SystemExit('二次认领重放未对齐，拒绝评分')
    plan, protocol = gr.load_inputs()
    if protocol.get('scoringRevision') != 'v3':
        raise SystemExit('协议不是 v3')
    dev, report_only = protocol['split']['development'], protocol['split']['developmentLowResolution']
    floor, cap = int(protocol['coverageFloor']['minimumCorrect']), int(protocol['hardCap']['max'])
    configs = [tuple(c) for c in align['configs']]
    variants = ['off'] + align['variants']
    assets = {a['asset_id']: a for a in plan['assets']}
    results = {}
    for a in dev + report_only:
        results.update(json.loads((OUT / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    keys, points = {}, []
    started = time.perf_counter()
    for a in dev + report_only:
        for size, g in configs:
            k = Key(assets[a], size, g, results)
            keys[(a, size, g)] = k
            memo = {}
            for variant in variants:
                for th in gr.T_HIGH:
                    _chains, shown = k.shown(variant, th)
                    sig = tuple(sorted(shown.items()))
                    if sig not in memo:
                        memo[sig] = gv3.summarise(k.scorer.score(shown, []))
                    points.append(dict(memo[sig], asset=a, size=size, grid=g, variant=variant, t_high=th))
        print(json.dumps({'asset': a, 'points': len(points), 'seconds': round(time.perf_counter() - started)}), flush=True)
    index = {(p['asset'], p['size'], p['grid'], p['variant'], p['t_high']): p for p in points}
    rows = []
    for size, g in configs:
        for variant in variants:
            for th in gr.T_HIGH:
                per = {a: index[(a, size, g, variant, th)] for a in dev}
                worst = max(dev, key=lambda a: (per[a]['errors'], per[a]['identity_errors']))
                r = {'size': size, 'grid': g, 'variant': variant, 't_high': th, 'name': row_name(size, g, variant, th),
                     **{m: sum(per[a][m] for a in dev) for m in ('correct', 'identity_errors', 'errors', 'missing', 'overlap', 'phantom', 'non_target')},
                     'errors_by_video': {a: per[a]['errors'] for a in dev}, 'worst_errors': per[worst]['errors'], 'worst_video': worst,
                     'report_only': {a: index[(a, size, g, variant, th)] for a in report_only},
                     'reclaimed_chains': sum(results.get(f'{a}-{size}.{g}', {}).get(variant, {}).get('reclaimed_chains', 0) for a in dev)}
                rows.append(r)
    ranked = v3.rank_v3(rows, floor, cap)
    rank = {r['name']: i for i, r in enumerate(ranked, 1)}
    for r in rows:
        r['rank'] = rank.get(r['name'])
        r['passes_floor'], r['passes_cap'] = r['correct'] >= floor, r['worst_errors'] <= cap
    # off 变体必须与 v3 的两档结果逐项相同
    g3 = json.loads((RUN / 'analysis' / 'v3' / 'grading_v3.json').read_text(encoding='utf-8'))
    v3_rows = {(r['size'], r['grid'], (math.inf if r['t_high'] == 'inf' else r['t_high'])): r for r in g3['rows']}
    mismatch = [r['name'] for r in rows if r['variant'] == 'off' and any(r[m] != v3_rows[(r['size'], r['grid'], r['t_high'])][m]
                                                                         for m in ('correct', 'errors', 'missing', 'overlap', 'worst_errors'))]
    if mismatch:
        raise SystemExit(f'off 变体与 v3 不一致：{mismatch[:5]}')
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'points_v4.json').write_text(json.dumps([dict(p, t_high=tname(p['t_high'])) for p in points], ensure_ascii=False), encoding='utf-8')
    with (OUT / 'table_v4.csv').open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['rank', 'size', 'grid', 'variant', 't_high', 'correct', *[f'errors_{a}' for a in dev], 'errors_total', 'worst_errors', 'worst_video',
                    'missing', 'overlap', 'passes_floor', 'passes_cap', 'reclaimed_chains'])
        for r in sorted(rows, key=lambda r: (r['rank'] is None, r['rank'] or 0, -r['correct'])):
            w.writerow([r['rank'] or '', r['size'], r['grid'], r['variant'], tname(r['t_high']), r['correct'], *[r['errors_by_video'][a] for a in dev],
                        r['errors'], r['worst_errors'], r['worst_video'], r['missing'], r['overlap'], r['passes_floor'], r['passes_cap'], r['reclaimed_chains']])
    top = ranked[0] if ranked else None
    v3_top = next(r for r in rows if (r['size'], r['grid'], r['variant'], r['t_high']) == V3_TOP)
    analysis = {'eligible': len(ranked), 'passes_floor': sum(r['passes_floor'] for r in rows), 'passes_cap': sum(r['passes_cap'] for r in rows),
                'rows': len(rows), 'top10': [r['name'] for r in ranked[:10]], 'v3_top': v3_top['name'],
                'criterion': {'rule': '第 1 名正确 ≥ 500，且最差视频错认不增加（不超过 v3 第 1 名的最差视频错认）',
                              'top_correct': top['correct'] if top else None, 'top_worst_errors': top['worst_errors'] if top else None,
                              'v3_top_worst_errors': v3_top['worst_errors'],
                              'met': bool(top and top['correct'] >= 500 and top['worst_errors'] <= v3_top['worst_errors'])}}
    if top:
        analysis['diff_vs_v3_top'] = cell_diff(keys, dev, v3_top, top)
        analysis['missing_breakdown_top'] = breakdown(keys, dev, top)
    analysis['fused'] = [{k: r[k] for k in ('name', 'variant', 't_high', 'correct', 'worst_errors', 'worst_video', 'errors', 'missing', 'overlap',
                                            'passes_floor', 'passes_cap', 'rank', 'reclaimed_chains')}
                         for r in rows if (r['size'], r['grid']) == FUSED]
    analysis['watch_chains'] = watch(keys, variants, top)
    out = {'schema': 'choreostage-t1-grading-v4-reclaim', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'protocol_version': protocol['protocolVersion'],
           'scoring_revision': 'v3', 'coverage_floor': floor, 'hard_cap': cap, 'development_split': dev, 'report_only': report_only,
           'configs': [list(c) for c in configs], 'variants': variants, 't_high_grid': [tname(t) for t in gr.T_HIGH],
           'rows': [dict(r, t_high=tname(r['t_high'])) for r in rows]}
    (OUT / 'grading_v4.json').write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    (OUT / 'analysis_v4.json').write_text(json.dumps(analysis, ensure_ascii=False, indent=1, default=lambda o: tname(o) if isinstance(o, float) else str(o)), encoding='utf-8')
    print(json.dumps({k: analysis[k] for k in ('eligible', 'passes_floor', 'passes_cap', 'top10', 'criterion')}, ensure_ascii=False, indent=1))


def outcomes(result):
    return {(cp['pts'], int(d)): (info['outcome'], cp['frame_pts']) for cp in result['checkpoints'] if not cp.get('skipped') for d, info in cp['dancers'].items()}


def cell_diff(keys, dev, old, new):
    v3_cells = {}
    br = json.loads((RUN / 'analysis' / 'v3' / 'missing_breakdown.json').read_text(encoding='utf-8'))['rows'][0]
    for c in br['cells']:
        v3_cells[(c['video'], c['pts'], c['dancer'])] = c['cls']
    trans = Counter()
    recovered_by_v3_class = Counter()
    by_rule = defaultdict(Counter)
    to_error = []
    for a in dev:
        ko, kn = keys[(a, old['size'], old['grid'])], keys[(a, new['size'], new['grid'])]
        _co, so = ko.shown(old['variant'], old['t_high'])
        chains_n, sn = kn.shown(new['variant'], new['t_high'])
        oo, on = outcomes(ko.scorer.score(so, [])), outcomes(kn.scorer.score(sn, []))
        reclaimed = {c['id']: c['reclaimed']['rule'] for c in chains_n if 'reclaimed' in c and sn.get(c['id']) is not None}
        w, h = kn.truth['image_size']
        truth_at = {cp['pts']: cp for cp in kn.truth['checkpoints']}
        pts = [float(p) for p in kn.dets['pts']]
        for cell, (before, _f) in oo.items():
            after, frame_pts = on[cell]
            if before == after:
                continue
            trans[f'{before}→{after}'] += 1
            if before == 'missing' and after == 'correct':
                recovered_by_v3_class[v3_cells.get((a, cell[0], cell[1]), '?')] += 1
            rule = 'not-a-reclaimed-chain'
            entry = truth_at[cell[0]]['dancers'][str(cell[1])]
            if entry['state'] == 'visible' and frame_pts is not None:
                x, y = entry['point_xy_norm'][0] * w, entry['point_xy_norm'][1] * h
                for i, p in enumerate(pts):
                    if abs(p - frame_pts) < 1e-6:
                        b = kn.dets['bbox'][i]
                        c = kn.rep['chain_of_row'][i]
                        if c in reclaimed and b[0] <= x <= b[2] and b[1] <= y <= b[3]:
                            rule = reclaimed[c]
                            break
            by_rule[f'{before}→{after}'][rule] += 1
            if before == 'missing' and after in ('identity_error', 'non_target_substitution'):
                to_error.append({'video': a, 'pts': cell[0], 'dancer': cell[1], 'after': after, 'rule': rule, 'v3_class': v3_cells.get((a, cell[0], cell[1]))})
    return {'old': old['name'], 'new': new['name'], 'transitions': dict(trans), 'recovered_missing_by_v3_class': dict(recovered_by_v3_class),
            'transitions_by_rule': {k: dict(v) for k, v in by_rule.items()}, 'missing_to_error_cells': to_error,
            'missing_to_error': sum(1 for c in to_error)}


def breakdown(keys, dev, row):
    cells = []
    for a in dev:
        k = keys[(a, row['size'], row['grid'])]
        chains, shown = k.shown(row['variant'], row['t_high'])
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
        for cp in k.scorer.score(shown, [])['checkpoints']:
            if cp.get('skipped'):
                continue
            for d, info in cp['dancers'].items():
                if info['outcome'] != 'missing':
                    continue
                entry = truth_rows[round(cp['pts'], 6)]['dancers'][d]
                point = (entry['point_xy_norm'][0] * w, entry['point_xy_norm'][1] * h)
                lo = np.searchsorted(sorted_pts, cp['pts'] - v3.WINDOW - 1e-9)
                hi = np.searchsorted(sorted_pts, cp['pts'] + v3.WINDOW + 1e-9, side='right')
                window = [(pts[i], boxes[i], cor[i]) for i in order[lo:hi]]
                cls = v3.classify_missing(int(d), point, cp['pts'], cp['frame_pts'], window, chain_dancer, shown, chain_pts)
                rec = {'video': a, 'pts': cp['pts'], 'dancer': int(d), 'state': entry['state'], **cls}
                if cls['cls'] == 'B':
                    rec['unclaimed_reason'] = gv3.unclaimed_reason(by_id[cls['chains'][0]], k.rep['params'])
                cells.append(rec)
    by_video = defaultdict(Counter)
    for c in cells:
        by_video[c['video']][c['cls']] += 1
    return {'row': row['name'], 'missing': len(cells), 'by_class': dict(Counter(c['cls'] for c in cells)),
            'by_video_class': {v: dict(by_video[v]) for v in dev}, 'A_by_state': dict(Counter(c['state'] for c in cells if c['cls'] == 'A')),
            'D_by_sub': dict(Counter(c['sub'] for c in cells if c['cls'] == 'D')),
            'B_unclaimed_reason': dict(Counter(c['unclaimed_reason'] for c in cells if c['cls'] == 'B'))}


def watch(keys, variants, top):
    out = []
    for (a, size, g), cid in WATCH.items():
        k = keys[(a, size, g)]
        engine = ta.ExclusiveAnswers(k.rep['chain_of_row'], k.dets['pts'], k.dets['bbox'], k.truth)
        base_chain = next(c for c in k.rep['chains'] if c['id'] == cid)
        truth_number = engine.answer({cid}, {c['id']: c['dancer'] for c in k.rep['chains']})[cid]
        per_variant = {}
        for variant in variants[1:]:
            res = k.results[variant]
            r = res['reclaimed'].get(str(cid))
            per_variant[variant] = None if r is None else {'number': res['labels'][str(cid)], 'rule': r['rule'], 'iteration': r['iteration'],
                                                            'anchors': r['anchors'], 'gap_s': r['gap_s'], 'distance_over_median_height': r['distance_over_median_height'],
                                                            'min_cover_of_other_numbers': r['min_cover_of_other_numbers'],
                                                            'correct': res['labels'][str(cid)] == truth_number}
        in_top = None
        if top and (top['size'], top['grid']) == (size, g):
            chains, shown = k.shown(top['variant'], top['t_high'])
            in_top = {'variant': top['variant'], 'shown_number': shown.get(cid)}
        out.append({'video': a, 'size': size, 'grid': g, 'chain': cid, 'start': base_chain['start'], 'end': base_chain['end'],
                    'v3_number': base_chain['dancer'], 'truth_majority': truth_number, 'per_variant': per_variant, 'in_top_row': in_top})
    return out


if __name__ == '__main__':
    main()
