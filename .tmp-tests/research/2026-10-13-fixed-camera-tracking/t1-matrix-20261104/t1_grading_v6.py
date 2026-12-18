"""本轮评分：按来源校准置信度（conf = raw − δ_source），单一 τh 与两档规则不变，按协议 v3 排名。

行 = 基础配置 4 组 × 设置 × τh（沿用 v3 的 7 个值）。设置：
  off（二次认领关闭，等同 v3）；
  对 t1-d0.75-r15、t1-d0.75-r30 各 7 种置信度：v5 旧约定（δ 全 0、规则 2 继承锚链最小值，只作回归与对照，不参加排名）
  + 事先定死的 δ 网格 6 种（δ_orig = 0，δ_r1 ∈ {0, 0.15, 0.3}，δ_r3 ∈ {0, 0.15}，δ_r2 = 0，规则 2 用新 raw）。
检查：v5 旧约定的行与 v5 的点逐项相同、两档显示逐条相同；off 行与 v3 相同。
输出：analysis/v6/grading_v6.json、points_v6.json、table_v6.csv、analysis_v6.json。

python t1_grading_v6.py
"""
import csv
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_grading as gr  # noqa: E402
import t1_grading_v3 as gv3  # noqa: E402
import t1_grading_v4 as gv4  # noqa: E402
import t1_grading_v5 as g5  # noqa: E402
import t1_score as base  # noqa: E402
import t1_v3 as v3  # noqa: E402
import t1_v5 as v5  # noqa: E402
import t1_v6 as v6  # noqa: E402

OUT = RUN / 'analysis' / 'v6'
FUSED = (1280, 'fused-t60-ax-l60')
CALIBS = {'v5conv': None}
for _d1 in (0.0, 0.15, 0.3):
    for _d3 in (0.0, 0.15):
        CALIBS[f'd1-{_d1:g}_d3-{_d3:g}'] = {'orig': 0.0, 'r1': _d1, 'r2': 0.0, 'r3': _d3}
GRID_CALIBS = [k for k in CALIBS if k != 'v5conv']


def calib_conf(chains, calib):
    if calib in ('v3', 'v5conv'):
        return v5.confidences(chains)
    return v6.confidences(chains, delta=CALIBS[calib], rule2='overlap')


class Key6(gv4.Key):
    """行的 variant 写成「二次认领变体|置信度设置」，例如 t1-d0.75-r15|d1-0.15_d3-0、off|v3。"""

    def chains(self, variant):
        return super().chains(variant.split('|')[0])

    def shown(self, variant, th):
        rv, calib = variant.split('|')
        chains = self.chains(rv)
        return chains, v3.two_tier(chains, calib_conf(chains, calib), th)


def tname(t):
    return 'inf' if isinstance(t, float) and math.isinf(t) else t


def row_name(size, g, variant, th):
    rv, calib = variant.split('|')
    return f'{size} {g} · {rv} · {calib} · τh {"∞" if math.isinf(th) else f"{th:g}"}'


def main():
    align = base.read(OUT / 'ALIGN_v6.json')
    if align['status'] != 'ALIGNED':
        raise SystemExit('v6 重放未对齐，拒绝评分')
    plan, protocol = gr.load_inputs()
    if protocol.get('scoringRevision') != 'v3':
        raise SystemExit('协议不是 v3')
    dev, report_only = protocol['split']['development'], protocol['split']['developmentLowResolution']
    floor, cap = int(protocol['coverageFloor']['minimumCorrect']), int(protocol['hardCap']['max'])
    configs = [tuple(c) for c in align['configs']]
    variants = ['off|v3'] + [f'{rv}|{c}' for rv in align['variants'] for c in CALIBS]
    assets = {a['asset_id']: a for a in plan['assets']}
    results = {}
    for a in dev + report_only:
        results.update(json.loads((OUT / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    v5_points = {(p['asset'], p['size'], p['grid'], p['variant'], g5.tval(p['t_high'])): p
                 for p in json.loads((RUN / 'analysis' / 'v5' / 'points_v5.json').read_text(encoding='utf-8'))}
    keys, points = {}, []
    regression = {'v5conv_points_equal_v5': 0, 'v5conv_points': 0, 'v5conv_shown_equal_v5': 0, 'off_points_equal_v5': 0, 'off_points': 0}
    started = time.perf_counter()
    for a in dev + report_only:
        for size, g in configs:
            k = Key6(assets[a], size, g, results)
            keys[(a, size, g)] = k
            memo = {}
            for variant in variants:
                rv, calib = variant.split('|')
                for th in gr.T_HIGH:
                    chains, shown = k.shown(variant, th)
                    sig = tuple(sorted(shown.items()))
                    if sig not in memo:
                        memo[sig] = gv3.summarise(k.scorer.score(shown, []))
                    p = dict(memo[sig], asset=a, size=size, grid=g, variant=variant, t_high=th)
                    points.append(p)
                    if calib in ('v5conv', 'v3'):
                        old = v5_points[(a, size, g, rv, th)]
                        same = all(old[m] == p[m] for m in memo[sig])
                        if calib == 'v5conv':
                            regression['v5conv_points'] += 1
                            regression['v5conv_points_equal_v5'] += same
                            regression['v5conv_shown_equal_v5'] += shown == v3.two_tier(chains, v5.confidences(chains), th)
                        else:
                            regression['off_points'] += 1
                            regression['off_points_equal_v5'] += same
        print(json.dumps({'asset': a, 'points': len(points), 'seconds': round(time.perf_counter() - started)}), flush=True)
    if regression['v5conv_points_equal_v5'] != regression['v5conv_points'] or regression['off_points_equal_v5'] != regression['off_points'] \
            or regression['v5conv_shown_equal_v5'] != regression['v5conv_points']:
        raise SystemExit(f'回归不一致：{regression}')
    index = {(p['asset'], p['size'], p['grid'], p['variant'], p['t_high']): p for p in points}
    rows = []
    for size, g in configs:
        for variant in variants:
            rv, calib = variant.split('|')
            for th in gr.T_HIGH:
                per = {a: index[(a, size, g, variant, th)] for a in dev}
                worst = max(dev, key=lambda a: (per[a]['errors'], per[a]['identity_errors']))
                rows.append({'size': size, 'grid': g, 'variant': variant, 'reclaim': rv, 'calib': calib, 't_high': th, 'name': row_name(size, g, variant, th),
                             **{m: sum(per[a][m] for a in dev) for m in ('correct', 'identity_errors', 'errors', 'missing', 'overlap', 'phantom', 'non_target')},
                             'errors_by_video': {a: per[a]['errors'] for a in dev}, 'worst_errors': per[worst]['errors'], 'worst_video': worst,
                             'report_only': {a: index[(a, size, g, variant, th)] for a in report_only}, 'in_ranking': calib != 'v5conv'})
    ranked = v3.rank_v3([r for r in rows if r['in_ranking']], floor, cap)
    rank = {r['name']: i for i, r in enumerate(ranked, 1)}
    for r in rows:
        r['rank'] = rank.get(r['name'])
        r['passes_floor'], r['passes_cap'] = r['correct'] >= floor, r['worst_errors'] <= cap
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'points_v6.json').write_text(json.dumps([dict(p, t_high=tname(p['t_high'])) for p in points], ensure_ascii=False), encoding='utf-8')
    with (OUT / 'table_v6.csv').open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['rank', 'size', 'grid', 'reclaim', 'calib', 't_high', 'in_ranking', 'correct', *[f'errors_{a}' for a in dev], 'errors_total',
                    'worst_errors', 'worst_video', 'missing', 'overlap', 'passes_floor', 'passes_cap'])
        for r in sorted(rows, key=lambda r: (r['rank'] is None, r['rank'] or 0, -r['correct'])):
            w.writerow([r['rank'] or '', r['size'], r['grid'], r['reclaim'], r['calib'], tname(r['t_high']), r['in_ranking'], r['correct'],
                        *[r['errors_by_video'][a] for a in dev], r['errors'], r['worst_errors'], r['worst_video'], r['missing'], r['overlap'],
                        r['passes_floor'], r['passes_cap']])
    out = {'schema': 'choreostage-t1-grading-v6-calibration', 'protocol_version': protocol['protocolVersion'], 'scoring_revision': 'v3',
           'coverage_floor': floor, 'hard_cap': cap, 'development_split': dev, 'report_only': report_only, 'configs': [list(c) for c in configs],
           'variants': variants, 'calibs': {k: v for k, v in CALIBS.items()}, 't_high_grid': [tname(t) for t in gr.T_HIGH], 'regression': regression,
           'rows': [dict(r, t_high=tname(r['t_high'])) for r in rows]}
    (OUT / 'grading_v6.json').write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    print('graded', len(rows), 'rows; eligible', len(ranked), json.dumps(regression), flush=True)
    analyse(rows, ranked, keys, dev, assets, floor, cap)


def analyse(rows, ranked, keys, dev, assets, floor, cap):
    top = ranked[0] if ranked else None
    g5j = json.loads((RUN / 'analysis' / 'v5' / 'grading_v5.json').read_text(encoding='utf-8'))
    v5_top = next(r for r in g5j['rows'] if r.get('rank') == 1)
    analysis = {'rows': len(rows), 'ranked_rows': sum(r['in_ranking'] for r in rows), 'eligible': len(ranked),
                'passes_floor': sum(r['passes_floor'] for r in rows if r['in_ranking']), 'passes_cap': sum(r['passes_cap'] for r in rows if r['in_ranking']),
                'top10': [r['name'] for r in ranked[:10]], 'v5_top': v5_top['name'],
                'v5_top_numbers': {k: v5_top[k] for k in ('correct', 'errors', 'worst_errors', 'missing', 'overlap')},
                'criterion': {'rule': '第 1 名正确 ≥ 500 且最差视频错认 ≤ 1（硬上限）', 'top_correct': top and top['correct'],
                              'top_worst_errors': top and top['worst_errors'], 'met': bool(top and top['correct'] >= 500 and top['worst_errors'] <= cap)}}
    # 每个 (配置, 二次认领, 置信度) 在各 τh 的正确 / 最差视频错认
    grid = defaultdict(dict)
    for r in rows:
        grid[f"{r['size']} {r['grid']} · {r['reclaim']} · {r['calib']}"][str(tname(r['t_high']))] = [r['correct'], r['worst_errors'], r['errors'], r['rank']]
    analysis['matrix'] = grid
    analysis['fused'] = [{k: tname(r[k]) for k in ('name', 'reclaim', 'calib', 't_high', 'correct', 'worst_errors', 'worst_video', 'errors', 'passes_floor',
                                                     'passes_cap', 'rank')} for r in rows if (r['size'], r['grid']) == FUSED]
    if top is None:
        base.write(OUT / 'analysis_v6.json', json.loads(json.dumps(analysis, ensure_ascii=False, default=str)))
        return
    res5 = {}
    for a in dev:
        res5.update(json.loads((RUN / 'analysis' / 'v5' / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    keys5 = {a: g5.Key5(assets[a], v5_top['size'], v5_top['grid'], res5) for a in dev}
    ktop = {a: keys[(a, top['size'], top['grid'])] for a in dev}
    analysis['diff_vs_v5_top'] = g5.diff(dev, keys5, v5_top, ktop, top)
    same_v5conv = next(r for r in rows if (r['size'], r['grid'], r['reclaim'], r['calib'], r['t_high']) ==
                       (top['size'], top['grid'], top['reclaim'], 'v5conv', top['t_high'])) if top['reclaim'] != 'off' else None
    if same_v5conv:
        analysis['diff_vs_same_setting_v5conv'] = g5.diff(dev, ktop, same_v5conv, ktop, top)
    contrib = defaultdict(Counter)
    for a in dev:
        for kind, cnt in g5.contribution(ktop[a], g5.Cells(ktop[a]), top['variant'], top['t_high']).items():
            contrib[kind].update(cnt)
    analysis['top_row_cells_by_rule'] = {k: {str(r): n for r, n in v.items()} for k, v in contrib.items()}
    analysis['missing_breakdown_top'] = gv4.breakdown({(a, top['size'], top['grid']): ktop[a] for a in dev}, dev, top)
    # 诊断里的格子（v5 第 1 名 τh 0.3 留空的 98 + 14 格、τh 0 的 5 个错认格）在本轮第 1 名下的结果
    diag = json.loads((OUT / 'diag' / 'diag_v6.json').read_text(encoding='utf-8'))
    outs = {}
    for a in dev:
        _c, sh = ktop[a].shown(top['variant'], top['t_high'])
        outs[a] = g5.outcomes(ktop[a].scorer.score(sh, []))
    follow = {}
    for label, cells in (('blank_own', [c for c in diag['d_cells'] if c['sub'] == 'own-number']),
                         ('blank_other', [c for c in diag['d_cells'] if c['sub'] != 'own-number']), ('errors_tau0', diag['errors_tau0'])):
        follow[label] = {'n': len(cells), 'now': dict(Counter(outs[c['video']][(c['pts'], c['dancer'])][0] for c in cells)),
                         'now_by_source': {s: dict(Counter(outs[c['video']][(c['pts'], c['dancer'])][0] for c in cells if c['source'] == s))
                                           for s in sorted({c['source'] for c in cells})}}
    analysis['diag_cells_now'] = follow
    base.write(OUT / 'analysis_v6.json', json.loads(json.dumps(analysis, ensure_ascii=False, default=str)))
    print(json.dumps({k: analysis[k] for k in ('eligible', 'passes_floor', 'passes_cap', 'top10', 'criterion')}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
