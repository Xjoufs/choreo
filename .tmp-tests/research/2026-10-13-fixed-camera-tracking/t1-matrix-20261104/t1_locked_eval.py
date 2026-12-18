"""按 T1_LOCK 只跑事先声明的三行（锁定行、同配置关闭、v3 历史第 1 名）。先核对 LOCK 里的代码哈希，不一致就拒绝运行。

行 1：1280 osnet-t60-ax-l60 · 二次认领 t1-d0.75-r30 · 锁定置信度（δ 全 0）· τh 0.3
行 2：1280 osnet-t60-ax-l60 · 二次认领关闭 · τh 0.3
行 3：1280 osnet-t60-a30-l30 · 二次认领关闭 · τh 0
每行每段视频：身份阶段跑两次并逐字节比较（确定性），评分报告正确、错认、漏检、重叠格、D 类留空、B 类，以及逐格结果。

python t1_locked_eval.py --split development     开发集重算（核对冻结的代码就是出 506 的那份）
python t1_locked_eval.py --split validation      验证集（需要 analysis/lock/VALIDATION_PLAN.json：真值、setup、评估帧表、检测缓存都已就绪
                                                 并登记哈希；没有就拒绝运行）
"""
import argparse
import hashlib
import json
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_lock as tl  # noqa: E402

OUT = RUN / 'analysis' / 'lock'


def rows_from_lock(lock):
    params = lock['reclaim']['params']
    out = []
    for r in lock['validation_rows_declared']:
        size, grid = r['config'].split(' ')
        out.append({'row': r['row'], 'what': r['what'], 'size': int(size), 'grid': grid,
                    'reclaim': None if r['reclaim'] == 'off' else dict(params), 'reclaim_name': r['reclaim'], 't_high': float(r['t_high'])})
    return out


def load_assets(split, protocol):
    if split == 'development':
        plan = json.loads((RUN / 'PLAN.json').read_text(encoding='utf-8'))
        return [a for a in plan['assets'] if a['asset_id'] in protocol['split']['development']]
    path = OUT / 'VALIDATION_PLAN.json'
    if not path.exists():
        raise SystemExit('没有 analysis/lock/VALIDATION_PLAN.json：验证集的真值、setup、评估帧表与检测缓存还没就绪，拒绝运行')
    plan = json.loads(path.read_text(encoding='utf-8'))
    assets = [a for a in plan['assets'] if a['asset_id'] in protocol['split']['validation']]
    if sorted(a['asset_id'] for a in assets) != sorted(protocol['split']['validation']):
        raise SystemExit('VALIDATION_PLAN.json 与协议的验证集不一致')
    return assets


def evaluate(asset, row, P, cache):
    import t1_grading_v2 as g2
    import t1_grading_v3 as gv3
    import t1_identity as ti
    import t1_score as base
    import t1_stitch_export as tse
    import t1_v3 as v3
    import t1_v6 as v6
    grid = next(g for g in ti.GRID if g['name'] == row['grid'])
    key = (asset['asset_id'], row['size'])
    if key not in cache:
        cache[key] = ti.load_t1_cache(asset, row['size'], P)[0]
    frames = cache[key]
    selections = base.read(asset['setup_path'])['selections']
    runs = []
    for _ in range(2):
        detail = {}
        rows_out, signals, stats = ti.run_identity(frames, selections, P, grid, detail, reclaim=row['reclaim'])
        runs.append((rows_out, detail, stats, tse.serialise([rows_out, detail, tse.strip_timing({'stats': stats})])))
    deterministic = runs[0][3] == runs[1][3]
    rows_out, detail, stats, blob = runs[0]
    chains = detail['chains']
    conf = v6.confidences(chains, delta={}, rule2='overlap')
    shown = v3.two_tier(chains, conf, row['t_high'])
    truth = base.load_truth(asset)
    schedule = base.read(asset['schedule_path'])['frames']
    duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
    cor = [int(r['track_id'][1:]) for r in rows_out]
    fi = np.array([r['frame_index'] for r in rows_out], dtype=np.int32)
    pts = [float(r['pts']) for r in rows_out]
    boxes = [[float(v) for v in r['bbox']] for r in rows_out]
    scorer = g2.FastScorerV2(truth, fi, np.array(pts), np.array(boxes, dtype=np.float32), cor, duration)
    result = scorer.score(shown, [])
    summary = gv3.summarise(result)
    w, h = truth['image_size']
    chain_dancer = {c['id']: c['dancer'] for c in chains}
    chain_pts = defaultdict(list)
    for i, c in enumerate(cor):
        chain_pts[c].append(pts[i])
    order = np.argsort(pts)
    sorted_pts = np.asarray(pts)[order]
    truth_rows = {round(cp['pts'], 6): cp for cp in truth['checkpoints']}
    cells, classes = {}, Counter()
    for cp in result['checkpoints']:
        if cp.get('skipped'):
            continue
        for d, info in cp['dancers'].items():
            cells[f"{cp['pts']}|{d}"] = info['outcome']
            if info['outcome'] != 'missing':
                continue
            e = truth_rows[round(cp['pts'], 6)]['dancers'][d]
            point = (e['point_xy_norm'][0] * w, e['point_xy_norm'][1] * h)
            lo = np.searchsorted(sorted_pts, cp['pts'] - v3.WINDOW - 1e-9)
            hi = np.searchsorted(sorted_pts, cp['pts'] + v3.WINDOW + 1e-9, side='right')
            window = [(pts[i], boxes[i], cor[i]) for i in order[lo:hi]]
            classes[v3.classify_missing(int(d), point, cp['pts'], cp['frame_pts'], window, chain_dancer, shown, chain_pts)['cls']] += 1
    return {'asset': asset['asset_id'], 'row': row['row'], **summary, 'scored_cells': len(cells), 'D_blank': classes.get('D', 0), 'B': classes.get('B', 0),
            'missing_by_class': dict(classes), 'deterministic': deterministic, 'identity_output_sha256': hashlib.sha256(blob).hexdigest(),
            'reclaimed_chains': stats.get('reclaimed_chains'), 'cells': cells}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--split', choices=['development', 'validation'], required=True)
    args = ap.parse_args()
    lock = json.loads(tl.LOCK.read_text(encoding='utf-8'))
    problems = tl.verify(lock)
    if problems:
        raise SystemExit(f'代码与 T1_LOCK 不一致，拒绝运行：{problems[:5]}')
    import t1_identity as ti
    protocol = json.loads(Path(lock['protocol']['path']).read_text(encoding='utf-8'))
    assets = load_assets(args.split, protocol)
    P = dict(ti.DEFAULTS)
    if P != lock['identity_config']['identity_defaults']:
        raise SystemExit('身份阶段默认参数与 LOCK 不一致')
    started = time.perf_counter()
    cache, results = {}, []
    for row in rows_from_lock(lock):
        for asset in assets:
            results.append(evaluate(asset, row, P, cache))
            print(json.dumps({k: v for k, v in results[-1].items() if k != 'cells'}, ensure_ascii=False), flush=True)
    out = {'schema': 'choreostage-t1-locked-eval-v1', 'split': args.split, 'lock_commit': lock['lock_commit'], 'lock_sha256': tl.file_hashes(tl.LOCK)['sha256'],
           'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'seconds': round(time.perf_counter() - started, 1), 'results': results}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f'locked_eval_{args.split}.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
