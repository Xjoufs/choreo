"""Development-only extraction using the frozen ten-hour detector and crop code."""
import argparse
import hashlib
import importlib.util
import json
import math
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


LEGACY = Path('C:/Users/zhou_/.codex/worktrees/2842/Visualizing Dance Choreography/.tmp-tests/ten-hour-evaluation-20261007')
REID = Path('C:/Users/zhou_/.codex/worktrees/51e2/Visualizing Dance Choreography/.tmp-tests/mainline-20261007/reid-runtime')


def digest(file):
    value = hashlib.sha256()
    with Path(file).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def read(file):
    return json.loads(Path(file).read_text(encoding='utf-8-sig'))


def write(file, value):
    file = Path(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')
    assert read(file) == value


def authorize_case(policy, case_id):
    if case_id not in policy['developmentCases'] or case_id in policy['sealedCases']:
        raise ValueError('Only explicit development partitions may enter extraction')
    found = [row for row in policy['cases'] if row['id'] == case_id]
    if len(found) != 1 or found[0]['partition'] != 'development':
        raise ValueError('A unique development case policy entry is required')
    item = found[0]
    if Path(item['file']).name != item['file'] or '/' in item['file'] or '\\' in item['file']:
        raise ValueError('Case source must be a direct child of the authorized directory')
    return item


def posix(file):
    value = str(Path(file).resolve()).replace('\\', '/')
    return '/mnt/' + value[0].lower() + value[2:]


def decode_text(value):
    if value.startswith(b'w\x00s\x00') and b'\r\x00\n\x00' in value:
        warning, remaining = value.split(b'\r\x00\n\x00', 1)
        return warning.decode('utf-16-le', errors='replace') + '\r\n' + remaining.decode('utf-8', errors='replace')
    return value.decode('utf-8', errors='replace')


def command_event(directory, name, command):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    event_path = directory / (name + '.command.json')
    attempt = 1
    original_name = name
    while event_path.exists():
        attempt += 1
        name = original_name + '-attempt-' + str(attempt)
        event_path = directory / (name + '.command.json')
    started = datetime.now(timezone.utc).isoformat()
    stdout, stderr, exit_code, error, pid = b'', b'', None, None, None
    try:
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        pid = process.pid
        stdout, stderr = process.communicate()
        exit_code = process.returncode
    except OSError as exception:
        error = dict(type=type(exception).__name__, message=str(exception))
    stdout_path, stderr_path = directory / (name + '.stdout.log'), directory / (name + '.stderr.log')
    stdout_path.write_bytes(stdout)
    stderr_path.write_bytes(stderr)
    event = dict(event='command_execution', command=command, startedAt=started,
                 endedAt=datetime.now(timezone.utc).isoformat(), exitCode=exit_code, error=error, pid=pid,
                 stdoutPath=str(stdout_path), stderrPath=str(stderr_path),
                 stdoutSHA256=digest(stdout_path), stderrSHA256=digest(stderr_path),
                 stdout=decode_text(stdout), stderr=decode_text(stderr),
                 producerPath=str(Path(__file__).resolve()), producerSHA256=digest(__file__))
    write(event_path, event)
    print(json.dumps(dict(event='command_execution', name=name, exitCode=exit_code,
                         eventPath=str(event_path))), flush=True)
    if error is not None or exit_code != 0:
        raise RuntimeError('Observed command exit ' + str(exit_code) + ': ' + str(event_path))
    return event


def parse_showinfo(text):
    base = re.search(r'config in time_base:\s*(\d+)/(\d+)', text)
    if not base or int(base[1]) != 1:
        raise ValueError('Actual decoder 1/N time base is required')
    scale = int(base[2])
    pattern = r'n:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:[^\s]+.*?s:(\d+)x(\d+)'
    rows = []
    for match in re.finditer(pattern, text):
        index, pts, width, height = map(int, match.groups())
        if index != len(rows):
            raise ValueError('Decoded observation indexes must be contiguous')
        rows.append(dict(frameIndex=index, timestamp=pts / scale, sourceTimestamp=pts / scale,
                         sourcePTS=pts, sourceTimeScale=scale, imageSize=dict(width=width, height=height)))
    if not rows:
        raise ValueError('No actual source timestamp observations')
    return rows


def validate_detector(config):
    detector = config['extraction']['detector']
    expected = dict(imgsz=640, rect=False, confidence=0.25, end2end=True, maxDet=300, ultralytics='8.4.104')
    for key, value in expected.items():
        if detector[key] != value:
            raise ValueError('Frozen legacy detector parameter differs: ' + key)
    weights = LEGACY / 'yolo-runtime/yolo26s-pose.github.pt'
    if digest(LEGACY / 'infer-yolo.py') != detector['scriptSHA256']:
        raise ValueError('Frozen detector implementation changed')
    if digest(weights) != detector['modelSHA256']:
        raise ValueError('Detector model differs from frozen configuration')


def run_detector(manifest_path, output, directory):
    command = ['C:/WINDOWS/system32/wsl.exe', '-d', 'Ubuntu-24.04', '--exec',
               '/usr/bin/env', 'YOLO_CONFIG_DIR=' + posix(Path(directory) / 'ultralytics-config'),
               posix(LEGACY / 'model-runtime/venv/bin/python'), '-B', posix(LEGACY / 'infer-yolo.py'),
               '--manifest', posix(manifest_path), '--weights', posix(LEGACY / 'yolo-runtime/yolo26s-pose.github.pt'),
               '--output', posix(output)]
    command_event(directory, 'yolo', command)
    return read(output)


def first_frame(args, policy, case_id, config_sha):
    from PIL import Image
    item = authorize_case(policy, case_id)
    source = Path(policy['authorizedCaseDirectory']) / item['file']
    source_hash = digest(source)
    image_path = args.output / 'setup' / (case_id + '-first-frame.png')
    extraction = read(args.output / 'setup/first-frames-command-events.json')
    evidence = [row for row in extraction['rows'] if row['id'] == case_id and row['exitCode'] == 0]
    if len(evidence) != 1 or evidence[0]['sourceSHA256'] != source_hash or digest(image_path) != evidence[0]['outputSHA256']:
        raise ValueError('First frame must match the already observed source extraction')
    with Image.open(image_path) as image:
        width, height = image.size
    directory = args.output / case_id / 'first-frame'
    manifest = dict(sourcePath=str(source), sourceSHA256=source_hash,
                    configSHA256=config_sha, frames=[dict(frameIndex=0, timestamp=0,
                    imageSize=dict(width=width, height=height), imagePath=str(image_path), frameSHA256=digest(image_path))])
    manifest_path, output_path = directory / 'manifest.json', directory / 'DETECTIONS.json'
    if output_path.exists():
        raise ValueError('Retain the existing detector output; do not rerun silently')
    write(manifest_path, manifest)
    result = run_detector(manifest_path, output_path, directory)
    assert digest(source) == source_hash
    boxes = [dict(detectionIndex=d['detectionIndex'], bbox=d['bbox'], confidence=d['confidence'],
                  center=dict(x=(d['bbox']['x1'] + d['bbox']['x2']) / 2, y=(d['bbox']['y1'] + d['bbox']['y2']) / 2))
             for d in result['frames'][0]['detections']]
    summary = dict(caseId=case_id, source='observed', firstSelectionSource='user-confirmed-pending-box-mapping',
                   imagePath=str(image_path), imageSize=dict(width=width, height=height), boxes=boxes,
                   detectorOutput=str(output_path), detectorSHA256=digest(output_path),
                   sourcePath=str(source), sourceSHA256=source_hash, configSHA256=config_sha)
    write(directory / 'BOXES_FOR_USER_SELECTION.json', summary)
    print(json.dumps(summary), flush=True)


def decode_and_detect(args, policy, config, case_id, config_sha):
    from PIL import Image
    item = authorize_case(policy, case_id)
    source = Path(policy['authorizedCaseDirectory']) / item['file']
    source_hash = digest(source)
    directory = args.output / case_id
    completed = directory / 'DETECT_RESULT.json'
    if completed.exists():
        report = read(completed)
        if report['sourceSHA256'] != source_hash or report['configSHA256'] != config_sha:
            raise ValueError('Completed detection uses different source/config; retain existing evidence')
        assert digest(report['manifestPath']) == report['manifestSHA256']
        assert digest(report['detectionsPath']) == report['detectionsSHA256']
        return report
    frames_path = directory / 'decoded-frames'
    if frames_path.exists() and any(frames_path.iterdir()):
        raise ValueError('Existing unfinished frame directory requires explicit recovery, not overwrite')
    frames_path.mkdir(parents=True, exist_ok=True)
    sampling = config['extraction']['sampling']
    command = ['C:/WINDOWS/system32/wsl.exe', '-d', 'Ubuntu-24.04', '--exec', '/usr/bin/ffmpeg',
               '-hide_banner', '-nostdin', '-i', posix(source), '-map', '0:v:0', '-an',
               '-vf', sampling['ffmpegFilter'] + ',showinfo', '-vsync', '0', '-pix_fmt', 'rgb24',
               '-start_number', '0', '-n', posix(frames_path / 'frame-%04d.png')]
    event = command_event(directory, 'decode', command)
    frames = parse_showinfo(event['stderr'])
    for frame in frames:
        image_path = frames_path / ('frame-%04d.png' % frame['frameIndex'])
        with Image.open(image_path) as image:
            if image.mode != 'RGB' or image.size != (frame['imageSize']['width'], frame['imageSize']['height']):
                raise ValueError('Decoded image must preserve measured dimensions and RGB pixels')
        frame.update(framePath=str(image_path), frameSHA256=digest(image_path))
    with Image.open(frames[0]['framePath']) as decoded, Image.open(args.output / 'setup' / (case_id + '-first-frame.png')) as selected:
        if decoded.convert('RGB').tobytes() != selected.convert('RGB').tobytes():
            raise ValueError('Full decode first pixels differ from user-reviewed first frame')
    manifest = dict(sourcePath=str(source), sourceSHA256=source_hash, source='observed',
                    configSHA256=config_sha, sampleFps=sampling['sampleFps'], sampling=sampling, frames=frames)
    manifest_path, detections_path = directory / 'DECODED_MANIFEST.json', directory / 'DETECTIONS.json'
    write(manifest_path, manifest)
    detected = run_detector(manifest_path, detections_path, directory)
    first = read(directory / 'first-frame/DETECTIONS.json')['frames'][0]
    if detected['frames'][0]['detections'] != first['detections']:
        raise ValueError('Full decode first detector indexes differ from selection detector run')
    assert digest(source) == source_hash
    report = dict(caseId=case_id, partition='development', source='observed', sourcePath=str(source), sourceSHA256=source_hash,
                  configSHA256=config_sha, manifestPath=str(manifest_path), manifestSHA256=digest(manifest_path),
                  detectionsPath=str(detections_path), detectionsSHA256=digest(detections_path),
                  frames=len(frames), detections=sum(len(frame['detections']) for frame in detected['frames']),
                  firstPixelsAndDetectionsMatchSelection=True, runtimeLabelsUsed=False, physicalIPhoneExecuted=False)
    write(completed, report)
    print(json.dumps(report), flush=True)
    return report


def initial_quality(detection, image_size, crop_config):
    box = detection['bbox']
    reasons = []
    if box['x1'] < 0 or box['y1'] < 0 or box['x2'] > image_size['width'] or box['y2'] > image_size['height']:
        reasons.append('clipped-crop')
    crop_box = [max(0, math.floor(box['x1'])), max(0, math.floor(box['y1'])),
                min(image_size['width'], math.ceil(box['x2'])), min(image_size['height'], math.ceil(box['y2']))]
    if crop_box[2] - crop_box[0] < crop_config['minimumWidthPixels'] or crop_box[3] - crop_box[1] < crop_config['minimumHeightPixels']:
        reasons.append('missing-or-small-crop')
    return dict(usable=not reasons, mixed=False, reasons=reasons, cropBox=crop_box,
                assessment='Initial bbox bounds only; frozen body geometry must run before embedding or identity acceptance')


def extract_features(args, policy, config, case_id, config_sha, detection_report):
    from PIL import Image
    import torch
    from torch.nn import functional as functional
    authorize_case(policy, case_id)
    directory = args.output / case_id
    if (directory / 'FEATURE_RESULT.json').exists():
        raise ValueError('Retain completed feature extraction rather than silently repeating it')
    if not args.selections:
        raise ValueError('Explicit user-confirmed selection metadata is required')
    selections = read(args.selections)
    if selections['source'] != 'user-confirmed':
        raise ValueError('Initial target setup must be user-confirmed')
    selection = selections['cases'][case_id]
    if selection['firstDetectionsSHA256'] != digest(directory / 'first-frame/DETECTIONS.json'):
        raise ValueError('Selection must refer to the exact observed first detector output')
    seeds = selection['seeds']
    case = authorize_case(policy, case_id)
    missing_roles = selection.get('missingSelectedRoles', [])
    if len(seeds) + len(missing_roles) != case['declaredDancers'] or len({row['detectionIndex'] for row in seeds}) != len(seeds) or \
            len({json.dumps(row['roleId']) for row in seeds}) != len(seeds) or any(row['frameIndex'] != 0 for row in seeds):
        raise ValueError('Distinct first-frame selections must match the declared setup count')
    settings = config['extraction']
    body_module = LEGACY / 'identity-runtime/body-crop-runtime/body-crop.mjs'
    seed_module = LEGACY / 'identity-runtime/body-crop-runtime/seed-gate.mjs'
    if digest(body_module) != settings['crop']['sourceSHA256'] or digest(seed_module) != settings['calibration']['sourceSHA256']:
        raise ValueError('Frozen crop/calibration implementation changed')
    manifest = read(detection_report['manifestPath'])
    detections = read(detection_report['detectionsPath'])
    names = ['nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear', 'left_shoulder', 'right_shoulder',
             'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip',
             'left_knee', 'right_knee', 'left_ankle', 'right_ankle']
    frames = []
    for metadata, frame in zip(manifest['frames'], detections['frames'], strict=True):
        if metadata['frameIndex'] != frame['frameIndex'] or metadata['frameSHA256'] != frame['frameSHA256']:
            raise ValueError('Detection frame provenance must match the decode manifest')
        rows = []
        for detection in frame['detections']:
            row = dict(detection)
            row['keypoints'] = [dict(point, name=names[point['index']]) for point in detection['keypoints']]
            row['quality'] = initial_quality(row, frame['imageSize'], settings['crop'])
            row.update(embedding=None, cropPath=None, cropSHA256=None)
            rows.append(row)
        frames.append(dict(metadata, detections=rows))
    payload = dict(schemaVersion=1, frozen=True, evaluationOnly=True, partition='development', caseId=case_id,
                   source='observed', sourcePath=manifest['sourcePath'], sourceSHA256=manifest['sourceSHA256'],
                   frames=frames, seeds=seeds, firstSelectionSource='user-confirmed',
                   selectionPath=str(args.selections), selectionSHA256=digest(args.selections),
                   configSHA256=config_sha, runtimeLabelsUsed=False, physicalIPhoneExecuted=False)
    raw_path, geometry_path = directory / 'BODY_INPUT_GEOMETRY_PENDING.json', directory / 'BODY_GEOMETRY_FROZEN.json'
    write(raw_path, payload)
    crop_js = """import fs from 'node:fs'; import { pathToFileURL } from 'node:url';
const [input, modulePath, output] = process.argv.slice(1);
const { bodyCropQuality } = await import(pathToFileURL(modulePath));
const data = JSON.parse(fs.readFileSync(input));
for (const frame of data.frames) frame.detections = frame.detections.map(d => ({...d,
 previousQuality: d.quality, quality: bodyCropQuality(d, frame.detections, frame.imageSize)}));
fs.writeFileSync(output, JSON.stringify(data));
console.log(JSON.stringify({event:'frozen_body_geometry',frames:data.frames.length}));"""
    command_event(directory, 'body-geometry', ['C:/Program Files/nodejs/node.exe', '--input-type=module', '-e',
                                             crop_js, str(raw_path), str(body_module), str(geometry_path)])
    payload = read(geometry_path)
    initialization_problems = ['selected-role-missing-first-detection:' + str(role) for role in missing_roles]
    jitters, crops = [], directory / 'crops'
    crops.mkdir(exist_ok=False)
    for frame in payload['frames']:
        if digest(frame['framePath']) != frame['frameSHA256']:
            raise ValueError('Frozen source PNG changed')
        with Image.open(frame['framePath']) as image:
            if image.mode != 'RGB':
                raise ValueError('Original frozen crop path requires RGB input')
            for row in frame['detections']:
                box = row['quality']['cropBox']
                if box and box[2] > box[0] and box[3] > box[1]:
                    target = crops / ('f%04d-d%02d.png' % (frame['frameIndex'], row['detectionIndex']))
                    image.crop(box).save(target, compress_level=settings['crop']['pngCompressLevel'])
                    row.update(cropPath=str(target), cropSHA256=digest(target))
                seed = next((s for s in seeds if frame['frameIndex'] == 0 and s['detectionIndex'] == row['detectionIndex']), None)
                if seed is None:
                    continue
                if not row['quality']['usable'] or row['quality']['mixed'] or not box:
                    initialization_problems.append('unclean-first-seed-crop:' + str(seed['roleId']))
                    continue
                width, height = box[2] - box[0], box[3] - box[1]
                cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
                for index, (dx, dy, sx, sy) in enumerate(settings['jitters']):
                    transformed = [max(0, math.floor(cx + dx * width - sx * width / 2)),
                                   max(0, math.floor(cy + dy * height - sy * height / 2)),
                                   min(image.width, math.ceil(cx + dx * width + sx * width / 2)),
                                   min(image.height, math.ceil(cy + dy * height + sy * height / 2))]
                    target = crops / ('seed-d%02d-j%d.png' % (row['detectionIndex'], index))
                    image.crop(transformed).save(target, compress_level=settings['crop']['pngCompressLevel'])
                    jitters.append(dict(roleId=seed['roleId'], frameIndex=0, detectionIndex=row['detectionIndex'],
                                        jitterIndex=index, cropBox=transformed, cropPath=str(target),
                                        cropSHA256=digest(target), embedding=None))
    payload['seedCalibrationCrops'] = jitters
    write(directory / 'BODY_PIXELS_FROZEN.json', payload)
    loader_path = REID / 'infer_embeddings.py'
    if digest(loader_path) != settings['osnet']['loaderSHA256']:
        raise ValueError('Frozen OSNet preprocessing loader changed')
    spec = importlib.util.spec_from_file_location('pinned_osnet_loader', loader_path)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    torch.set_num_threads(settings['osnet']['threads'])
    torch.manual_seed(settings['osnet']['randomSeed'])
    model, weights = loader.load_model(read(REID / 'provenance.json'))
    if weights['sha256'] != settings['osnet']['modelSHA256']:
        raise ValueError('Frozen OSNet weights changed')
    rows = [row for frame in payload['frames'] for row in frame['detections'] if row['cropPath']] + jitters
    batch_size, dimensions = settings['osnet']['batchSize'], settings['osnet']['dimensions']
    with torch.inference_mode():
        for start in range(0, len(rows), batch_size):
            batch = rows[start:start + batch_size]
            for row in batch:
                assert digest(row['cropPath']) == row['cropSHA256']
            features = model(torch.stack([loader.image_tensor(row['cropPath']) for row in batch]))
            if list(features.shape) != [len(batch), dimensions] or not bool(torch.isfinite(features).all()) or \
                    not bool((torch.linalg.vector_norm(features, dim=1) > 0).all()):
                raise ValueError('OSNet output must be finite and nonzero under the frozen dimension contract')
            for row, vector in zip(batch, functional.normalize(features, p=2, dim=1)):
                row['embedding'] = vector.tolist()
            print(json.dumps(dict(event='development_osnet_forward', caseId=case_id, start=start, count=len(batch))), flush=True)
    payload['runtime'] = dict(pythonExecutable=sys.executable, torch=torch.__version__, provider='PyTorch CPU',
                              modelSHA256=weights['sha256'], loaderSHA256=digest(loader_path))
    feature_path = directory / 'BODY_FEATURES.json'
    write(feature_path, payload)
    gate_js = """import fs from 'node:fs'; import {pathToFileURL} from 'node:url';
const [input,modulePath,output] = process.argv.slice(1);
const {freezeSeedGate} = await import(pathToFileURL(modulePath));
const result=freezeSeedGate(JSON.parse(fs.readFileSync(input)));
fs.writeFileSync(output,JSON.stringify(result)); console.log(JSON.stringify({event:'first_frame_seed_gate_frozen'}));"""
    gate_path = directory / 'BODY_GATE.json'
    gate_failure = None
    try:
        command_event(directory, 'seed-gate', ['C:/Program Files/nodejs/node.exe', '--input-type=module', '-e',
                                             gate_js, str(feature_path), str(seed_module), str(gate_path)])
    except RuntimeError as error:
        gate_failure = str(error)
        initialization_problems.append('first-seed-role-calibration-failed')
    native_frames = []
    for frame in payload['frames']:
        with Image.open(frame['framePath']) as image:
            rgba = image.convert('RGBA')
            rgba.putalpha(255)
            rgba_hash = hashlib.sha256(rgba.tobytes()).hexdigest()
        native_frames.append(dict(frame, sourcePixelPNGHash=frame['frameSHA256'], frameSHA256=rgba_hash))
    native = dict(frames=native_frames, seeds=seeds, gate=read(gate_path)['gate'] if gate_failure is None else None,
                  seedJitters=[{key: row[key] for key in ['roleId', 'frameIndex', 'detectionIndex', 'jitterIndex', 'embedding']} for row in jitters],
                  provenance=dict(featuresPath=str(feature_path), featuresSHA256=digest(feature_path),
                                  sourcePath=payload['sourcePath'], sourceSHA256=payload['sourceSHA256'],
                                  gateFile=str(gate_path) if gate_failure is None else None,
                                  configSHA256=config_sha, source='observed', firstSelectionSource='user-confirmed',
                                  expectedPeople=case['declaredDancers'], initializationProblems=initialization_problems,
                                  initializationComplete=not initialization_problems))
    native_path = directory / 'REAL_INPUT_NO_ROOTS.json'
    write(native_path, native)
    assert digest(payload['sourcePath']) == payload['sourceSHA256']
    report = dict(caseId=case_id, source='observed', configSHA256=config_sha,
                  featurePath=str(feature_path), featureSHA256=digest(feature_path), nativeInputPath=str(native_path),
                  nativeInputSHA256=digest(native_path), frames=len(native_frames), vectors=len(rows)-len(jitters),
                  seedJitters=len(jitters), firstSelectionSource='user-confirmed', runtimeLabelsUsed=False,
                  expectedPeople=case['declaredDancers'], initializationComplete=not initialization_problems,
                  initializationProblems=initialization_problems, seedGateFailure=gate_failure,
                  trustedContextRootsInjected=False, physicalIPhoneExecuted=False)
    write(directory / 'FEATURE_RESULT.json', report)
    print(json.dumps(report), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--policy', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--cases', nargs='+', required=True)
    parser.add_argument('--stage', choices=['first-frame', 'detect', 'features'], required=True)
    parser.add_argument('--selections', type=Path)
    parser.add_argument('--worker', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.config, args.policy, args.output = args.config.resolve(), args.policy.resolve(), args.output.resolve()
    if args.selections:
        args.selections = args.selections.resolve()
    policy, config = read(args.policy), read(args.config)
    for case_id in args.cases:
        authorize_case(policy, case_id)
    config_sha, policy_sha = digest(args.config), digest(args.policy)
    validate_detector(config)
    for case_id in args.cases:
        if not args.worker:
            command = [sys.executable, '-B', str(Path(__file__).resolve()), '--worker', '--config', str(args.config),
                       '--policy', str(args.policy), '--output', str(args.output), '--stage', args.stage, '--cases', case_id]
            if args.selections:
                command += ['--selections', str(args.selections)]
            print(json.dumps(dict(event='development_extraction_start', caseId=case_id, stage=args.stage)), flush=True)
            event = command_event(args.output / 'commands', case_id + '-' + args.stage, command)
            print(event['stdout'], end='', flush=True)
            continue
        if args.stage == 'first-frame':
            first_frame(args, policy, case_id, config_sha)
        else:
            report = decode_and_detect(args, policy, config, case_id, config_sha)
            if args.stage == 'features':
                extract_features(args, policy, config, case_id, config_sha, report)
        assert digest(args.config) == config_sha and digest(args.policy) == policy_sha


if __name__ == '__main__':
    main()
