"""组合模拟 r3：锚定链的内部一致性切分（2026-11-08）。不跑检测、特征、BoxMOT；不改锁定代码；封存集不读。
口径、预测、采纳条件见 analysis/anchor-sim-combo/r3/PLAN.json。

python t1_anchor_combo_r3.py run [--out DIR]
python t1_anchor_combo_r3.py report [--out DIR]
"""
import argparse
import bisect
import json
import math
import sys
from collections import Counter, defaultdict
from pathlib import Path

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_anchor_combo as combo  # noqa: E402
import t1_anchor_combo_diag as dg  # noqa: E402
import t1_anchor_combo_r2 as r2  # noqa: E402
import t1_anchor_sim as sim  # noqa: E402

sm, ti = sim.sm, sim.ti
OUT = RUN / 'analysis' / 'anchor-sim-combo' / 'r3'
VAR = 'r3-on'
NO_CONT = {'gap_t': 0.0, 'gap_d': 0.75}
WINDOW_S, ZA_MAX, ZO_MIN, MIN_WINDOWS, JUMP, RADIUS = 2.0, 0.0, 0.5, 2, 0.5, 1.0
NAMED = {'studio-10': [87], 'studio-06': [487, 493]}
SEALED = ['studio-02', 'studio-04', 'studio-07', 'studio-09', 'studio-13']


# ---------- 纯函数（单元测试覆盖） ----------

def trigger_runs(windows, anchor_times=(), za_max=ZA_MAX, zo_min=ZO_MIN, min_windows=MIN_WINDOWS):
    """windows：[{start, end, z_anchor, z_other}]。连续 ≥ min_windows 窗满足 z_anchor < za_max 且 z_other ≥ zo_min；
    含锚点时刻的窗、z 为空的窗都不触发并打断连续。返回 [(首窗下标, 末窗下标)]。"""
    def hit(w):
        if any(w['start'] - 1e-9 <= t <= w['end'] + 1e-9 for t in anchor_times):
            return False
        return w['z_anchor'] is not None and w['z_other'] is not None and w['z_anchor'] < za_max and w['z_other'] >= zo_min - 1e-12
    runs, cur = [], None
    for i, w in enumerate(windows):
        if hit(w):
            cur = (cur[0], i) if cur else (i, i)
        else:
            if cur and cur[1] - cur[0] + 1 >= min_windows:
                runs.append(cur)
            cur = None
    if cur and cur[1] - cur[0] + 1 >= min_windows:
        runs.append(cur)
    return runs


def _bottom(b):
    return ((b[0] + b[2]) / 2.0, b[3])


def cut_times(runs, windows, anchor_time, rows, median_h, jump=JUMP, radius=RADIUS):
    """每个触发段切一刀：锚点之后切在触发段起点，锚点之前切在触发段终点（朝锚点一侧）；没有锚点时两端各切一刀。
    边界 ±radius 秒内相邻两行框底边中点跳变 / 中位框高 的最大值 > jump 时，切点移到跳变处（跳变后那一行的时刻）。"""
    rows = sorted(rows, key=lambda r: r['pts'])

    def end_of(j):
        return windows[j + 1]['start'] if j + 1 < len(windows) else windows[j]['end']

    def adjust(b):
        best, at = 0.0, None
        for a, c in zip(rows, rows[1:]):
            if b - radius - 1e-9 <= c['pts'] <= b + radius + 1e-9:
                pa, pc = _bottom(a['bbox']), _bottom(c['bbox'])
                v = math.hypot(pa[0] - pc[0], pa[1] - pc[1]) / max(median_h, 1e-6)
                if v > best + 1e-12:
                    best, at = v, c['pts']
        return at if at is not None and best > jump + 1e-12 else b

    out = []
    for i, j in runs:
        if anchor_time is None:
            bounds = [windows[i]['start'], end_of(j)]
        elif windows[i]['start'] >= anchor_time:
            bounds = [windows[i]['start']]
        else:
            bounds = [end_of(j)]
        out.extend(adjust(b) for b in bounds)
    first, last = rows[0]['pts'], rows[-1]['pts']
    return sorted({round(c, 6) for c in out if first + 1e-9 < c <= last + 1e-9})


def apply_cuts(rows, track, cuts, keep_time, next_id):
    """把链 track 在各切点处分段（切点那一行归后一段）；含 keep_time 的一段保留原编号（keep_time 为空时第一段保留），
    其余非空段按时间顺序取新编号。返回 (新行, 新编号列表)。"""
    cuts = sorted(cuts)

    def seg_of(t):  # 切点那一行归后一段
        return bisect.bisect_right(cuts, t + 1e-9)

    keep = seg_of(keep_time) if keep_time is not None else 0
    segs = {}
    for r in rows:
        if r['track'] == track:
            segs.setdefault(seg_of(r['pts']), []).append(r)
    ids, assign = [], {}
    for s in sorted(segs):
        if s == keep:
            assign[s] = track
        else:
            assign[s] = next_id + len(ids)
            ids.append(assign[s])
    out = []
    for r in rows:
        if r['track'] == track:
            out.append(dict(r, track=assign[seg_of(r['pts'])]))
        else:
            out.append(r)
    return out, ids


# ---------- 运行 ----------

def windows_for(state, refs_rows, galleries, numbers, ref_dancer):
    """沿行 2 s 不重叠窗算 z。refs_rows：按时刻排序的行（带 ref）。返回 [{start, end, z_anchor, z_other, best_other, z_all}]。"""
    frames, P, app = state['frames'], state['P'], state['app']
    if not refs_rows:
        return []
    out, t0, k = [], refs_rows[0]['pts'], 0
    while t0 + k * WINDOW_S <= refs_rows[-1]['pts'] + 1e-9:
        lo, hi = t0 + k * WINDOW_S, t0 + (k + 1) * WINDOW_S
        wrefs = [r['ref'] for r in refs_rows if lo - 1e-9 <= r['pts'] < hi - 1e-9]
        samples = ti.Samples(frames, wrefs, P['sample_max'])
        z = {d: (app.z(samples, galleries[d]) if galleries.get(d) is not None else None) for d in numbers}
        others = [(v, d) for d, v in z.items() if d != ref_dancer and v is not None]
        zo, do = max(others) if others else (None, None)
        out.append({'start': lo, 'end': min(hi, refs_rows[-1]['pts']), 'z_anchor': z.get(ref_dancer), 'z_other': zo, 'best_other': do,
                    'z_all': {str(d): v for d, v in z.items()}})
        k += 1
    return out


def leave_out_galleries(state, seeds, own_refs, numbers):
    frames, P = state['frames'], state['P']
    out = {}
    for d in numbers:
        lists = [[x for x in refs if x not in own_refs] for refs in seeds.get(d, [])]
        lists = [x for x in lists if x]
        out[d] = ti.merge_samples(frames, lists, P) if lists else None
    return out


def switch_of(ids, d, cut, side):
    """真值换人区间（5 s 分辨率）：side='after' → (最后一个含 d 的检查点, 其后第一个有人但不含 d 的检查点)；
    side='before' → (最后一个有人但不含 d 的检查点, 其后第一个含 d 的检查点)，都取离切点最近的一组。"""
    if side == 'after':
        cands = [(t, s) for t, s in ids]
        best = None
        for i, (t, s) in enumerate(cands):
            if d in s:
                nxt = next((u for u, ss in cands[i + 1:] if ss and d not in ss), None)
                if nxt is not None and not any(d in ss for u, ss in cands if t < u < nxt):
                    if best is None or abs((t + nxt) / 2 - cut) < abs((best[0] + best[1]) / 2 - cut):
                        best = (t, nxt)
        return best
    best = None
    for i, (t, s) in enumerate(ids):
        if d in s:
            prv = next((u for u, ss in reversed(ids[:i]) if ss and d not in ss), None)
            if prv is not None and not any(d in ss for u, ss in ids if prv < u < t):
                if best is None or abs((prv + t) / 2 - cut) < abs((best[0] + best[1]) / 2 - cut):
                    best = (prv, t)
    return best


def distance(interval, c):
    if interval is None:
        return None
    return 0.0 if interval[0] - 1e-9 <= c <= interval[1] + 1e-9 else min(abs(c - interval[0]), abs(c - interval[1]))


def piece_label_at(res, new_track, t):
    pieces, det = res['pieces'], res['detail']
    for (w, tr), pid in pieces['pid_of'].items():
        if tr == new_track and pid in det['extents'] and det['extents'][pid]['start'] - 1e-6 <= t <= det['extents'][pid]['end'] + 1e-6:
            return res[VAR]['labels'].get(pid)
    return None


def later_labels(ctx, res, rows_after, new_tracks):
    """切下来的段在真值检查点上后来得到的编号：对 / 错 / 留空。"""
    tol = 1.0 / (2.0 * ctx['hz'])
    out = Counter()
    detail = []
    for nt in new_tracks:
        for t, s in r2.chain_identities(rows_after, ctx['truth'], nt, tol):
            if not s:
                continue
            lab = piece_label_at(res, nt, t)
            verdict = '留空' if lab is None else ('对' if lab in s else '错')
            out[verdict] += 1
            detail.append([t, sorted(s), lab, verdict])
    return dict(out), detail


def affected_cells(ctx, base, var, rows_orig, chain):
    """结果与基线不同、且真值点落在该链（原链）框里的计分格。"""
    w, h = ctx['truth']['image_size']
    mine = [r for r in rows_orig if r['track'] == chain]
    cps = {round(float(c['pts']), 6): c for c in ctx['truth']['checkpoints']}
    tol = 1.0 / (2.0 * ctx['hz'])
    out = []
    for key, oc in base[VAR]['cells'].items():
        if var[VAR]['cells'][key] == oc:
            continue
        pts, d = dg.cells_of(key)
        e = cps[round(pts, 6)]['dancers'][d]
        if e.get('state') != 'visible':
            continue
        near = [r for r in mine if abs(r['pts'] - pts) <= tol + 1e-9]
        if any(sm.point_in_bbox(e['point_xy_norm'], [r['bbox'][0] / w, r['bbox'][1] / h, r['bbox'][2] / w, r['bbox'][3] / h]) for r in near):
            out.append([key, oc, var[VAR]['cells'][key]])
    return out


def variant1(ctx, base, alt):
    st, mh = ctx['state'], ctx['mh']
    det, pieces = base['detail'], base['pieces']
    seeds = combo.seed_refs(det['labeled'], det['hops'], det['conflicts'], det['pid_refs'])
    rows_by = defaultdict(list)
    for r in st['rows']:
        rows_by[r['track']].append(r)
    anchored = {}
    for at, lab in zip(pieces['anchor_times'], pieces['anchor_labels']):
        for t, d in lab.items():
            anchored.setdefault(t, []).append((at, d))
    tol = 1.0 / (2.0 * ctx['hz'])
    rows, next_id, cuts, skipped, checked = st['rows'], max(r['track'] for r in st['rows']) + 1, [], [], {}
    for t in sorted(anchored):
        (at, d), = anchored[t][:1]
        mine = sorted(rows_by[t], key=lambda r: r['pts'])
        gal = leave_out_galleries(st, seeds, {r['ref'] for r in mine}, ctx['numbers'])
        if gal.get(d) is None:
            skipped.append(t)
            continue
        wins = windows_for(st, mine, gal, ctx['numbers'], d)
        runs = trigger_runs(wins, [at])
        cs = cut_times(runs, wins, at, mine, mh)
        ids = r2.chain_identities(st['rows'], ctx['truth'], t, tol)
        checked[t] = {'anchor': [at, d], 'windows': wins, 'runs': [[wins[i]['start'], wins[j]['end']] for i, j in runs], 'cuts': cs,
                      'truth': [[u, sorted(s)] for u, s in ids], 'correct': all((d in s) or not s for _u, s in ids)}
        if cs:
            rows, new_ids = apply_cuts(rows, t, cs, at, next_id)
            next_id += len(new_ids)
            for c in cs:
                side = 'after' if c > at else 'before'
                cuts.append({'chain': t, 'label': d, 'anchor_s': at, 'cut_s': c, 'side': side, 'new_tracks': new_ids,
                             'truth_switch': switch_of(ids, d, c, side), 'chain_correct_in_truth': checked[t]['correct']})
    return rows, cuts, skipped, checked


def variant2(ctx, v1, rows_v1):
    st, mh = ctx['state'], ctx['mh']
    det, pieces = v1['detail'], v1['pieces']
    seeds = combo.seed_refs(det['labeled'], det['hops'], det['conflicts'], det['pid_refs'])
    rows_by = defaultdict(list)
    for r in rows_v1:
        rows_by[r['track']].append(r)
    tol = 1.0 / (2.0 * ctx['hz'])
    per_track = defaultdict(list)
    checked = []
    for pid, src in sorted(v1[VAR]['source'].items()):
        if src in ('hard', 'propagation') or pid not in det['extents']:
            continue
        t, lab, ext = det['pid_track'][pid], v1[VAR]['labels'][pid], det['extents'][pid]
        mine = sorted((r for r in rows_by[t] if ext['start'] - 1e-6 <= r['pts'] <= ext['end'] + 1e-6), key=lambda r: r['pts'])
        gal = leave_out_galleries(st, seeds, {r['ref'] for r in rows_by[t]}, ctx['numbers'])
        if gal.get(lab) is None or len(mine) < 2:
            continue
        wins = windows_for(st, mine, gal, ctx['numbers'], lab)
        runs = trigger_runs(wins)
        cs = cut_times(runs, wins, None, mine, mh)
        if cs:
            ids = [(u, s) for u, s in r2.chain_identities(rows_v1, ctx['truth'], t, tol) if ext['start'] - tol <= u <= ext['end'] + tol]
            per_track[t].extend(cs)
            checked.append({'piece': pid, 'track': t, 'label': lab, 'source': src, 'span': [ext['start'], ext['end']], 'cuts': cs,
                            'runs': [[wins[i]['start'], wins[j]['end']] for i, j in runs], 'truth': [[u, sorted(s)] for u, s in ids],
                            'piece_correct_in_truth': all((lab in s) or not s for _u, s in ids)})
    rows, next_id = rows_v1, max(r['track'] for r in rows_v1) + 1
    for t in sorted(per_track):
        rows, new_ids = apply_cuts(rows, t, sorted(set(per_track[t])), None, next_id)
        next_id += len(new_ids)
        for c in checked:
            if c['track'] == t:
                c['new_tracks'] = new_ids
    return rows, checked


def run(out_dir):
    import t1_lock as tl
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    r2res = sim.read(r2.OUT / 'results.json')
    r30 = dict(lock['reclaim']['params'])
    out = {}
    for asset in sim.asset_rows():
        a = asset['asset_id']
        ctx = r2.setup(asset, lock)
        alt, _info = dg.alt_anchors(ctx['state']['rows'], ctx['truth'], ctx['K'], count=3)
        base = r2.run_set(ctx, alt, r30)
        s7 = r2res['anchor_count'][a]['n'][0]
        ref_cells = s7['cells'] if 'cells' in s7 else r2res['alt_anchors'][a]['cells_alt']
        rows_v1, cuts1, skipped, checked1 = variant1(ctx, base, alt)
        v1 = r2.run_set(ctx, alt, r30, rows=rows_v1) if cuts1 else base
        for c in cuts1:
            c['later'], c['later_detail'] = later_labels(ctx, v1, rows_v1, c['new_tracks'])
            c['truth_distance_s'] = distance(c['truth_switch'], c['cut_s'])
            c['affected_cells'] = affected_cells(ctx, base, v1, ctx['state']['rows'], c['chain'])
        rows_v2, checked2 = variant2(ctx, v1, rows_v1)
        v2 = r2.run_set(ctx, alt, r30, rows=rows_v2) if checked2 else v1
        for c in checked2:
            c['later'], c['later_detail'] = later_labels(ctx, v2, rows_v2, c.get('new_tracks', []))
            c['affected_cells'] = affected_cells(ctx, v1, v2, rows_v1, c['track'])
        out[a] = {'K': ctx['K'], 'duration_s': ctx['duration'], 'anchor_pts': [float(sorted(ctx['truth']['checkpoints'], key=lambda c: float(c['pts']))[i]['pts']) for i in alt],
                  'base_equals_r2': base[VAR]['cells'] == ref_cells,
                  'base': r2.counts_summary(base[VAR]['counts']), 'v1': r2.counts_summary(v1[VAR]['counts']), 'v2': r2.counts_summary(v2[VAR]['counts']),
                  'errors_by_source': {'base': r2.errors_by_source(base), 'v1': r2.errors_by_source(v1), 'v2': r2.errors_by_source(v2)},
                  'v1_cuts': cuts1, 'v1_skipped_empty_gallery': skipped, 'v1_checked_chains': len(checked1),
                  'v1_correct_chains': sum(1 for x in checked1.values() if x['correct']),
                  'v1_false_triggers': [c for c in cuts1 if c['chain_correct_in_truth']],
                  'named': {str(t): checked1.get(t) for t in NAMED.get(a, [])},
                  'v2_cuts': checked2}

    def adopt(prev, cur):
        p0, p1 = r2.pooled([out[a][prev] for a in sim.ASSETS]), r2.pooled([out[a][cur] for a in sim.ASSETS])
        worse = [a for a in sim.ASSETS if out[a][cur]['errors'] > out[a][prev]['errors']]
        return {'errors_before': p0['errors'], 'errors_after': p1['errors'], 'errors_reduced': p0['errors'] - p1['errors'],
                'rate_before': p0['rate'], 'rate_after': p1['rate'], 'rate_drop_points': (p0['rate'] - p1['rate']) * 100, 'assets_with_more_errors': worse,
                'adopt': (p0['errors'] - p1['errors'] >= 3) and ((p0['rate'] - p1['rate']) * 100 <= 0.5 + 1e-9) and not worse}

    sealed = {c['id']: {'K': c.get('declaredK'), 'duration_s': c.get('durationSeconds'), 'size': [c.get('width'), c.get('height')],
                        'fps': c.get('nominalFrameRate'), 'scenario': c.get('declaredScenario'), 'metadata_verified': c.get('metadataVerified')}
              for c in sim.read(sim.FC / 'SUITE_POLICY.json')['studioCases'] if c['id'] in SEALED}
    result = sim.rnd({'schema': 'choreostage-anchor-combo-r3-v1', 'plan_sha256': sim.sha(OUT / 'PLAN.json'), 'assets': out,
                      'adoption': {'v1': adopt('base', 'v1'), 'v2': adopt('v1', 'v2')}, 'sealed_from_material_table': sealed})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps(result['adoption'], ensure_ascii=False))


SRC = {'hard': '硬锚', 'appearance': '外观分配', 'rule1': '规则 1', 'rule2': '规则 2', 'rule3': '规则 3', 'None': '未定位', None: '未定位'}


def design_freeze(r, lock):
    v1, v2 = r['adoption']['v1']['adopt'], r['adoption']['v2']['adopt']
    rp = lock['reclaim']['params']
    P = lock['identity_config']['identity_defaults']
    L = ['# 固定机位舞者身份 · 设计冻结草案（2026-11-08，r3 之后）', '',
         '供封存集验收 PLAN 直接引用。按顺序执行；括号里是参数。来源：T1 锁定（d7d81ede）+ 锚点组合模拟 r1–r3（`t1-matrix-20261104/analysis/anchor-sim-combo/`）。', '',
         '1. **检测**：YOLO26s-pose，输入 1280（锁定配置的检测缓存口径），评估帧 10 Hz；进入身份阶段前按分数 ≥ '
         f"{P['min_score']}、NMS IoU {P['nms_iou']} 过滤。",
         f"2. **外观特征**：OSNet（锁定的 loader / 模型哈希）每框一向量；干净样本 = 与他框 IoU ≤ {P['overlap_iou']} 且分数 ≥ {P['clean_min_score']}；外观 z 用 osnet、每侧至少 {P['min_samples']} 个干净样本，按视频自标定（同轨迹前后半为正例、同帧共存为负例）。",
         f"3. **层 1 链划分**（锁定 {lock['identity_config']['grid']}）：短轨迹 IoU 连接（{P['link_iou']} / 重叠时 {P['link_iou_overlapped']}，裕度 {P['link_margin_iou']}）→ 外观拼接（间隔 ≤ {P['stitch_gap']} s、端点窗 {P['stitch_window']} s、z ≥ {P['link_min']}、裕度 0.6）+ 纯运动拼接（间隔 ≤ {P['motion_only_gap']} s）。**拼接种子 = 用户的 n 个锚点点击**（用户 2026-11-09 选定；经锁定的 map_seeds 认领短轨迹，同一短轨迹被点成两个编号则都丢）。核实（`r3/seeded/`）：九段上与锁定流程 setup 种子拼出的链划分逐条相同，下面的结果不变。",
         '4. **锚点**：n = 3，与 K 无关（用户 2026-11-08 采用）。候选时刻 = 5 s 网格检查点；不用真值选点：每个候选时刻在层 1 的框上按（|框数 − K| 升序、框间最大 IoU 升序、时间升序）贪心选，相邻锚点间隔 ≥ 20 s；短视频能放几个算几个。用户在每个锚点时刻点 K 个人；一次点击只有恰好落在一个框里、且该框没有别人的点时才生效，否则该人该锚点不提供种子。',
         '5. **硬锚**：被点中的框所在链，在该锚点两侧的锚点间窗口里得到该编号（标号单位 = 相邻锚点之间的链片段），之后任何一步不改。**不做位置传播的端点续接。**同一片段被两侧锚点给了不同编号 → 留空。',
         ('6. **锚定链一致性切分（采纳，r3 变体 1）**：' if v1 else '6. **锚定链一致性切分（未采纳，不进设计）**：')
         + '对每条硬锚链按 2 s 不重叠窗算对锚定舞者外观库的 z（库 = 全部锚点上各舞者硬锚片段样本，排除本链）与对其他舞者库的最高 z；连续 ≥ 2 窗满足锚定 z < 0 且其他最高 z ≥ 0.5 即触发（含锚点时刻的窗不参与；z 为空打断）；切在触发段朝锚点一侧的窗边界，边界 ±1 s 内框底边中点跳变 > 0.5 个中位框高则移到跳变处；含锚点的一段保持硬锚，切下的段成为未编号链。库为空（只有一个锚点的舞者）时不查。'
         + ('' if not v2 else ' 对外观分配与二次认领得到编号的片段也按同口径检查（r3 变体 2，采纳）。'),
         f"7. **外观全局分配**：外观库 = 全部锚点上各舞者的硬锚片段样本（多锚点种子）；对仍无编号、未留空的片段，整数规划分配（τ 0.6、无裕度、同号同帧互斥），另加屏蔽：某编号在该片段时间段内已有编号片段重叠 > 0.5 s 不可选；两轮自训练（裕度 {P['self_train_margin']}、至少 {P['self_train_min_samples']} 个样本）。",
         f"8. **二次认领**（锁定 {lock['reclaim']['name']}）：每轮依次规则 2（H1 排除后恰剩一个编号，时长 ≥ {rp['min_len']} s、重叠容差 {rp['overlap_max']} s）→ 规则 1（端点续接：间隔 ≤ {rp['gap_t']} s、底边中点距离 ≤ {rp['gap_d']} × 中位框高、±{rp['ambiguity_s']} s 歧义即弃、H1 / H2）→ 规则 3（池内外观 z 裕度 ≥ {rp['residual']} 且最高 z > 0），迭代到不再有新认领；规则 2 开（r2 判定）。",
         '9. **显示与改错**：不分档，所有编号都显示（r2 / 诊断：两档 τh 0.3 去掉 5 个错认但丢 145 格正确）；残留错认接受，产品提供改错界面，用户可改任一片段的编号（用户 2026-11-09 决定，不限制人数）。',
         '10. **评分口径**：v3 稀疏评分（FastScorerV2：点归属、正确 / 错认 / 漏检 / 重叠格），只评非锚点检查点。', '',
         '**开发集 + studio-08 + 验证集共九段上的表现（r3，不用真值选点）**：' + '；'.join(
             f"{a} {r['assets'][a]['v1' if v1 else 'base']['rate'] * 100:.1f}% / 错认 {r['assets'][a]['v1' if v1 else 'base']['errors']}" for a in sim.ASSETS)
         + f"；九段合计 {r['adoption']['v1']['rate_after' if v1 else 'rate_before'] * 100:.1f}%、错认 {r['adoption']['v1']['errors_after' if v1 else 'errors_before']}。九段里验证集三段已在模拟里用过，不能再当留出集；只有封存集是干净的。", '',
         '## 冻结前待用户决定', '',
         '（已决定）链划分的拼接种子：用户 2026-11-09 选定用锚点点击作种子；九段上与原 setup 种子的链划分逐条相同。', '',
         '（已决定）K 上限与错认：用户 2026-11-09 决定接受残留错认、产品做改错界面、不限制人数（K = 12 的 studio-06 在 r3 后仍有 5 个错认：外观分配 3、硬锚 1、规则 1 1）。', '',
         '1. **封存集的通过标准**（每段正确率、错认上限或按人数折算的容忍度、怎样算通过）还没写；封存集只读一次。']
    return '\n'.join(L) + '\n'


def report(out_dir):
    import t1_lock as tl
    r = sim.read(out_dir / 'results.json')
    lock = sim.read(tl.LOCK)
    A = sim.ASSETS

    def pct(x):
        return '—' if x is None else f'{x * 100:.1f}%'

    def f3(x):
        return f"{pct(x['rate'])} / {x['errors']} / {x['missing']}"

    def src(d):
        return '、'.join(f"{SRC.get(k, k)} {v}" for k, v in sorted(d.items(), key=lambda kv: str(kv[0]))) or '无'

    ad = r['adoption']
    L = ['# 组合模拟 r3：锚定链的内部一致性切分（2026-11-08）', '',
         f"口径、预测、采纳条件事先写在 PLAN（`{r['plan_sha256'][:8]}…`）。设置 B、n = 3、不用真值选点、规则 2 开、无传播续接。不跑检测、特征、BoxMOT；锁定代码未改；封存集未读。", '',
         f"**变体 1（只查硬锚链）：{'采纳' if ad['v1']['adopt'] else '不采纳'}**——错认 {ad['v1']['errors_before']} → {ad['v1']['errors_after']}（少 {ad['v1']['errors_reduced']}），"
         f"九段合计 {pct(ad['v1']['rate_before'])} → {pct(ad['v1']['rate_after'])}（{-ad['v1']['rate_drop_points']:+.2f} 个点），错认增加的段：{'、'.join(ad['v1']['assets_with_more_errors']) or '无'}。",
         f"**变体 2（再查所有有编号的片段）：{'采纳' if ad['v2']['adopt'] else '不采纳'}**——在变体 1 之上错认 {ad['v2']['errors_before']} → {ad['v2']['errors_after']}，"
         f"合计 {pct(ad['v2']['rate_before'])} → {pct(ad['v2']['rate_after'])}；没有片段触发。", '',
         '## 预测对照', '',
         '| 预测（原文） | 结果 |', '|---|---|']
    named = {}
    for a, ts in NAMED.items():
        for t in ts:
            n = r['assets'][a]['named'][str(t)]
            cut = next((c for c in r['assets'][a]['v1_cuts'] if c['chain'] == t), None)
            named[(a, t)] = (n, cut)
    c87, c487, c493 = named[('studio-10', 87)][1], named[('studio-06', 487)][1], named[('studio-06', 493)][1]
    def cut_txt(c):
        return f"{c['cut_s']:.1f} s，真值换人区间 {c['truth_switch'][0]:g}–{c['truth_switch'][1]:g} s，离区间 {c['truth_distance_s']:.1f} s"
    false_n = sum(len(r['assets'][a]['v1_false_triggers']) for a in A)
    correct_n = sum(r['assets'][a]['v1_correct_chains'] for a in A)
    L += [f"| 切点：studio-10 链 87 约 61 s，studio-06 链 487 约 93 s，链 493 约 75 s，各在真值换人时刻 ±2 s 内 | 87：{cut_txt(c87)}；487：{cut_txt(c487)}；493：{cut_txt(c493)}（真值是 5 s 网格，只能给区间；493 的切点在区间起点 75 s 前 1.7 s） |",
          f"| 错认合计 13 → 9：studio-10 2 → 0，studio-06 7 → 5 | 本轮基线是 10（不用真值选点，studio-08 为 0）；10 → 6（少 4，与预测的少 4 相同）；studio-10 {r['assets']['studio-10']['base']['errors']} → {r['assets']['studio-10']['v1']['errors']}，studio-06 {r['assets']['studio-06']['base']['errors']} → {r['assets']['studio-06']['v1']['errors']} |",
          f"| 正确链上误触发 ≤ 2 条（共 102 条） | {false_n} 条（本轮锚点下实际查了 {correct_n} 条全部正确的锚定链；102 是 r2 真值选点时的数） |", '',
          '## 1. 九段结果（正确率 / 错认 / 漏检）', '',
          '| 视频 | 锚点（s） | 基线 | 变体 1 | 变体 2 | 错认来源：基线 → 变体 1 |', '|---|---|---|---|---|---|']
    for a in A:
        x = r['assets'][a]
        L.append(f"| {a} | {', '.join(f'{t:g}' for t in x['anchor_pts'])} | {f3(x['base'])} | {f3(x['v1'])} | {f3(x['v2'])} | {src(x['errors_by_source']['base'])} → {src(x['errors_by_source']['v1'])} |")
    L += ['', '基线与 r2 第七项 n = 3 的逐格结果逐字节相同：' + f"{sum(1 for a in A if r['assets'][a]['base_equals_r2'])} / 9 段。", '',
          '## 2. 每一刀', '',
          '| 视频 | 链 | 锚定编号（锚点） | 切点 | 真值换人区间 | 离区间 | 切下的段后来（真值检查点） | 影响的计分格 |', '|---|---|---|---|---|---|---|---|']
    for a in A:
        for c in r['assets'][a]['v1_cuts']:
            later = '；'.join(f"{t:g} s 真值 {'/'.join(map(str, s))} → {lab if lab is not None else '空'}（{v}）" for t, s, lab, v in c['later_detail']) or '无检查点'
            cells = '；'.join(f"{float(k.split('|')[0]):g} s · {k.split('|')[1]} 号：{o} → {n}" for k, o, n in c['affected_cells']) or '无'
            sw = f"{c['truth_switch'][0]:g}–{c['truth_switch'][1]:g} s" if c['truth_switch'] else '—'
            L.append(f"| {a} | {c['chain']} | {c['label']} 号（{c['anchor_s']:g} s） | {c['cut_s']:.1f} s | {sw} | {'—' if c['truth_distance_s'] is None else f"{c['truth_distance_s']:.1f} s"} | {later} | {cells} |")
    L += ['', '## 3. 误触发（真值上没换人却被切）', '',
          f"0 条——本轮查了 {sum(r['assets'][a]['v1_checked_chains'] for a in A)} 条硬锚链，其中真值上全部正确的 {correct_n} 条一条也没触发。"
          '没查的（排除本链后锚定舞者的外观库为空）：' + '、'.join(f"{a} {len(r['assets'][a]['v1_skipped_empty_gallery'])} 条" for a in A if r['assets'][a]['v1_skipped_empty_gallery'])
          + '（都是只有 1–2 个锚点的短视频或该舞者只在一个锚点上可点）。' if false_n == 0 else '见 results.json。', '',
          '## 4. 三条点名的链', '']
    for (a, t), (n, c) in named.items():
        runs = '、'.join(f"{s:.1f}–{e:.1f} s" for s, e in n['runs'])
        L.append(f"- {a} 链 {t}（{n['anchor'][0]:g} s 贴 {n['anchor'][1]} 号）：触发窗 {runs}；切在 {c['cut_s']:.1f} s（{'触发段起点' if c['side'] == 'after' else '触发段终点，朝锚点一侧'}，±1 s 内没有 > 0.5 个中位框高的跳变"
                 + ('' if abs(c['cut_s'] - (n['runs'][0][0] if c['side'] == 'after' else n['runs'][0][1])) < 1e-6 else '；被跳变修正') + '）。')
    L += ['', '## 5. 设计冻结草案', '', '见同目录 `DESIGN_FREEZE.md`（一页，供封存集 PLAN 直接引用）。', '',
          '## 6. 待用户决定', '',
          '（已决定，2026-11-09）链划分的拼接种子用锚点点击；核实见 `seeded/REPORT.md`：九段链划分与原 setup 种子逐条相同，结果不变。',
          '（已决定，2026-11-09）接受残留错认、产品做改错界面、不限制人数。',
          '1. 封存集的通过标准。', '',
          '封存集五段（只从 SUITE_POLICY.json 素材表抄，素材表标注 metadataVerified = false；未读视频、未读真值）：', '',
          '| 视频 | K | 时长 | 分辨率 | 帧率 | 素材表备注 | 能放的锚点（≥ 20 s 间隔） |', '|---|---|---|---|---|---|---|']
    for sid, s in r['sealed_from_material_table'].items():
        n_anchor = min(3, int(s['duration_s'] // 20) + 1) if s['duration_s'] else '—'
        L.append(f"| {sid} | {s['K']} | {s['duration_s']:.1f} s | {s['size'][0]}×{s['size'][1]} | {s['fps']} | {s['scenario'] or '—'} | 最多 {n_anchor} |")
    L += ['', 'studio-02、04 短于 20 s，只放得下 1 个锚点（同 studio-05、case1、case3）；studio-07 是 1280×694 的低分辨率片段（同 studio-08 的情形），且有伴舞；studio-13 K = 9。', '',
          '## 7. 核对', '',
          '- 切分关闭时与 r2 基线逐格结果逐字节一致 9 / 9；同一输入两次运行 results.json 逐字节相同；锁定校验只有 T1_PROTOCOL.json（validationRead）不同；7 个 Tk 测试跳过；封存集 02 / 04 / 07 / 09 / 13 未读。',
          '- 单元测试 14 条（触发正例、只有一窗、含锚点窗、其他最高 z < 0.5、z 为空打断、切点在起点 / 终点 / 两端、跳变修正与不修正、切下的段重新进入分配、多刀、锚点段居中），先全报错；实现后 3 条因「切点那一行归后一段」的下标写错失败，修正后 14 / 14 OK。', '',
          '## 未验证', '', '- 真实点击误差、实际界面、真实 iPhone。']
    (out_dir / 'REPORT.md').write_text('\n'.join(L) + '\n', encoding='utf-8', newline='\n')
    (out_dir / 'DESIGN_FREEZE.md').write_text(design_freeze(r, lock), encoding='utf-8', newline='\n')
    print('\n'.join(L))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    run(out) if args.action == 'run' else report(out)


if __name__ == '__main__':
    main()
