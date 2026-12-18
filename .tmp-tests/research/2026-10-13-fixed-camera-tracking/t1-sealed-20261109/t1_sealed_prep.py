"""封存集（studio-02 / 04 / 07 / 09 / 13）的输入准备，在 T2 锁定（c69ec91f）之后执行。边界与验证集准备相同：
只生成输入、只记耗时、数量（帧数）与 SHA；不看画面、不统计任何内容；身份阶段不跑（它要用锚点点击，真值之前没有输入）。
授权一律用封存集验收专用策略 tools/research/fixed-camera/SEALED_ACCEPTANCE_POLICY.json（SUITE_POLICY.json 不变、仍拒绝封存集）。

步骤（每段视频）：
  pilot-detect   prepare_pilot.py detect（640 候选检测，--no-frame-cache，WSL）
  pilot-track    prepare_pilot.py track（BoxMOT ByteTrack，得到 10 Hz 采样帧序号；annotation_only）
  annotation     标注用候选包：只留原始帧（按需读原片）与检测框（框 id 为帧内序号），去掉 tracklets / tracker_rows / pilot_config
  schedule       评估帧表 = 候选包的 10 Hz 采样帧
  detect-1280    runners/baseline_detector.py（复制自 t1-matrix-20261104/runners，只放宽 --asset 白名单）
  features-1280  runners/baseline_runner.py features（OSNet）
  colour-1280    锁定的 t1_colour.extract，输出到锁定代码读取的 t1-matrix-20261104/colour/<asset>-1280.npz（新文件）
  boxmot-1280    runners/baseline_runner.py track（ByteTrack 10 Hz，ROI off；空 selections 的 setup——封存集此时没有种子，输出全是原始短轨迹）

python t1_sealed_prep.py run
python t1_sealed_prep.py manifest
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
BASE = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking'
RUN = BASE / 't1-matrix-20261104'
SEAL = BASE / 't1-sealed-20261109'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
NODE = r'C:\Program Files\nodejs\node.exe'
ASSETS = ['studio-02', 'studio-04', 'studio-07', 'studio-09', 'studio-13']
SIZE = 1280
LOCK = threading.Lock()
PLAN = json.loads((RUN / 'PLAN.json').read_text(encoding='utf-8'))
PINS = PLAN['pins']
POLICY = FC / 'SEALED_ACCEPTANCE_POLICY.json'
CHOICES_OLD = 'choices=("studio-05", "studio-10", "studio-06", "studio-08", "case1", "case3")'
CHOICES_NEW = 'choices=("studio-05", "studio-10", "studio-06", "studio-08", "case1", "case3", "studio-02", "studio-04", "studio-07", "studio-09", "studio-13")'


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def wsl(path):
    text = str(path).replace('\\', '/')
    return '/mnt/' + text[0].lower() + text[2:]


def log(step, asset, **fields):
    rec = {'step': step, 'asset': asset, 'at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), **fields}
    with LOCK:
        with (SEAL / 'steps.jsonl').open('a', encoding='utf-8') as f:
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False), flush=True)


def run_command(step, asset, command, env=None):
    event = SEAL / 'commands' / f'{step}-{asset}-{time.strftime("%Y%m%d-%H%M%S")}-{uuid.uuid4().hex[:6]}.json'
    event.parent.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    subprocess.run([NODE, PINS['research_command_path'], str(event)] + command, cwd=str(ROOT), env=env, capture_output=True)
    result = json.loads(event.read_text(encoding='utf-8')) if event.exists() else {'exitCode': None}
    seconds = round(time.perf_counter() - started, 1)
    if result.get('exitCode') != 0:
        log(step, asset, status='failed', exit=result.get('exitCode'), event=event.name, seconds=seconds)
        raise RuntimeError(f'{step} {asset} failed; see {event}')
    return event, seconds


def prepare_runners():
    patch_path = SEAL / 'RUNNER_PATCH.json'
    if patch_path.exists():
        return json.loads(patch_path.read_text(encoding='utf-8'))
    dst = SEAL / 'runners'
    dst.mkdir(parents=True, exist_ok=True)
    patch = {}
    for name, expected in PLAN['runner_lock'].items():
        src = RUN / 'runners' / name
        if digest(src) != expected:
            raise ValueError(f'runner changed since PLAN: {name}')
        text = src.read_text(encoding='utf-8')
        (dst / name).write_text(text.replace(CHOICES_OLD, CHOICES_NEW), encoding='utf-8', newline='')
        patch[name] = {'source_sha256': expected, 'replacements': text.count(CHOICES_OLD), 'patched_sha256': digest(dst / name)}
    patch['_rule'] = {'old': CHOICES_OLD, 'new': CHOICES_NEW, 'note': '只放宽 --asset 白名单；解码、检测参数、特征与跟踪规则与 t1-matrix-20261104/runners 逐字节相同'}
    patch_path.write_text(json.dumps(patch, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    return patch


PILOT_OLD = "        candidates = frame['detections']\n"
PILOT_NEW = ("        candidates = [d for d in frame['detections'] if d['bbox'][2] > d['bbox'][0] and d['bbox'][3] > d['bbox'][1]]"
             "  # 封存集补丁：宽或高为 0 的框不送 ByteTrack（BoxMOT 拒收）\n")


def prepare_pilot_copy():
    """studio-07 / 09 的 640 候选检测里有宽或高为 0 的框，BoxMOT 25.0.0 拒收（AABB x2 > x1 且 y2 > y1）。
    不改仓库里的 prepare_pilot.py：复制一份到 runners/，只让 track 跳过这类框（检测 id 是帧内序号，保持不变；
    候选包与标注包里仍保留全部候选框）。前后 SHA 记在 PILOT_PATCH.json。"""
    dst = SEAL / 'runners' / 'prepare_pilot.py'
    rec = SEAL / 'PILOT_PATCH.json'
    if rec.exists():
        return dst
    src = FC / 'prepare_pilot.py'
    text = src.read_text(encoding='utf-8')
    if text.count(PILOT_OLD) != 1:
        raise ValueError('prepare_pilot.py 的补丁位置不唯一')
    dst.write_text(text.replace(PILOT_OLD, PILOT_NEW), encoding='utf-8', newline='')
    rec.write_text(json.dumps({'source': str(src), 'source_sha256': digest(src), 'patched': str(dst), 'patched_sha256': digest(dst),
                               'old': PILOT_OLD, 'new': PILOT_NEW, 'used_for': ['studio-07', 'studio-09'],
                               'note': 'studio-02 / 04 / 13 的 pilot-track 已用仓库原版跑成（没有这类框时两者输出相同）'},
                              ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    return dst


def pilot(asset):
    out = SEAL / 'pilots' / asset
    if not (out / 'FRAME_CANDIDATES.json').exists():
        if out.exists():
            raise ValueError(f'{out} exists without FRAME_CANDIDATES.json; inspect before rerun')
        out.parent.mkdir(parents=True, exist_ok=True)
        event, seconds = run_command('pilot-detect', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', PINS['detector_python_wsl'], '-B',
                                                             wsl(FC / 'prepare_pilot.py'), 'detect', '--policy', wsl(POLICY), '--asset', asset,
                                                             '--output', wsl(out), '--weights', wsl(PINS['weights_path']), '--no-frame-cache'])
        log('pilot-detect', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out / 'FRAME_CANDIDATES.json'))
    if not (out / 'BUNDLE.json').exists():
        script = prepare_pilot_copy()
        event, seconds = run_command('pilot-track', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', 'env', f'PYTHONPATH={wsl(FC)}',
                                                            PINS['tracker_python_wsl'], '-B', wsl(script), 'track', '--policy', wsl(POLICY),
                                                            '--asset', asset, '--output', wsl(out), '--no-frame-cache'])
        log('pilot-track', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out / 'BUNDLE.json'))
    return out / 'BUNDLE.json'


def annotation_bundle(asset, bundle_path):
    out = SEAL / 'annotation' / asset / 'BUNDLE.json'
    if out.exists():
        return out
    bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
    drop = ('tracklets', 'tracker_rows', 'pilot_config', 'tracking_seconds')
    clean = {k: v for k, v in bundle.items() if k not in drop}
    for f in clean['frames']:
        if set(f) - {'index', 'pts', 'detector_ran', 'detection_cap_reached', 'detections'}:
            raise ValueError('unexpected frame fields')
        for d in f['detections']:
            if set(d) - {'id', 'bbox', 'score', 'class_id', 'keypoints'}:
                raise ValueError('unexpected detection fields')
    banned = ('track_id', 'tracklets', 'tracker_rows', 'tracker_id', 'dancer_id', 'pilot_config')

    def keys(o):
        if isinstance(o, dict):
            for k, v in o.items():
                yield k
                yield from keys(v)
        elif isinstance(o, list):
            for v in o:
                yield from keys(v)
    found = {k for k in keys(clean) if k in banned or k.startswith('chain')}
    if found:
        raise ValueError(f'annotation bundle still contains keys {sorted(found)}')
    clean['annotation_bundle'] = {'derived_from_sha256': digest(bundle_path), 'dropped_fields': list(drop),
                                  'note': '给用户标封存集真值用：只含原始帧（按需读原片，不落盘画面）与检测框（框 id 为帧内序号）；不含任何 track id、链 id 或舞者编号'}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(clean, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8', newline='\n')
    log('annotation', asset, status='done', output_sha256=digest(out), derived_from_sha256=digest(bundle_path))
    return out


def schedule(asset, bundle_path):
    out = SEAL / 'controls' / f'{asset}-schedule.json'
    if out.exists():
        return out
    bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
    pts = {frame['index']: frame['pts'] for frame in bundle['frames']}
    value = {'asset_id': asset, 'source_sha256': bundle['source_sha256'],
             'frames': [{'frame_index': int(i), 'pts': pts[i]} for i in bundle['pilot_config']['sampled_source_indices']]}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    log('schedule', asset, status='done', output_sha256=digest(out), frames=len(value['frames']))
    return out


def empty_setup(asset, bundle_path):
    out = SEAL / 'controls' / f'{asset}-setup-empty.json'
    if not out.exists():
        bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
        out.write_text(json.dumps({'asset_id': asset, 'source_sha256': bundle['source_sha256'], 'selections': []}, ensure_ascii=False, indent=1) + '\n',
                       encoding='utf-8', newline='\n')
    return out


def detect(asset, bundle_path):
    out = SEAL / 'detections' / f'{asset}-{SIZE}.json'
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    event, seconds = run_command('detect-1280', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', PINS['detector_python_wsl'], '-B',
                                                        wsl(SEAL / 'runners' / 'baseline_detector.py'),
                                                        '--policy', str(POLICY), '--policy-sha256', digest(POLICY), '--policy-code-sha256', PINS['policy_code_sha256'],
                                                        '--bundle', str(bundle_path), '--bundle-sha256', digest(bundle_path),
                                                        '--config', PINS['config_path'], '--weights', PINS['weights_path'],
                                                        '--output', str(out), '--asset', asset, '--imgsz', str(SIZE)])
    log('detect-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def features(asset, det):
    out = SEAL / 'features' / f'{asset}-{SIZE}.json'
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env['PYTHONPATH'] = f"{BASE / 'runtime' / 'windows-video-reader'};{SEAL / 'runners'}"
    env['PYTHONIOENCODING'] = 'utf-8'
    event, seconds = run_command('features-1280', asset, [PINS['features_python_windows'], '-B', '-X', 'utf8', str(SEAL / 'runners' / 'baseline_runner.py'), 'features',
                                                          '--policy', str(POLICY), '--policy-sha256', digest(POLICY), '--policy-code-sha256', PINS['policy_code_sha256'],
                                                          '--input', str(det), '--input-sha256', digest(det),
                                                          '--config', PINS['config_path'], '--raw-observations', PINS['raw_observations_path'],
                                                          '--loader', PINS['loader_path'], '--crop-module', PINS['crop_module_path'],
                                                          '--output', str(out), '--asset', asset], env=env)
    log('features-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def colour(asset, feat):
    out = RUN / 'colour' / f'{asset}-{SIZE}.npz'
    if out.exists():
        return out
    env = dict(os.environ)
    env['PYTHONPATH'] = str(BASE / 'runtime' / 'windows-video-reader')
    env['PYTHONIOENCODING'] = 'utf-8'
    # 锁定的 t1_colour 在 source_capture 里写死读 SUITE_POLICY.json（仍拒绝封存集）；子进程里只把这一次读取换成验收专用策略，
    # 与 detections_file 的替换同一做法，锁定代码不改
    code = ("import sys, json, numpy as np; sys.path.insert(0, r'%s'); import t1_colour as tc; from pathlib import Path\n"
            "tc.detections_file = lambda asset, size: (Path(r'%s'), None)\n"
            "_read = tc.P.read_json\n"
            "tc.P.read_json = lambda p: _read(r'%s') if Path(p).name == 'SUITE_POLICY.json' else _read(p)\n"
            "frame, det, hist, valid = tc.extract('%s', %d)\n"
            "out = Path(r'%s')\n"
            "with out.open('xb') as f: np.savez_compressed(f, frame=frame, det=det, hist=hist, valid=valid)\n") % (RUN, feat, POLICY, asset, SIZE, out)
    event, seconds = run_command('colour-1280', asset, [PINS['features_python_windows'], '-B', '-X', 'utf8', '-c', code], env=env)
    log('colour-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def boxmot(asset, det, setup, sched):
    out = SEAL / 'predictions' / f'{asset}-{SIZE}-10-bytetrack-roi-off.json'
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    event, seconds = run_command('boxmot-1280', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', PINS['tracker_python_wsl'], '-B',
                                                        wsl(SEAL / 'runners' / 'baseline_runner.py'), 'track',
                                                        '--input', str(det), '--input-sha256', digest(det), '--setup', str(setup), '--setup-sha256', digest(setup),
                                                        '--schedule', str(sched), '--schedule-sha256', digest(sched),
                                                        '--output', str(out), '--tracker', 'bytetrack', '--hz', '10', '--roi', 'off'])
    log('boxmot-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def pipeline(asset):
    try:
        bundle = pilot(asset)
        annotation_bundle(asset, bundle)
        sched = schedule(asset, bundle)
        setup = empty_setup(asset, bundle)
        det = detect(asset, bundle)
        feat = features(asset, det)
        colour(asset, feat)
        boxmot(asset, det, setup, sched)
        return f'{asset} ok'
    except Exception as error:  # noqa: BLE001
        log('pipeline', asset, status='failed', error=str(error))
        return f'{asset} FAILED {error}'


def manifest():
    steps = [json.loads(line) for line in (SEAL / 'steps.jsonl').read_text(encoding='utf-8').splitlines() if line.strip()]
    t2 = json.loads((RUN / 'analysis' / 'sealed-acceptance' / 'T2_LOCK.json').read_text(encoding='utf-8'))
    out = {'schema': 'choreostage-t1-sealed-prep-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 't2_lock_commit': t2['lock_commit'],
           'policy': {'path': str(POLICY), 'sha256': digest(POLICY)}, 'pins': PINS,
           'runner_patch': json.loads((SEAL / 'RUNNER_PATCH.json').read_text(encoding='utf-8')), 'assets': {}}
    for a in ASSETS:
        rows = [s for s in steps if s['asset'] == a and s.get('status') == 'done']
        files = {'pilot_frame_candidates': SEAL / 'pilots' / a / 'FRAME_CANDIDATES.json', 'pilot_bundle': SEAL / 'pilots' / a / 'BUNDLE.json',
                 'annotation_bundle': SEAL / 'annotation' / a / 'BUNDLE.json', 'schedule': SEAL / 'controls' / f'{a}-schedule.json',
                 'setup_empty': SEAL / 'controls' / f'{a}-setup-empty.json', 'detections_1280': SEAL / 'detections' / f'{a}-{SIZE}.json',
                 'features_1280': SEAL / 'features' / f'{a}-{SIZE}.json', 'colour_1280': RUN / 'colour' / f'{a}-{SIZE}.npz',
                 'boxmot_1280_bytetrack_10hz': SEAL / 'predictions' / f'{a}-{SIZE}-10-bytetrack-roi-off.json'}
        sched = SEAL / 'controls' / f'{a}-schedule.json'
        out['assets'][a] = {'files': {k: {'path': str(p), 'sha256': digest(p) if p.exists() else None} for k, p in files.items()},
                            'schedule_frames': len(json.loads(sched.read_text(encoding='utf-8'))['frames']) if sched.exists() else None,
                            'steps': {s['step']: {k: s[k] for k in ('seconds', 'event', 'at') if k in s} for s in rows}}
    (SEAL / 'SEALED_PREP.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({a: {k: (v['sha256'] or 'missing')[:12] for k, v in x['files'].items()} for a, x in out['assets'].items()}, ensure_ascii=False, indent=1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['run', 'manifest'])
    ap.add_argument('--assets', default=','.join(ASSETS))
    ap.add_argument('--workers', type=int, default=3)
    args = ap.parse_args()
    if args.mode == 'manifest':
        return manifest()
    t2 = json.loads((RUN / 'analysis' / 'sealed-acceptance' / 'T2_LOCK.json').read_text(encoding='utf-8'))
    if not t2.get('lock_commit'):
        raise SystemExit('T2 尚未锁定，拒绝处理封存集')
    sys.path.insert(0, str(RUN))
    import t2_lock
    if t2_lock.verify(t2):
        raise SystemExit('与 T2_LOCK 不一致，拒绝处理封存集')
    SEAL.mkdir(parents=True, exist_ok=True)
    prepare_runners()
    wanted = [a for a in args.assets.split(',') if a in ASSETS]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        print(json.dumps(list(pool.map(pipeline, wanted)), ensure_ascii=False))


if __name__ == '__main__':
    main()
