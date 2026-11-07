"""T1 协议 v2 判定：在 v1（sparse_metrics.score，点归属；只被无编号框盖住算漏检）之上，把「重叠遮挡格」单列。

v1 的代码与输出不变：本模块调用 sparse_metrics.score 拿到 v1 结果，再只对 v1 判为 identity_error 的格重判。
主舞 d 记为 occlusion_overlap（重叠遮挡）必须同时满足三条（用户 2026-11-07 定，协议 v2 (c)）：
1. d 的真值点落在至少一个编号为 e（e ≠ d）的框里；
2. 每个这样的 e 框都盖住了 e 自己的真值点（e 为 visible，e 判对）——只要有一个盖住 d 点的别号框本身是错的，维持错认；
3. 本帧没有任何编号为 d 的框。
不满足时维持 v1 原判：d 有自己的框但编号错 → 错认；e 框本身也错 → 错认；d 只被无编号框盖住 → 漏检（v1 口径）。
重叠格不计入 identity_error_checkpoints、unflagged_identity_errors 与 failure_cases，另计 occlusion_overlap_checkpoints。

python -m unittest test_sparse_metrics_v2 -v
"""
import copy

import sparse_metrics as sm

RESULT_SCHEMA_V2 = 'choreostage-sparse-score-v2'


def _overlap_owner(dancer, entry, persons, truth_dancers):
    point = entry.get('point_xy_norm')
    if point is None:
        return None
    if any(str(p.get('dancer_id')) == dancer for p in persons):
        return None
    covering = [p for p in persons if p.get('dancer_id') is not None and str(p.get('dancer_id')) != dancer
                and sm.point_in_bbox(point, p['bbox_norm'])]
    if not covering:
        return None
    for p in covering:
        owner = truth_dancers.get(str(p['dancer_id']))
        if not owner or owner.get('state') != 'visible' or not sm.point_in_bbox(owner.get('point_xy_norm'), p['bbox_norm']):
            return None
    return str(covering[0]['dancer_id'])


def score_v2(truth, prediction, image_size=None, duration_pts=None):
    v1 = sm.score(truth, prediction, image_size, duration_pts)
    result = copy.deepcopy(v1)
    hz = float(truth.get('detection_hz') or 10)
    rows = {round(float(r['pts']), 6): r for r in truth['checkpoints']}
    overlap_cells = set()
    for cp in result['checkpoints']:
        if cp.get('skipped'):
            continue
        frame = sm.nearest_frame(prediction, cp['pts'], hz)
        persons = frame['persons'] if frame else []
        truth_dancers = rows[round(float(cp['pts']), 6)]['dancers']
        for dancer, info in cp['dancers'].items():
            if info['outcome'] != 'identity_error':
                continue
            owner = _overlap_owner(dancer, truth_dancers[dancer], persons, truth_dancers)
            if owner is not None:
                info['outcome'] = 'occlusion_overlap'
                info['overlap_with'] = owner
                info['v1_outcome'] = 'identity_error'
                overlap_cells.add((cp['pts'], int(dancer)))
    flagged_overlap = sum(1 for cp in result['checkpoints'] if not cp.get('skipped')
                          for info in cp['dancers'].values() if info['outcome'] == 'occlusion_overlap' and info['flagged'])
    result['failure_cases'] = [f for f in v1['failure_cases'] if (f['pts'], f['dancer_id']) not in overlap_cells]
    switches = 0
    series = {}
    for cp in result['checkpoints']:
        if cp.get('skipped'):
            continue
        for dancer, info in cp['dancers'].items():
            series.setdefault(dancer, []).append(info['outcome'])
    for outcomes in series.values():
        switches += sum(1 for a, b in zip(outcomes, outcomes[1:]) if a == 'correct' and b == 'identity_error')
    m = result['metrics']
    m['identity_error_checkpoints'] -= len(overlap_cells)
    m['unflagged_identity_errors'] -= len(overlap_cells) - flagged_overlap
    m['occlusion_overlap_checkpoints'] = len(overlap_cells)
    m['identity_switches'] = switches
    result['schema'] = RESULT_SCHEMA_V2
    result['scoring_revision'] = 'v2'
    return result
