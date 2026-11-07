"""本轮（二次认领 v5 规则）评分用的纯函数。评分规则仍是协议 v3（显示 / 留空两档、下限 435、硬上限 N = 1）。

置信度（两档用）：
- 规则 1、2 认领的链：继承锚链置信度的最小值（与 v4 相同，用户 2026-11-08 确认保留）。
- 规则 3（残余池外观分配）认领的链：取它在池子里的外观裕度 z_top − z_second（与全局分配的「最高减次高」同一含义，只是只在池子里比）。
  这是本轮新增的约定，任务没有规定，需用户确认。
按认领顺序依次算，所以锚链也可以是更早被二次认领的链。其余链的置信度与 v3 完全相同（t1_grading.confidences）。

python -m unittest test_t1_reclaim -v
"""
import math

import t1_grading as gr


def confidences(chains):
    conf = gr.confidences(chains)
    reclaimed = sorted((c for c in chains if c.get('reclaimed') and c.get('dancer') is not None), key=lambda c: c['reclaimed']['order'])
    for c in reclaimed:
        r = c['reclaimed']
        if r.get('rule') == 'residual':
            conf[c['id']] = float(r['z_margin'])
            continue
        values = [conf.get(a, -math.inf) for a in r['anchors']]
        conf[c['id']] = min(values) if values else -math.inf
    return conf
