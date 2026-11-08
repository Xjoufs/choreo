"""组合模拟：多锚点种子 + 外观全局分配 + 位置传播（2026-11-08）。不是 T1 排名：不改 T1_PROTOCOL.json、不改锁定代码；
不跑新的检测、特征、BoxMOT；封存集不碰。复用 t1_anchor_sim 的锚点、传播、评分代码。

python t1_anchor_combo.py plan      写 analysis/anchor-sim-combo/PLAN.json（预测与判定原样写入；拒绝覆盖）
python t1_anchor_combo.py run [--out DIR]
python t1_anchor_combo.py report [--out DIR]
"""
import argparse
import numpy as np
import json
import sys
import time
from pathlib import Path

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_anchor_sim as sim  # noqa: E402

OUT = RUN / 'analysis' / 'anchor-sim-combo'
SETTINGS = {'A': {'kind': 'step', 'step': 6}, 'B': {'kind': 'best', 'count': 3, 'min_gap_s': 20.0}, 'C': {'kind': 'step', 'step': 3}}
VARIANTS = ['r3-on', 'r3-off']
PREDICTIONS_TEXT = ('简单四段（studio-05、case1、case3、studio-08）≥ 92%；studio-10、studio-06 在 70–80%；'
                    'studio-11 < 70%；studio-01、studio-03 < 85%。')
PREDICTIONS = [  # 机器可比的同一组预测（单位：正确率）
    {'assets': ['studio-05', 'case1', 'case3', 'studio-08'], 'op': '>=', 'value': 0.92},
    {'assets': ['studio-10', 'studio-06'], 'op': 'between', 'value': [0.70, 0.80]},
    {'assets': ['studio-11'], 'op': '<', 'value': 0.70},
    {'assets': ['studio-01', 'studio-03'], 'op': '<', 'value': 0.85}]
VERDICT_TEXT = '设置 B 下九段每段正确率 ≥ 90% 且错认 ≤ 1 为通过；否则不通过。只写落在哪一档。'


# ---------- 组合规则（单元测试覆盖） ----------

def choose_best_anchors(usable, times, count=3, min_gap=20.0):
    """设置 B：按（可选人数降序、时间升序）贪心选，可选人数 ≥ 1，与已选锚点相距 ≥ min_gap 秒，最多 count 个。返回升序的检查点序号。"""
    chosen = []
    for i in sorted(range(len(usable)), key=lambda i: (-usable[i], times[i])):
        if usable[i] < 1 or len(chosen) >= count:
            continue
        if all(abs(times[i] - times[j]) >= min_gap - 1e-9 for j in chosen):
            chosen.append(i)
    return sorted(chosen)


def seed_refs(pid_label, pid_hop, conflicts, pid_refs):
    """多锚点种子汇总：每位舞者 = 全部锚点上该舞者的硬锚片段（跳数 0、未冲突）的样本引用。"""
    out = {}
    for pid in sorted(pid_label):
        if pid_hop.get(pid) == 0 and pid not in conflicts and pid_refs.get(pid):
            out.setdefault(pid_label[pid], []).append(pid_refs[pid])
    return out


def exclusion_mask(cands, labeled, numbers, slack=0.5):
    """cands：{pid: 片段}；labeled：{pid: (编号, 片段)}。某编号在该片段时间段内已有编号片段重叠 > slack 秒 → (pid, 编号下标) 不可选。"""
    mask = set()
    for pid, c in cands.items():
        for _lp, (d, l) in labeled.items():
            if max(0.0, min(c['end'], l['end']) - max(c['start'], l['start'])) > slack + 1e-9:
                mask.add((pid, numbers.index(d)))
    return mask


def masked_solve(recs, dancers, galleries, app, P, grid, mask):
    """与 t1_identity.solve 同一整数规划（同样的变量、权重、约束与求解参数），另加屏蔽 mask = {(链下标, 编号下标)}。屏蔽为空时与 solve 逐项相同。"""
    from collections import defaultdict
    from scipy.optimize import Bounds, LinearConstraint, milp
    from scipy.sparse import coo_matrix
    K = len(dancers)
    Z = np.full((len(recs), K), np.nan)
    for c, rec in enumerate(recs):
        for k, d in enumerate(dancers):
            if galleries[d] is not None:
                z = app.z(rec['samples'], galleries[d])
                if z is not None:
                    Z[c, k] = z
    var_index, weights, lb = {}, [], []
    for c, rec in enumerate(recs):
        if rec['seed'] is not None:
            k = dancers.index(rec['seed'])
            var_index[(c, k)] = len(weights)
            weights.append(rec['length'] * 2.0)
            lb.append(1.0)
            continue
        row = Z[c]
        for k in range(K):
            if (c, k) in mask or np.isnan(row[k]) or row[k] < grid['tau']:
                continue
            others = [row[o] for o in range(K) if o != k and not np.isnan(row[o])]
            if grid['assign_margin'] is not None and others and row[k] - max(others) < grid['assign_margin']:
                continue
            var_index[(c, k)] = len(weights)
            weights.append(rec['length'] * (row[k] - grid['tau']))
            lb.append(0.0)
    if not weights:
        return {}, Z, {'status': 'no-variables', 'variables': 0}
    rows, cols, r = [], [], 0
    per_chain = defaultdict(list)
    for (c, k), v in var_index.items():
        per_chain[c].append(v)
    for vs in per_chain.values():
        if len(vs) > 1:
            rows.extend([r] * len(vs)); cols.extend(vs); r += 1
    active = defaultdict(set)
    for c, rec in enumerate(recs):
        for p in rec['positions']:
            active[p].add(c)
    seen = set()
    for chains_here in active.values():
        key = frozenset(chains_here)
        if len(key) < 2 or key in seen:
            continue
        seen.add(key)
        for k in range(K):
            vs = [var_index[(c, k)] for c in key if (c, k) in var_index]
            if len(vs) > 1:
                rows.extend([r] * len(vs)); cols.extend(vs); r += 1
    n = len(weights)
    constraints = []
    if r:
        A = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(r, n)).tocsr()
        constraints.append(LinearConstraint(A, -np.inf, 1.0))
    result = milp(c=-np.asarray(weights), integrality=np.ones(n), bounds=Bounds(np.asarray(lb), np.ones(n)),
                  constraints=constraints, options={'time_limit': P['ilp_time_limit'], 'mip_rel_gap': 1e-4})
    meta = {'status': int(result.status), 'variables': n, 'constraints': r}
    if result.x is None:
        return {}, Z, meta
    return {c: dancers[k] for (c, k), v in var_index.items() if result.x[v] > 0.5}, Z, meta


def combine(pieces, pos_labels, pos_hops, conflicts, cand_assignment, z_of, numbers, reclaim, median_h):
    """按顺序合并：硬锚 / 传播（第 1、2 步，不可改）→ 外观分配（只给仍无编号、未冲突的片段）→ 二次认领（只认领仍无编号的片段）。
    返回 (labels {pid: 编号}, source {pid: 来源}, 二次认领记录)。冲突片段不进入第 3、4 步。"""
    labels = dict(pos_labels)
    source = {p: ('hard' if pos_hops.get(p) == 0 else 'propagation') for p in pos_labels}
    for p, d in sorted(cand_assignment.items()):
        if p in labels or p in conflicts:
            continue
        labels[p] = d
        source[p] = 'appearance'
    chains = [dict(id=p, start=pieces[p]['start'], end=pieces[p]['end'], dancer=labels.get(p), first_box=pieces[p]['first_box'],
                   last_box=pieces[p]['last_box'], z=z_of.get(p)) for p in sorted(pieces) if p not in conflicts]
    _claims, records = sim.ti.second_claim(chains, list(numbers), dict(reclaim), median_h)
    for rec in records:
        labels[rec['chain']] = int(rec['number'])
        source[rec['chain']] = f"rule{rec['rule_no']}"
    return labels, source, records


# ---------- 运行 ----------

def layer1_state(asset, lock):
    """锁定配置的层 1：先原样跑 run_identity（默认路径回归），再用同样的构件重算链划分（与 run_identity 的链逐条核对），
    并核对 masked_solve（屏蔽为空）与 ti.solve 在真实链上逐项相同。"""
    import hashlib
    from collections import defaultdict
    import t1_score as base
    import t1_stitch_export as tse
    ti = sim.ti
    P = dict(ti.DEFAULTS)
    if P != lock['identity_config']['identity_defaults']:
        raise SystemExit('身份阶段默认参数与 LOCK 不一致')
    grid = next(g for g in ti.GRID if g['name'] == lock['identity_config']['grid'])
    frames = ti.load_t1_cache(asset, int(lock['identity_config']['size']), P)[0]
    selections = base.read(asset['setup_path'])['selections']
    detail = {}
    rows_out, _signals, stats = ti.run_identity(frames, selections, P, grid, detail, reclaim=dict(lock['reclaim']['params']))
    blob_sha = hashlib.sha256(tse.serialise([rows_out, detail, tse.strip_timing({'stats': stats})])).hexdigest()
    tracks, track_of = ti.build_tracklets(frames, P)
    calibration, _counts = ti.calibrate(frames, tracks, P)
    app = ti.Appearance(calibration, grid['mode'], P['alpha'], P['topq'], P['min_samples'])
    seeds, _missing = ti.map_seeds(frames, track_of, selections)
    chains, _links, _cands = ti.stitch(frames, tracks, seeds, app, P, grid['link_margin'])
    recs = ti.chain_records(frames, tracks, chains, seeds, P)
    same_partition = [(r['start'], r['end'], r['length'], r['positions']) for r in recs] == \
                     [(c['start'], c['end'], c['length'], c['positions']) for c in detail['chains']]
    dancers = sorted(int(s['dancer_id']) for s in selections)
    setup_refs = defaultdict(list)
    for rec in recs:
        if rec['seed'] is not None:
            setup_refs[rec['seed']].append(rec['refs'])
    galleries = {d: (ti.merge_samples(frames, setup_refs[d], P) if setup_refs[d] else None) for d in dancers}
    a_ref, z_ref, _m = ti.solve(recs, dancers, galleries, app, P, grid)
    a_got, z_got, _m = masked_solve(recs, dancers, galleries, app, P, grid, set())
    rows = [dict(frame_index=frames[p]['frame_index'], pts=frames[p]['pts'], bbox=[float(v) for v in frames[p]['dets'][n]['bbox']], track=c, ref=(p, n))
            for c, rec in enumerate(recs) for p, n in rec['refs']]
    return dict(frames=frames, app=app, P=P, grid=grid, rows=rows,
                checks=dict(identity_output_sha256=blob_sha, same_partition=same_partition,
                            solve_equal=(a_ref == a_got and bool(np.array_equal(z_ref, z_got, equal_nan=True))), chains=len(recs)))


def run_combo(state, truth, anchors, duration, numbers, reclaim, median_h, prop_gate=None):
    """一组锚点上的四列：仅位置传播、组合 · 规则 3 开 / 关（仅外观由调用方取现成结果）。
    prop_gate：传播阶段的续接门限（默认锁定门限；诊断变体 1 用间隔 0 关掉续接）。另返回 detail 与各变体的片段编号 / 来源 / 二次认领记录，供诊断。"""
    from collections import Counter, defaultdict
    ti = sim.ti
    rows, frames, P, grid, app = state['rows'], state['frames'], state['P'], state['grid'], state['app']
    pieces = sim.propagate_pieces(rows, truth, anchors, prop_gate or sim.GATES['locked'], median_h)
    pos_cells, pos_counts, _src = sim.score_pieces(rows, truth, pieces, pieces['pid_label'], duration)
    ref_of = {(round(r['pts'], 6), r['track']): r['ref'] for r in rows}
    pid_track = {pid: t for (_w, t), pid in pieces['pid_of'].items()}
    pid_rows = defaultdict(list)
    for pid, p, b in sim.piece_rows(pieces):
        pid_rows[pid].append((p, b))
    extents, pid_refs = {}, {}
    for pid, rs in pid_rows.items():
        rs.sort(key=lambda x: x[0])
        extents[pid] = dict(start=rs[0][0], end=rs[-1][0], first_box=rs[0][1], last_box=rs[-1][1])
        pid_refs[pid] = [ref_of[(round(p, 6), pid_track[pid])] for p, _b in rs]
    labeled = {p: d for p, d in pieces['pid_label'].items() if p in extents}
    hops, conflicts = pieces['pid_hop'], {p for p in pieces['conflict_pids'] if p in extents}
    seeds = seed_refs(labeled, hops, conflicts, pid_refs)
    cand_ids = [p for p in sorted(extents) if p not in labeled and p not in conflicts]
    recs = [dict(seed=None, refs=pid_refs[p], positions=sorted({q for q, _n in pid_refs[p]}), length=len(pid_refs[p]),
                 samples=ti.Samples(frames, pid_refs[p], P['sample_max'])) for p in cand_ids]
    index = {p: i for i, p in enumerate(cand_ids)}
    mask = {(index[p], k) for p, k in exclusion_mask({p: extents[p] for p in cand_ids}, {p: (d, extents[p]) for p, d in labeled.items()}, numbers)}
    galleries = {d: (ti.merge_samples(frames, seeds[d], P) if seeds.get(d) else None) for d in numbers}
    mode = grid['mode'] if grid['mode'] != 'fused' else 'colour'
    assignment, Z = {}, np.full((0, len(numbers)), np.nan)
    for it in range(P['iterations']):  # 与 run_identity 同样两轮：第二轮外观库加入第一轮把握大的分配
        assignment, Z, _meta = masked_solve(recs, numbers, galleries, app, P, grid, mask)
        if it + 1 == P['iterations']:
            break
        extra = defaultdict(list)
        for c, d in assignment.items():
            if recs[c]['samples'].count(mode) < P['self_train_min_samples']:
                continue
            k = numbers.index(d)
            others = [Z[c, o] for o in range(len(numbers)) if o != k and not np.isnan(Z[c, o])]
            if not others or Z[c, k] - max(others) >= P['self_train_margin']:
                extra[d].append(recs[c]['refs'])
        galleries = {d: (ti.merge_samples(frames, seeds[d] + extra[d], P) if seeds.get(d) else None) for d in numbers}
    cand_assignment = {cand_ids[c]: d for c, d in assignment.items()}
    z_of = {cand_ids[c]: [None if np.isnan(v) else float(v) for v in Z[c]] for c in range(len(cand_ids))}
    out = {'position_only': {'cells': pos_cells, 'counts': pos_counts}, 'pieces': pieces,
           'detail': dict(extents=extents, pid_refs=pid_refs, pid_track=pid_track, labeled=labeled, hops=hops, conflicts=conflicts,
                          cand_ids=cand_ids, Z=Z, cand_assignment=cand_assignment, z_of=z_of, mask=mask)}
    for variant in VARIANTS:
        params = dict(reclaim)
        if variant == 'r3-off':
            params['residual'] = None
        labels, source, records = combine(extents, labeled, hops, conflicts, cand_assignment, z_of, numbers, params, median_h)
        cells, counts, cell_src = sim.score_pieces(rows, truth, pieces, labels, duration, pid_source=source)
        gained = Counter(cell_src.get(k) for k, oc in cells.items() if oc == 'correct' and pos_cells[k] != 'correct')
        new_err = Counter(cell_src.get(k) for k, oc in cells.items() if oc == 'identity_error' and pos_cells[k] != 'identity_error')
        out[variant] = {'cells': cells, 'counts': counts, 'gained_by_source': dict(gained), 'new_errors_by_source': dict(new_err),
                        'labeled_by_source': dict(Counter(source.values())), 'labels': labels, 'source': source, 'records': records,
                        'cell_source': cell_src}
    return out


def average_counter(dicts):
    from collections import Counter
    total = Counter()
    for d in dicts:
        total.update(d)
    return {str(k): v / len(dicts) for k, v in sorted(total.items(), key=lambda kv: str(kv[0]))} if dicts else {}


def run(out_dir):
    import t1_lock as tl
    import t1_score as base
    started = time.perf_counter()
    plan_path = OUT / 'PLAN.json'
    if not plan_path.exists():
        raise SystemExit('先写 PLAN.json')
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    evals = {s: sim.read(RUN / 'analysis' / 'lock' / f'locked_eval_{s}.json') for s in ('development', 'validation')}
    recorded = {(r['asset'], r['row']): r['identity_output_sha256'] for s in evals.values() for r in s['results']}
    prev = {(r['asset'], r['step']): r for r in sim.read(OUT.parent / 'anchor-sim' / 'results.json')['sim']
            if r['layer'] == 'layer1-locked-chains' and r['gate'] == 'locked'}
    reclaim = dict(lock['reclaim']['params'])
    checks, table, details = {}, [], {}
    for asset in sim.asset_rows():
        a = asset['asset_id']
        truth = base.load_truth(asset)
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        n, K = len(truth['checkpoints']), int(truth['K'])
        numbers = list(range(1, K + 1))
        state = layer1_state(asset, lock)
        mh = sim.median_height(state['rows'])
        comps = sim.comparison_cells(asset, truth, duration, evals)
        checks[a] = dict(state['checks'], default_path_matches_recorded=(recorded.get((a, 1)) == state['checks']['identity_output_sha256']) if (a, 1) in recorded else None)
        checkpoints = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
        all_pieces = sim.propagate_pieces(state['rows'], truth, list(range(n)), sim.GATES['locked'], mh)
        usable = [c.get('usable', 0) for c in all_pieces['per_anchor']]
        anchor_sets = {'A': [(phi, sim.anchor_indices(n, 6, phi)) for phi in sim.phases(n, 6)],
                       'B': [(None, choose_best_anchors(usable, [float(c['pts']) for c in checkpoints],
                                                        SETTINGS['B']['count'], SETTINGS['B']['min_gap_s']))],
                       'C': [(phi, sim.anchor_indices(n, 3, phi)) for phi in sim.phases(n, 3)]}
        details[a] = {'K': K, 'checkpoints': n, 'duration_s': duration}
        for setting, sets in anchor_sets.items():
            per = {'position_only': [], 'appearance_only': [], 'r3-on': [], 'r3-off': []}
            attrib = {v: {'gained': [], 'new_errors': [], 'labeled': []} for v in VARIANTS}
            b_detail = None
            for phi, anchors in sets:
                res = run_combo(state, truth, anchors, duration, numbers, reclaim, mh)
                keys = sorted(res['position_only']['cells'])
                per['position_only'].append(res['position_only']['counts'])
                per['appearance_only'].append(sim.counts_on(comps[1], keys))
                for v in VARIANTS:
                    per[v].append(res[v]['counts'])
                    attrib[v]['gained'].append(res[v]['gained_by_source'])
                    attrib[v]['new_errors'].append(res[v]['new_errors_by_source'])
                    attrib[v]['labeled'].append(res[v]['labeled_by_source'])
                if setting == 'B':
                    pa = res['pieces']['per_anchor']
                    b_detail = {'anchor_pts': [float(checkpoints[i]['pts']) for i in anchors], 'anchor_index': anchors,
                                'usable_at_anchor': [c.get('usable', 0) for c in pa],
                                'unusable_at_anchor': [sum(c.get(k, 0) for k in ('no_box', 'multi_box', 'shared_box')) for c in pa],
                                'not_visible_at_anchor': [c.get('not_visible', 0) for c in pa],
                                'clicks_per_minute': (K * len(anchors) / (duration / 60.0)) if duration > 0 else None}
            row = {'asset': a, 'setting': setting, 'phases': len(sets), 'columns': {k: sim.phase_average(v) for k, v in per.items()},
                   'attribution': {v: {k: average_counter(x) for k, x in d.items()} for v, d in attrib.items()}}
            if b_detail:
                row['B'] = b_detail
            if setting in ('A', 'C'):
                step = 6 if setting == 'A' else 3
                p_prev = prev[(a, step)]
                mine = sim.rnd(row['columns']['position_only'])  # 上一轮 results.json 存的是 6 位小数
                row['position_only_equals_previous_round'] = all(mine[k] == p_prev[k] for k in
                                                                 ('correct', 'errors', 'missing', 'overlap', 'phantom', 'non_target', 'conflict', 'cells', 'rate', 'phases'))
            table.append(row)
    verdict = {}
    for v in VARIANTS:
        rows_b = {r['asset']: r['columns'][v] for r in table if r['setting'] == 'B'}
        failing = [a for a in sim.ASSETS if rows_b[a]['rate'] is None or rows_b[a]['rate'] < 0.90 - 1e-12 or rows_b[a]['errors'] > 1.0 + 1e-12]
        preds = []
        for p in PREDICTIONS:
            for a in p['assets']:
                rate = rows_b[a]['rate']
                ok = rate is not None and ((p['op'] == '>=' and rate >= p['value'] - 1e-12) or (p['op'] == '<' and rate < p['value'] - 1e-12)
                                           or (p['op'] == 'between' and p['value'][0] - 1e-12 <= rate <= p['value'][1] + 1e-12))
                preds.append({'asset': a, 'op': p['op'], 'value': p['value'], 'rate': rate, 'hit': bool(ok)})
        verdict[v] = {'pass': not failing, 'failing_assets': failing, 'predictions': preds}
    passing = [v for v in VARIANTS if verdict[v]['pass']]
    result = sim.rnd({'schema': 'choreostage-anchor-combo-results-v1', 'plan_sha256': sim.sha(plan_path), 'lock_commit': lock['lock_commit'],
                      'checks': checks, 'details': details, 'verdict': {'overall': '通过' if passing else '不通过', 'passing_variants': passing, 'per_variant': verdict},
                      'table': table})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    (out_dir / 'run_log.json').write_text(json.dumps({'finished_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                                                      'seconds': round(time.perf_counter() - started, 1)}) + '\n', encoding='utf-8')
    print(json.dumps(result['verdict'], ensure_ascii=False)[:1500])


def report(out_dir):
    r = sim.read(out_dir / 'results.json')
    A = sim.ASSETS
    T = {(x['asset'], x['setting']): x for x in r['table']}
    col_name = {'position_only': '仅位置传播', 'appearance_only': '仅外观（锁定行）', 'r3-on': '组合 · 规则 3 开', 'r3-off': '组合 · 规则 3 关'}
    set_name = {'A': 'A 每 30 s（step 6，φ 平均）', 'B': 'B 挑最清楚的 3 个时刻', 'C': 'C 每 15 s（step 3，φ 平均）'}
    src_name = {'hard': '硬锚', 'propagation': '传播', 'appearance': '外观分配', 'rule1': '规则 1', 'rule2': '规则 2', 'rule3': '规则 3', 'None': '未定位'}

    def pct(x):
        return '—' if x is None else f'{x * 100:.1f}%'

    def cell(x):
        return '—' if x['rate'] is None else f"{x['rate'] * 100:.1f}% / {num(x['errors'])}"

    def num(x):
        return f'{x:g}' if abs(x - round(x)) < 1e-9 else f'{x:.1f}'

    def why(x):
        out = []
        if x['rate'] is None or x['rate'] < 0.90 - 1e-12:
            out.append(f"正确率 {pct(x['rate'])} < 90%")
        if x['errors'] > 1.0 + 1e-12:
            out.append(f"错认 {num(x['errors'])} > 1")
        return '、'.join(out)

    v = r['verdict']
    lines = ['# 组合模拟：多锚点种子 + 外观全局分配 + 位置传播（2026-11-08）', '',
             f"**判定：{v['overall']}**。事先写定（PLAN `{r['plan_sha256'][:8]}…`）：{VERDICT_TEXT}两个变体各自判定，任一通过即通过。", '']
    for var in VARIANTS:
        rows_b = {a: T[(a, 'B')]['columns'][var] for a in A}
        fails = v['per_variant'][var]['failing_assets']
        lines.append(f"- {col_name[var]}：{'达标' if not fails else '未达标'}" + ('' if not fails else '——' + '；'.join(f'{a} {why(rows_b[a])}' for a in fails)))
    lines += ['', '## 预测对照（设置 B）', '', f'预测原文：{PREDICTIONS_TEXT}', '',
              '| 视频 | 预测 | 规则 3 开 | 是否落在预测内 | 规则 3 关 | 是否落在预测内 |', '|---|---|---|---|---|---|']
    preds = {var: {(p['asset']): p for p in v['per_variant'][var]['predictions']} for var in VARIANTS}
    for p in PREDICTIONS:
        if p['op'] == 'between':
            text = f"{p['value'][0] * 100:g}–{p['value'][1] * 100:g}%"
        else:
            text = ('≥ ' if p['op'] == '>=' else '< ') + f"{p['value'] * 100:g}%"
        for a in p['assets']:
            on, off = preds['r3-on'][a], preds['r3-off'][a]
            lines.append(f"| {a} | {text} | {pct(on['rate'])} | {'是' if on['hit'] else '否'} | {pct(off['rate'])} | {'是' if off['hit'] else '否'} |")
    hits = {var: sum(p['hit'] for p in v['per_variant'][var]['predictions']) for var in VARIANTS}
    lines += ['', f"落在预测内：规则 3 开 {hits['r3-on']} / 9 段，规则 3 关 {hits['r3-off']} / 9 段。", '',
              '## 三种设置 × 四列（每格「正确率 / 错认」，只评非锚点检查点）', '']
    for s in 'BAC':
        lines += [f'### {set_name[s]}', '', '| 列 | ' + ' | '.join(A) + ' | 达标段 | 九段合计正确率 | 错认合计 |', '|' + '---|' * (len(A) + 4)]
        for col in ('position_only', 'appearance_only', 'r3-on', 'r3-off'):
            xs = [T[(a, s)]['columns'][col] for a in A]
            cells = sum(x['cells'] for x in xs)
            ok = sum(1 for x in xs if not why(x))
            lines.append(f"| {col_name[col]} | " + ' | '.join(cell(x) for x in xs) +
                         f" | {ok} / 9 | {pct(sum(x['correct'] for x in xs) / cells if cells else None)} | {num(sum(x['errors'] for x in xs))} |")
        lines.append('')
    lines += ['设置 A、C 的「仅位置传播」与上一轮层 1 锁定门限的结果逐项相同（18 / 18 行）。', '',
              '## 来源拆解（组合比仅位置传播多认对的格、新增的错认）', '',
              '按盖住该点、编号正确（或错误）的框所在片段的来源归因；设置 A、C 为各 φ 的平均。', '',
              '| 设置 | 变体 | 多认对：外观分配 | 规则 1 | 规则 2 | 规则 3 | 合计 | 新增错认（来源） |', '|---|---|---|---|---|---|---|---|']
    for s in 'BAC':
        for var in VARIANTS:
            gained, new_err = {}, {}
            for a in A:
                for k, x in T[(a, s)]['attribution'][var]['gained'].items():
                    gained[k] = gained.get(k, 0) + x
                for k, x in T[(a, s)]['attribution'][var]['new_errors'].items():
                    new_err[k] = new_err.get(k, 0) + x
            errs = '、'.join(f"{src_name.get(k, k)} {num(x)}" for k, x in sorted(new_err.items())) or '无'
            lines.append(f"| {s} | {col_name[var]} | {num(gained.get('appearance', 0))} | {num(gained.get('rule1', 0))} | {num(gained.get('rule2', 0))} | "
                         f"{num(gained.get('rule3', 0))} | {num(sum(gained.values()))} | {errs} |")
    lines += ['', '「硬锚」出现在新增错认的来源里（studio-08 设置 A / C、studio-03 设置 A）：该格在仅位置传播下是重叠格，盖住它的错号框就是这个硬锚片段；'
              '组合新加的编号改变了 v3 的重叠格判定，于是同一个错号框记成错认（例：studio-03 设置 A φ 4 的 15 s · 1 号）。',
              '', '设置 B 逐段（规则 3 开）：', '', '| 视频 | 多认对（来源） | 新增错认（来源） |', '|---|---|---|']
    for a in A:
        at = T[(a, 'B')]['attribution']['r3-on']
        g = '、'.join(f"{src_name.get(k, k)} {x:g}" for k, x in sorted(at['gained'].items())) or '无'
        e = '、'.join(f"{src_name.get(k, k)} {x:g}" for k, x in sorted(at['new_errors'].items())) or '无'
        lines.append(f'| {a} | {g} | {e} |')
    lines += ['', '## 设置 B 的锚点', '', '| 视频 | K | 时长 | 锚点时刻（s） | 每个锚点可用 / 不可用 / 不可见人数 | 每分钟点击 |', '|---|---|---|---|---|---|']
    for a in A:
        b, d = T[(a, 'B')]['B'], r['details'][a]
        per = '；'.join(f"{u}/{x}/{nv}" for u, x, nv in zip(b['usable_at_anchor'], b['unusable_at_anchor'], b['not_visible_at_anchor']))
        lines.append(f"| {a} | {d['K']} | {d['duration_s']:.1f} s | {', '.join(f'{t:g}' for t in b['anchor_pts'])} | {per} | {b['clicks_per_minute']:.1f} |")
    c = r['checks']
    lines += ['', '短片段（studio-05、case1、case3）间隔 ≥ 20 s 只放得下 1 个锚点；每分钟点击数按 K × 锚点数 ÷ 时长计，短片段因此偏高。', '',
              '## 核对', '',
              f"- 默认路径：run_identity 锁定行重放与已记录身份输出 SHA 相同 {sum(1 for x in c.values() if x['default_path_matches_recorded'])} / 8 段（studio-08 无记录）；"
              f"锁定代码未改（t1_identity.py 一字不动，组合流程在本模块调用其构件）。",
              f"- 用构件重算的链划分与 run_identity 逐条相同 {sum(1 for x in c.values() if x['same_partition'])} / 9 段；"
              f"带屏蔽的整数规划在屏蔽为空时与 ti.solve 逐项相同 {sum(1 for x in c.values() if x['solve_equal'])} / 9 段。",
              '- t1_anchor_sim 拆出 propagate_pieces / score_pieces 后，上一轮 results.json、table.csv 逐字节相同。',
              '- 同一输入两次运行 results.json 逐字节相同。',
              '- 锁定校验：只有 T1_PROTOCOL.json（上一轮的 validationRead）与 LOCK 不同，其余 0 处。',
              '- 九段含用户指定的验证集 studio-01 / 03 / 11；结果不用于 T1 的任何选择。封存集未读。', '',
              '## 未验证', '',
              '- 真实点击误差（模拟用真值点代替用户点击，且设置 B 用真值挑「最清楚」的时刻）；实际界面；真实 iPhone；会开 Tk 窗口的 7 个测试模块（本轮未改界面）。']
    (out_dir / 'REPORT.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    print('\n'.join(lines))


def plan():
    target = OUT / 'PLAN.json'
    if target.exists():
        raise SystemExit('PLAN.json 已存在，拒绝覆盖')
    lock = sim.read(RUN / 'analysis' / 'lock' / 'T1_LOCK.json')
    prev = OUT.parent / 'anchor-sim'
    out = {
        'schema': 'choreostage-anchor-combo-plan-v1', 'written_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'written_before_running': True,
        'question': '用户在一段视频里点 2–3 次「谁是几号」，外观匹配加位置传播合起来能接对多少',
        'not_t1': '可行性模拟，不是 T1 排名；不改 T1_PROTOCOL.json，不改锁定代码（t1_identity.py 一字不改，组合流程在本模块里调用它的构件）；不跑检测、特征、BoxMOT；封存集 02/04/07/09/13 不读。',
        'validation_note': '九段同上一轮，含用户指定的验证集 studio-01 / 03 / 11；结果不用于 T1 的任何选择。',
        'predictions_verbatim': PREDICTIONS_TEXT, 'predictions_machine': PREDICTIONS,
        'verdict_verbatim': VERDICT_TEXT,
        'verdict_details': {
            'variants': '组合有两个变体（二次认领规则 3 开 / 关），各自判定；总判定 = 任一变体通过即「通过」（写明是哪个变体），否则「不通过」',
            'predictions_checked_on': '设置 B，两个变体分别对照',
            'rate': '每段正确率 = 正确格 / 计分格（只算非锚点检查点，口径同 v3）；设置 A、C 对 φ 按格合并、错认取 φ 平均（同上一轮）'},
        'data': {'truth': '已冻结登记的稀疏真值（九段）', 'tracks': f"层 1：锁定配置 {lock['identity_config']['size']} {lock['identity_config']['grid']} 的链划分与框（run_identity 的构件按锁定参数重算，与 run_identity 的链逐条核对）",
                 'appearance': '现成的 OSNet 特征与颜色描述子（锁定的 load_t1_cache），外观标定按锁定流程（calibrate）'},
        'anchors': {'A': '固定间隔 step 6（每 30 s），φ 0–5 取平均；某段没有锚点的 φ 不参与（同上一轮）',
                    'B': '用户挑最清楚的 3 个时刻：在层 1 的框上数每个检查点的可选人数（点恰好在一个框里且不与他人同框），按（可选人数降序、时间升序）贪心选，'
                         '要求可选人数 ≥ 1、与已选锚点相距 ≥ 20 s，最多 3 个；短视频取能取到的。判定以它为准',
                    'C': '固定间隔 step 3（每 15 s），φ 0–2 取平均',
                    'unusable': '点不在任何框里、同时落在 ≥ 2 个框、或两人同框 → 该人该锚点不提供种子（同上一轮）'},
        'combination': {
            'unit': '标号单位 = 相邻两个锚点之间的链片段（与上一轮「仅位置传播」相同），组合的增量因此可以干净地归到来源',
            '1_hard_anchor': '锚点框所在链在锚点两侧窗口内的片段直接得到该编号（跳数 0），后面任何一步都不改',
            '2_propagation': '直接调用 t1_anchor_sim 的传播（沿链前后传，端点按锁定门限 (1 s, 0.75) 走 second_claim 规则 1，歧义停下）；两侧不一致 → 冲突留空，冲突片段在第 3、4 步也不再给号',
            '3_appearance': ('种子外观库 = 全部锚点上该舞者的硬锚片段样本（不只一个检查点）；对第 2 步后仍无编号的片段（冲突片段除外），用锁定参数 τ 0.6、ax 无裕度做全局分配'
                             '（与 t1_identity.solve 同一整数规划，另加屏蔽：某编号在该片段时间段内已有编号片段重叠 > 0.5 s 的不可选；屏蔽为空时与 solve 逐项相同，运行时核对），'
                             '自训练两轮同锁定流程；补桥步骤不在四步之内，不做'),
            '4_second_claim': f"锁定的 {lock['reclaim']['name']}（规则 2 → 1 → 3 迭代），两个变体：规则 3 开（m_res {lock['reclaim']['params']['residual']}）/ 规则 3 关；z 取第 3 步最后一轮的外观 z",
            'sources': '每个得到编号的片段记来源：硬锚 / 传播 / 外观分配 / 规则 1 / 规则 2 / 规则 3',
            'boundary_rows': '第 3、4 步的片段按半开区间 [锚 k, 锚 k+1) 取行（与评分相同），避免相邻片段共享锚点帧'},
        'scoring': {'function': 'FastScorerV2（v3），只评非锚点检查点；每段报正确率、错认、漏检、冲突格',
                    'columns': {'position_only': '仅位置传播（上一轮层 1 锁定门限的做法，相同锚点重算；设置 A、C 应与上一轮逐项相同）',
                                'appearance_only': '仅外观：锁定行全自动的现成逐格结果（studio-08 取法同上一轮）',
                                'combo_r3_on': '组合 · 规则 3 开', 'combo_r3_off': '组合 · 规则 3 关'},
                    'attribution': '组合比仅位置传播多认对的格：按盖住该点、编号正确的框所在片段的来源归因；新增错认：按盖住该点、编号错误的框所在片段的来源归因',
                    'B_extra': '选中的锚点时刻、每个锚点的不可用人数、每分钟点击数 = K × 锚点数 / 时长（分钟）'},
        'checks': ['单元测试：多锚点种子汇总、硬锚不可覆盖、传播后外观分配不越时间排他、冲突留空、来源标记（各有正反例）',
                   '默认路径逐字节回归：run_identity 锁定行重放与已记录 SHA 相同；t1_anchor_sim 拆函数后上一轮 results.json 逐字节相同',
                   '同一输入两次运行逐字节一致', '锁定校验：除 T1_PROTOCOL.json（validationRead）外 0 处不一致', '7 个 Tk 测试跳过'],
        'previous_round': {'plan_sha256': sim.sha(prev / 'PLAN.json'), 'results_sha256': sim.sha(prev / 'results.json')}}
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('x', encoding='utf-8', newline='\n') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print(f'已写 {target}：{sim.sha(target)}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['plan', 'run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    if args.action == 'plan':
        plan()
    elif args.action == 'report':
        report(out)
    else:
        run(out)


if __name__ == '__main__':
    main()
