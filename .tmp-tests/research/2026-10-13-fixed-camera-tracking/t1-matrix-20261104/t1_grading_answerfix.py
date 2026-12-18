"""v2 全矩阵重算，只换模拟回答：t1_grading.simulate_answers → t1_answers（同一帧排他）。

其余与 t1_grading_v2.main 完全相同（分档、事件合并、预算、截断、降级、v2 判定、排名规则 (d)），只读链级导出。
不覆盖 v2 结果：写 analysis/v2/answerfix/points_v2_answerfix.json 与 grading_v2_answerfix.json，
并逐点对照 analysis/v2/points_v2.json，统计复核后数字变了的点与行。

python t1_grading_answerfix.py
"""
import json
import math
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_answers as ta  # noqa: E402
import t1_grading as gr  # noqa: E402
import t1_grading_v2 as g2  # noqa: E402
import t1_score as base  # noqa: E402

OUT = RUN / 'analysis' / 'v2' / 'answerfix'


def evaluate(ctx, tiers, signal_events=None):
    """一组阈值下的 B / B_reviewed / C / C_reviewed。signal_events 给定时按它（[{id, chains, start, priority}]）截断，否则按 v2 原法。"""
    by_id, views, conf, affected, dancers, grid_pts, duration, scorer, answers = (
        ctx[k] for k in ('by_id', 'views', 'conf', 'affected', 'dancers', 'grid', 'duration', 'scorer', 'answers'))
    review = [views[c] for c, t in tiers.items() if t == 'review']
    events = g2.merge_events(review, dancers, grid_pts)
    for ev in events:
        ev['benefit'] = sum(gr.benefit(affected.get(c, 0), conf[c]) for c in ev['chains'])
    accepted, demoted = g2.truncate_events(events, duration)
    ev_by_id = {e['id']: e for e in events}
    accepted_chains = {c for e in accepted for c in ev_by_id[e]['chains']}
    out = {'chains_before': len(review), 'events_before': len(events), 'intervals_before': g2.merged_intervals(review),
           'events_after': len(accepted), 'chains_after': len(accepted_chains), 'events_demoted': len(demoted),
           'budget_ok_before': g2.events_within_budget([e['start'] for e in events], duration),
           'chains_per_event_max': max((len(e['chains']) for e in events), default=0)}
    for stage, acc in (('B', {v['id'] for v in review}), ('C', accepted_chains)):
        shown = {cid: (by_id[cid]['dancer'] if (t == 'show' or (t == 'review' and cid in acc)) else None) for cid, t in tiers.items()}
        out[stage] = g2.summarise(scorer.score(shown, g2.chain_signals(acc, by_id)))
        corrected = dict(shown)
        corrected.update(answers.answer(acc, shown))
        out[stage + '_reviewed'] = g2.summarise(scorer.score(corrected, []))
    return out


def load_context(asset, size, g, truth, dets, duration):
    replay = RUN / 'analysis' / 'replay'
    rep = json.loads((replay / f"{asset}-{size}.{g}.json").read_text(encoding='utf-8'))
    chains, chain_of_row, dancers = rep['chains'], rep['chain_of_row'], rep['dancers']
    pts, boxes = dets['pts'], dets['bbox']
    grid_pts = [cp['pts'] for cp in truth['checkpoints']]
    rows_by_chain = defaultdict(list)
    for i, cid in enumerate(chain_of_row):
        rows_by_chain[cid].append((float(pts[i]), [float(v) for v in boxes[i]]))
    return dict(rep=rep, chains=chains, chain_of_row=chain_of_row, dancers=dancers, by_id={c['id']: c for c in chains},
                views={c['id']: dict(id=c['id'], dancer=c['dancer'], z=c['z'], start=c['start'], end=c['end'], rows=rows_by_chain[c['id']]) for c in chains},
                conf=gr.confidences(chains), grid=grid_pts, duration=duration,
                affected={cid: sum(1 for gp in grid_pts if any(abs(p - gp) <= gr.TOL + 1e-9 for p, _b in rows)) for cid, rows in rows_by_chain.items()},
                scorer=g2.FastScorerV2(truth, dets['frame_index'], pts, boxes, chain_of_row, duration),
                answers=ta.ExclusiveAnswers(chain_of_row, pts, boxes, truth))


def aggregate_to(points, dev, report_only, thresholds, grids, sizes, path, schema):
    """与 t1_grading_v2.aggregate 相同的汇总与排名，只是写到指定路径（不碰 grading_v2.json）。"""
    index = {(p['asset'], p['size'], p['grid'], p['t_high'], p['t_low']): p for p in points}
    rows = []
    for size in sizes:
        for g in grids:
            for th, tl in thresholds:
                per = {a: index[(a, size, g, th, tl)] for a in dev}
                row = {'size': size, 'grid': g, 't_high': th, 't_low': tl}
                for stage in ('B', 'B_reviewed', 'C', 'C_reviewed'):
                    agg = {k: sum(per[a][stage][k] for a in dev) for k in ('correct', 'identity_errors', 'unflagged', 'missing', 'overlap')}
                    worst = max(dev, key=lambda a: (per[a][stage]['unflagged'], per[a][stage]['identity_errors']))
                    agg.update(worst_video=worst, worst_unflagged=per[worst][stage]['unflagged'], flagged=agg['identity_errors'] - agg['unflagged'])
                    row[stage] = agg
                for k in ('chains_before', 'events_before', 'intervals_before', 'events_after', 'chains_after', 'events_demoted'):
                    row[k] = sum(per[a][k] for a in dev)
                row['budget_ok_before'] = all(per[a]['budget_ok_before'] for a in dev)
                row['fixed_per_event'] = round((row['C_reviewed']['correct'] - row['C']['correct']) / row['events_after'], 3) if row['events_after'] else None
                row['per_video'] = {a: {'C': per[a]['C'], 'D': per[a]['C_reviewed'], 'events': per[a]['events_after'],
                                        'events_before': per[a]['events_before'], 'chains_before': per[a]['chains_before']} for a in dev}
                row['report_only'] = {a: index[(a, size, g, th, tl)]['C_reviewed'] for a in report_only if (a, size, g, th, tl) in index}
                for k in ('xsig_chains_before', 'xsig_events_before'):
                    if k in per[dev[0]]:
                        row[k] = sum(per[a][k] for a in dev)
                rows.append(row)
    protocol = json.loads((g2.FC / 'T1_PROTOCOL.json').read_text(encoding='utf-8'))
    floor = int(protocol['coverageFloor']['minimumCorrect'])
    eligible = [r for r in rows if r['C_reviewed']['correct'] >= floor]
    ranked = sorted(eligible, key=lambda r: (r['C']['worst_unflagged'], -r['C_reviewed']['correct'], r['C']['unflagged'], r['events_after']))
    out = {'schema': schema, 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'protocol_revision': 'v2',
           'development_split': dev, 'report_only': report_only, 'coverage_floor': floor, 'eligible_rows': len(eligible), 'rows': rows,
           'top5_dev_candidates_not_selected': [{k: r[k] for k in ('size', 'grid', 't_high', 't_low')} for r in ranked[:5]]}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    return out, ranked


def thresholds():
    return [(th, tl) for tl in gr.T_LOW for th in gr.T_HIGH if th > tl]


def main():
    plan, protocol = gr.load_inputs()
    dev = protocol['split']['development']
    report_only = protocol['split']['developmentLowResolution']
    replay = RUN / 'analysis' / 'replay'
    grids = sorted({p.name.split('.', 1)[1].rsplit('.', 1)[0] for p in replay.glob('*.*-*-*-*.json')})
    sizes = (640, 960, 1280)
    points, started = [], time.perf_counter()
    for asset in [a for a in plan['assets'] if a['asset_id'] in dev + report_only]:
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        for size in sizes:
            dets = np.load(replay / f"{asset['asset_id']}-{size}.dets.npz")
            for g in grids:
                ctx = load_context(asset['asset_id'], size, g, truth, dets, duration)
                memo = {}
                for th, tl in thresholds():
                    tiers = gr.grade(ctx['chains'], ctx['conf'], th, tl)
                    signature = tuple(sorted(tiers.items()))
                    if signature not in memo:
                        memo[signature] = evaluate(ctx, tiers)
                    points.append(dict(memo[signature], asset=asset['asset_id'], size=size, grid=g, t_high=th, t_low=tl))
        print(json.dumps({'asset': asset['asset_id'], 'points': len(points), 'seconds': round(time.perf_counter() - started)}), flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'points_v2_answerfix.json').write_text(json.dumps(points, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    out, ranked = aggregate_to(points, dev, report_only, thresholds(), grids, sizes, OUT / 'grading_v2_answerfix.json', 'choreostage-t1-grading-v2-answerfix')
    compare(points, out, ranked)


def compare(points, out, ranked):
    old_points = json.loads((RUN / 'analysis' / 'v2' / 'points_v2.json').read_text(encoding='utf-8'))
    old_index = {(p['asset'], p['size'], p['grid'], p['t_high'], p['t_low']): p for p in old_points}
    changed_points = {'B': 0, 'C': 0}
    drops = {'old_B': 0, 'new_B': 0, 'old_C': 0, 'new_C': 0}
    for p in points:
        o = old_index[(p['asset'], p['size'], p['grid'], p['t_high'], p['t_low'])]
        for stage in ('B', 'C'):
            assert p[stage] == o[stage], ('复核前不应变化', p['asset'], p['grid'], stage)
            if p[stage + '_reviewed'] != o[stage + '_reviewed']:
                changed_points[stage] += 1
            drops[f'old_{stage}'] += o[stage + '_reviewed']['correct'] < o[stage]['correct']
            drops[f'new_{stage}'] += p[stage + '_reviewed']['correct'] < p[stage]['correct']
    old = json.loads((RUN / 'analysis' / 'v2' / 'grading_v2.json').read_text(encoding='utf-8'))
    old_rows = {(r['size'], r['grid'], r['t_high'], r['t_low']): r for r in old['rows']}
    changed_rows = [r for r in out['rows'] if r['C_reviewed'] != old_rows[(r['size'], r['grid'], r['t_high'], r['t_low'])]['C_reviewed']]
    deltas = [r['C_reviewed']['correct'] - old_rows[(r['size'], r['grid'], r['t_high'], r['t_low'])]['C_reviewed']['correct'] for r in changed_rows]
    summary = {'points': len(points), 'points_changed_after_review': changed_points, 'points_where_review_lowers_correct': drops,
               'rows_C_reviewed_changed': len(changed_rows), 'row_delta_correct_min': min(deltas, default=0), 'row_delta_correct_max': max(deltas, default=0),
               'rows_C_reviewed_lower_than_C_old': sum(1 for r in old['rows'] if r['C_reviewed']['correct'] < r['C']['correct']),
               'rows_C_reviewed_lower_than_C_new': sum(1 for r in out['rows'] if r['C_reviewed']['correct'] < r['C']['correct']),
               'eligible_old': old['eligible_rows'], 'eligible_new': out['eligible_rows'],
               'top5_old': old['top5_dev_candidates_not_selected'], 'top5_new': out['top5_dev_candidates_not_selected'],
               'top5_new_rows': [{k: r[k] for k in ('size', 'grid', 't_high', 't_low', 'C', 'C_reviewed', 'events_after', 'events_before')} for r in ranked[:5]]}
    (OUT / 'answerfix_compare.json').write_text(json.dumps(summary, ensure_ascii=False, allow_nan=True, indent=1), encoding='utf-8')
    print(json.dumps(summary, ensure_ascii=False, allow_nan=True, indent=1))


if __name__ == '__main__':
    main()
