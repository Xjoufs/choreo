"""Decode existing source videos; never use predicted positions for manual truth."""
import hashlib
import json
import sys
from pathlib import Path
import cv2

root = Path(sys.argv[1]).resolve()
request = json.loads((root / 'FRAME_REQUESTS.json').read_text(encoding='utf-8'))
for case in request['cases']:
    source = Path(case['sourcePath'])
    with source.open('rb') as stream:
        actual_hash = hashlib.file_digest(stream, 'sha256').hexdigest()
    if actual_hash != case['sourceSHA256']:
        raise ValueError('Source video hash mismatch: ' + case['caseId'])
    cap = cv2.VideoCapture(str(source))
    if not cap.isOpened():
        raise RuntimeError('Could not decode: ' + str(source))
    records = {r['sourceFrameIndex']: r for r in request['records'] if r['caseId'] == case['caseId']}
    for index in range(max(records) + 1):
        if not cap.grab():
            raise RuntimeError(f'Decode failed: {case["caseId"]} frame {index}')
        if index not in records:
            continue
        ok, pixels = cap.retrieve()
        if not ok:
            raise RuntimeError('Frame retrieval failed')
        record = records[index]
        actual_time = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if abs(actual_time - record['timestamp']) > .001:
            raise ValueError(f'Source PTS mismatch: {actual_time} != {record["timestamp"]}')
        h, w = pixels.shape[:2]
        if record['imageSize'] != {'width': w, 'height': h}:
            raise ValueError('Image size mismatch')
        output = Path(record['framePath'])
        if output.exists():
            raise FileExistsError(output)
        if not cv2.imwrite(str(output), pixels):
            raise RuntimeError('PNG write failed')
        record['frameSHA256'] = hashlib.sha256(output.read_bytes()).hexdigest()
        record['decodedTimestamp'] = actual_time
        reopened = cv2.imread(str(output))
        if reopened.shape != pixels.shape or not (reopened == pixels).all():
            raise ValueError('Lossless PNG reopen failed')
        print(json.dumps({'id': record['id'], 'sourceFrameIndex': index, 'PTS': actual_time, 'pngVerified': True}), flush=True)
    cap.release()
manifest_path = root / 'annotation' / 'MANIFEST.json'
with manifest_path.open('x', encoding='utf-8', newline='\n') as stream:
    json.dump(request, stream, ensure_ascii=False, indent=2, allow_nan=False)
    stream.write('\n')
markers = {'schema': 'choreo-simulated-markers-v1', 'source': 'R2-static-interval-midpoints-not-user-timeline-actions',
           'markers': [{k: r[k] for k in ('id', 'caseId', 'markerTime', 'timestamp', 'sourceFrameIndex', 'shortInterval')}
                       for r in request['records']]}
with (root / 'SIMULATED_MARKERS.json').open('x', encoding='utf-8', newline='\n') as stream:
    json.dump(markers, stream, ensure_ascii=False, indent=2)
    stream.write('\n')
print(json.dumps({'event': 'manual_frames_exported', 'frames': len(request['records']), 'annotationsConfirmed': 0}))
