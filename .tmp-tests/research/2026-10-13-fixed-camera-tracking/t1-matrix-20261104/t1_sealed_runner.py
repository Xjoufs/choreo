"""封存集验收运行器（冻结设计，r3 之后）。不读 setup：从 1280 检测建短轨迹 → 按锁定的时刻取锚点点击（模拟里即真值点）
→ 点击作拼接种子重拼层 1 链 → 硬锚 → 锚定链一致性切分 → 外观全局分配 → 二次认领 t1-d0.75-r30 → v3 评分（只评非锚点）。

另跑两条对照（同一批非锚点格）：
  对照 1：同配置、关二次认领（切分照做，二次认领三条规则都不生效）；
  对照 2：v3 历史第 1 名 1280 osnet-t60-a30-l30 · 二次认领关 · τh 0，全自动 run_identity，种子 = 同一组锚点点击（封存集没有 setup）。

python t1_sealed_runner.py reproduce [--out DIR]     九段上与 r3/seeded 的流程逐格比对（读封存集之前必须逐字节相同）
python t1_sealed_runner.py select --plan P --out F   只看检测框，用候选网格选出各段 3 个锚点时刻（真值之前写进 LOCK 补充）
python t1_sealed_runner.py accept --plan P --out DIR 封存集一次性验收（真值冻结登记之后）
"""
import argparse
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_anchor_combo_diag as dg  # noqa: E402
import t1_anchor_combo_r2 as r2  # noqa: E402
import t1_anchor_combo_r3 as r3  # noqa: E402
import t1_anchor_combo_r3s as r3s  # noqa: E402
import t1_anchor_sim as sim  # noqa: E402

ti, sm = sim.ti, sim.sm
import sparse_annotate as sa  # noqa: E402
SIZE = 1280
N_ANCHORS = 3
VAR = 'r3-on'
NO_CONT = r3.NO_CONT
NO_RECLAIM = dict(gap_t=0.0, gap_d=0.75, exclusion=False, min_len=3.0, overlap_max=0.5, ambiguity_s=0.5, residual=None)
V3_TOP_GRID = 'osnet-t60-a30-l30'


# ---------- 纯函数（单元测试覆盖） ----------

def select_anchor_times(rows, candidates, image_size, K, hz, count=N_ANCHORS):
    """不用真值：候选时刻上按（|框数 − K|、框间最大 IoU、时间）升序贪心选，间隔 ≥ 20 s（同 r2 / r3 的选法）。"""
    if not rows:
        return []
    cand = sorted(float(p) for p in candidates)
    pseudo = {'checkpoints': [{'pts': p} for p in cand], 'image_size': list(image_size), 'detection_hz': float(hz)}
    idx, _info = dg.alt_anchors(rows, pseudo, int(K), count=count)
    return [cand[i] for i in idx]


def anchor_indices_for(truth, times):
    pts = [float(c['pts']) for c in sorted(truth['checkpoints'], key=lambda c: float(c['pts']))]
    out = []
    for t in times:
        hit = [i for i, p in enumerate(pts) if abs(p - float(t)) < 1e-6]
        if not hit:
            raise ValueError(f'锁定的锚点时刻 {t} 不在真值检查点网格上')
        out.append(hit[0])
    return sorted(out)


def non_anchor(cells, truth, anchors):
    cps = sorted(truth['checkpoints'], key=lambda c: float(c['pts']))
    banned = {round(float(cps[i]['pts']), 6) for i in anchors}
    return {k: v for k, v in cells.items() if round(float(k.split('|')[0]), 6) not in banned}


# ---------- 运行 ----------

def base_state(asset_row, lock):
    P = dict(ti.DEFAULTS)
    if P != lock['identity_config']['identity_defaults']:
        raise SystemExit('身份阶段默认参数与 T1_LOCK 不一致')
    grid = next(g for g in ti.GRID if g['name'] == lock['identity_config']['grid'])
    frames = ti.load_t1_cache(asset_row, SIZE, P)[0]
    tracks, _track_of = ti.build_tracklets(frames, P)
    calibration, _counts = ti.calibrate(frames, tracks, P)
    app = ti.Appearance(calibration, grid['mode'], P['alpha'], P['topq'], P['min_samples'])
    rows = [dict(frame_index=frames[p]['frame_index'], pts=frames[p]['pts'], bbox=[float(v) for v in frames[p]['dets'][n]['bbox']], track=t, ref=(p, n))
            for t, refs in enumerate(tracks) for p, n in refs]
    return dict(frames=frames, app=app, P=P, grid=grid, rows=rows)


def make_ctx(asset_row, truth, state):
    import t1_score as base
    schedule = base.read(asset_row['schedule_path'])['frames']
    K = int(truth['K'])
    return dict(truth=truth, duration=float(schedule[-1]['pts'] - schedule[0]['pts']), start=float(schedule[0]['pts']), end=float(schedule[-1]['pts']),
                state=state, mh=sim.median_height(state['rows']), K=K, numbers=list(range(1, K + 1)), hz=float(truth.get('detection_hz') or 10))


def v3_top(ctx, frames, selections, anchors, lock):
    """对照 2：全自动 run_identity（a30-l30，二次认领关，τh 0），种子 = 锚点点击；只取非锚点格。"""
    import t1_grading_v2 as g2
    import t1_stitch_export as tse
    import t1_v3 as v3
    import t1_v6 as v6
    P = dict(ti.DEFAULTS)
    grid = next(g for g in ti.GRID if g['name'] == V3_TOP_GRID)
    blobs, keep = [], None
    for _ in range(2):
        detail = {}
        rows_out, _sig, stats = ti.run_identity(frames, selections, P, grid, detail, reclaim=None)
        blobs.append(tse.serialise([rows_out, detail, tse.strip_timing({'stats': stats})]))
        keep = (rows_out, detail)
    rows_out, detail = keep
    shown = v3.two_tier(detail['chains'], v6.confidences(detail['chains'], delta={}, rule2='overlap'), 0.0)
    cor = [int(r['track_id'][1:]) for r in rows_out]
    scorer = g2.FastScorerV2(ctx['truth'], np.array([r['frame_index'] for r in rows_out], dtype=np.int32), np.array([float(r['pts']) for r in rows_out]),
                             np.array([[float(v) for v in r['bbox']] for r in rows_out], dtype=np.float32), cor, ctx['duration'])
    cells = non_anchor({f"{cp['pts']}|{d}": info['outcome'] for cp in scorer.score(shown, [])['checkpoints'] if not cp.get('skipped')
                        for d, info in cp['dancers'].items()}, ctx['truth'], anchors)
    return cells, blobs[0] == blobs[1], hashlib.sha256(blobs[0]).hexdigest()


def summary_of(cells):
    c = Counter(sim.OUTCOME_KEYS[v] for v in cells.values())
    n = len(cells)
    return {'rate': c['correct'] / n if n else None, 'correct': c['correct'], 'errors': c['errors'], 'missing': c['missing'], 'overlap': c['overlap'], 'cells': n}


def run_asset(asset_row, truth, lock, anchor_times):
    state = base_state(asset_row, lock)
    ctx = make_ctx(asset_row, truth, state)
    anchors = anchor_indices_for(truth, anchor_times)
    p0 = sim.propagate_pieces(state['rows'], truth, anchors, NO_CONT, ctx['mh'])
    selections = r3s.anchor_selections(state['rows'], p0['anchor_times'], p0['anchor_labels'])
    state2, info = r3s.seeded_state(ctx, selections)
    ctx2 = dict(ctx, state=state2)
    r30 = dict(lock['reclaim']['params'])
    out = {'anchor_pts': [float(t) for t in anchor_times], 'anchor_counts': p0['per_anchor'], 'partition': info, 'K': ctx['K'], 'duration_s': ctx['duration']}
    runs = []
    for _ in range(2):  # 确定性：冻结流程整条跑两次
        base_res = r2.run_set(ctx2, anchors, r30)
        rows_v1, cuts, skipped, _checked = r3.variant1(ctx2, base_res, anchors)
        frozen = r2.run_set(ctx2, anchors, r30, rows=rows_v1) if cuts else base_res
        runs.append((frozen, rows_v1, cuts, skipped))
    frozen, rows_v1, cuts, skipped = runs[0]
    no_claim = r2.run_set(ctx2, anchors, NO_RECLAIM, rows=rows_v1)
    top_cells, top_det, top_sha = v3_top(ctx, state['frames'], selections, anchors, lock)
    out.update({'frozen': summary_of(frozen[VAR]['cells']), 'frozen_errors_by_source': r2.errors_by_source(frozen),
                'no_second_claim': summary_of(no_claim[VAR]['cells']), 'v3_top': summary_of(top_cells),
                'same_cells': sorted(frozen[VAR]['cells']) == sorted(no_claim[VAR]['cells']) == sorted(top_cells),
                'deterministic': runs[0][0][VAR]['cells'] == runs[1][0][VAR]['cells'] and top_det, 'v3_top_identity_sha256': top_sha,
                'cuts': [{k: c[k] for k in ('chain', 'label', 'anchor_s', 'cut_s', 'side')} for c in cuts], 'cut_check_skipped_empty_gallery': len(skipped),
                'cells': {'frozen': frozen[VAR]['cells'], 'no_second_claim': no_claim[VAR]['cells'], 'v3_top': top_cells}})
    return out


def judge(results):
    """封存集验收标准（PLAN 原文）：错认 K ≤ 8 每段 ≤ 1、K > 8 每段 ≤ 非锚点计分格的 2%；正确率每段 ≥ 65%、五段合计 ≥ 78%。"""
    fails = []
    for a, x in sorted(results.items()):
        f = x['frozen']
        cap = 1 if x['K'] <= 8 else 0.02 * f['cells']
        if f['errors'] > cap + 1e-9:
            fails.append(f"{a} 错认 {f['errors']} > {cap:g}")
        if f['rate'] is None or f['rate'] < 0.65 - 1e-12:
            fails.append(f"{a} 正确率 {f['rate']:.3f} < 0.65")
    cells = sum(x['frozen']['cells'] for x in results.values())
    pooled = sum(x['frozen']['correct'] for x in results.values()) / cells if cells else None
    if pooled is None or pooled < 0.78 - 1e-12:
        fails.append(f'五段合计正确率 {pooled} < 0.78')
    return {'pass': not fails, 'failed': fails, 'pooled_rate': pooled}


def reproduce(out_dir):
    """九段：运行器（不读 setup）与 r3/seeded 的流程（setup 起步）逐格比对；锚点时刻用真值检查点网格重新选，并与 r3 比对。"""
    import t1_lock as tl
    import t1_score as base
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    r3res = sim.read(r3.OUT / 'results.json')
    r3s_res = sim.read(r3s.OUT / 'results.json')
    out = {}
    for asset in sim.asset_rows():
        a = asset['asset_id']
        truth = base.load_truth(asset)
        state = base_state(asset, lock)
        times = select_anchor_times(state['rows'], [c['pts'] for c in truth['checkpoints']], truth['image_size'], int(truth['K']),
                                    float(truth.get('detection_hz') or 10))
        res = run_asset(asset, truth, lock, times)
        # 参照：r3/seeded 的流程（setup 起步的 ctx），算出逐格结果
        ctx = r2.setup(asset, lock)
        alt, _ = dg.alt_anchors(ctx['state']['rows'], ctx['truth'], ctx['K'], count=N_ANCHORS)
        p0 = sim.propagate_pieces(ctx['state']['rows'], ctx['truth'], alt, NO_CONT, ctx['mh'])
        st2, _info = r3s.seeded_state(ctx, r3s.anchor_selections(ctx['state']['rows'], p0['anchor_times'], p0['anchor_labels']))
        ctx2 = dict(ctx, state=st2)
        b = r2.run_set(ctx2, alt, dict(lock['reclaim']['params']))
        rows_v1, cuts, _s, _c = r3.variant1(ctx2, b, alt)
        ref = (r2.run_set(ctx2, alt, dict(lock['reclaim']['params']), rows=rows_v1) if cuts else b)[VAR]['cells']
        out[a] = {'anchor_times_same_as_r3': [float(t) for t in times] == r3res['assets'][a]['anchor_pts'],
                  'frozen_cells_identical_to_r3_seeded': res['cells']['frozen'] == ref,
                  'frozen_counts_equal_r3_seeded_results': sim.rnd(res['frozen']['rate']) == r3s_res['assets'][a]['after_cut']['rate']
                  and res['frozen']['errors'] == r3s_res['assets'][a]['after_cut']['errors'],
                  **{k: res[k] for k in ('frozen', 'no_second_claim', 'v3_top', 'same_cells', 'deterministic', 'cuts', 'partition')}}
    result = sim.rnd({'schema': 'choreostage-sealed-runner-reproduce-v1', 'assets': out,
                      'all_identical': all(x['frozen_cells_identical_to_r3_seeded'] and x['anchor_times_same_as_r3'] for x in out.values())})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'reproduce.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({a: {k: x[k] for k in ('anchor_times_same_as_r3', 'frozen_cells_identical_to_r3_seeded', 'deterministic', 'same_cells')} for a, x in out.items()},
                     ensure_ascii=False))
    print('all_identical', result['all_identical'])


def grid_candidates(bundle, K):
    """候选时刻 = 标注工具的检查点网格（从 bundle 的 setup_pts 起每 5 s，含末点）；用户标真值时用的是同一个网格。"""
    k, setup_pts, duration = sa.bundle_grid_args(bundle, int(K))
    return [float(p) for p in sa.grid_pts(setup_pts, duration)]


def _check_locks(require_t2):
    import t1_lock as tl
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    if require_t2:
        import t2_lock
        problems = t2_lock.verify(sim.read(t2_lock.LOCK))
        if problems:
            raise SystemExit(f'与 T2_LOCK 不一致，拒绝运行：{problems[:5]}')
    return lock


def select(plan_path, out_path):
    """只看检测框：各段在标注网格上选 3 个锚点时刻（不读真值）。plan：封存集准备清单（含 annotation_bundle_path、K、
    schedule_path、reuse.features_dir）。输出拒绝覆盖。"""
    lock = _check_locks(require_t2=True)
    plan = sim.read(plan_path)
    out = {}
    for asset in plan['assets']:
        bundle = sim.read(asset['annotation_bundle_path'])
        cands = grid_candidates(bundle, asset['K'])
        state = base_state(asset, lock)
        times = select_anchor_times(state['rows'], cands, [bundle['width'], bundle['height']], asset['K'], float(bundle.get('hz') or 10))
        out[asset['asset_id']] = {'K': asset['K'], 'anchor_times': times, 'candidates': len(cands),
                                  'annotation_bundle_sha256': sim.sha(asset['annotation_bundle_path']), 'features_sha256': asset.get('features_sha256')}
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8', newline='\n') as f:
        json.dump(sim.rnd({'schema': 'choreostage-sealed-anchor-times-v1', 'plan_sha256': sim.sha(plan_path), 'assets': out}), f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write('\n')
    print(json.dumps({a: x['anchor_times'] for a, x in out.items()}, ensure_ascii=False))


def accept(plan_path, anchors_path, out_dir):
    """封存集一次性验收：冻结设计一行 + 两条对照，按 PLAN 的标准判定。输出目录已存在则拒绝。"""
    import t1_score as base
    lock = _check_locks(require_t2=True)
    out_dir = Path(out_dir)
    if out_dir.exists():
        raise SystemExit(f'{out_dir} 已存在，拒绝重跑（封存集只读一次）')
    plan, anchors = sim.read(plan_path), sim.read(anchors_path)['assets']
    results = {}
    for asset in plan['assets']:
        a = asset['asset_id']
        truth = base.load_truth(asset)
        results[a] = run_asset(asset, truth, lock, anchors[a]['anchor_times'])
    verdict = judge(results)
    out_dir.mkdir(parents=True)
    (out_dir / 'results.json').write_text(json.dumps(sim.rnd({'schema': 'choreostage-sealed-acceptance-v1', 'plan_sha256': sim.sha(plan_path),
                                                              'anchors_sha256': sim.sha(anchors_path), 'verdict': verdict, 'assets': results}),
                                                     ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps(verdict, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['reproduce', 'select', 'accept'])
    ap.add_argument('--plan', default=None)
    ap.add_argument('--anchors', default=None)
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    if args.action == 'reproduce':
        reproduce(Path(args.out) if args.out else RUN / 'analysis' / 'sealed-acceptance' / 'runner-reproduce')
    elif args.action == 'select':
        select(args.plan, args.out)
    else:
        accept(args.plan, args.anchors, args.out)


if __name__ == '__main__':
    main()
