"""协议 v2 下重算实验 C、D 与排名：复核按「交叉事件」计数，短片至少 1 项，重叠遮挡格单列，先过覆盖下限再比未提示错认。

只读上一轮的链级导出 analysis/replay/（VERIFY.json 必须为 REPRODUCED）、冻结真值与评估帧表；不重放、不重跑任何阶段。
判定用 tools/research/fixed-camera/sparse_metrics_v2.score_v2（v1 的 sparse_metrics.score 原样调用、不改）。
分档沿用 t1_grading：置信度 = 全局分配的次优差；τhigh / τlow 网格与上一轮相同（72 组 × 32 组阈值）。

(a) 事件合并（写进协议 v2）：复核档里的两条链，时间区间重叠（含首尾相接），并且满足其一，就属于同一个事件：
    - 互为次优：A 所分编号是 B 的次优编号，且 B 所分编号是 A 的次优编号（次优 = 外观 z 第二高的编号）；
    - 共享检查点附近的重叠：两条链在同一帧都有框、框的 IoU > 0.3，且该帧距某个 5 秒网格检查点 ≤ 0.5 秒。
    事件 = 上述关系的连通分量；事件时间 = 成员链最早的起点；事件收益 = 成员链收益之和（收益定义同上一轮：
    影响的检查点格数 × (1 − clip(置信度, 0, 1))）。因为成员链时间上连通，一个事件一定落在评分器的一个合并区间里，
    所以 合并区间数 ≤ 事件数 ≤ 链数。
(b) 预算：每段 ≤ max(1, ⌊3 × 时长(秒)/60⌋) 个事件；时长 ≥ 60 秒时任一 60 秒窗口 ≤ 6 个事件。超出的事件整体降级为留空。
(d) 排名：复核后正确 ≥ ⌈0.6 × 计分格⌉ 的组合中，按截断后（复核前）最差视频未提示错认升序，并列按复核后正确降序。

python t1_grading_v2.py   -> analysis/v2/grading_v2.json 等
"""
import json
import math
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
RUN = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking' / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import sparse_metrics_v2 as sm2  # noqa: E402
import t1_grading as gr  # noqa: E402

OVERLAP_IOU = 0.3
NEAR_CHECKPOINT = 0.5
COVERAGE_FLOOR = 0.6


# ---------- 纯函数（有测试） ----------

def runner_up(chain, dancers):
    scores = [(z, d) for z, d in zip(chain.get('z') or [], dancers) if z is not None and d != chain['dancer']]
    return max(scores)[1] if scores else None


def _iou(a, b):
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def merge_events(chains, dancers, grid, overlap_iou=OVERLAP_IOU, near=NEAR_CHECKPOINT):
    """chains: [{id, dancer, z, start, end, rows:[(pts, box)]}] → [{id, chains, start, links}]。"""
    second = {c['id']: runner_up(c, dancers) for c in chains}
    near_rows = {}
    for c in chains:
        near_rows[c['id']] = {round(float(p), 3): b for p, b in c.get('rows', ())
                              if any(abs(float(p) - g) <= near + 1e-9 for g in grid)}
    parent = {c['id']: c['id'] for c in chains}

    def root(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    links = []
    ordered = sorted(chains, key=lambda c: (c['start'], c['id']))
    for i, a in enumerate(ordered):
        for b in ordered[i + 1:]:
            if b['start'] > a['end'] + 1e-9:
                break
            if a['end'] < b['start'] - 1e-9 or b['end'] < a['start'] - 1e-9:
                continue
            reason = None
            if second[a['id']] == b['dancer'] and second[b['id']] == a['dancer'] and a['dancer'] != b['dancer']:
                reason = 'mutual_runner_up'
            else:
                ra, rb = near_rows[a['id']], near_rows[b['id']]
                for key in ra.keys() & rb.keys():
                    if _iou(ra[key], rb[key]) > overlap_iou:
                        reason = 'overlap_near_checkpoint'
                        break
            if reason:
                links.append((a['id'], b['id'], reason))
                parent[root(b['id'])] = root(a['id'])
    groups = defaultdict(list)
    for c in chains:
        groups[root(c['id'])].append(c)
    events = []
    for members in groups.values():
        ids = sorted(c['id'] for c in members)
        events.append({'id': ids[0], 'chains': ids, 'start': min(c['start'] for c in members),
                       'links': [l for l in links if l[0] in ids]})
    events.sort(key=lambda e: (e['start'], e['id']))
    return events


def merged_intervals(chains):
    spans = sorted((c['start'], c['end']) for c in chains)
    merged = []
    for s, e in spans:
        if merged and s <= merged[-1][1] + 1e-9:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return len(merged)


def count_methods(chains, dancers, grid):
    return {'chains': len(chains), 'events': len(merge_events(chains, dancers, grid)), 'intervals': merged_intervals(chains)}


def budget_cap(duration):
    return max(1, int(math.floor(3.0 * duration / 60.0 + 1e-9)))


def truncate_events(events, duration, window_max=6, window=60.0):
    cap = budget_cap(duration)
    accepted, starts, demoted = [], [], []
    for ev in sorted(events, key=lambda e: (-e['benefit'], e['start'], str(e['id']))):
        ok = len(accepted) < cap
        if ok and duration >= window:
            trial = sorted(starts + [ev['start']])
            ok = all(sum(1 for t in trial if s <= t < s + window) <= window_max for s in trial)
        if ok:
            accepted.append(ev['id'])
            starts.append(ev['start'])
        else:
            demoted.append(ev['id'])
    return accepted, demoted


def events_within_budget(starts, duration, window_max=6, window=60.0):
    if len(starts) > budget_cap(duration):
        return False
    if duration >= window:
        return all(sum(1 for t in starts if s <= t < s + window) <= window_max for s in starts)
    return True


# ---------- v2 评分快路径 ----------

class FastScorerV2(gr.FastScorer):
    def score(self, dancer_of_chain, signals):
        for person, cid in self.persons:
            person['dancer_id'] = dancer_of_chain.get(cid)
        self.prediction['review_signals'] = signals
        return sm2.score_v2(self.truth, self.prediction, self.truth['image_size'], duration_pts=self.duration)


def summarise(result):
    m = result['metrics']
    return {'correct': m['correct_checkpoints'], 'identity_errors': m['identity_error_checkpoints'], 'unflagged': m['unflagged_identity_errors'],
            'missing': m['missing_checkpoints'], 'overlap': m['occlusion_overlap_checkpoints'], 'phantom': m['phantom_checkpoints']}


def chain_signals(ids, by_id):
    return [{'pts_start': by_id[c]['start'], 'pts_end': by_id[c]['end'], 'dancers': [by_id[c]['dancer']], 'track_ids': [f'c{c}'],
             'reason': 'graded-review'} for c in sorted(ids)]


# ---------- 主流程 ----------

def main():
    import t1_score as base
    plan, protocol = gr.load_inputs()
    dev = protocol['split']['development']
    report_only = protocol['split']['developmentLowResolution']
    assets = [a for a in plan['assets'] if a['asset_id'] in dev + report_only]
    replay = RUN / 'analysis' / 'replay'
    out_dir = RUN / 'analysis' / 'v2'
    out_dir.mkdir(parents=True, exist_ok=True)
    grids = sorted({p.name.split('.', 1)[1].rsplit('.', 1)[0] for p in replay.glob('*.*-*-*-*.json')})
    sizes = (640, 960, 1280)
    thresholds = [(th, tl) for tl in gr.T_LOW for th in gr.T_HIGH if th > tl]
    points, ungraded, examples, started = [], [], [], time.perf_counter()
    for asset in assets:
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        grid_pts = [cp['pts'] for cp in truth['checkpoints']]
        for size in sizes:
            dets = np.load(replay / f"{asset['asset_id']}-{size}.dets.npz")
            frame_index, pts, boxes = dets['frame_index'], dets['pts'], dets['bbox']
            for g in grids:
                rep = json.loads((replay / f"{asset['asset_id']}-{size}.{g}.json").read_text(encoding='utf-8'))
                chains, chain_of_row, dancers = rep['chains'], rep['chain_of_row'], rep['dancers']
                by_id = {c['id']: c for c in chains}
                rows_by_chain = defaultdict(list)
                for i, cid in enumerate(chain_of_row):
                    rows_by_chain[cid].append((float(pts[i]), [float(v) for v in boxes[i]]))
                views = {c['id']: dict(id=c['id'], dancer=c['dancer'], z=c['z'], start=c['start'], end=c['end'], rows=rows_by_chain[c['id']])
                         for c in chains}
                conf = gr.confidences(chains)
                affected = {cid: sum(1 for gp in grid_pts if any(abs(p - gp) <= gr.TOL + 1e-9 for p, _b in rows))
                            for cid, rows in rows_by_chain.items()}
                scorer = FastScorerV2(truth, frame_index, pts, boxes, chain_of_row, duration)
                # 未分档的原始输出（原复核信号）在 v2 判定下的结果，以及原信号按事件数法的预算状态
                flagged = sorted({int(s['track_ids'][0][1:]) for s in rep['signals']})
                orig_events = merge_events([views[c] for c in flagged], dancers, grid_pts)
                ungraded.append({'asset': asset['asset_id'], 'size': size, 'grid': g,
                                 'v2': summarise(scorer.score({c['id']: c['dancer'] for c in chains}, rep['signals'])),
                                 'v2_no_signals': summarise(scorer.score({c['id']: c['dancer'] for c in chains}, [])),
                                 'signal_chains': len(flagged), 'signal_events': len(orig_events),
                                 'signal_intervals': merged_intervals([views[c] for c in flagged]),
                                 'cap_v2': budget_cap(duration),
                                 'events_within_budget': events_within_budget([e['start'] for e in orig_events], duration)})
                memo = {}
                for th, tl in thresholds:
                    tiers = gr.grade(chains, conf, th, tl)
                    signature = tuple(sorted(tiers.items()))
                    if signature not in memo:
                        review = [views[c] for c, t in tiers.items() if t == 'review']
                        events = merge_events(review, dancers, grid_pts)
                        for ev in events:
                            ev['benefit'] = sum(gr.benefit(affected.get(c, 0), conf[c]) for c in ev['chains'])
                        accepted, demoted = truncate_events(events, duration)
                        ev_by_id = {e['id']: e for e in events}
                        accepted_chains = {c for e in accepted for c in ev_by_id[e]['chains']}
                        out = {'chains_before': len(review), 'events_before': len(events), 'intervals_before': merged_intervals(review),
                               'events_after': len(accepted), 'chains_after': len(accepted_chains), 'events_demoted': len(demoted),
                               'budget_ok_before': events_within_budget([e['start'] for e in events], duration),
                               'chains_per_event_max': max((len(e['chains']) for e in events), default=0)}
                        for stage, acc in (('B', {v['id'] for v in review}), ('C', accepted_chains)):
                            shown = {cid: (by_id[cid]['dancer'] if (t == 'show' or (t == 'review' and cid in acc)) else None)
                                     for cid, t in tiers.items()}
                            out[stage] = summarise(scorer.score(shown, chain_signals(acc, by_id)))
                            answers = gr.simulate_answers(acc, chain_of_row, pts, boxes, truth)
                            corrected = dict(shown)
                            corrected.update(answers)
                            out[stage + '_reviewed'] = summarise(scorer.score(corrected, []))
                        if (asset['asset_id'], size, g, th, tl) == ('studio-10', 1280, 'fused-t60-ax-l60', 0.8, -math.inf):
                            examples.extend({'asset': 'studio-10', 'size': 1280, 'grid': g, 't_high': th, 't_low': tl,
                                             'chains': [{'id': c, 'dancer': by_id[c]['dancer'], 'runner_up': runner_up(views[c], dancers),
                                                         'start': by_id[c]['start'], 'end': by_id[c]['end']} for c in e['chains']],
                                             'links': e['links'], 'start': e['start']} for e in events if len(e['chains']) >= 2)
                        memo[signature] = out
                    points.append(dict(memo[signature], asset=asset['asset_id'], size=size, grid=g, t_high=th, t_low=tl))
        print(json.dumps({'asset': asset['asset_id'], 'points': len(points), 'seconds': round(time.perf_counter() - started)}), flush=True)
    (out_dir / 'points_v2.json').write_text(json.dumps(points, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    (out_dir / 'ungraded_v2.json').write_text(json.dumps(ungraded, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    (out_dir / 'event_examples.json').write_text(json.dumps(examples, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    aggregate(points, dev, report_only, thresholds, grids, sizes)


def aggregate(points, dev, report_only, thresholds, grids, sizes):
    index = {(p['asset'], p['size'], p['grid'], p['t_high'], p['t_low']): p for p in points}
    total = None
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
                row['chains_per_event_max'] = max(per[a]['chains_per_event_max'] for a in dev)
                row['fixed_per_event'] = round((row['C_reviewed']['correct'] - row['C']['correct']) / row['events_after'], 3) if row['events_after'] else None
                row['scored'] = sum(per[a]['C']['correct'] + per[a]['C']['identity_errors'] + per[a]['C']['missing'] + per[a]['C']['overlap'] for a in dev)
                row['per_video'] = {a: {'C': per[a]['C'], 'D': per[a]['C_reviewed'], 'events': per[a]['events_after'],
                                        'events_before': per[a]['events_before'], 'chains_before': per[a]['chains_before'],
                                        'intervals_before': per[a]['intervals_before']} for a in dev}
                row['report_only'] = {a: index[(a, size, g, th, tl)]['C_reviewed'] for a in report_only if (a, size, g, th, tl) in index}
                total = row['scored']
                rows.append(row)
    # 下限取协议 v2 写定的格数（724 格 × 60% → 435）；各组合的计分格数因幻影格不同可能差 1，不按单组重算
    protocol = json.loads((FC / 'T1_PROTOCOL.json').read_text(encoding='utf-8'))
    floor = int(protocol['coverageFloor']['minimumCorrect'])
    eligible = [r for r in rows if r['C_reviewed']['correct'] >= floor]
    ranked = sorted(eligible, key=lambda r: (r['C']['worst_unflagged'], -r['C_reviewed']['correct'], r['C']['unflagged'], r['events_after']))
    out = {'schema': 'choreostage-t1-grading-v2', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'protocol_revision': 'v2',
           'development_split': dev, 'report_only': report_only, 'scored_cells': total, 'coverage_floor': floor,
           'eligible_rows': len(eligible), 'rows': rows,
           'top5_dev_candidates_not_selected': [{k: r[k] for k in ('size', 'grid', 't_high', 't_low')} for r in ranked[:5]]}
    (RUN / 'analysis' / 'v2' / 'grading_v2.json').write_text(json.dumps(out, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    print(json.dumps({'rows': len(rows), 'scored_cells': total, 'floor': floor, 'eligible': len(eligible),
                      'top5': out['top5_dev_candidates_not_selected']}, ensure_ascii=False, indent=1))


def reaggregate():
    """只用 analysis/v2/points_v2.json 重做汇总（不重算任何评分）。"""
    plan, protocol = gr.load_inputs()
    points = json.loads((RUN / 'analysis' / 'v2' / 'points_v2.json').read_text(encoding='utf-8'))
    grids = sorted({p['grid'] for p in points})
    thresholds = [(th, tl) for tl in gr.T_LOW for th in gr.T_HIGH if th > tl]
    aggregate(points, protocol['split']['development'], protocol['split']['developmentLowResolution'], thresholds, grids, (640, 960, 1280))


if __name__ == '__main__':
    reaggregate() if 'reaggregate' in sys.argv else main()
