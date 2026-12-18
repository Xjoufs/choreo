"""验证集（studio-01 / 03 / 11）的输入准备，在 T1 锁定（d7d81ede）之后执行。只生成输入，不跑身份阶段、不评分、不读真值（真值还不存在）。

步骤（每段视频）：
  pilot-detect   tools/research/fixed-camera/prepare_pilot.py detect（640 候选检测，--no-frame-cache，WSL）
  pilot-track    prepare_pilot.py track（BoxMOT ByteTrack，得到 10 Hz 采样帧序号；annotation_only）
  annotation     给用户标真值用的候选包：只留原始帧（按需读原片）与检测框，去掉 tracklets / tracker_rows / pilot_config（BoxMOT 的 track id）
  schedule       评估帧表 = 候选包的 10 Hz 采样帧（与 t1_setup.schedule_for 同一规则）
  detect-1280    T1 检测（runners/baseline_detector.py，复制自 t1-matrix-20261104/runners，只放宽 --asset 白名单）
  features-1280  OSNet 外观特征（runners/baseline_runner.py features，同上）
  colour-1280    关键点分区颜色描述子：调用锁定的 t1_colour.extract，只把「去哪找检测文件」指到本目录的 features/；
                 输出写到锁定代码读取的位置 t1-matrix-20261104/colour/<asset>-1280.npz（新文件，不覆盖任何已有文件）
记录：每步命令事件（commands/）、起止时间、耗时、输出 SHA-256 → VALIDATION_PREP.json。不统计、不报告任何输出内容。

python t1_validation_prep.py run --assets studio-01,studio-03,studio-11
python t1_validation_prep.py manifest
"""
import argparse
import hashlib
import json
import os
import shutil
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
VAL = BASE / 't1-validation-20261108'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
NODE = r'C:\Program Files\nodejs\node.exe'
ASSETS = ['studio-01', 'studio-03', 'studio-11']
SIZE = 1280
LOCK = threading.Lock()
PLAN = json.loads((RUN / 'PLAN.json').read_text(encoding='utf-8'))
PINS = PLAN['pins']
BOXMOT_PY = '/mnt/c/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/research/2026-10-13-fixed-camera-tracking/runtime/boxmot-venv/bin/python'
WIDEN = ('choices=("studio-05", "studio-10", "studio-06", "studio-08", "case1", "case3")',
         'choices=("studio-05", "studio-10", "studio-06", "studio-08", "case1", "case3", "studio-01", "studio-03", "studio-11")')


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def wsl(path):
    text = str(path).replace('\\', '/')
    return '/mnt/' + text[0].lower() + text[2:]


def log(step, asset, **fields):
    rec = {'step': step, 'asset': asset, 'at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), **fields}
    with LOCK:
        with (VAL / 'steps.jsonl').open('a', encoding='utf-8') as f:
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False), flush=True)


def run_command(step, asset, command, env=None):
    event = VAL / 'commands' / f'{step}-{asset}-{time.strftime("%Y%m%d-%H%M%S")}-{uuid.uuid4().hex[:6]}.json'
    started = time.perf_counter()
    subprocess.run([NODE, PINS['research_command_path'], str(event)] + command, cwd=str(ROOT), env=env, capture_output=True)
    result = json.loads(event.read_text(encoding='utf-8')) if event.exists() else {'exitCode': None}
    seconds = round(time.perf_counter() - started, 1)
    if result.get('exitCode') != 0:
        log(step, asset, status='failed', exit=result.get('exitCode'), event=event.name, seconds=seconds)
        raise RuntimeError(f'{step} {asset} failed; see {event}')
    return event, seconds


def prepare_runners():
    """复制 t1-matrix 的运行器，只放宽 baseline_detector.py / baseline_runner.py 的 --asset 白名单；记录前后 SHA。"""
    dst = VAL / 'runners'
    if (VAL / 'RUNNER_PATCH.json').exists():
        return json.loads((VAL / 'RUNNER_PATCH.json').read_text(encoding='utf-8'))
    dst.mkdir(parents=True, exist_ok=True)
    patch = {}
    for name, expected in PLAN['runner_lock'].items():
        src = RUN / 'runners' / name
        if digest(src) != expected:
            raise ValueError(f'runner changed since PLAN: {name}')
        text = src.read_text(encoding='utf-8')
        count = text.count(WIDEN[0])
        (dst / name).write_text(text.replace(WIDEN[0], WIDEN[1]), encoding='utf-8', newline='')
        patch[name] = {'source_sha256': expected, 'replacements': count, 'patched_sha256': digest(dst / name)}
    patch['_rule'] = {'old': WIDEN[0], 'new': WIDEN[1], 'note': '只放宽 --asset 白名单；解码、检测参数、特征与跟踪规则与 t1-matrix-20261104/runners 逐字节相同'}
    (VAL / 'RUNNER_PATCH.json').write_text(json.dumps(patch, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    return patch


def pilot(asset):
    out = VAL / 'pilots' / asset
    if not (out / 'FRAME_CANDIDATES.json').exists():
        if out.exists():
            raise ValueError(f'{out} exists without FRAME_CANDIDATES.json; inspect before rerun')
        out.parent.mkdir(parents=True, exist_ok=True)
        event, seconds = run_command('pilot-detect', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', PINS['detector_python_wsl'], '-B',
                                                             wsl(FC / 'prepare_pilot.py'), 'detect', '--policy', wsl(PINS['policy_path']),
                                                             '--asset', asset, '--output', wsl(out), '--weights', wsl(PINS['weights_path']),
                                                             '--no-frame-cache'])
        log('pilot-detect', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out / 'FRAME_CANDIDATES.json'))
    if not (out / 'BUNDLE.json').exists():
        event, seconds = run_command('pilot-track', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', BOXMOT_PY, '-B', wsl(FC / 'prepare_pilot.py'),
                                                            'track', '--policy', wsl(PINS['policy_path']), '--asset', asset, '--output', wsl(out),
                                                            '--no-frame-cache'])
        log('pilot-track', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out / 'BUNDLE.json'))
    return out / 'BUNDLE.json'


def annotation_bundle(asset, bundle_path):
    out = VAL / 'annotation' / asset / 'BUNDLE.json'
    if out.exists():
        return out
    bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
    drop = ('tracklets', 'tracker_rows', 'pilot_config', 'tracking_seconds')
    clean = {k: v for k, v in bundle.items() if k not in drop}
    for f in clean['frames']:
        extra = set(f) - {'index', 'pts', 'detector_ran', 'detection_cap_reached', 'detections'}
        if extra:
            raise ValueError(f'unexpected frame fields {extra}')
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
                                  'note': '给用户标真值用：只含原始帧（按需读原片，不落盘画面）与检测框；不含任何 track id、链 id 或舞者编号'}
    text = json.dumps(clean, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text + '\n', encoding='utf-8', newline='\n')
    log('annotation', asset, status='done', output_sha256=digest(out), derived_from_sha256=digest(bundle_path))
    return out


def schedule(asset, bundle_path):
    out = VAL / 'controls' / f'{asset}-schedule.json'
    if out.exists():
        return out
    bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
    pts = {frame['index']: frame['pts'] for frame in bundle['frames']}
    value = {'asset_id': asset, 'source_sha256': bundle['source_sha256'],
             'frames': [{'frame_index': int(i), 'pts': pts[i]} for i in bundle['pilot_config']['sampled_source_indices']]}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(value, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    log('schedule', asset, status='done', output_sha256=digest(out))
    return out


def detect(asset, bundle_path):
    out = VAL / 'detections' / f'{asset}-{SIZE}.json'
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    event, seconds = run_command('detect-1280', asset, ['wsl.exe', '-d', PINS['wsl_distro'], '--exec', PINS['detector_python_wsl'], '-B',
                                                        wsl(VAL / 'runners' / 'baseline_detector.py'),
                                                        '--policy', PINS['policy_path'], '--policy-sha256', PINS['policy_sha256'],
                                                        '--policy-code-sha256', PINS['policy_code_sha256'],
                                                        '--bundle', str(bundle_path), '--bundle-sha256', digest(bundle_path),
                                                        '--config', PINS['config_path'], '--weights', PINS['weights_path'],
                                                        '--output', str(out), '--asset', asset, '--imgsz', str(SIZE)])
    log('detect-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def features(asset, det):
    out = VAL / 'features' / f'{asset}-{SIZE}.json'
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env['PYTHONPATH'] = f"{BASE / 'runtime' / 'windows-video-reader'};{VAL / 'runners'}"
    env['PYTHONIOENCODING'] = 'utf-8'
    event, seconds = run_command('features-1280', asset, [PINS['features_python_windows'], '-B', '-X', 'utf8', str(VAL / 'runners' / 'baseline_runner.py'), 'features',
                                                          '--policy', PINS['policy_path'], '--policy-sha256', PINS['policy_sha256'],
                                                          '--policy-code-sha256', PINS['policy_code_sha256'],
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
    code = ("import sys, json, numpy as np; sys.path.insert(0, r'%s'); import t1_colour as tc; from pathlib import Path\n"
            "tc.detections_file = lambda asset, size: (Path(r'%s'), None)\n"
            "frame, det, hist, valid = tc.extract('%s', %d)\n"
            "out = Path(r'%s')\n"
            "with out.open('xb') as f: np.savez_compressed(f, frame=frame, det=det, hist=hist, valid=valid)\n") % (RUN, feat, asset, SIZE, out)
    event, seconds = run_command('colour-1280', asset, [PINS['features_python_windows'], '-B', '-X', 'utf8', '-c', code], env=env)
    log('colour-1280', asset, status='done', seconds=seconds, event=event.name, output_sha256=digest(out))
    return out


def pipeline(asset):
    try:
        bundle = pilot(asset)
        annotation_bundle(asset, bundle)
        schedule(asset, bundle)
        det = detect(asset, bundle)
        feat = features(asset, det)
        colour(asset, feat)
        return f'{asset} ok'
    except Exception as error:  # noqa: BLE001
        log('pipeline', asset, status='failed', error=str(error))
        return f'{asset} FAILED {error}'


def manifest():
    steps = [json.loads(line) for line in (VAL / 'steps.jsonl').read_text(encoding='utf-8').splitlines() if line.strip()]
    out = {'schema': 'choreostage-t1-validation-prep-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
           'lock_commit': json.loads((RUN / 'analysis' / 'lock' / 'T1_LOCK.json').read_text(encoding='utf-8'))['lock_commit'],
           'pins': PINS, 'boxmot_python_wsl': BOXMOT_PY, 'runner_patch': json.loads((VAL / 'RUNNER_PATCH.json').read_text(encoding='utf-8')),
           'assets': {}}
    for a in ASSETS:
        rows = [s for s in steps if s['asset'] == a and s.get('status') == 'done']
        files = {'pilot_frame_candidates': VAL / 'pilots' / a / 'FRAME_CANDIDATES.json', 'pilot_bundle': VAL / 'pilots' / a / 'BUNDLE.json',
                 'annotation_bundle': VAL / 'annotation' / a / 'BUNDLE.json', 'schedule': VAL / 'controls' / f'{a}-schedule.json',
                 'detections_1280': VAL / 'detections' / f'{a}-{SIZE}.json', 'features_1280': VAL / 'features' / f'{a}-{SIZE}.json',
                 'colour_1280': RUN / 'colour' / f'{a}-{SIZE}.npz'}
        out['assets'][a] = {'files': {k: {'path': str(p), 'sha256': digest(p) if p.exists() else None} for k, p in files.items()},
                            'steps': {s['step']: {k: s[k] for k in ('seconds', 'event', 'at') if k in s} for s in rows}}
    (VAL / 'VALIDATION_PREP.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({a: {k: (v['sha256'] or 'missing')[:12] for k, v in x['files'].items()} for a, x in out['assets'].items()}, ensure_ascii=False, indent=1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['run', 'manifest'])
    ap.add_argument('--assets', default=','.join(ASSETS))
    ap.add_argument('--workers', type=int, default=3)
    args = ap.parse_args()
    if args.mode == 'manifest':
        return manifest()
    lock = json.loads((RUN / 'analysis' / 'lock' / 'T1_LOCK.json').read_text(encoding='utf-8'))
    if not lock.get('lock_commit'):
        raise SystemExit('T1 尚未锁定，拒绝处理验证集')
    VAL.mkdir(parents=True, exist_ok=True)
    prepare_runners()
    wanted = [a for a in args.assets.split(',') if a in ASSETS]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        print(json.dumps(list(pool.map(pipeline, wanted)), ensure_ascii=False))


if __name__ == '__main__':
    main()
