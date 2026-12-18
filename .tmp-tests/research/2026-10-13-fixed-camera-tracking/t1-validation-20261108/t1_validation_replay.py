"""验证集重放（锁定补充提交写定 setup 之后）：BoxMOT 正式跟踪、冻结复核信号、锁定行身份重放。

按用户边界只记耗时、输出 SHA 与确定性（每一步都跑两次、逐字节比较）；不看、不统计、不报告任何输出内容
（链数、覆盖率、认领条数、选中 / 未选预测数都不读）。运行器自己打印到 stdout 的事件只落在 commands/ 日志里。

- BoxMOT：1280 × {10, 15} Hz × {bytetrack, ocsort, botsort, deepocsort}，命令与开发集 t1_run.track 相同（ROI off，
  bytetrack / ocsort 读 1280 检测，botsort / deepocsort 读特征文件）；第二次输出到 determinism/predictions/。
- 复核信号：runners/freeze_review_signals.freeze_signals_file（与开发集 t1_run.signals 相同）；第二次输出到 determinism/signals/。
- 锁定行身份重放：T1_LOCK 行 1（1280 osnet-t60-ax-l60 · t1-d0.75-r30），调用与 t1_locked_eval.evaluate 相同的
  ti.load_t1_cache → ti.run_identity → tse.serialise；特征目录经 asset_row['reuse']['features_dir'] 指到本目录
  （锁定代码原有的机制，studio-05 / 10 也这样复用），颜色读锁定代码的固定位置。只写输出文件与 SHA，不评分。
运行前核对：T1_LOCK 锁定代码、运行器 SHA、setup 与补充记录、其余输入与 VALIDATION_PREP.json 一致，否则拒绝。

python t1_validation_replay.py
"""
import hashlib
import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / 't1-matrix-20261104'))
sys.path.insert(0, str(HERE / 'runners'))
import t1_validation_prep as prep  # noqa: E402
import t1_lock as tl  # noqa: E402

VAL, RUN, ROOT = prep.VAL, prep.RUN, prep.ROOT
ASSETS, SIZE = prep.ASSETS, prep.SIZE
TRACKERS = ['bytetrack', 'ocsort', 'botsort', 'deepocsort']
HZ = [10, 15]
SUPPLEMENT = RUN / 'analysis' / 'lock' / 'T1_LOCK_SUPPLEMENT.json'
OUT = VAL / 'VALIDATION_REPLAY.json'


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def check_inputs():
    lock = read(tl.LOCK)
    problems = tl.verify(lock)
    if problems:
        raise SystemExit(f'锁定代码与 T1_LOCK 不一致：{problems[:5]}')
    patch = read(VAL / 'RUNNER_PATCH.json')
    for name, entry in patch.items():
        if name.startswith('_'):
            continue
        expected = entry['patched_sha256']
        if prep.digest(VAL / 'runners' / name) != expected:
            raise SystemExit(f'运行器 {name} 与 RUNNER_PATCH.json 不一致')
    supplement = read(SUPPLEMENT)
    prep_manifest = read(VAL / 'VALIDATION_PREP.json')
    assets = prep_manifest['assets'] if isinstance(prep_manifest['assets'], dict) else {a['asset_id']: a for a in prep_manifest['assets']}
    rows = {}
    for asset in ASSETS:
        s = supplement['assets'][asset]
        setup = ROOT / s['setup']['path']
        if tl.file_hashes(setup)['sha256'] != s['setup']['sha256']:
            raise SystemExit(f'{asset} setup 与补充记录不一致')
        files = assets[asset]['files']
        for key in ('schedule', 'detections_1280', 'features_1280', 'colour_1280'):
            if prep.digest(files[key]['path']) != files[key]['sha256']:
                raise SystemExit(f'{asset} {key} 与 VALIDATION_PREP.json 不一致')
        rows[asset] = {'asset_id': asset, 'setup_path': str(setup), 'setup_sha256': s['setup']['sha256'],
                       'schedule_path': files['schedule']['path'], 'schedule_sha256': files['schedule']['sha256'],
                       'detections': files['detections_1280']['path'], 'features': files['features_1280']['path'],
                       'colour': files['colour_1280']['path'], 'colour_sha256': files['colour_1280']['sha256'],
                       'reuse': {'features_dir': str(VAL / 'features')}}
    return lock, supplement, rows


def track_once(row, hz, tracker, out):
    source = row['features'] if tracker in ('botsort', 'deepocsort') else row['detections']
    command = ['wsl.exe', '-d', prep.PINS['wsl_distro'], '--exec', prep.PINS['tracker_python_wsl'], '-B',
               prep.wsl(VAL / 'runners' / 'baseline_runner.py'), 'track',
               '--input', str(source), '--input-sha256', prep.digest(source),
               '--setup', row['setup_path'], '--setup-sha256', row['setup_sha256'],
               '--schedule', row['schedule_path'], '--schedule-sha256', row['schedule_sha256'],
               '--output', str(out), '--tracker', tracker, '--hz', str(hz), '--roi', 'off']
    event, seconds = prep.run_command(f'track-{SIZE}-{hz}-{tracker}', row['asset_id'], command)
    return {'path': str(out), 'sha256': prep.digest(out), 'seconds': seconds, 'event': event.name}


def boxmot(row):
    from freeze_review_signals import freeze_signals_file
    asset, result = row['asset_id'], {'track': {}, 'signals': {}}
    for hz in HZ:
        for tracker in TRACKERS:
            key = f'{asset}-{SIZE}-{hz}-{tracker}-roi-off'
            first = track_once(row, hz, tracker, VAL / 'predictions' / f'{key}.json')
            second = track_once(row, hz, tracker, VAL / 'determinism' / 'predictions' / f'{key}.json')
            entry = {**first, 'rerun_sha256': second['sha256'], 'rerun_seconds': second['seconds'],
                     'deterministic': first['sha256'] == second['sha256']}
            result['track'][key] = entry
            prep.log('track', asset, key=key, sha256=entry['sha256'], seconds=entry['seconds'], deterministic=entry['deterministic'])
            sig = {}
            for label, out in (('first', VAL / 'signals' / f'{key}.json'), ('rerun', VAL / 'determinism' / 'signals' / f'{key}.json')):
                started = time.perf_counter()
                freeze_signals_file(VAL / 'predictions' / f'{key}.json', row['schedule_path'], row['setup_path'], out)
                sig[label] = {'path': str(out), 'sha256': prep.digest(out), 'seconds': round(time.perf_counter() - started, 1)}
            result['signals'][key] = {**sig['first'], 'rerun_sha256': sig['rerun']['sha256'],
                                      'deterministic': sig['first']['sha256'] == sig['rerun']['sha256']}
            prep.log('signals', asset, key=key, sha256=sig['first']['sha256'], deterministic=result['signals'][key]['deterministic'])
    return result


def identity(row, lock):
    import t1_identity as ti
    import t1_score as base
    import t1_stitch_export as tse
    P = dict(ti.DEFAULTS)
    if P != lock['identity_config']['identity_defaults']:
        raise SystemExit('身份阶段默认参数与 LOCK 不一致')
    declared = lock['validation_rows_declared'][0]
    size, grid_name = declared['config'].split(' ')
    if int(size) != SIZE or declared['reclaim'] != lock['reclaim']['name']:
        raise SystemExit('LOCK 行 1 与预期不一致')
    grid = next(g for g in ti.GRID if g['name'] == grid_name)
    colour = RUN / 'colour' / f"{row['asset_id']}-{SIZE}.npz"
    if prep.digest(colour) != row['colour_sha256']:
        raise SystemExit(f"{row['asset_id']} 颜色描述子不是准备阶段登记的那份")
    started = time.perf_counter()
    frames, sources = ti.load_t1_cache(row, SIZE, P)
    if Path(sources['detections']) != Path(row['features']) or sources['colour'] is None:
        raise SystemExit(f"{row['asset_id']} 身份阶段读到的输入不是本目录的特征或缺颜色")
    selections = base.read(row['setup_path'])['selections']
    blobs, seconds = [], []
    for _ in range(2):
        t0 = time.perf_counter()
        detail = {}
        rows_out, _signals, stats = ti.run_identity(frames, selections, P, grid, detail, reclaim=dict(lock['reclaim']['params']))
        blobs.append(tse.serialise([rows_out, detail, tse.strip_timing({'stats': stats})]))
        seconds.append(round(time.perf_counter() - t0, 1))
    out = VAL / 'identity' / f"{row['asset_id']}-{SIZE}-locked-row1.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open('xb') as stream:
        stream.write(blobs[0])
    entry = {'path': str(out), 'sha256': prep.digest(out), 'rerun_sha256': hashlib.sha256(blobs[1]).hexdigest(),
             'deterministic': blobs[0] == blobs[1], 'seconds_per_run': seconds, 'seconds_total': round(time.perf_counter() - started, 1),
             'config': f"{declared['config']} · {declared['reclaim']} · identity defaults = LOCK"}
    prep.log('identity-row1', row['asset_id'], sha256=entry['sha256'], deterministic=entry['deterministic'], seconds=seconds)
    return entry


def main():
    if OUT.exists():
        raise SystemExit(f'{OUT} 已存在，拒绝覆盖')
    lock, supplement, rows = check_inputs()
    for name in ('predictions', 'signals', 'determinism/predictions', 'determinism/signals', 'identity'):
        (VAL / name).mkdir(parents=True, exist_ok=True)
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=str(ROOT), capture_output=True, text=True).stdout.strip()
    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=3) as pool:
        tracked = dict(zip(ASSETS, pool.map(boxmot, [rows[a] for a in ASSETS])))
    boxmot_seconds = round(time.perf_counter() - started, 1)
    ids = {a: identity(rows[a], lock) for a in ASSETS}
    manifest = {
        'schema': 'choreostage-t1-validation-replay-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'git_head': head, 'lock_commit': lock['lock_commit'], 'supplement_sha256': tl.file_hashes(SUPPLEMENT)['sha256'],
        'note': '只记 SHA、耗时与确定性；不看、不统计、不报告任何输出内容',
        'boxmot_wall_seconds': boxmot_seconds,
        'assets': {a: {**tracked[a], 'identity_row1': ids[a]} for a in ASSETS},
        'summary': {
            'track_runs': sum(len(t['track']) for t in tracked.values()),
            'track_deterministic': sum(e['deterministic'] for t in tracked.values() for e in t['track'].values()),
            'signals_deterministic': sum(e['deterministic'] for t in tracked.values() for e in t['signals'].values()),
            'identity_deterministic': sum(e['deterministic'] for e in ids.values()), 'identity_runs': len(ids)}}
    with OUT.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=1)
        stream.write('\n')
    print(json.dumps(manifest['summary'], ensure_ascii=False))


if __name__ == '__main__':
    main()
