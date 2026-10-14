"""Retain low-score genuine observations; never execute identity or read GT."""
import argparse
import hashlib
import importlib.util
import json
import math
import os
import re
import sys
import time
from pathlib import Path


def normal(path):
    text = str(path).replace('\\', '/')
    text = re.sub(r'^/mnt/([a-z])/', lambda m: m[1] + ':/', text)
    return text.rstrip('/').lower()


def host(path):
    text = str(path).replace('\\', '/')
    if os.name != 'nt' and re.match(r'^[A-Za-z]:/', text):
        text = '/mnt/' + text[0].lower() + text[2:]
    elif os.name == 'nt' and text.startswith('/mnt/'):
        text = text[5].upper() + ':' + text[6:]
    return Path(text)


def authorize(policy, case_id, source):
    original = policy['mandatoryOriginalVideo']
    if case_id == Path(original).stem:
        expected = original
    else:
        rows = [r for r in policy['cases'] if r['id'] == case_id]
        if len(rows) != 1 or rows[0]['partition'] != 'development':
            raise ValueError('Only development partitions are allowed before step 7')
        expected = policy['authorizedCaseDirectory'] + '/' + rows[0]['file']
    if normal(source) != normal(expected):
        raise ValueError('Source path differs from the authorized policy recording')
    return 'development'


def signature(row):
    points = [{k: p[k] for k in ['index', 'x', 'y', 'score']} for p in row['keypoints']]
    return json.dumps([row['bbox'], row['confidence'], points], sort_keys=True, allow_nan=False)


def crop_box(box, size):
    values = [box[k] for k in ['x1', 'y1', 'x2', 'y2']]
    if not all(math.isfinite(v) for v in values):
        raise ValueError('Nonfinite crop')
    crop = [max(0, math.floor(values[0])), max(0, math.floor(values[1])),
            min(size['width'], math.ceil(values[2])), min(size['height'], math.ceil(values[3]))]
    if crop[2] <= crop[0] or crop[3] <= crop[1]:
        raise ValueError('Cannot infer an embedding for an empty crop')
    return crop


def read(path):
    return json.loads(host(path).read_text(encoding='utf-8-sig'))


def digest(path):
    with host(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write(path, data):
    path = host(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, allow_nan=False, separators=(',', ':')) + '\n', encoding='utf-8')


def detector(args):
    policy, config, manifest = read(args.policy), read(args.config), read(args.manifest)
    authorize(policy, manifest['caseId'], manifest['sourcePath'])
    if digest(manifest['sourcePath']) != manifest['sourceSHA256']:
        raise ValueError('Video changed')
    import torch
    import ultralytics
    from ultralytics import YOLO
    settings = config['detector']
    weights = host(args.weights)
    if digest(weights) != settings['modelSHA256'] or ultralytics.__version__ != settings['ultralytics']:
        raise ValueError('Unpinned detector runtime/weights')
    config_hash, script_hash = digest(args.config), digest(__file__)
    torch.set_num_threads(settings['threads'])
    torch.manual_seed(settings['seed'])
    model = YOLO(str(weights), task='pose')
    if not model.model.end2end:
        raise ValueError('Expected the original end-to-end pose checkpoint')
    frames, started = [], time.time()
    for frame in manifest['frames']:
        image = host(frame['framePath'])
        if digest(image) != frame['frameSHA256']:
            raise ValueError('Decoded pixels changed')
        result = model.predict(str(image), imgsz=settings['imgsz'], rect=settings['rect'], device='cpu',
                               conf=settings['confidence'], max_det=settings['maxDet'], end2end=settings['end2end'],
                               augment=False, save=False, verbose=False)[0]
        height, width = result.orig_shape
        if [width, height] != [frame['imageSize']['width'], frame['imageSize']['height']]:
            raise ValueError('Detector image dimensions changed')
        boxes, poses = result.boxes.data.cpu().tolist(), result.keypoints.data.cpu().tolist()
        if len(boxes) != len(poses):
            raise ValueError('Pose/box output count differs')
        rows = []
        for index, (box, points) in enumerate(zip(boxes, poses)):
            if len(points) != 17 or any(len(p) != 3 for p in points):
                raise ValueError('17 raw COCO keypoints required')
            ankles = [p for p in points[15:17] if p[2] >= config['diagnostic']['trustedKeypointScore']]
            foot = dict(x=sum(p[0] for p in ankles)/len(ankles), y=sum(p[1] for p in ankles)/len(ankles)) if ankles else dict(x=(box[0]+box[2])/2, y=box[3])
            rows.append(dict(detectionIndex=index, bbox=dict(zip(['x1', 'y1', 'x2', 'y2'], box[:4])),
                             confidence=box[4], keypoints=[dict(index=k, x=p[0], y=p[1], score=p[2]) for k, p in enumerate(points)],
                             footPoint=foot, footPointSource='ankles' if ankles else 'bbox',
                             footPointConfidence=min(p[2] for p in ankles) if ankles else 0))
        frames.append(dict(frame, detections=rows))
        if frame['frameIndex'] % 50 == 0:
            print(json.dumps(dict(event='low_score_yolo_frame', frameIndex=frame['frameIndex'], detections=len(rows))), flush=True)
    if digest(manifest['sourcePath']) != manifest['sourceSHA256'] or digest(args.config) != config_hash or digest(__file__) != script_hash:
        raise ValueError('Frozen input/config/producer changed during execution')
    output = dict(schema='choreo-low-score-detector-v1', caseId=manifest['caseId'], partition='development',
                  sourcePath=manifest['sourcePath'], sourceSHA256=manifest['sourceSHA256'], frames=frames,
                  configuration=settings, configSHA256=config_hash, producerSHA256=script_hash,
                  modelSHA256=settings['modelSHA256'], provider='PyTorch CPU', torch=torch.__version__,
                  ultralytics=ultralytics.__version__, physicalIPhoneExecuted=False, coreMLEquivalence='NOT_ESTABLISHED')
    write(args.output, output)
    print(json.dumps(dict(event='low_score_yolo_complete', caseId=manifest['caseId'], frames=len(frames),
                         detections=sum(len(f['detections']) for f in frames), seconds=time.time()-started, sha256=digest(args.output))), flush=True)


def utilities():
    spec = importlib.util.spec_from_file_location('step0_extraction', Path(__file__).with_name('funnel-extract.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def features(args):
    from PIL import Image
    import torch
    from torch.nn import functional
    util, config, policy = utilities(), read(args.config), read(args.policy)
    data, old = read(args.manifest), read(args.old_features)
    authorize(policy, data['caseId'], data['sourcePath'])
    if old['sourceSHA256'] != data['sourceSHA256'] or digest(data['sourcePath']) != data['sourceSHA256']:
        raise ValueError('Feature reuse must bind the same original video')
    config_hash, producer_hash, old_feature_hash = digest(args.config), digest(__file__), digest(args.old_features)
    directory, settings = host(args.output).parent, config['embedding']
    crop_source = util.LEGACY / 'identity-runtime/body-crop-runtime/body-crop.mjs'
    if digest(crop_source) != settings['cropSourceSHA256']:
        raise ValueError('Unpinned body crop implementation')
    geometry_in, geometry_out = directory/'GEOMETRY_INPUT.json', directory/'GEOMETRY.json'
    write(geometry_in, data)
    geometry_js = """import fs from 'node:fs'; import {pathToFileURL} from 'node:url';
const [input,modulePath,output]=process.argv.slice(1);
const {bodyCropQuality}=await import(pathToFileURL(modulePath)); const data=JSON.parse(fs.readFileSync(input));
for(const frame of data.frames) for(const d of frame.detections) d.quality=bodyCropQuality(d,frame.detections,frame.imageSize);
fs.writeFileSync(output,JSON.stringify(data)); console.log(JSON.stringify({event:'body_geometry_complete',frames:data.frames.length}));"""
    util.command_event(directory, 'geometry', ['C:/Program Files/nodejs/node.exe', '--input-type=module', '-e', geometry_js,
                                             str(geometry_in), str(crop_source), str(geometry_out)])
    data = read(geometry_out)
    old_frames = {f['frameIndex']: f for f in old['frames']}
    pending, reused = [], 0
    crops = directory/'additional-crops'
    crops.mkdir(exist_ok=True)
    for frame in data['frames']:
        previous = old_frames[frame['frameIndex']]
        if previous['frameSHA256'] != frame['frameSHA256']:
            raise ValueError('Reuse pixel hash mismatch')
        candidates = {signature(row): row for row in previous['detections']}
        if digest(frame['framePath']) != frame['frameSHA256']:
            raise ValueError('Original decoded pixels changed')
        with Image.open(host(frame['framePath'])) as image:
            if image.mode != 'RGB':
                raise ValueError('Frozen preprocessing requires decoded RGB pixels')
            for row in frame['detections']:
                box = row['quality']['cropBox']
                if not box or box[2] <= box[0] or box[3] <= box[1]:
                    box = crop_box(row['bbox'], frame['imageSize'])
                    row['cropMethod'] = 'bbox-fallback-nonempty'
                else:
                    row['cropMethod'] = 'pinned-body-geometry'
                match = candidates.get(signature(row))
                if match and match['quality']['cropBox'] == box and match.get('embedding'):
                    crop_path = host(match['cropPath'])
                    if digest(crop_path) != match['cropSHA256']:
                        raise ValueError('Existing embedding crop changed')
                    row.update(embedding=match['embedding'], cropPath=str(crop_path), cropSHA256=match['cropSHA256'])
                    row['embeddingProvenance'] = dict(origin='reused-exact-detection-and-crop',
                         featurePath=str(host(args.old_features)), featureSHA256=old_feature_hash,
                         frameIndex=frame['frameIndex'], detectionIndex=match['detectionIndex'])
                    reused += 1
                else:
                    crop_path = crops/('f%04d-d%03d.png' % (frame['frameIndex'], row['detectionIndex']))
                    image.crop(box).save(crop_path, compress_level=settings['pngCompressLevel'])
                    row.update(embedding=None, cropPath=str(crop_path), cropSHA256=digest(crop_path))
                    row['embeddingProvenance'] = dict(origin='new-pinned-osnet-forward')
                    pending.append(row)
    loader_path = util.REID/'infer_embeddings.py'
    if digest(loader_path) != settings['loaderSHA256'] or old['runtime']['modelSHA256'] != settings['modelSHA256'] or old['runtime']['loaderSHA256'] != settings['loaderSHA256']:
        raise ValueError('OSNet reuse/inference must use the pinned model and preprocessing')
    spec = importlib.util.spec_from_file_location('pinned_osnet_loader', loader_path)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    torch.set_num_threads(settings['threads'])
    torch.manual_seed(settings['seed'])
    model, weights = loader.load_model(read(util.REID/'provenance.json'))
    if weights['sha256'] != settings['modelSHA256']:
        raise ValueError('OSNet weight hash mismatch')
    with torch.inference_mode():
        for start in range(0, len(pending), settings['batchSize']):
            batch = pending[start:start+settings['batchSize']]
            vectors = model(torch.stack([loader.image_tensor(row['cropPath']) for row in batch]))
            if list(vectors.shape) != [len(batch), settings['dimensions']] or not bool(torch.isfinite(vectors).all()) or not bool((torch.linalg.vector_norm(vectors, dim=1)>0).all()):
                raise ValueError('No missing, fake or nonfinite embeddings allowed')
            for row, vector in zip(batch, functional.normalize(vectors, p=2, dim=1)):
                row['embedding'] = vector.tolist()
            print(json.dumps(dict(event='low_score_osnet_batch', caseId=data['caseId'], start=start, count=len(batch))), flush=True)
    for frame in data['frames']:
        for row in frame['detections']:
            row['embeddingProvenance'].update(modelSHA256=settings['modelSHA256'], loaderSHA256=settings['loaderSHA256'], cropSHA256=row['cropSHA256'])
            if len(row['embedding']) != settings['dimensions'] or not all(math.isfinite(v) for v in row['embedding']) or abs(sum(v*v for v in row['embedding'])-1)>1e-4:
                raise ValueError('Every detection must have a real normalized 512-dimensional vector')
    data.update(schema='choreo-raw-feature-input-v1', configSHA256=config_hash, producerSHA256=producer_hash,
                runtime=dict(modelSHA256=settings['modelSHA256'], loaderSHA256=settings['loaderSHA256'], provider='PyTorch CPU'),
                reuse=dict(existingDetectionsPath=str(host(args.old_detections)), existingDetectionsSHA256=digest(args.old_detections),
                           existingFeaturesPath=str(host(args.old_features)), existingFeaturesSHA256=digest(args.old_features),
                           reusedEmbeddings=reused, newEmbeddings=len(pending)), identityExecuted=False, calibrationExecuted=False)
    if digest(data['sourcePath']) != data['sourceSHA256'] or digest(args.config) != config_hash or digest(__file__) != producer_hash:
        raise ValueError('Inputs/config/producer changed during feature extraction')
    write(args.output, data)
    print(json.dumps(dict(event='raw_features_complete', caseId=data['caseId'], reused=reused, new=len(pending), sha256=digest(args.output))), flush=True)


def parent(args):
    util = utilities()
    original = read(args.inputs)
    policy, config = read(original['policyPath']), read(args.config)
    output = host(args.output).resolve()
    entries = []
    for item in original['cases']:
        authorize(policy, item['id'], item['sourcePath'])
    for item in original['cases']:
        old_base = host(args.inputs).resolve().parent
        det = host(item['detectorPath']) if Path(item['detectorPath']).is_absolute() else old_base/item['detectorPath']
        feat = host(item['featurePath']) if Path(item['featurePath']).is_absolute() else old_base/item['featurePath']
        # Windows absolute C:/ paths must not be mistaken for relative paths on POSIX.
        if re.match(r'^[A-Za-z]:/', item['detectorPath']): det = host(item['detectorPath'])
        if re.match(r'^[A-Za-z]:/', item['featurePath']): feat = host(item['featurePath'])
        old_det, old_feat = read(det), read(feat)
        authorize(policy, item['id'], old_det['sourcePath'])
        if old_det['sourceSHA256'] != old_feat['sourceSHA256'] or digest(item['sourcePath']) != old_det['sourceSHA256']:
            raise ValueError('Reused source identity/hash differs')
        directory = output/item['id']
        manifest_path = directory/'DECODED_MANIFEST.json'
        frames = [{k: v for k, v in f.items() if k in ['frameIndex', 'timestamp', 'sourceTimestamp', 'sourcePTS', 'sourceTimeScale', 'imageSize', 'framePath', 'frameSHA256']} for f in old_feat['frames']]
        manifest = dict(caseId=item['id'], sourcePath=item['sourcePath'], sourceSHA256=old_det['sourceSHA256'], frames=frames,
                        configSHA256=digest(args.config), oldDetectionSHA256=digest(det), oldFeatureSHA256=digest(feat))
        write(manifest_path, manifest)
        paths = dict(id=item['id'], expectedPeople=item['expectedPeople'], sourcePath=item['sourcePath'], sourceSHA256=manifest['sourceSHA256'],
                     manifestPath=str(manifest_path), detectorPath=str(directory/'DETECTIONS.json'), featurePath=str(directory/'BODY_FEATURES.json'),
                     previousDetectorPath=str(det), previousFeaturePath=str(feat), previousConfidence=old_det['configuration']['confidence'])
        entries.append(paths)
        write(output/'inputs.json', dict(policyPath=original['policyPath'], policySHA256=digest(original['policyPath']),
                                        configPath=str(host(args.config).resolve()), configSHA256=digest(args.config), cases=entries))
        if args.stage == 'detect':
            command = ['C:/WINDOWS/system32/wsl.exe', '-d', 'Ubuntu-24.04', '--exec', '/usr/bin/env',
                       'YOLO_CONFIG_DIR='+util.posix(directory/'ultralytics-config'),
                       util.posix(util.LEGACY/'model-runtime/venv/bin/python'), '-B', util.posix(Path(__file__).resolve()),
                       '--worker-detect', '--policy', util.posix(original['policyPath']), '--config', util.posix(host(args.config).resolve()),
                       '--manifest', util.posix(manifest_path), '--weights', util.posix(util.LEGACY/'yolo-runtime/yolo26s-pose.github.pt'),
                       '--output', util.posix(directory/'DETECTIONS.json')]
            if (directory/'DETECTIONS.json').exists():
                raise ValueError('Retain completed detection; use --stage features, not an implicit rerun')
            print(json.dumps(dict(event='detector_dispatch', caseId=item['id'], configSHA256=digest(args.config))), flush=True)
            util.command_event(directory, 'detect-low-score', command)
        else:
            if (directory/'BODY_FEATURES.json').exists():
                raise ValueError('Retain completed feature extraction')
            command = [str(util.REID/'.venv/Scripts/python.exe'), '-B', str(Path(__file__).resolve()),
                       '--worker-features', '--policy', original['policyPath'], '--config', str(host(args.config).resolve()),
                       '--manifest', paths['detectorPath'], '--old-features', str(feat), '--old-detections', str(det),
                       '--output', paths['featurePath']]
            print(json.dumps(dict(event='features_dispatch', caseId=item['id'])), flush=True)
            util.command_event(directory, 'features-low-score', command)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inputs')
    parser.add_argument('--policy')
    parser.add_argument('--config', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--manifest')
    parser.add_argument('--weights')
    parser.add_argument('--old-features')
    parser.add_argument('--old-detections')
    parser.add_argument('--stage', choices=['detect', 'features'])
    parser.add_argument('--worker-detect', action='store_true')
    parser.add_argument('--worker-features', action='store_true')
    args = parser.parse_args()
    if args.worker_detect: detector(args)
    elif args.worker_features: features(args)
    else: parent(args)


if __name__ == '__main__':
    main()
