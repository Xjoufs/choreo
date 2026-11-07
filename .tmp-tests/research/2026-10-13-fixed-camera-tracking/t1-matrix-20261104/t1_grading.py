"""实验 B–D：在身份阶段已有的链级分配上做「三档分级 + 复核预算截断 + 复核模拟」，不重跑任何阶段。

只读 analysis/replay/（t1_replay.py 的确定性重放产物，VERIFY.json 必须为 REPRODUCED）、冻结真值与评估帧表。
判定口径完全复用 sparse_metrics.score（点归属；只被无编号框盖住算漏检），本文件不改它。

置信度（实验 B）：用全局分配里已有的「次优差」——链对所分编号的外观 z 减去它对其他编号的最高 z
（t1_identity.run_identity 里同一个量，原先 < 0.5 就发复核信号）。setup 链与只有一个编号可比的链为 +∞；
补桥链没有外观，取它前后两条链置信度的较小者。未分到编号的链不在分级范围内。
三档：置信度 ≥ τhigh 直接显示；τlow ≤ 置信度 < τhigh 进复核队列；< τlow 留空（按漏检算）。

收益（实验 C）：这条复核影响的检查点格数 × (1 − clip(置信度, 0, 1))。影响格数 = 链的检测帧覆盖到的 5 秒网格点数
（只用网格时间，不看真值状态）。置信度的 z 单位里 1 = 「本人」与「他人」中位数之差，所以截在 [0, 1]。
预算（T1_PROTOCOL v3 原文）：每段平均 ≤ 3 项/分钟（项数 ≤ ⌊3 × 时长/60⌋），时长 ≥ 60 秒时另要求任一 60 秒
窗口 ≤ 6 项；项的时间 = 链的起点。按收益从高到低逐项接收，放不下的降级为留空，绝不改成直接显示。

复核模拟（实验 D）：对预算内的每条复核，用真值给出「正确回答」——这条链在它覆盖的检查点上盖住的真值主舞，
取多数；一个框盖住几个真值点时算离框躯干点最近的那个人；一个都没盖住就回答「不是主舞」（留空）。
回答沿整条链生效；复核过的链不再算「已提示」。（2026-11-07 首版把「盖住几个点」当作无答案而清空整条链，
不截断时反而让正确数从 561 降到 529，已改。）

python t1_grading.py   -> analysis/grading.json、analysis/grading_points.csv
"""
import csv
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
RUN = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking' / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import sparse_metrics as sm  # noqa: E402

TOL = 0.05  # 1 / (2 × 10 Hz)，与评分器 nearest_frame 相同
T_HIGH = (0.0, 0.15, 0.3, 0.5, 0.8, 1.2, math.inf)
T_LOW = (-math.inf, -0.25, 0.0, 0.15, 0.3, 0.5)


# ---------- 纯函数（有测试） ----------

def confidences(chains):
    by_id = {c['id']: c for c in chains}
    conf = {}
    for c in chains:
        if c['dancer'] is None:
            continue
        if c.get('seed') is not None or c.get('margin') == 'inf':
            conf[c['id']] = math.inf
        elif c.get('bridged'):
            continue
        elif c.get('margin') is not None:
            conf[c['id']] = float(c['margin'])
    for c in chains:
        if c['dancer'] is not None and c.get('bridged') and c.get('seed') is None:
            values = [conf.get(n, -math.inf) for n in (c.get('neighbours') or []) if n in by_id]
            conf[c['id']] = min(values) if values else -math.inf
    return conf


def tier_of(conf, t_high, t_low):
    if conf >= t_high:
        return 'show'
    return 'review' if conf >= t_low else 'drop'


def grade(chains, conf, t_high, t_low):
    return {c['id']: tier_of(conf[c['id']], t_high, t_low) for c in chains if c['id'] in conf}


def benefit(n_affected, conf):
    return n_affected * (1.0 - min(max(conf, 0.0), 1.0))


def truncate(items, duration, avg_max=3, window_max=6, window=60.0):
    """items: [{id, time, benefit}] → (accepted_ids, demoted_ids)。放不下的只会降级，不会变成直接显示。"""
    cap = int(math.floor(avg_max * duration / 60.0 + 1e-9))
    accepted, times, demoted = [], [], []
    for item in sorted(items, key=lambda it: (-it['benefit'], it['time'], str(it['id']))):
        ok = len(accepted) < cap
        if ok and duration >= window:
            trial = sorted(times + [item['time']])
            ok = all(sum(1 for t in trial if s <= t < s + window) <= window_max for s in trial)
        if ok:
            accepted.append(item['id'])
            times.append(item['time'])
        else:
            demoted.append(item['id'])
    return accepted, demoted


def materialise(chain_of_row, chains, tiers, accepted):
    by_id = {c['id']: c for c in chains}
    dancer_of_row = []
    for cid in chain_of_row:
        tier = tiers.get(cid)
        shown = tier == 'show' or (tier == 'review' and cid in accepted)
        dancer_of_row.append(by_id[cid]['dancer'] if shown else None)
    signals = [{'pts_start': by_id[cid]['start'], 'pts_end': by_id[cid]['end'], 'dancers': [by_id[cid]['dancer']],
                'track_ids': [f'c{cid}'], 'reason': 'graded-review'} for cid in sorted(accepted, key=str)]
    return dancer_of_row, signals


def simulate_answers(reviewed, chain_of_row, pts_of_row, box_of_row, truth):
    """reviewed 每条链的「正确回答」：它在覆盖到的检查点上盖住的真值 visible 主舞，取多数；没有就 None。"""
    w, h = truth['image_size']
    rows_of = defaultdict(list)
    for i, cid in enumerate(chain_of_row):
        if cid in reviewed:
            rows_of[cid].append(i)
    answers = {}
    for cid in reviewed:
        votes = Counter()
        for cp in truth['checkpoints']:
            if any(e['state'] == 'uncertain' for e in cp['dancers'].values()):
                continue
            near = [i for i in rows_of[cid] if abs(pts_of_row[i] - cp['pts']) <= TOL + 1e-9]
            if not near:
                continue
            i = min(near, key=lambda k: abs(pts_of_row[k] - cp['pts']))
            box = box_of_row[i]
            torso = ((box[0] + box[2]) / 2.0, box[1] + 0.4 * (box[3] - box[1]))
            inside = [(math.hypot(e['point_xy_norm'][0] * w - torso[0], e['point_xy_norm'][1] * h - torso[1]), int(d))
                      for d, e in cp['dancers'].items() if e['state'] == 'visible'
                      and box[0] <= e['point_xy_norm'][0] * w <= box[2] and box[1] <= e['point_xy_norm'][1] * h <= box[3]]
            if inside:  # 框里有几个真值点时，算离框躯干点（x 中心、40% 高）最近的那个人——「这个框上的人」
                votes[min(inside)[1]] += 1
        answers[cid] = votes.most_common(1)[0][0] if votes else None
    return answers


def score_graded(truth, frame_index_of_row, pts_of_row, box_of_row, chain_of_row, dancer_of_row, signals, duration):
    """慢路径：拼出评分器的扁平行再交给 sparse_metrics.score（测试与快路径核对用）。"""
    rows = [dict(frame_index=int(f), pts=float(p), bbox=[float(v) for v in b], track_id=f'c{c}', dancer_id=d)
            for f, p, b, c, d in zip(frame_index_of_row, pts_of_row, box_of_row, chain_of_row, dancer_of_row)]
    prediction = sm.convert_row_predictions(rows, truth['image_size'], signals)
    return sm.score(truth, prediction, truth['image_size'], duration_pts=duration)


# ---------- 快路径：只保留检查点附近的帧，结果与慢路径相同 ----------

class FastScorer:
    """预先建好评分器的 prediction 结构（只含与某个检查点相距 ≤ TOL 的帧——nearest_frame 只会在这些帧里选，
    结果与全帧相同），之后每次只改每个框的 dancer_id 再调用 sparse_metrics.score。"""

    def __init__(self, truth, frame_index_of_row, pts_of_row, box_of_row, chain_of_row, duration):
        self.truth, self.duration = truth, duration
        grid = [cp['pts'] for cp in truth['checkpoints']]
        keep = [i for i, p in enumerate(pts_of_row) if any(abs(p - g) <= TOL + 1e-9 for g in grid)]
        rows = [dict(frame_index=int(frame_index_of_row[i]), pts=float(pts_of_row[i]), bbox=[float(v) for v in box_of_row[i]],
                     track_id=f'c{chain_of_row[i]}', dancer_id=None) for i in keep]
        self.prediction = sm.convert_row_predictions(rows, truth['image_size'], [])
        self.persons = []  # (person dict, chain id)
        for frame in self.prediction['frames']:
            for person in frame['persons']:
                self.persons.append((person, int(person['track_id'][1:])))

    def score(self, dancer_of_chain, signals):
        for person, cid in self.persons:
            person['dancer_id'] = dancer_of_chain.get(cid)
        self.prediction['review_signals'] = signals
        return sm.score(self.truth, self.prediction, self.truth['image_size'], duration_pts=self.duration)


# ---------- 主流程 ----------

def load_inputs():
    plan = json.loads((RUN / 'PLAN.json').read_text(encoding='utf-8'))
    verify = json.loads((RUN / 'analysis' / 'replay' / 'VERIFY.json').read_text(encoding='utf-8'))
    if verify.get('status') != 'REPRODUCED':
        raise SystemExit('重放未通过逐格核对，拒绝分析：' + json.dumps(verify.get('mismatches', [])[:5], ensure_ascii=False))
    protocol = json.loads((FC / 'T1_PROTOCOL.json').read_text(encoding='utf-8'))
    return plan, protocol


def chain_items(chains, conf, tiers, pts_by_chain, grid):
    items = []
    for c in chains:
        if tiers.get(c['id']) != 'review':
            continue
        covered = sum(1 for g in grid if any(abs(p - g) <= TOL + 1e-9 for p in pts_by_chain[c['id']]))
        items.append(dict(id=c['id'], time=c['start'], benefit=benefit(covered, conf[c['id']]), affected=covered))
    return items


def summarise(result):
    m = result['metrics']
    return {'correct': m['correct_checkpoints'], 'identity_errors': m['identity_error_checkpoints'], 'unflagged': m['unflagged_identity_errors'],
            'missing': m['missing_checkpoints'], 'phantom': m['phantom_checkpoints']}


def budget_ok(times, duration, avg_max=3, window_max=6, window=60.0):
    if len(times) > math.floor(avg_max * duration / 60.0 + 1e-9):
        return False
    if duration >= window:
        return all(sum(1 for t in times if s <= t < s + window) <= window_max for s in times)
    return True


def main():
    import t1_score as base
    plan, protocol = load_inputs()
    dev = protocol['split']['development']
    report_only = protocol['split']['developmentLowResolution']
    assets = [a for a in plan['assets'] if a['asset_id'] in dev + report_only]
    replay = RUN / 'analysis' / 'replay'
    grids = sorted({p.name.split('.', 1)[1].rsplit('.', 1)[0] for p in replay.glob('*.*-*-*-*.json')})
    sizes = (640, 960, 1280)
    thresholds = [(th, tl) for tl in T_LOW for th in T_HIGH if th > tl]
    started = time.perf_counter()
    points, consistency = [], []
    for asset in assets:
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        grid_pts = [cp['pts'] for cp in truth['checkpoints']]
        saved_scores = {}
        for size in sizes:
            dets = np.load(replay / f"{asset['asset_id']}-{size}.dets.npz")
            frame_index, pts, boxes = dets['frame_index'], dets['pts'], dets['bbox']
            for g in grids:
                rep = json.loads((replay / f"{asset['asset_id']}-{size}.{g}.json").read_text(encoding='utf-8'))
                chains, chain_of_row = rep['chains'], rep['chain_of_row']
                by_id = {c['id']: c for c in chains}
                scorer = FastScorer(truth, frame_index, pts, boxes, chain_of_row, duration)
                pts_by_chain = defaultdict(list)
                for i, cid in enumerate(chain_of_row):
                    pts_by_chain[cid].append(float(pts[i]))
                conf = confidences(chains)
                # 一致性：全部直接显示、无信号 = 上一轮的 metrics_without_signals
                ungraded = scorer.score({c['id']: c['dancer'] for c in chains}, [])
                saved = base.read(RUN / 'scores-identity' / f"{asset['asset_id']}-{size}.{g}.json")['metrics_without_signals']
                consistency.append(ungraded['metrics'] == saved)
                if g.endswith('-ax-l60') and size == 960:  # 每段视频抽一组：带分级与信号时快路径 = 慢路径
                    tiers = grade(chains, conf, 0.5, 0.0)
                    acc = {it['id'] for it in chain_items(chains, conf, tiers, pts_by_chain, grid_pts)}
                    dancer_of_row, signals = materialise(chain_of_row, chains, tiers, acc)
                    slow = score_graded(truth, frame_index, pts, boxes, chain_of_row, dancer_of_row, signals, duration)['metrics']
                    dancer_of_chain = {cid: d for cid, d in zip(chain_of_row, dancer_of_row)}
                    consistency.append(scorer.score(dancer_of_chain, signals)['metrics'] == slow)
                memo = {}
                for th, tl in thresholds:
                    tiers = grade(chains, conf, th, tl)
                    signature = tuple(sorted(tiers.items()))
                    if signature in memo:
                        points.append(dict(memo[signature], asset=asset['asset_id'], size=size, grid=g, t_high=th, t_low=tl))
                        continue
                    items = chain_items(chains, conf, tiers, pts_by_chain, grid_pts)
                    all_ids = {it['id'] for it in items}
                    accepted, demoted = truncate(items, duration)
                    out = {'review_items_before': len(items), 'review_items_after': len(accepted), 'demoted': len(demoted),
                           'budget_ok_before': budget_ok([by_id[i]['start'] for i in all_ids], duration),
                           'shown_chains': sum(1 for t in tiers.values() if t == 'show'),
                           'dropped_chains': sum(1 for t in tiers.values() if t == 'drop')}
                    for stage, acc in (('B', all_ids), ('C', set(accepted))):
                        dancer_of_chain = {cid: (by_id[cid]['dancer'] if (t == 'show' or (t == 'review' and cid in acc)) else None)
                                           for cid, t in tiers.items()}
                        signals = [{'pts_start': by_id[cid]['start'], 'pts_end': by_id[cid]['end'], 'dancers': [by_id[cid]['dancer']],
                                    'track_ids': [f'c{cid}'], 'reason': 'graded-review'} for cid in sorted(acc)]
                        out[stage] = summarise(scorer.score(dancer_of_chain, signals))
                        answers = simulate_answers(acc, chain_of_row, pts, boxes, truth)
                        corrected = dict(dancer_of_chain)
                        corrected.update(answers)
                        out[stage + '_reviewed'] = summarise(scorer.score(corrected, []))
                        out[stage + '_answers_changed'] = sum(1 for cid, a in answers.items() if a != by_id[cid]['dancer'])
                    memo[signature] = out
                    points.append(dict(out, asset=asset['asset_id'], size=size, grid=g, t_high=th, t_low=tl))
        print(json.dumps({'asset': asset['asset_id'], 'points': len(points), 'consistent': all(consistency),
                          'seconds': round(time.perf_counter() - started)}), flush=True)
    if not all(consistency):
        raise SystemExit('快路径与上一轮评分不一致，停止')
    aggregate(points, dev, report_only, thresholds, grids, sizes)


def aggregate(points, dev, report_only, thresholds, grids, sizes):
    index = {(p['asset'], p['size'], p['grid'], p['t_high'], p['t_low']): p for p in points}
    rows = []
    for size in sizes:
        for g in grids:
            for th, tl in thresholds:
                per = {a: index[(a, size, g, th, tl)] for a in dev}
                row = {'size': size, 'grid': g, 't_high': th, 't_low': tl,
                       'aggressive': '-t60-' in g}
                for stage in ('B', 'B_reviewed', 'C', 'C_reviewed'):
                    row[stage] = {k: sum(per[a][stage][k] for a in dev) for k in ('correct', 'identity_errors', 'unflagged', 'missing')}
                    worst = max(dev, key=lambda a: (per[a][stage]['unflagged'], per[a][stage]['identity_errors']))
                    row[stage]['worst_video'] = worst
                    row[stage]['worst_unflagged'] = per[worst][stage]['unflagged']
                    row[stage]['flagged'] = row[stage]['identity_errors'] - row[stage]['unflagged']
                row['review_items_before'] = sum(per[a]['review_items_before'] for a in dev)
                row['review_items_after'] = sum(per[a]['review_items_after'] for a in dev)
                row['budget_ok_before'] = all(per[a]['budget_ok_before'] for a in dev)
                row['answers_changed'] = sum(per[a]['C_answers_changed'] for a in dev)
                row['fixed_per_review'] = round((row['C_reviewed']['correct'] - row['C']['correct']) / row['review_items_after'], 3) if row['review_items_after'] else None
                row['per_video'] = {a: {'C': per[a]['C'], 'C_reviewed': per[a]['C_reviewed'], 'items': per[a]['review_items_after'],
                                        'items_before': per[a]['review_items_before']} for a in dev}
                row['report_only'] = {a: index[(a, size, g, th, tl)]['C_reviewed'] for a in report_only if (a, size, g, th, tl) in index}
                rows.append(row)
    def key(r):
        return f"{r['size']} {r['grid']} τh={r['t_high']} τl={r['t_low']}"
    # 排名：截断后（复核前）最差视频的未提示错认 ≤ 2——系统直接显示、没给任何提示的错认；预算内由截断保证；复核后正确最多
    eligible = [r for r in rows if r['C']['worst_unflagged'] <= 2]
    top5 = sorted(eligible, key=lambda r: (-r['C_reviewed']['correct'], r['C']['unflagged'], r['review_items_after']))[:5]
    eligible_post = [r for r in rows if r['C_reviewed']['worst_unflagged'] <= 2]
    top5_post = sorted(eligible_post, key=lambda r: (-r['C_reviewed']['correct'], r['C_reviewed']['unflagged'], r['review_items_after']))[:5]
    out = {'schema': 'choreostage-t1-grading-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
           'development_split': dev, 'report_only': report_only, 'thresholds': [[th, tl] for th, tl in thresholds],
           'rows': rows, 'top5_candidates_not_selected': [key(r) for r in top5],
           'top5_by_post_review_unflagged_not_selected': [key(r) for r in top5_post]}
    (RUN / 'analysis').mkdir(exist_ok=True)
    (RUN / 'analysis' / 'grading.json').write_text(json.dumps(out, ensure_ascii=False, allow_nan=True), encoding='utf-8')
    with (RUN / 'analysis' / 'grading_points.csv').open('w', encoding='utf-8', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['size', 'grid', 't_high', 't_low', 'stage', 'correct', 'identity_errors', 'unflagged', 'worst_video', 'worst_unflagged', 'missing', 'review_items'])
        for r in rows:
            for stage in ('B', 'B_reviewed', 'C', 'C_reviewed'):
                s = r[stage]
                writer.writerow([r['size'], r['grid'], r['t_high'], r['t_low'], stage, s['correct'], s['identity_errors'], s['unflagged'],
                                 s['worst_video'], s['worst_unflagged'], s['missing'], r['review_items_before'] if stage.startswith('B') else r['review_items_after']])
    print(json.dumps({'rows': len(rows), 'top5': out['top5_candidates_not_selected']}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
