"""Policy-driven local annotation library; metadata never grants media access."""
import argparse
import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

from bundle_io import load_bundle
from continuation import SIDECAR, load_appearance
from policy import authorize_asset, digest, read_json


def frozen_truths(base):
    path = Path(base)/'GROUND_TRUTH_REGISTRY.json'
    records = read_json(path).get('formalTruth', {}) if path.exists() else {}
    for record in records.values():
        if not Path(record['path']).is_file() or digest(record['path']) != record['sha256']:
            raise ValueError('正式真值哈希不符；请保留现有文件，核对登记版本后再继续。')
    return records


def catalog(policy, base):
    base = Path(base)
    frozen = frozen_truths(base)
    order = list(dict.fromkeys(policy['annotation'].get('studioOrder', []) + policy['fixedCameraScope']['developmentIds']))
    result = []
    for asset in order:
        try:
            row = authorize_asset(policy, asset, 'annotation')
        except ValueError:
            continue
        bundle = base/(asset+'-pilot')/'BUNDLE.json'
        ready = bundle.exists() and bundle.with_name(SIDECAR).exists()
        state = 'frozen' if frozen.get(asset, {}).get('status') == 'ACCEPTED_FOR_BASELINE' else 'ready' if ready else 'unprepared'
        result.append(dict(id=asset, k=row.get('declaredK', row.get('declaredDancers')), state=state,
                           bundle=str(bundle), note=row.get('scenarioNote', row.get('declaredScenario', ''))))
    return result


def recommended_asset(rows):
    return next((row['id'] for row in rows if row['state'] != 'frozen'), rows[0]['id'] if rows else None)


def wsl_path(value):
    text = str(value).replace('\\', '/')
    return '/mnt/'+text[0].lower()+text[2:] if len(text) > 2 and text[1:3] == ':/' else text


def candidate_command(template, asset, policy_path, output):
    command = list(template)
    for flag, value in [('--asset', asset), ('--policy', wsl_path(policy_path)), ('--output', wsl_path(output))]:
        command[command.index(flag)+1] = value
    if '--no-frame-cache' not in command:
        command.append('--no-frame-cache')
    return command


def run_command(command, event_path, runner, progress):
    process = subprocess.Popen(['node', str(runner), str(event_path), *command], stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
                               creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    for line in process.stdout:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get('event') == 'candidate_frame':
            progress(f'正在检测：原始帧 {event["frame"]} / {event["total"]}；只在 10 Hz 帧运行检测。')
        elif event.get('event') == 'annotation_appearance_batch':
            progress(f'正在计算 OSNet 外观：已处理 {event["total"]} 个候选框。')
    if process.wait() != 0:
        raise ValueError(f'准备失败，未覆盖已有数据。请查看执行日志：{event_path}')


def prepare_asset(policy_path, base, asset, progress=lambda text: None):
    policy_path, base = Path(policy_path).resolve(), Path(base).resolve()
    policy = read_json(policy_path)
    authorize_asset(policy, asset, 'annotation')
    output = base/(asset+'-pilot')
    if output.parent != base:
        raise ValueError('Invalid asset output path')
    lock = base/(asset+'.preparing.lock')
    try:
        with lock.open('x') as stream:
            stream.write(str(os.getpid()))
    except FileExistsError:
        raise ValueError('该视频正在准备；请等待原任务完成，不要重复启动。') from None
    try:
        command_dir = base/'commands'/('prepare-'+asset+'-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
        command_dir.mkdir(parents=True, exist_ok=False)
        runner = policy_path.parent.parent/'research-command.mjs'
        bundle = output/'BUNDLE.json'
        for mode, template_name, expected in [
                ('detect', 'studio-05-dense-detect.json', output/'FRAME_CANDIDATES.json'),
                ('track', 'studio-05-bytetrack.json', bundle)]:
            if expected.exists() or bundle.exists():
                continue
            if mode == 'detect' and output.exists():
                raise ValueError(f'上次检测未完成，原目录已保留。请先检查日志和目录：{output}')
            template = read_json(base/'commands'/template_name)
            if template.get('exitCode') != 0:
                raise ValueError('既有运行模板未成功；请核对研究运行记录。')
            progress('正在校验原片和 YOLO 权重，生成 640 / 10 Hz 候选…' if mode == 'detect' else '正在生成 ByteTrack 短轨迹…')
            run_command(candidate_command(template['command'], asset, policy_path, output), command_dir/(mode+'.json'), runner, progress)
        load_bundle(bundle, policy_path)
        if not bundle.with_name(SIDECAR).exists():
            progress('正在校验 OSNet 权重并计算自动延续所需的外观特征…')
            python = str(Path(sys.executable).with_name('python.exe')) if os.name == 'nt' else sys.executable
            run_command([python, '-B', '-X', 'utf8', str(policy_path.with_name('prepare_appearance.py')),
                         '--bundle', str(bundle), '--policy', str(policy_path), '--bundle-sha256', digest(bundle)],
                        command_dir/'appearance.json', runner, progress)
        load_appearance(bundle, digest(bundle))
        progress('候选包已准备，可开始人工选人；没有自动生成真值。')
        return bundle
    finally:
        lock.unlink()


def latest_annotation(bundle_path):
    bundle_path = Path(bundle_path)
    bundle, bundle_hash = read_json(bundle_path), digest(bundle_path)
    for path in sorted((bundle_path.parent/'user-annotations').glob('*.json'), key=lambda p:p.stat().st_mtime_ns, reverse=True):
        value = read_json(path)
        if ('DEMO' not in value.get('status', '') and value.get('schema') in
                ('fixed-camera-human-session-v1', 'fixed-camera-human-truth-v1', 'fixed-camera-human-truth-v2')
                and value.get('asset_id') == bundle['asset_id'] and value.get('source_sha256') == bundle['source_sha256']
                and value.get('bundle_sha256') == bundle_hash):
            return path
    return None


def resume_annotation(bundle_path, base):
    frozen = frozen_truths(base).get(read_json(bundle_path)['asset_id'])
    draft = latest_annotation(bundle_path)
    if not frozen:
        return draft
    formal = Path(frozen['path'])
    return draft if draft and draft.stat().st_mtime_ns > formal.stat().st_mtime_ns else formal


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--policy', required=True)
    parser.add_argument('--base', required=True)
    parser.add_argument('--prepare', required=True)
    args = parser.parse_args()
    result = prepare_asset(args.policy, args.base, args.prepare, lambda text: print(text, flush=True))
    print(json.dumps({'event': 'annotation_ready', 'asset': args.prepare, 'bundle': str(result), 'sha256': digest(result)}))
