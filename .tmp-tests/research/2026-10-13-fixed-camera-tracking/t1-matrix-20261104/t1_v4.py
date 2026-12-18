"""本轮（跟踪器加二次认领）评分用的纯函数。评分规则仍是协议 v3（显示 / 留空两档、下限 435、硬上限 N = 1）。

二次认领的链没有全局分配的次优分差。两档里它们按「锚链」的置信度显示：规则 1 的锚是被续接的编号链，规则 2 的锚是
在它时间段内覆盖其余 K−1 个编号的已认领链；取锚链置信度的最小值（锚也可能是更早被二次认领的链，按认领顺序依次算）。
其余链的置信度与 v3 完全相同（t1_grading.confidences）。

python -m unittest test_t1_reclaim -v
"""
import math

import t1_grading as gr


def confidences(chains):
    conf = gr.confidences(chains)
    reclaimed = sorted((c for c in chains if c.get('reclaimed') and c.get('dancer') is not None), key=lambda c: c['reclaimed']['order'])
    for c in reclaimed:
        values = [conf.get(a, -math.inf) for a in c['reclaimed']['anchors']]
        conf[c['id']] = min(values) if values else -math.inf
    return conf
