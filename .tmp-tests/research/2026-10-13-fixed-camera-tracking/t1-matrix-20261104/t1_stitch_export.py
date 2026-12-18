"""补导出交叉判定（用户 2026-11-07 同意，条件：只加导出不改逻辑、先对齐再使用、导出原始量、钉住输入）。

两遍，各跑 PLAN 里的 6 段（开发集 5 段 + studio-08 只报告）× 3 分辨率 × 24 组 = 432 份，不碰验证集：
  off：stitch_log 关闭；on：stitch_log 打开。
每遍每份都检查：
  1. 链级导出：按 t1_replay 的同一结构与同一序列化（t1_score.write）生成字节串，与 analysis/replay/<key>.json 逐字节比较；
  2. 432 份评分：按 t1_identity.main 的同一结构生成记录，与 scores-identity/<key>.json 比较——除 stats.seconds
     与 stats.ilp[].seconds 两个墙钟耗时字段外全部相同（耗时每次运行都不同，无法逐字节相同）；
  3. 评估帧检测表与 analysis/replay/<asset>-<size>.dets.npz 数组完全相同。
on 遍另做逐条对齐：链数相同；每条链的行 = 其成员短轨迹的行之并；链的起止时间、长度、帧位置与现有导出一致。
任何一处不同 → 记录（视频、链、字段）并以非零退出，不写交叉判定导出。
全部一致时写 analysis/xsig/stitch/<key>.json（原始判定量、短轨迹划分、链的组成）与 analysis/xsig/ALIGN.json（含输入钉）。

python t1_stitch_export.py
"""
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_identity as ti  # noqa: E402
import t1_score as base  # noqa: E402

OUT = RUN / 'analysis' / 'xsig'
REPLAY = RUN / 'analysis' / 'replay'
IDENTITY_SHA_AT_REPLAY = '0994dce6d5e7241cdbbd629cffb673369952230b497bfb96b0ec4f12239a4782'


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def serialise(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode('utf-8')


def strip_timing(record):
    record = json.loads(json.dumps(record))
    record['stats'].pop('seconds', None)
    for m in record['stats'].get('ilp', []):
        m.pop('seconds', None)
    return record


def pins(plan):
    repo = ti.ROOT
    head = subprocess.run(['git', '-C', str(repo), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
    dirty = subprocess.run(['git', '-C', str(repo), 'status', '--porcelain'], capture_output=True, text=True).stdout.strip().splitlines()
    verify = base.read(REPLAY / 'VERIFY.json')
    out = {'git_head': head, 'git_dirty_entries': len(dirty), 'research_dir_tracked': False,
           't1_identity_sha256_at_previous_replay': verify['identity_sha256'], 't1_identity_sha256_now': sha(RUN / 't1_identity.py'),
           't1_identity_change': 'only the default-off stitch_log export switch (test_t1_identity_export.py)',
           'scorer': str(plan['scorer']), 'scorer_sha256': sha(plan['scorer']), 'scorer_sha256_in_plan': plan['scorer_sha256'],
           'plan_sha256': sha(RUN / 'PLAN.json'), 'previous_replay_started_at': verify['started_at'],
           'boxmot_tracks': 'not an input: the identity stage builds its own tracklets from the detection cache (load_t1_cache reads only detections + colour descriptors)',
           'assets': {}}
    for asset in plan['assets']:
        a = {'partition': asset['partition'], 'truth_sha256': sha(asset['truth_path']), 'truth_sha256_in_plan': asset['truth_sha256'],
             'setup_sha256': sha(asset['setup_path']), 'setup_sha256_in_plan': asset['setup_sha256'],
             'schedule_sha256': sha(asset['schedule_path']), 'schedule_sha256_in_plan': asset['schedule_sha256'], 'inputs': {}}
        for size in (640, 960, 1280):
            reuse = asset.get('reuse')
            det = (Path(reuse['features_dir']) if reuse else RUN / 'features') / f"{asset['asset_id']}-{size}.json"
            col = RUN / 'colour' / f"{asset['asset_id']}-{size}.npz"
            a['inputs'][str(size)] = {'detections': str(det), 'detections_sha256': sha(det),
                                      'detections_mtime': time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(det.stat().st_mtime)),
                                      'colour': str(col) if col.exists() else None, 'colour_sha256': sha(col) if col.exists() else None,
                                      'colour_mtime': time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(col.stat().st_mtime)) if col.exists() else None}
        out['assets'][asset['asset_id']] = a
    out['plan_pins_match'] = all(v['truth_sha256'] == v['truth_sha256_in_plan'] and v['setup_sha256'] == v['setup_sha256_in_plan']
                                 and v['schedule_sha256'] == v['schedule_sha256_in_plan'] for v in out['assets'].values()) and out['scorer_sha256'] == out['scorer_sha256_in_plan']
    return out


def align(key, export, log, problems):
    chains = export['chains']
    members = log['chain_members']
    if len(members) != len(chains):
        problems.append({'key': key, 'chain': None, 'field': 'chain-count', 'export': len(chains), 'recomputed': len(members)})
        return
    tracklets = log['tracklets']
    rows_of_tracklet = {}
    for i, t in enumerate(log['tracklet_of_row']):
        rows_of_tracklet.setdefault(t, []).append(i)
    rows_of_chain = {}
    for i, c in enumerate(export['chain_of_row']):
        rows_of_chain.setdefault(c, []).append(i)
    for c, rec in enumerate(chains):
        mem = members[c]
        if rec['id'] != c:
            problems.append({'key': key, 'chain': c, 'field': 'id'})
        union = sorted(i for t in mem for i in rows_of_tracklet.get(t, []))
        if union != rows_of_chain.get(c, []):
            problems.append({'key': key, 'chain': c, 'field': 'rows', 'members': mem})
        start = min(tracklets[t]['start'] for t in mem)
        end = max(tracklets[t]['end'] for t in mem)
        length = sum(tracklets[t]['length'] for t in mem)
        if (start, end, length) != (rec['start'], rec['end'], rec['length']):
            problems.append({'key': key, 'chain': c, 'field': 'time-range', 'export': [rec['start'], rec['end'], rec['length']], 'recomputed': [start, end, length]})


def run_pass(plan, switch, problems, write):
    P = dict(ti.DEFAULTS)
    counts = {'runs': 0, 'export_bytes_equal': 0, 'scores_equal_except_timing': 0, 'dets_equal': 0}
    for asset in plan['assets']:
        truth = base.load_truth(asset)
        selections = base.read(asset['setup_path'])['selections']
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        for size in (640, 960, 1280):
            frames, inputs = ti.load_t1_cache(asset, size, P)
            saved = np.load(REPLAY / f"{asset['asset_id']}-{size}.dets.npz")
            for g in ti.GRID:
                key = f"{asset['asset_id']}-{size}.{g['name']}"
                detail, log = {}, ({} if switch else None)
                rows, signals, stats = ti.run_identity(frames, selections, P, g, detail, stitch_log=log)
                export = {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'], 'params': {**P, **g},
                          'dancers': detail['dancers'], 'chain_of_row': [int(r['track_id'][1:]) for r in rows],
                          'chains': detail['chains'], 'signals': signals}
                if serialise(export) == (REPLAY / f'{key}.json').read_bytes():
                    counts['export_bytes_equal'] += 1
                else:
                    problems.append({'pass': switch, 'key': key, 'field': 'chain-export-bytes'})
                scored, bare = ti.score_rows(truth, asset, rows, signals, duration)
                record = {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'], 'params': {**P, **g},
                          'inputs': inputs, 'stats': stats, 'metrics': scored['metrics'], 'metrics_without_signals': bare['metrics'],
                          'failure_cases': scored['failure_cases'], 'checkpoints': scored['checkpoints'],
                          'budget_ok': base.budget_ok(scored, plan['review_budget']), 'truth_sha256': asset['truth_sha256']}
                if strip_timing(record) == strip_timing(base.read(RUN / 'scores-identity' / f'{key}.json')):
                    counts['scores_equal_except_timing'] += 1
                else:
                    problems.append({'pass': switch, 'key': key, 'field': 'score-record'})
                fi = np.array([r['frame_index'] for r in rows], dtype=np.int32)
                pts = np.array([r['pts'] for r in rows], dtype=np.float64)
                bb = np.array([r['bbox'] for r in rows], dtype=np.float32).reshape(-1, 4)
                if np.array_equal(fi, saved['frame_index']) and np.array_equal(pts, saved['pts']) and np.array_equal(bb, saved['bbox']):
                    counts['dets_equal'] += 1
                else:
                    problems.append({'pass': switch, 'key': key, 'field': 'detection-table'})
                if switch:
                    align(key, export, log, problems)
                    write[key] = {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'],
                                  'link_margin': g['link_margin'], 'link_min': P['link_min'], **log}
                counts['runs'] += 1
            print(json.dumps({'pass': 'on' if switch else 'off', 'asset': asset['asset_id'], 'size': size, **counts, 'problems': len(problems)}), flush=True)
    return counts


def main():
    plan = base.read(RUN / 'PLAN.json')
    started = time.strftime('%Y-%m-%dT%H:%M:%S%z')
    pin = pins(plan)
    problems, logs = [], {}
    off = run_pass(plan, False, problems, logs)
    on = run_pass(plan, True, problems, logs)
    result = {'started_at': started, 'finished_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'pins': pin, 'off': off, 'on': on,
              'problems': problems, 'status': 'ALIGNED' if not problems and pin['plan_pins_match'] else 'MISMATCH',
              'assets': [a['asset_id'] for a in plan['assets']]}
    OUT.mkdir(parents=True, exist_ok=True)
    if result['status'] == 'ALIGNED':
        (OUT / 'stitch').mkdir(exist_ok=True)
        for key, value in logs.items():
            (OUT / 'stitch' / f'{key}.json').write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    base.write(OUT / 'ALIGN.json', result)
    print(json.dumps({'status': result['status'], 'off': off, 'on': on, 'problems': problems[:10], 'plan_pins_match': pin['plan_pins_match']}, ensure_ascii=False))
    return 0 if result['status'] == 'ALIGNED' else 1


if __name__ == '__main__':
    raise SystemExit(main())
