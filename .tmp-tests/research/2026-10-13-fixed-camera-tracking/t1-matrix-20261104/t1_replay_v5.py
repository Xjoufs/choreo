"""本轮（二次认领 v5 规则：H3 择一、规则 2 改 H1 排除、新增规则 3 残余池外观分配）后重放。不重跑检测、特征、BoxMOT。

基础配置同 v4（v3 前 8 名所在的配置 + 所有被硬上限挡掉的行所在的配置，共 20 组，由 analysis/v3/grading_v3.json 得出）；
变体（事先定死）= gap_t ∈ {1, 2, 4} s × gap_d ∈ {0.75, 1.5} × 规则 3 ∈ {关, m_res 0.15, m_res 0.3}，共 18 个，外加 off（开关关闭）。
规则 2 一直开；min_len 3 s、重叠容忍 0.5 s、H3 歧义窗 0.5 s 固定。
对 PLAN 里的 6 段（开发集 5 段 + studio-08 只报告）逐段跑，不碰验证集。每份都跑两次、序列化后逐字节比较（确定性）。

检查（与 v4 相同；任何一处不符都记入 problems，汇总 status ≠ ALIGNED 时评分脚本拒绝读取）：
  off：链级导出与 analysis/replay/<key>.json 逐字节相同；评分记录与 scores-identity/ 除墙钟耗时外相同；检测表与 dets.npz 相同。
  变体：chain_of_row 与 v3 导出相同；每条链的起止、长度、帧位置、z、裕度相同；原本有编号的链编号不变（二次认领只给未认领的链编号）。
输出 analysis/v5/replay/<asset>.json（每个变体只存二次认领的结果与整份导出的 SHA）、analysis/v5/verify-<asset>.json。

python t1_replay_v5.py --assets studio-06,case1
python t1_replay_v5.py merge   -> analysis/v5/ALIGN_v5.json
"""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_identity as ti  # noqa: E402
import t1_score as base  # noqa: E402
import t1_stitch_export as tse  # noqa: E402

OUT = RUN / 'analysis' / 'v5'
REPLAY = RUN / 'analysis' / 'replay'
VARIANTS = [dict(name=f"t{gt:g}-d{gd:g}-r{'off' if r is None else int(round(r * 100))}", gap_t=float(gt), gap_d=float(gd), exclusion=True,
                 min_len=3.0, overlap_max=0.5, ambiguity_s=0.5, residual=r)
            for gt in (1, 2, 4) for gd in (0.75, 1.5) for r in (None, 0.15, 0.3)]


def base_configs():
    g = json.loads((RUN / 'analysis' / 'v3' / 'grading_v3.json').read_text(encoding='utf-8'))
    top8 = sorted([r for r in g['rows'] if r['v3_rank'] and r['v3_rank'] <= 8], key=lambda r: r['v3_rank'])
    over = sorted([r for r in g['rows'] if r['passes_floor'] and not r['passes_cap']], key=lambda r: -r['correct'])
    out = []
    for r in top8 + over:
        if (r['size'], r['grid']) not in out:
            out.append((r['size'], r['grid']))
    return out


def export_of(asset, size, g, P, detail, rows, signals):
    return {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'], 'params': {**P, **g},
            'dancers': detail['dancers'], 'chain_of_row': [int(r['track_id'][1:]) for r in rows], 'chains': detail['chains'], 'signals': signals}


def run_once(frames, selections, P, g, variant):
    detail, log = {}, ({} if variant else None)
    params = None if variant is None else {k: v for k, v in variant.items() if k != 'name'}
    rows, signals, stats = ti.run_identity(frames, selections, P, g, detail, reclaim=params, reclaim_log=log)
    return rows, signals, stats, detail, log


def main(assets_filter):
    plan = base.read(RUN / 'PLAN.json')
    configs = base_configs()
    P = dict(ti.DEFAULTS)
    grid_by_name = {g['name']: g for g in ti.GRID}
    for asset in plan['assets']:
        if asset['asset_id'] not in assets_filter:
            continue
        truth = base.load_truth(asset)
        selections = base.read(asset['setup_path'])['selections']
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        problems, counts, results = [], {'off_runs': 0, 'off_export_bytes_equal': 0, 'off_scores_equal_except_timing': 0, 'off_dets_equal': 0,
                                         'variant_runs': 0, 'variant_aligned': 0, 'repeat_runs_byte_identical': 0, 'repeat_runs': 0}, {}
        started = time.perf_counter()
        for size in sorted({s for s, _g in configs}):
            frames, inputs = ti.load_t1_cache(asset, size, P)
            saved = np.load(REPLAY / f"{asset['asset_id']}-{size}.dets.npz")
            for size_, gname in configs:
                if size_ != size:
                    continue
                g = grid_by_name[gname]
                key = f"{asset['asset_id']}-{size}.{gname}"
                v3_bytes = (REPLAY / f'{key}.json').read_bytes()
                v3 = json.loads(v3_bytes)
                for variant in [None] + VARIANTS:
                    vname = 'off' if variant is None else variant['name']
                    outs = [run_once(frames, selections, P, g, variant) for _ in range(2)]
                    blobs = [tse.serialise(export_of(asset, size, g, P, o[3], o[0], o[1])) + tse.serialise(o[4] if o[4] is not None else {})
                             + tse.serialise(tse.strip_timing({'stats': o[2]})) for o in outs]
                    counts['repeat_runs'] += 1
                    if blobs[0] == blobs[1]:
                        counts['repeat_runs_byte_identical'] += 1
                    else:
                        problems.append({'key': key, 'variant': vname, 'field': 'repeat-not-byte-identical'})
                    rows, signals, stats, detail, log = outs[0]
                    export = export_of(asset, size, g, P, detail, rows, signals)
                    if variant is None:
                        counts['off_runs'] += 1
                        if tse.serialise(export) == v3_bytes:
                            counts['off_export_bytes_equal'] += 1
                        else:
                            problems.append({'key': key, 'variant': 'off', 'field': 'chain-export-bytes'})
                        scored, bare = ti.score_rows(truth, asset, rows, signals, duration)
                        record = {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'], 'params': {**P, **g},
                                  'inputs': inputs, 'stats': stats, 'metrics': scored['metrics'], 'metrics_without_signals': bare['metrics'],
                                  'failure_cases': scored['failure_cases'], 'checkpoints': scored['checkpoints'],
                                  'budget_ok': base.budget_ok(scored, plan['review_budget']), 'truth_sha256': asset['truth_sha256']}
                        if tse.strip_timing(record) == tse.strip_timing(base.read(RUN / 'scores-identity' / f'{key}.json')):
                            counts['off_scores_equal_except_timing'] += 1
                        else:
                            problems.append({'key': key, 'variant': 'off', 'field': 'score-record'})
                        fi = np.array([r['frame_index'] for r in rows], dtype=np.int32)
                        pts = np.array([r['pts'] for r in rows], dtype=np.float64)
                        bb = np.array([r['bbox'] for r in rows], dtype=np.float32).reshape(-1, 4)
                        if np.array_equal(fi, saved['frame_index']) and np.array_equal(pts, saved['pts']) and np.array_equal(bb, saved['bbox']):
                            counts['off_dets_equal'] += 1
                        else:
                            problems.append({'key': key, 'variant': 'off', 'field': 'detection-table'})
                        continue
                    counts['variant_runs'] += 1
                    ok = export['chain_of_row'] == v3['chain_of_row'] and len(export['chains']) == len(v3['chains'])
                    changed_numbers = 0
                    if ok:
                        for a, b in zip(export['chains'], v3['chains']):
                            if any(a[k] != b[k] for k in ('id', 'start', 'end', 'length', 'positions', 'seed', 'bridged', 'neighbours', 'z', 'margin')):
                                ok = False
                                break
                            if b['dancer'] is not None and a['dancer'] != b['dancer']:
                                changed_numbers += 1
                            if b['dancer'] is None and a['dancer'] is not None and 'reclaimed' not in a:
                                changed_numbers += 1
                    if ok and changed_numbers == 0:
                        counts['variant_aligned'] += 1
                    else:
                        problems.append({'key': key, 'variant': vname, 'field': 'chain-partition-or-numbers', 'changed_numbers': changed_numbers})
                    results.setdefault(key, {})[vname] = {
                        'export_sha256': hashlib.sha256(tse.serialise(export)).hexdigest(),
                        'median_height_px': log['median_height_px'],
                        'labels': {str(c['id']): c['dancer'] for c in export['chains'] if 'reclaimed' in c},
                        'reclaimed': {str(c['id']): c['reclaimed'] for c in export['chains'] if 'reclaimed' in c},
                        'records': log['records'], 'reclaimed_chains': stats['reclaimed_chains']}
            print(json.dumps({'asset': asset['asset_id'], 'size': size, **counts, 'problems': len(problems),
                              'seconds': round(time.perf_counter() - started)}), flush=True)
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / 'replay').mkdir(exist_ok=True)
        (OUT / 'replay' / f"{asset['asset_id']}.json").write_text(json.dumps(results, ensure_ascii=False, allow_nan=False), encoding='utf-8')
        base.write(OUT / f"verify-{asset['asset_id']}.json", {'asset': asset['asset_id'], 'counts': counts, 'problems': problems,
                                                              'configs': [list(c) for c in configs], 'variants': [v['name'] for v in VARIANTS]})


def merge():
    plan = base.read(RUN / 'PLAN.json')
    verifies = {a['asset_id']: base.read(OUT / f"verify-{a['asset_id']}.json") for a in plan['assets']}
    totals = {}
    for v in verifies.values():
        for k, n in v['counts'].items():
            totals[k] = totals.get(k, 0) + n
    problems = [p for v in verifies.values() for p in v['problems']]
    pin = tse.pins(plan)
    pin['t1_identity_change'] = ('second_claim v5 rules (H3 pick-one, rule 2 = H1 exclusion leaves one number, rule 3 residual-pool appearance; '
                                 'default off); v4 code archived as archive/t1_identity.v4-dadc0f9d.py')
    result = {'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'pins': pin, 'totals': totals, 'problems': problems,
              'configs': verifies[plan['assets'][0]['asset_id']]['configs'], 'variants': [v['name'] for v in VARIANTS],
              'status': 'ALIGNED' if not problems and pin['plan_pins_match'] else 'MISMATCH'}
    base.write(OUT / 'ALIGN_v5.json', result)
    print(json.dumps({'status': result['status'], 'totals': totals, 'problems': problems[:10]}, ensure_ascii=False))
    return 0 if result['status'] == 'ALIGNED' else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', nargs='?', default='run')
    parser.add_argument('--assets', default='')
    args = parser.parse_args()
    if args.mode == 'merge':
        raise SystemExit(merge())
    main(set(args.assets.split(',')))
