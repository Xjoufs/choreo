"""本轮（按来源校准置信度）评分用的纯函数。评分规则仍是协议 v3：单一 τh，置信度 ≥ τh 显示、否则留空（t1_v3.two_tier 不变）。

conf = raw − δ_source。raw 的定义：
- 原分配（含补桥、种子）：次优裕度，补桥链取邻链最小值，种子 ∞（t1_grading.confidences，不变）；
- 规则 1：锚链 raw 的最小值（不变；锚链自己的 δ 不往下传，避免续接链一段段累减）；
- 规则 3：池内 z 裕度（z_top − z_second，不变）；
- 规则 2：min(1, 其余编号最小重叠秒数 / 3)（新，替换「继承被排除链最低置信度」）；rule2='inherit' 保留旧约定，只为回归。
δ 只在非零时减，并把结果舍入到 1e-9，避免 0.45 − 0.15 这类浮点误差把恰好等于 τh 的链判成留空；δ 全为 0 时 raw 原样返回（与 v5 逐字节一致）。

python -m unittest test_t1_v6 -v
"""
import math

import t1_grading as gr

RULE_SOURCE = {'continuation-forward': 'r1', 'continuation-backward': 'r1', 'exclusion': 'r2', 'residual': 'r3'}


def rule2_raw(min_overlap_s):
    if min_overlap_s is None:
        return 0.0
    return round(min(1.0, float(min_overlap_s) / 3.0), 9)


def source_of(chain):
    r = chain.get('reclaimed')
    return RULE_SOURCE[r['rule']] if r else 'orig'


def confidences(chains, delta=None, rule2='overlap'):
    if rule2 not in ('overlap', 'inherit'):
        raise ValueError(rule2)
    delta = delta or {}
    raw = gr.confidences(chains)
    reclaimed = sorted((c for c in chains if c.get('reclaimed') and c.get('dancer') is not None), key=lambda c: c['reclaimed']['order'])
    for c in reclaimed:
        r = c['reclaimed']
        src = RULE_SOURCE[r['rule']]
        if src == 'r3':
            raw[c['id']] = float(r['z_margin'])
        elif src == 'r2' and rule2 == 'overlap':
            raw[c['id']] = rule2_raw(r.get('min_overlap_of_other_numbers_s'))
        else:
            values = [raw.get(a, -math.inf) for a in r['anchors']]
            raw[c['id']] = min(values) if values else -math.inf
    by_id = {c['id']: c for c in chains}
    conf = {}
    for cid, value in raw.items():
        d = float(delta.get(source_of(by_id[cid]), 0.0)) if cid in by_id else 0.0
        conf[cid] = value if d == 0.0 or math.isinf(value) else round(value - d, 9)
    return conf
