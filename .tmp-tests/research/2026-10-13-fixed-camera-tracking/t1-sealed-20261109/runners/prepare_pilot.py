"""Development-only preparation; candidate detection is separate from tracking/GT."""
import argparse
import importlib.metadata
import json
import subprocess
import time
from pathlib import Path

from policy import digest, host_path, read_json, verify_asset


def write_new(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
        stream.write('\n')


def sample_indices(frames, hz):
    if hz not in (10, 15):
        raise ValueError('Only 10/15 Hz authorized for this batch')
    result, tick = [], 0
    start = frames[0]['pts']
    for row in frames:
        if row['pts']+1e-7 >= start+tick/hz:
            result.append(row['index'])
            tick += 1
    return result


def make_tracklets(rows):
    tracks, current = [], {}
    for row in sorted(rows, key=lambda r: (r['pts'], r['track_id'])):
        old = current.get(row['track_id'])
        if old is None or row['pts']-old['end_pts'] > .5 or row['pts']-old['start_pts'] > 2:
            old = dict(id=f't{row["track_id"]}-{len(tracks)+1}', tracker_id=row['track_id'],
                       start_pts=row['pts'], end_pts=row['pts'], points=[])
            tracks.append(old)
            current[row['track_id']] = old
        old['end_pts'] = row['pts']
        old['points'].append(dict(frame_index=row['frame_index'], detection_id=row['detection_id']))
    return tracks


def detect(args):
    policy = read_json(args.policy)
    cached = not getattr(args, 'no_frame_cache', False)
    source = verify_asset(policy, args.asset, 'annotation', persist_frames=cached)
    config = read_json(Path(__file__).parent.parent/'observations.config.json')['detector']
    weights = host_path(args.weights)
    if digest(weights) != config['modelSHA256']:
        raise ValueError('YOLO SHA-256 mismatch; no substitute permitted')
    import cv2
    import torch
    import ultralytics
    from ultralytics import YOLO
    if ultralytics.__version__ != config['ultralytics']:
        raise ValueError('YOLO runtime version mismatch')
    torch.set_num_threads(config['threads'])
    torch.manual_seed(config['seed'])
    model = YOLO(str(weights), task='pose')
    if not model.model.end2end:
        raise ValueError('Expected the existing end-to-end pose checkpoint')
    output = host_path(args.output)
    output.mkdir(parents=True, exist_ok=False)
    if cached:
        (output/'frames').mkdir()
    policy_hash, producer_hash = digest(args.policy), digest(__file__)
    command = ['ffprobe','-v','error','-select_streams','v:0','-show_frames',
               '-show_entries','frame=best_effort_timestamp_time','-of','json',str(host_path(source['sourcePath']))]
    probe = subprocess.run(command, capture_output=True, text=True)
    recorded_command = command if cached else command[:-1]+['SHA256:'+source['sourceSHA256']]
    write_new(output/'PTS.command.json', dict(command=recorded_command, stdout=probe.stdout,
                                             stderr=probe.stderr.replace(str(host_path(source['sourcePath'])), 'SHA256:'+source['sourceSHA256']), exitCode=probe.returncode))
    probe.check_returncode()
    pts = [float(row['best_effort_timestamp_time']) for row in json.loads(probe.stdout)['frames']]
    if not pts or any(b <= a for a,b in zip(pts, pts[1:])):
        raise ValueError('Source PTS must be strictly increasing')
    capture = cv2.VideoCapture(str(host_path(source['sourcePath'])))
    frames, started = [], time.perf_counter()
    sampled = set(sample_indices([dict(index=i, pts=p) for i,p in enumerate(pts)], 10))
    candidate_confidence, max_det = .001, config['maxDet']
    try:
        for index, timestamp in enumerate(pts):
            ok, pixels = capture.read()
            if not ok or pixels.shape[:2] != (source['height'], source['width']):
                raise ValueError(f'Decode/metadata mismatch at frame {index}')
            ran, detections = cached or index in sampled, []
            if ran:
                result = model.predict(pixels, imgsz=640, rect=False, conf=candidate_confidence,
                                       max_det=max_det, device='cpu', end2end=True, augment=False, save=False, verbose=False)[0]
                boxes, poses = result.boxes.data.cpu().tolist(), result.keypoints.data.cpu().tolist()
                detections = [dict(id=f'f{index:06d}-d{j:03d}', bbox=box[:4], score=box[4],
                                   class_id=int(box[5]), keypoints=pose) for j,(box,pose) in enumerate(zip(boxes,poses))]
            frame = dict(index=index, pts=timestamp, detector_ran=ran,
                         detection_cap_reached=len(detections) >= max_det, detections=detections)
            if cached:
                image = output/'frames'/f'{index:06d}.jpg'
                if not cv2.imwrite(str(image), pixels, [cv2.IMWRITE_JPEG_QUALITY,95]):
                    raise ValueError('Failed to save source-frame preview')
                frame.update(image='frames/'+image.name, image_sha256=digest(image))
            frames.append(frame)
            if index % 60 == 0:
                print(json.dumps(dict(event='candidate_frame', frame=index, total=len(pts), detections=len(detections))), flush=True)
        if capture.read()[0]:
            raise ValueError('Decoded frame count exceeds source PTS manifest')
    finally:
        capture.release()
    verify_asset(policy, args.asset, 'annotation', persist_frames=cached)
    if digest(args.policy) != policy_hash or digest(__file__) != producer_hash:
        raise ValueError('Policy/producer changed during candidate extraction')
    data = dict(schema='fixed-camera-pilot-v1', asset_id=args.asset,
                source_sha256=source['sourceSHA256'], policy_sha256=policy_hash, producer_sha256=producer_hash,
                width=source['width'], height=source['height'], frames=frames, tracklets=[],
                candidate_config=dict(imgsz=640, confidence_floor=candidate_confidence, max_det=max_det, all_source_frames=cached,
                                      purpose='ANNOTATION_CANDIDATES_NOT_FORMAL_BASELINE', model_sha256=config['modelSHA256'],
                                      ultralytics=ultralytics.__version__, torch=torch.__version__, end2end=True,
                                      preview='Source-resolution JPEG quality 95' if cached else 'Original on demand; no persisted media; 10 Hz detection frames only'),
                detection_seconds=time.perf_counter()-started, human_truth=None)
    if cached:
        data['source_path'] = source['sourcePath']
    else:
        data['media_mode'] = 'original_on_demand'
    write_new(output/'FRAME_CANDIDATES.json', data)
    print(json.dumps(dict(event='candidates_complete', frames=len(frames), detections=sum(len(f['detections']) for f in frames),
                         seconds=data['detection_seconds'], sha256=digest(output/'FRAME_CANDIDATES.json'))), flush=True)


def track(args):
    policy, output = read_json(args.policy), host_path(args.output)
    cached = not getattr(args, 'no_frame_cache', False)
    source = verify_asset(policy, args.asset, 'annotation', persist_frames=cached)
    data = read_json(output/'FRAME_CANDIDATES.json')
    if data['asset_id'] != args.asset or data['source_sha256'] != source['sourceSHA256'] or data['policy_sha256'] != digest(args.policy):
        raise ValueError('Candidates are not bound to this source/policy')
    if not cached and (data.get('media_mode') != 'original_on_demand' or 'source_path' in data
                       or any('image' in f for f in data['frames'])):
        raise ValueError('Hash-only candidates required')
    import boxmot
    import numpy as np
    from boxmot import ByteTrack
    if boxmot.__version__ != '25.0.0':
        raise ValueError('Pinned BoxMOT version required')
    options = dict(min_conf=.1, track_thresh=.45, match_thresh=.8, track_buffer=30, frame_rate=10,
                   variable_dt=True, kf_reference_dt_s=.1)
    tracker = ByteTrack(**options)
    indices, rows, started = sample_indices(data['frames'], 10), [], time.perf_counter()
    for index in indices:
        frame = data['frames'][index]
        candidates = [d for d in frame['detections'] if d['bbox'][2] > d['bbox'][0] and d['bbox'][3] > d['bbox'][1]]  # 封存集补丁：宽或高为 0 的框不送 ByteTrack（BoxMOT 拒收）
        dets = np.asarray([d['bbox']+[d['score'],d['class_id']] for d in candidates], dtype=np.float32).reshape(-1,6)
        result = tracker.update(dets, timestamp_s=frame['pts'])
        for packed in result:
            if len(packed) != 8 or not 0 <= int(packed[7]) < len(candidates):
                raise ValueError('Unexpected BoxMOT AABB output/detection index contract')
            rows.append(dict(frame_index=index, pts=frame['pts'], track_id=int(packed[4]),
                             detection_id=candidates[int(packed[7])]['id'], tracked_box=packed[:4].tolist()))
    data.update(tracklets=make_tracklets(rows), tracker_rows=rows, candidate_file_sha256=digest(output/'FRAME_CANDIDATES.json'),
                pilot_config=dict(boxmot=boxmot.__version__, tracker='bytetrack', tracker_parameters=options, detector_hz=10,
                                  roi='off', camera_compensation='NOT_USED_BY_BYTETRACK', appearance='NOT_USED_BY_BYTETRACK',
                                  sampled_source_indices=indices, annotation_only=True), tracking_seconds=time.perf_counter()-started)
    write_new(output/'BUNDLE.json', data)
    installed = sorted({f'{d.metadata["Name"]}=={d.version}' for d in importlib.metadata.distributions()})
    write_new(output/'RUNTIME.json', dict(packages=installed, tracker_module=ByteTrack.__module__, parameters=options))
    print(json.dumps(dict(event='pilot_ready', frames=len(data['frames']), updates=len(indices), tracklets=len(data['tracklets']),
                         bundle_sha256=digest(output/'BUNDLE.json'), human_truth='NOT_ANNOTATED')), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['detect','track'])
    parser.add_argument('--policy', required=True)
    parser.add_argument('--asset', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--weights')
    parser.add_argument('--no-frame-cache', action='store_true')
    args = parser.parse_args()
    (detect if args.mode == 'detect' else track)(args)
