"""本轮（按来源校准置信度）的重放与对齐。身份阶段代码本轮不改（t1_identity.py 仍是 v5 的 e509a03e…）；
校准只改两档用的置信度（t1_v6.confidences，评分时计算），所以这里重放的目的是确认输入没变：

基础配置（本轮任务）：v5 排名前 8 行所在的身份配置（1280 osnet-t60-ax-l60、1280 osnet-t60-a30-l60）
  + 被硬上限挡掉的 1280 osnet-t60-ax-l30、1280 osnet-t60-ax-l60、1280 fused-t60-ax-l60，去重后 4 组；
二次认领门限固定 t1-d0.75，m_res 0.15 / 0.3 两档，外加 off。6 段（开发集 5 段 + studio-08 只报告），不碰验证集。
检查（任何一处不符都记入 problems）：
  off：链级导出与 v3 导出逐字节相同；检测表与 dets.npz 相同；
  变体：整份导出的 SHA-256、二次认领结果（编号、记录）与 v5 重放（analysis/v5/replay/）逐项相同；
  每份都跑两次，序列化后逐字节相同。
输出 analysis/v6/replay/<asset>.json（与 v5 同格式）、analysis/v6/verify-<asset>.json；merge -> analysis/v6/ALIGN_v6.json。

python t1_replay_v6.py --assets studio-06,case1
python t1_replay_v6.py merge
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
import t1_replay_v5 as rv5  # noqa: E402
import t1_score as base  # noqa: E402
import t1_stitch_export as tse  # noqa: E402

OUT = RUN / 'analysis' / 'v6'
REPLAY = RUN / 'analysis' / 'replay'
CONFIGS = [(1280, 'osnet-t60-ax-l60'), (1280, 'osnet-t60-a30-l60'), (1280, 'osnet-t60-ax-l30'), (1280, 'fused-t60-ax-l60')]
VARIANT_NAMES = ['t1-d0.75-r15', 't1-d0.75-r30']
VARIANTS = [v for v in rv5.VARIANTS if v['name'] in VARIANT_NAMES]


def main(assets_filter):
    plan = base.read(RUN / 'PLAN.json')
    P = dict(ti.DEFAULTS)
    grid_by_name = {g['name']: g for g in ti.GRID}
    for asset in plan['assets']:
        if asset['asset_id'] not in assets_filter:
            continue
        selections = base.read(asset['setup_path'])['selections']
        v5 = json.loads((RUN / 'analysis' / 'v5' / 'replay' / f"{asset['asset_id']}.json").read_text(encoding='utf-8'))
        problems, results = [], {}
        counts = {'off_runs': 0, 'off_export_bytes_equal': 0, 'off_dets_equal': 0, 'variant_runs': 0, 'variant_equal_v5': 0,
                  'repeat_runs': 0, 'repeat_runs_byte_identical': 0}
        started = time.perf_counter()
        frames, _inputs = ti.load_t1_cache(asset, 1280, P)
        saved = np.load(REPLAY / f"{asset['asset_id']}-1280.dets.npz")
        for size, gname in CONFIGS:
            g = grid_by_name[gname]
            key = f"{asset['asset_id']}-{size}.{gname}"
            v3_bytes = (REPLAY / f'{key}.json').read_bytes()
            for variant in [None] + VARIANTS:
                vname = 'off' if variant is None else variant['name']
                outs = [rv5.run_once(frames, selections, P, g, variant) for _ in range(2)]
                blobs = [tse.serialise(rv5.export_of(asset, size, g, P, o[3], o[0], o[1])) + tse.serialise(o[4] if o[4] is not None else {})
                         + tse.serialise(tse.strip_timing({'stats': o[2]})) for o in outs]
                counts['repeat_runs'] += 1
                if blobs[0] == blobs[1]:
                    counts['repeat_runs_byte_identical'] += 1
                else:
                    problems.append({'key': key, 'variant': vname, 'field': 'repeat-not-byte-identical'})
                rows, signals, stats, detail, log = outs[0]
                export = rv5.export_of(asset, size, g, P, detail, rows, signals)
                if variant is None:
                    counts['off_runs'] += 1
                    if tse.serialise(export) == v3_bytes:
                        counts['off_export_bytes_equal'] += 1
                    else:
                        problems.append({'key': key, 'variant': 'off', 'field': 'chain-export-bytes'})
                    fi = np.array([r['frame_index'] for r in rows], dtype=np.int32)
                    pts = np.array([r['pts'] for r in rows], dtype=np.float64)
                    bb = np.array([r['bbox'] for r in rows], dtype=np.float32).reshape(-1, 4)
                    if np.array_equal(fi, saved['frame_index']) and np.array_equal(pts, saved['pts']) and np.array_equal(bb, saved['bbox']):
                        counts['off_dets_equal'] += 1
                    else:
                        problems.append({'key': key, 'variant': 'off', 'field': 'detection-table'})
                    continue
                counts['variant_runs'] += 1
                res = {'export_sha256': hashlib.sha256(tse.serialise(export)).hexdigest(), 'median_height_px': log['median_height_px'],
                       'labels': {str(c['id']): c['dancer'] for c in export['chains'] if 'reclaimed' in c},
                       'reclaimed': {str(c['id']): c['reclaimed'] for c in export['chains'] if 'reclaimed' in c},
                       'records': log['records'], 'reclaimed_chains': stats['reclaimed_chains']}
                old = v5[key][vname]
                if json.dumps(res, sort_keys=True, ensure_ascii=False) == json.dumps(old, sort_keys=True, ensure_ascii=False):
                    counts['variant_equal_v5'] += 1
                else:
                    problems.append({'key': key, 'variant': vname, 'field': 'differs-from-v5',
                                     'sha_equal': res['export_sha256'] == old['export_sha256']})
                results.setdefault(key, {})[vname] = res
        print(json.dumps({'asset': asset['asset_id'], **counts, 'problems': len(problems), 'seconds': round(time.perf_counter() - started)}), flush=True)
        (OUT / 'replay').mkdir(parents=True, exist_ok=True)
        (OUT / 'replay' / f"{asset['asset_id']}.json").write_text(json.dumps(results, ensure_ascii=False, allow_nan=False), encoding='utf-8')
        base.write(OUT / f"verify-{asset['asset_id']}.json", {'asset': asset['asset_id'], 'counts': counts, 'problems': problems,
                                                              'configs': [list(c) for c in CONFIGS], 'variants': VARIANT_NAMES})


def merge():
    plan = base.read(RUN / 'PLAN.json')
    verifies = {a['asset_id']: base.read(OUT / f"verify-{a['asset_id']}.json") for a in plan['assets']}
    totals = {}
    for v in verifies.values():
        for k, n in v['counts'].items():
            totals[k] = totals.get(k, 0) + n
    problems = [p for v in verifies.values() for p in v['problems']]
    pin = tse.pins(plan)
    pin['t1_identity_change'] = 'none this round (calibration is scoring-side: t1_v6.confidences); same file as v5 replay'
    result = {'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'pins': pin, 'totals': totals, 'problems': problems,
              'configs': [list(c) for c in CONFIGS], 'variants': VARIANT_NAMES,
              'status': 'ALIGNED' if not problems and pin['plan_pins_match'] else 'MISMATCH'}
    base.write(OUT / 'ALIGN_v6.json', result)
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
