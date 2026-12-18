"""模拟「用户答对」：复核链的正确回答，同一帧排他。

t1_grading.simulate_answers（上一轮 v1、v2 都用它，原样保留不改）在框里盖住几个真值点时，投给离框躯干点最近的人。
缺陷：如果那个人本帧已经有自己的框（显示的就是他的号、且盖住他自己的点），改成他会让同一帧出现两个同号框，
本来认对的另一人反而丢分（第 1 名 studio-10 0.0 s 的 2 号就是这样从 487 掉到 486）。

这里的规则：每个检查点上，候选 = 框里盖住真值点的 visible 主舞；去掉「本帧另有一个不在复核中的框，显示的就是他、
且盖住他自己的点」的人；剩下的人里取离框躯干点（x 中心、40% 高）最近的投一票；都被去掉则这一点不投票。
其余与旧规则相同：跳过有 uncertain 的检查点，每条链取票数最多的人，没有票为 None。

python -m unittest test_t1_answers -v
"""
import math
from collections import Counter, defaultdict

import numpy as np
from scipy.optimize import linear_sum_assignment

TOL = 0.05  # 与 t1_grading.TOL 相同


def _inside(box, x, y):
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


class ExclusiveAnswers:
    """按（视频 × 分辨率 × 配置）建一次索引，之后对每组阈值的复核集合反复调用 answer()。"""

    def __init__(self, chain_of_row, pts_of_row, box_of_row, truth):
        self.chain_of_row, self.truth = list(chain_of_row), truth
        self.w, self.h = truth['image_size']
        grid = [cp['pts'] for cp in truth['checkpoints']]
        self.pts = [float(p) for p in pts_of_row]
        self.boxes = {}
        self.rows_of = defaultdict(list)
        self.frame_rows = defaultdict(list)
        for i, cid in enumerate(self.chain_of_row):
            p = self.pts[i]
            if not any(abs(p - g) <= TOL + 1e-9 for g in grid):
                continue
            self.boxes[i] = [float(v) for v in box_of_row[i]]
            self.frame_rows[round(p, 6)].append(i)
            self.rows_of[cid].append(i)
        self.checkpoints = []
        for cp in truth['checkpoints']:
            if any(e['state'] == 'uncertain' for e in cp['dancers'].values()):
                continue
            visible = {int(d): (e['point_xy_norm'][0] * self.w, e['point_xy_norm'][1] * self.h)
                       for d, e in cp['dancers'].items() if e['state'] == 'visible'}
            self.checkpoints.append((cp['pts'], visible))

    def answer(self, reviewed, labels):
        """每个检查点上，被复核的框与真值点一起排他分配：先去掉已被不在复核中的框（显示他本人、盖住他本人的点）占用的人，
        再在（框, 人）之间做匹配——一框至多一人、一人至多一框，先让尽量多的框配到人，其次躯干距离之和最小；
        每条链按配到的人投票，取多数；并列且当前编号在并列之中时保留当前编号。"""
        reviewed = set(reviewed)
        votes = {cid: Counter() for cid in reviewed}
        for cp_pts, visible in self.checkpoints:
            pairs = []
            for cid in reviewed:
                near = [i for i in self.rows_of.get(cid, ()) if abs(self.pts[i] - cp_pts) <= TOL + 1e-9]
                if not near:
                    continue
                i = min(near, key=lambda k: abs(self.pts[k] - cp_pts))
                box = self.boxes[i]
                owned = set()
                for j in self.frame_rows[round(self.pts[i], 6)]:
                    other = self.chain_of_row[j]
                    if j == i or other in reviewed or labels.get(other) is None:
                        continue
                    d = int(labels[other])
                    if d in visible and _inside(self.boxes[j], *visible[d]):
                        owned.add(d)
                torso = ((box[0] + box[2]) / 2.0, box[1] + 0.4 * (box[3] - box[1]))
                pairs.extend((math.hypot(x - torso[0], y - torso[1]), str(cid), d, cid) for d, (x, y) in visible.items()
                             if _inside(box, x, y) and d not in owned)
            for cid, d in _match(pairs):
                votes[cid][d] += 1
        return {cid: _majority(votes[cid], labels.get(cid)) for cid in sorted(reviewed, key=str)}


_UNMATCHABLE = 1e9


def _match(pairs):
    """pairs: [(距离, 排序键, 人, 框)] → [(框, 人)]。最大匹配数优先，其次总距离最小（不可配的格代价远大于任何距离）。"""
    if not pairs:
        return []
    boxes = sorted({p[3] for p in pairs}, key=str)
    people = sorted({p[2] for p in pairs})
    bi, pi = {b: k for k, b in enumerate(boxes)}, {d: k for k, d in enumerate(people)}
    cost = np.full((len(boxes), len(people)), _UNMATCHABLE)
    for dist, _key, d, cid in pairs:
        cost[bi[cid], pi[d]] = min(cost[bi[cid], pi[d]], dist)
    rows, cols = linear_sum_assignment(cost)
    return [(boxes[r], people[c]) for r, c in zip(rows, cols) if cost[r, c] < _UNMATCHABLE]


def _majority(counter, current):
    if not counter:
        return None
    top = max(counter.values())
    tied = [d for d, n in counter.items() if n == top]
    if current is not None and int(current) in tied:
        return int(current)
    return tied[0]


def simulate_answers_exclusive(reviewed, chain_of_row, pts_of_row, box_of_row, truth, labels):
    """labels: 复核前每条链显示的编号（None = 不显示）。返回 {复核链: 回答编号或 None}。"""
    return ExclusiveAnswers(chain_of_row, pts_of_row, box_of_row, truth).answer(reviewed, labels)
