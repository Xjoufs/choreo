"""本轮评分与分析：基础配置（同 v4）× (off + 18 个 v5 变体) × τh（沿用 v3 的 7 个值），按协议 v3 的规则排名。

输入：analysis/v5/ALIGN_v5.json（必须 ALIGNED）、analysis/v5/replay/<asset>.json、v3 链级导出 analysis/replay/、
v4 结果（analysis/v4/grading_v4.json 与 replay/，只读，用于和 v4 第 1 名逐格比较）。
评分：sparse_metrics_v2.score_v2，两档（t1_v3.two_tier），不发复核信号；置信度见 t1_v5.confidences。
输出：analysis/v5/grading_v5.json、points_v5.json、table_v5.csv、analysis_v5.json。v1–v4 文件不动。

逐格归因：一个格子在评分帧上，盖住该舞者真值点、且与结果相关的框（正确：显示该舞者编号的框；错认：显示别的编号的框）
全部来自同一规则的二次认领链 → 记到该规则（1 / 2 / 3）；全部来自原分配 → base；混合 → mixed。

python t1_grading_v5.py
"""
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
import t1_grading_v3 as gv3  # noqa: E402
import t1_grading_v4 as gv4  # noqa: E402
import t1_score as base  # noqa: E402
import t1_v3 as v3  # noqa: E402
import t1_v4_diag as dg  # noqa: E402
import t1_v5 as v5  # noqa: E402

OUT = RUN / 'analysis' / 'v5'
V3_TOP = (1280, 'osnet-t60-a30-l30', 'off', 0.0)
WATCH = gv4.WATCH
FUSED = gv4.FUSED
FOCUS_NUMBERS = {'studio-06': [2, 4, 5, 10]}
RULE_NO = {'continuation-forward': 1, 'continuation-backward': 1, 'exclusion': 2, 'residual': 3}
ERR = ('identity_error', 'non_target_substitution')


class Key5(gv4.Key):
    def shown(self, variant, th):
        chains = self.chains(variant)
        return chains, v3.two_tier(chains, v5.confidences(chains), th)


def tname(t):
    return 'inf' if isinstance(t, float) and math.isinf(t) else t


def tval(t):
    return math.inf if t == 'inf' else float(t)


class Cells:
    """一段视频 × 配置的逐格工具：评分帧上的框、真值点、按规则归因。"""

    def __init__(self, k):
        self.k = k
        self.w, self.h = k.truth['image_size']
        self.pts = [float(p) for p in k.dets['pts']]
        self.boxes = [[float(v) for v in b] for b in k.dets['bbox']]
        self.cor = k.rep['chain_of_row']
        self.frame_rows = defaultdict(list)
        for i, p in enumerate(self.pts):
            self.frame_rows[round(p, 6)].append(i)
        self.truth_rows = {round(cp['pts'], 6): cp for cp in k.truth['checkpoints']}

    def point(self, cp_pts, dancer):
        e = self.truth_rows[round(cp_pts, 6)]['dancers'][str(dancer)]
        if e['state'] != 'visible':
            return None
        return e['point_xy_norm'][0] * self.w, e['point_xy_norm'][1] * self.h

    def covering(self, frame_pts, point):
        if frame_pts is None or point is None:
            return []
        return [self.cor[i] for i in self.frame_rows[round(frame_pts, 6)] if dg._inside(self.boxes[i], point)]

    def owner(self, chains_by_id, shown, cp_pts, frame_pts, dancer, outcome):
        point = self.point(cp_pts, dancer)
        cover = self.covering(frame_pts, point)
        if outcome == 'correct':
            rel = [c for c in cover if shown.get(c) == dancer]
        elif outcome in ERR or outcome == 'occlusion_overlap':
            rel = [c for c in cover if shown.get(c) is not None and shown.get(c) != dancer]
        elif outcome == 'phantom' and frame_pts is not None:
            rel = [self.cor[i] for i in self.frame_rows[round(frame_pts, 6)] if shown.get(self.cor[i]) == dancer]
        else:
            return None
        tags = {RULE_NO[chains_by_id[c]['reclaimed']['rule']] if chains_by_id[c].get('reclaimed') else 0 for c in rel}
        if not tags:
            return 'base'
        if len(tags) == 1:
            t = tags.pop()
            return 'base' if t == 0 else t
        return 'mixed'

    def checkpoints(self, result):
        out = []
        for cp in result['checkpoints']:
            if cp.get('skipped') or cp['frame_pts'] is None:
                continue
            visible = {int(d): self.point(cp['pts'], d) for d in self.truth_rows[round(cp['pts'], 6)]['dancers']}
            out.append({'pts': cp['pts'], 'rows': [(self.cor[i], self.boxes[i]) for i in self.frame_rows[round(cp['frame_pts'], 6)]],
                        'visible': {d: p for d, p in visible.items() if p is not None}})
        return out


def outcomes(result):
    return {(cp['pts'], int(d)): (info['outcome'], cp['frame_pts']) for cp in result['checkpoints'] if not cp.get('skipped')
            for d, info in cp['dancers'].items()}


def contribution(key, cells, variant, th):
    """这一行里每个格子按规则归因：靠规则 r 认对几格、认错几格。"""
    chains, shown = key.shown(variant, th)
    by_id = {c['id']: c for c in chains}
    res = key.scorer.score(shown, [])
    out = defaultdict(Counter)
    for (cp_pts, d), (oc, fp) in outcomes(res).items():
        if oc == 'correct' or oc in ERR:
            out['correct' if oc == 'correct' else 'errors'][cells.owner(by_id, shown, cp_pts, fp, d, oc)] += 1
    return out


def diff(dev, old_keys, old_row, new_keys, new_row):
    """逐格比较两行。变好的格（→ 正确）按新行里给出正确编号的框归因；变成错认的格按新行里错号框归因；
    其余变化（正确 → 漏检 / 重叠等）按旧行里原来给出正确编号的框归因。"""
    trans = Counter()
    by_rule = defaultdict(Counter)
    cells_list = []
    for a in dev:
        ko, kn = old_keys[a], new_keys[a]
        co, so = ko.shown(old_row['variant'], tval(old_row['t_high']))
        cn, sn = kn.shown(new_row['variant'], tval(new_row['t_high']))
        bo, bn = {c['id']: c for c in co}, {c['id']: c for c in cn}
        oo, on = outcomes(ko.scorer.score(so, [])), outcomes(kn.scorer.score(sn, []))
        xo, xn = Cells(ko), Cells(kn)
        for cell, (before, fpo) in oo.items():
            after, fpn = on[cell]
            if before == after:
                continue
            t = f'{before}→{after}'
            trans[t] += 1
            if after != 'missing':
                who, side = xn.owner(bn, sn, cell[0], fpn, cell[1], after), 'new'
            else:
                who, side = xo.owner(bo, so, cell[0], fpo, cell[1], before), 'old'
            by_rule[t][f'{side}:{who}'] += 1
            cells_list.append({'video': a, 'pts': cell[0], 'dancer': cell[1], 'before': before, 'after': after, 'attributed': f'{side}:{who}'})
    summary = defaultdict(Counter)
    for c in cells_list:
        if c['after'] == 'correct':
            kind = 'recovered'
        elif c['after'] in ERR:
            kind = 'new_errors'
        elif c['before'] == 'correct':
            kind = 'lost'
        else:
            kind = 'other'
        summary[c['attributed']][kind] += 1
    return {'old': old_row['name'], 'new': new_row['name'], 'transitions': dict(trans),
            'transitions_by_attribution': {k: dict(v) for k, v in by_rule.items()},
            'by_attribution': {k: dict(v) for k, v in summary.items()}, 'cells': cells_list}


def reclaimed_chain_check(dev, keys, row):
    """第 1 名这一行里每条二次认领链在评分帧上盖住谁：认对 / 认错 / 混合 / 无检查点，按规则汇总。"""
    per_rule = defaultdict(Counter)
    listing = []
    for a in dev:
        k = keys[a]
        chains, shown = k.shown(row['variant'], tval(row['t_high']))
        cps = Cells(k).checkpoints(k.scorer.score(shown, []))
        for c in chains:
            if not c.get('reclaimed'):
                continue
            cells = dg.chain_cells(c['id'], c['dancer'], cps)
            verdict = dg.verdict(cells)
            r = c['reclaimed']
            per_rule[RULE_NO[r['rule']]][verdict] += 1
            listing.append({'video': a, 'chain': c['id'], 'start': c['start'], 'end': c['end'], 'number': c['dancer'], 'rule': r['rule'],
                            'rule_no': RULE_NO[r['rule']], 'shown': shown.get(c['id']) is not None, 'verdict': verdict, 'cells': cells,
                            'm': r.get('m'), 'z_margin': r.get('z_margin'), 'z_top': r.get('z_top'), 'gap_s': r.get('gap_s'),
                            'break_candidates': r.get('break_candidates'), 'iteration': r['iteration']})
    return {'by_rule': {k: dict(v) for k, v in sorted(per_rule.items())}, 'chains': listing}


def watch(keys5, variants, top, keys4, v4_top):
    out = []
    for (a, size, g), cid in WATCH.items():
        k = keys5[a] if (size, g) == (top['size'], top['grid']) else Key5(keys5[a].asset, size, g, keys5[a].results_all)
        engine = ta.ExclusiveAnswers(k.rep['chain_of_row'], k.dets['pts'], k.dets['bbox'], k.truth)
        base_chain = next(c for c in k.rep['chains'] if c['id'] == cid)
        truth = engine.answer({cid}, {c['id']: c['dancer'] for c in k.rep['chains']})[cid]
        per_variant = {}
        for variant in variants[1:]:
            res = k.results[variant]
            r = res['reclaimed'].get(str(cid))
            per_variant[variant] = None if r is None else {'number': res['labels'][str(cid)], 'rule': r['rule'], 'rule_no': RULE_NO[r['rule']],
                                                            'iteration': r['iteration'], 'anchors': r['anchors'], 'gap_s': r['gap_s'],
                                                            'distance_over_median_height': r['distance_over_median_height'],
                                                            'break_candidates': r['break_candidates'],
                                                            'min_overlap_of_other_numbers_s': r['min_overlap_of_other_numbers_s'],
                                                            'm': r['m'], 'pool': r['pool'], 'z_margin': r['z_margin'], 'z_top': r['z_top'],
                                                            'correct': res['labels'][str(cid)] == truth}
        in_top = None
        if (top['size'], top['grid']) == (size, g):
            _chains, shown = k.shown(top['variant'], tval(top['t_high']))
            in_top = {'variant': top['variant'], 'shown_number': shown.get(cid)}
        out.append({'video': a, 'size': size, 'grid': g, 'chain': cid, 'start': base_chain['start'], 'end': base_chain['end'],
                    'v3_number': base_chain['dancer'], 'truth_majority': truth, 'per_variant': per_variant, 'in_top_row': in_top})
    return out


def watch_cells(dev, v3k, keys4, v4_top, keys5_top, top):
    """样例链（v3 / v4 配置 1280 osnet-t60-a30-l30 的链 id）的同一批检测框，在第 1 名配置的链划分里归属哪些链、显示什么号；
    以及该舞者在这条链时间段内各检查点在 v3、v4、v5 第 1 名下的结果。"""
    out = []
    for (a, size, g), cid in WATCH.items():
        k3 = v3k[a]
        rows = [i for i, c in enumerate(k3.rep['chain_of_row']) if c == cid]
        base_chain = next(c for c in k3.rep['chains'] if c['id'] == cid)
        engine = ta.ExclusiveAnswers(k3.rep['chain_of_row'], k3.dets['pts'], k3.dets['bbox'], k3.truth)
        truth = engine.answer({cid}, {c['id']: c['dancer'] for c in k3.rep['chains']})[cid]
        k5 = keys5_top[a]
        if not np.array_equal(k5.dets['bbox'], k3.dets['bbox']):
            raise SystemExit('检测表不同，不能按行号映射')
        chains5, shown5 = k5.shown(top['variant'], top['t_high'])
        by5 = {c['id']: c for c in chains5}
        owners = Counter(k5.rep['chain_of_row'][i] for i in rows)
        mapped = [{'chain': c, 'rows': n, 'start': by5[c]['start'], 'end': by5[c]['end'], 'number': by5[c]['dancer'],
                   'rule': (by5[c].get('reclaimed') or {}).get('rule'), 'shown': shown5.get(c)} for c, n in owners.most_common()]
        results = {}
        for label, k, row in (('v3_top', k3, {'variant': 'off', 't_high': 0.0}), ('v4_top', keys4[a], v4_top), ('v5_top', k5, top)):
            _c, sh = k.shown(row['variant'], tval(row['t_high']))
            res = outcomes(k.scorer.score(sh, []))
            results[label] = {str(pts): res[(pts, d)][0] for (pts, d) in sorted(res) if d == truth
                              and base_chain['start'] - 1e-9 <= pts <= base_chain['end'] + 1e-9}
        out.append({'video': a, 'chain': cid, 'start': base_chain['start'], 'end': base_chain['end'], 'truth': truth, 'rows': len(rows),
                    'top_config': f"{top['size']} {top['grid']}", 'mapped_chains_in_top_config': mapped, 'outcomes': results})
    return out


def main():
    align = base.read(OUT / 'ALIGN_v5.json')
    if align['status'] != 'ALIGNED':
        raise SystemExit('v5 重放未对齐，拒绝评分')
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
            k = Key5(assets[a], size, g, results)
            k.results_all = results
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
                by_rule = Counter()
                for a in dev:
                    for r in results.get(f'{a}-{size}.{g}', {}).get(variant, {}).get('reclaimed', {}).values():
                        by_rule[RULE_NO[r['rule']]] += 1
                r = {'size': size, 'grid': g, 'variant': variant, 't_high': th, 'name': gv4.row_name(size, g, variant, th),
                     **{m: sum(per[a][m] for a in dev) for m in ('correct', 'identity_errors', 'errors', 'missing', 'overlap', 'phantom', 'non_target')},
                     'errors_by_video': {a: per[a]['errors'] for a in dev}, 'worst_errors': per[worst]['errors'], 'worst_video': worst,
                     'report_only': {a: index[(a, size, g, variant, th)] for a in report_only},
                     'reclaimed_chains': sum(by_rule.values()), 'reclaimed_by_rule': {str(n): by_rule.get(n, 0) for n in (1, 2, 3)}}
                rows.append(r)
    ranked = v3.rank_v3(rows, floor, cap)
    rank = {r['name']: i for i, r in enumerate(ranked, 1)}
    for r in rows:
        r['rank'] = rank.get(r['name'])
        r['passes_floor'], r['passes_cap'] = r['correct'] >= floor, r['worst_errors'] <= cap
    g3 = json.loads((RUN / 'analysis' / 'v3' / 'grading_v3.json').read_text(encoding='utf-8'))
    v3_rows = {(r['size'], r['grid'], tval(r['t_high'])): r for r in g3['rows']}
    mismatch = [r['name'] for r in rows if r['variant'] == 'off' and any(r[m] != v3_rows[(r['size'], r['grid'], r['t_high'])][m]
                                                                         for m in ('correct', 'errors', 'missing', 'overlap', 'worst_errors'))]
    if mismatch:
        raise SystemExit(f'off 变体与 v3 不一致：{mismatch[:5]}')
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'points_v5.json').write_text(json.dumps([dict(p, t_high=tname(p['t_high'])) for p in points], ensure_ascii=False), encoding='utf-8')
    with (OUT / 'table_v5.csv').open('w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['rank', 'size', 'grid', 'variant', 't_high', 'correct', *[f'errors_{a}' for a in dev], 'errors_total', 'worst_errors', 'worst_video',
                    'missing', 'overlap', 'passes_floor', 'passes_cap', 'reclaimed_chains', 'reclaimed_rule1', 'reclaimed_rule2', 'reclaimed_rule3'])
        for r in sorted(rows, key=lambda r: (r['rank'] is None, r['rank'] or 0, -r['correct'])):
            w.writerow([r['rank'] or '', r['size'], r['grid'], r['variant'], tname(r['t_high']), r['correct'], *[r['errors_by_video'][a] for a in dev],
                        r['errors'], r['worst_errors'], r['worst_video'], r['missing'], r['overlap'], r['passes_floor'], r['passes_cap'],
                        r['reclaimed_chains'], *[r['reclaimed_by_rule'][str(n)] for n in (1, 2, 3)]])
    out = {'schema': 'choreostage-t1-grading-v5-reclaim', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'protocol_version': protocol['protocolVersion'],
           'scoring_revision': 'v3', 'coverage_floor': floor, 'hard_cap': cap, 'development_split': dev, 'report_only': report_only,
           'configs': [list(c) for c in configs], 'variants': variants, 't_high_grid': [tname(t) for t in gr.T_HIGH],
           'rows': [dict(r, t_high=tname(r['t_high'])) for r in rows]}
    (OUT / 'grading_v5.json').write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    print('graded', len(rows), 'rows; eligible', len(ranked), flush=True)
    analyse(rows, ranked, keys, results, dev, report_only, plan, assets, configs, variants, floor, cap)


def analyse(rows, ranked, keys, results, dev, report_only, plan, assets, configs, variants, floor, cap):
    top = ranked[0] if ranked else None
    g4 = json.loads((RUN / 'analysis' / 'v4' / 'grading_v4.json').read_text(encoding='utf-8'))
    v4_top = next(r for r in g4['rows'] if r.get('rank') == 1)
    v3_top = next(r for r in rows if (r['size'], r['grid'], r['variant'], r['t_high']) == V3_TOP)
    analysis = {'eligible': len(ranked), 'passes_floor': sum(r['passes_floor'] for r in rows), 'passes_cap': sum(r['passes_cap'] for r in rows),
                'rows': len(rows), 'top10': [r['name'] for r in ranked[:10]], 'v3_top': v3_top['name'], 'v4_top': v4_top['name'],
                'v4_top_numbers': {k: v4_top[k] for k in ('correct', 'errors', 'worst_errors', 'worst_video', 'missing', 'overlap', 'reclaimed_chains')},
                'criterion': {'rule': '第 1 名正确 ≥ 500，且最差视频错认不增加（不超过 v3 第 1 名的最差视频错认；v4 第 1 名同为该值）',
                              'top_correct': top['correct'] if top else None, 'top_worst_errors': top['worst_errors'] if top else None,
                              'v3_top_worst_errors': v3_top['worst_errors'], 'v4_top_worst_errors': v4_top['worst_errors'],
                              'met': bool(top and top['correct'] >= 500 and top['worst_errors'] <= v3_top['worst_errors'])}}
    if top is None:
        base.write(OUT / 'analysis_v5.json', analysis)
        return
    # v4 第 1 名的键（用 v4 的重放结果与 v4 的置信度）
    res4 = {}
    for a in dev:
        res4.update(json.loads((RUN / 'analysis' / 'v4' / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    keys4 = {a: gv4.Key(assets[a], v4_top['size'], v4_top['grid'], res4) for a in dev}
    keys5_top = {a: keys[(a, top['size'], top['grid'])] for a in dev}
    analysis['diff_vs_v4_top'] = diff(dev, keys4, v4_top, keys5_top, top)
    off_row = next(r for r in rows if (r['size'], r['grid'], r['variant'], r['t_high']) == (top['size'], top['grid'], 'off', top['t_high']))
    analysis['diff_vs_same_config_off'] = diff(dev, keys5_top, off_row, keys5_top, top)
    contrib = defaultdict(Counter)
    for a in dev:
        for kind, cnt in contribution(keys5_top[a], Cells(keys5_top[a]), top['variant'], top['t_high']).items():
            contrib[kind].update(cnt)
    analysis['top_row_cells_by_rule'] = {k: {str(r): n for r, n in v.items()} for k, v in contrib.items()}
    analysis['top_row_reclaimed_chains'] = reclaimed_chain_check(dev, keys5_top, top)
    analysis['missing_breakdown_top'] = gv4.breakdown({(a, top['size'], top['grid']): keys5_top[a] for a in dev}, dev, top)
    analysis['fused'] = [{k: tname(r[k]) for k in ('name', 'variant', 't_high', 'correct', 'worst_errors', 'worst_video', 'errors', 'missing', 'overlap',
                                            'passes_floor', 'passes_cap', 'rank', 'reclaimed_chains', 'reclaimed_by_rule')}
                         for r in rows if (r['size'], r['grid']) == FUSED]
    # 覆盖率：v3 第 1 名（off）、v4 第 1 名、v5 第 1 名
    v3k = {a: keys[(a, V3_TOP[0], V3_TOP[1])] for a in dev}
    cov = {}
    for a in ('studio-06', 'studio-10'):
        cov[a] = {}
        for label, k, row in (('v3_top', v3k[a], {'variant': 'off'}), ('v4_top', keys4[a], v4_top), ('v5_top_config_off', keys5_top[a], {'variant': 'off'}),
                              ('v5_top', keys5_top[a], top)):
            chains = k.chains(row['variant'])
            by_id = {c['id']: c for c in chains}
            cov[a][label] = dg.number_timeline({c['id']: c['dancer'] for c in chains}, by_id, list(k.rep['dancers']), 0.0, float(k.duration))
        chains, shown = keys5_top[a].shown(top['variant'], top['t_high'])
        by_id = {c['id']: c for c in chains}
        cov[a]['v5_top_shown'] = dg.number_timeline({c['id']: shown.get(c['id']) for c in chains}, by_id, list(keys5_top[a].rep['dancers']), 0.0,
                                                    float(keys5_top[a].duration))
    analysis['watch_cells'] = watch_cells(dev, v3k, keys4, v4_top, keys5_top, top)
    analysis['coverage'] = cov
    for a in dev:
        keys5_top[a].results_all = results
    analysis['watch_chains'] = watch({a: keys5_top[a] for a in dev}, variants, top, keys4, v4_top)
    # 全表风险：τh 0 下 20 组配置合计，每个变体相对关闭的变化，以及按规则归因的认对 / 认错
    off = {(r['size'], r['grid'], r['t_high']): r for r in rows if r['variant'] == 'off'}
    per_variant = {}
    cell_tools = {}
    for r in rows:
        if r['variant'] == 'off' or r['t_high'] != 0.0:
            continue
        o = off[(r['size'], r['grid'], r['t_high'])]
        v = per_variant.setdefault(r['variant'], {'delta_correct': 0, 'delta_errors': 0, 'reclaimed_chains': 0, 'rows_errors_up': 0,
                                                  'rows_worst_up': 0, 'correct_by_rule': Counter(), 'errors_by_rule': Counter()})
        v['delta_correct'] += r['correct'] - o['correct']
        v['delta_errors'] += r['errors'] - o['errors']
        v['reclaimed_chains'] += r['reclaimed_chains']
        v['rows_errors_up'] += r['errors'] > o['errors']
        v['rows_worst_up'] += r['worst_errors'] > o['worst_errors']
        for a in dev:
            k = keys[(a, r['size'], r['grid'])]
            if (a, r['size'], r['grid']) not in cell_tools:
                cell_tools[(a, r['size'], r['grid'])] = Cells(k)
            c = contribution(k, cell_tools[(a, r['size'], r['grid'])], r['variant'], 0.0)
            v['correct_by_rule'].update({x: n for x, n in c['correct'].items() if x in (1, 2, 3)})
            v['errors_by_rule'].update({x: n for x, n in c['errors'].items() if x in (1, 2, 3)})
    for v in per_variant.values():
        v['correct_by_rule'] = {str(x): v['correct_by_rule'].get(x, 0) for x in (1, 2, 3)}
        v['errors_by_rule'] = {str(x): v['errors_by_rule'].get(x, 0) for x in (1, 2, 3)}
    variant_rows = [r for r in rows if r['variant'] != 'off']
    analysis['risk'] = {'variant_rows': len(variant_rows),
                        'rows_errors_increased': sum(1 for r in variant_rows if r['errors'] > off[(r['size'], r['grid'], r['t_high'])]['errors']),
                        'rows_worst_errors_increased': sum(1 for r in variant_rows if r['worst_errors'] > off[(r['size'], r['grid'], r['t_high'])]['worst_errors']),
                        'per_variant_tau0_over_configs': per_variant}
    base.write(OUT / 'analysis_v5.json', json.loads(json.dumps(analysis, ensure_ascii=False, default=str)))
    print(json.dumps({k: analysis[k] for k in ('eligible', 'passes_floor', 'passes_cap', 'top10', 'criterion')}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
