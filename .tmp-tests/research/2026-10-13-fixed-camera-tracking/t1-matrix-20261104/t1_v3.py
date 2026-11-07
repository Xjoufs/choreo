"""协议 v3 的纯函数：显示 / 留空两档、排名规则 (f) 与 v2 规则对照、漏检归类。

python -m unittest test_t1_v3 -v
"""
TOL = 0.05      # 与评分器 nearest_frame 相同（1 / (2 × 10 Hz)）
WINDOW = 0.5    # A 类「该帧 ±0.5 秒内没有任何检测框盖住该人真值点」


def two_tier(chains, conf, t_high):
    """次优分差 ≥ τh 显示编号，否则留空。只对有置信度的链（被全局分配认领或补桥的链）给出条目。"""
    return {c['id']: (c['dancer'] if conf[c['id']] >= t_high else None) for c in chains if c['id'] in conf}


def rank_v3(rows, floor, cap):
    """(f)：正确 ≥ floor 且最差视频错认 ≤ cap；按正确降序，错认合计升序，漏检升序。空集返回 []。"""
    eligible = [r for r in rows if r['correct'] >= floor and r['worst_errors'] <= cap]
    return sorted(eligible, key=lambda r: (-r['correct'], r['errors'], r['missing']))


def rank_v2_rule(rows, floor):
    """v2 规则用在同一批两档数字上：正确 ≥ floor；最差视频错认升序，并列按正确降序、错认合计升序。"""
    eligible = [r for r in rows if r['correct'] >= floor]
    return sorted(eligible, key=lambda r: (r['worst_errors'], -r['correct'], r['errors']))


def _inside(box, point):
    return box[0] <= point[0] <= box[2] and box[1] <= point[1] <= box[3]


def classify_missing(dancer, point, cp, frame_pts, window, chain_dancer, shown, chain_pts):
    """把一个漏检格归入且仅归入一类。

    dancer：主舞号；point：真值点（像素）；cp：检查点时刻；frame_pts：评分器取的帧（无则 None）；
    window：[(pts, box, chain)]，该检查点 ±0.5 秒内的全部检测行；chain_dancer：链 → 全局分配的编号（None = 从未认领）；
    shown：链 → 两档下显示的编号；chain_pts：链 → 该链全部行的时刻。

    先看评分器那一帧：有框盖住真值点 → 框所属链有编号（本人或别人）但被留空 → D；链从未认领 → B。
    那一帧没有框盖住：±0.5 秒内也没有 → A；有，且本人的某条编号链在检查点前后都有行、检查点处缺 → C；
    否则 → E（本帧没框、附近帧有，且没有横跨该点的本人编号链，属检测在这一帧漏掉）。
    """
    at_frame = sorted({c for p, b, c in window if frame_pts is not None and abs(p - frame_pts) < 1e-6 and _inside(b, point)})
    if at_frame:
        own = [c for c in at_frame if chain_dancer.get(c) == dancer]
        if own:
            return {'cls': 'D', 'sub': 'own-number', 'chains': own}
        other = [c for c in at_frame if chain_dancer.get(c) is not None and shown.get(c) is None]
        if other:
            return {'cls': 'D', 'sub': 'other-number', 'chains': other}
        unassigned = [c for c in at_frame if chain_dancer.get(c) is None]
        if unassigned:
            return {'cls': 'B', 'sub': None, 'chains': unassigned}
        return {'cls': 'X', 'sub': 'shown-other-number', 'chains': at_frame}
    near = sorted({c for p, b, c in window if abs(p - cp) <= WINDOW + 1e-9 and _inside(b, point)})
    if not near:
        return {'cls': 'A', 'sub': None, 'chains': []}
    gap = sorted(c for c, d in chain_dancer.items() if d == dancer
                 and any(p < cp - TOL for p in chain_pts.get(c, ())) and any(p > cp + TOL for p in chain_pts.get(c, ()))
                 and not any(abs(p - cp) <= TOL + 1e-9 for p in chain_pts.get(c, ())))
    if gap:
        return {'cls': 'C', 'sub': None, 'chains': gap}
    return {'cls': 'E', 'sub': None, 'chains': near}
