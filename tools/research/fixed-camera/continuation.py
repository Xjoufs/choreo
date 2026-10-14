"""Conservative forward annotation proposals, never tracker output or human truth."""
import math
from pathlib import Path
from types import MappingProxyType

import ground_truth as gt
from policy import digest, read_json

SIDECAR = 'CONTINUATION_APPEARANCE.json'
SCHEMA = 'fixed-camera-continuation-appearance-v1'
PURPOSE = 'ANNOTATION_ASSISTANCE_NOT_FORMAL_TRACKER'
PARAMETERS = MappingProxyType(dict(max_gap_seconds=.5, max_center_distance_heights=.35,
                                  max_area_ratio=1.6, min_cosine=.90, min_margin=.08, endpoint_points=3))
MODEL_CONTRACT = dict(name='osnet_x0_25_msmt17', dimension=512, normalization='L2',
                      weights_sha256='cf55163d78fc44c62c82f85ab62d39f10438679b5abe8c698ae08cfa84aa6e18',
                      loader_sha256='32b6bdf036abb39280a508cbb204af404ef6f2be28440c5e4d59816d8063d4e9',
                      source_sha256='c7c1c29187d6330f859c91da229271531920464c7011aec13842a086b2263cae')
PREPROCESSING = dict(shape=[3, 256, 128], order='RGB', resize='Pillow BILINEAR', scale='1/255',
                     mean=[.485, .456, .406], std=[.229, .224, .225],
                     crop='DETECTION_BBOX_FLOOR_CEIL_FROM_AUTHORIZED_PREVIEW')


def detection_key(index, detection_id):
    return f'{index}:{detection_id}'


def _validate_identity(appearance, source, bundle_hash):
    if not isinstance(appearance, dict) or appearance.get('schema') != SCHEMA or appearance.get('purpose') != PURPOSE:
        raise ValueError('Appearance schema/purpose mismatch')
    if any(appearance.get(key) != source[key] for key in ('asset_id', 'source_sha256')):
        raise ValueError('Appearance belongs to a different source')
    if appearance.get('bundle_sha256') != bundle_hash:
        raise ValueError('Appearance belongs to a different bundle')
    model = appearance.get('model', {})
    if not isinstance(model, dict) or any(model.get(k) != v for k, v in MODEL_CONTRACT.items()):
        raise ValueError('Frozen OSNet model/loader contract mismatch')
    if appearance.get('preprocessing') != PREPROCESSING:
        raise ValueError('Frozen OSNet preprocessing mismatch')
    if not isinstance(appearance.get('embeddings'), dict):
        raise ValueError('Missing detection-keyed embeddings')


def _valid_vector(vector):
    return (isinstance(vector, list) and len(vector) == 512 and
            all(type(x) in (int, float) and math.isfinite(x) for x in vector) and
            abs(math.fsum(x*x for x in vector)-1) <= .002)


def load_appearance(bundle_path, bundle_hash):
    bundle_path = Path(bundle_path).resolve()
    path = bundle_path.with_name(SIDECAR)
    if not path.exists():
        return None
    if digest(bundle_path) != bundle_hash:
        raise ValueError('Bundle changed before appearance load')
    bundle, appearance = read_json(bundle_path), read_json(path)
    _validate_identity(appearance, bundle, bundle_hash)
    keys = [detection_key(f['index'], d['id']) for f in bundle['frames'] for d in f['detections']]
    if len(set(keys)) != len(keys) or set(appearance['embeddings']) != set(keys):
        raise ValueError('Appearance detection keys do not exactly cover the bundle')
    if not all(_valid_vector(vector) for vector in appearance['embeddings'].values()):
        raise ValueError('Appearance vectors must be finite, L2-normalized 512D values')
    return appearance


def _points(track):
    return sorted(track['points'], key=lambda p: p['frame_index'])


def _endpoint_vector(points, appearance):
    vectors = [appearance['embeddings'].get(detection_key(p['frame_index'], p['detection_id'])) for p in points]
    if not vectors or not all(_valid_vector(v) for v in vectors):
        return None
    mean = [math.fsum(values)/len(vectors) for values in zip(*vectors)]
    norm = math.sqrt(math.fsum(x*x for x in mean))
    return [x/norm for x in mean] if norm > 1e-12 else None


def _geometry(session, left, right):
    a = gt.detection(session, left['frame_index'], left['detection_id'])['bbox']
    b = gt.detection(session, right['frame_index'], right['detection_id'])['bbox']
    gt.validate_box(session, a)
    gt.validate_box(session, b)
    height = ((a[3]-a[1])+(b[3]-b[1]))/2
    displacement = math.hypot((a[0]+a[2]-b[0]-b[2])/2, (a[1]+a[3]-b[1]-b[3])/2)/height
    areas = [(box[2]-box[0])*(box[3]-box[1]) for box in (a, b)]
    return displacement, max(areas)/min(areas)


def _box_at(session, points, index):
    left = max((p for p in points if p['frame_index'] <= index), key=lambda p:p['frame_index'])
    right = min((p for p in points if p['frame_index'] >= index), key=lambda p:p['frame_index'])
    a = gt.detection(session, left['frame_index'], left['detection_id'])['bbox']
    b = gt.detection(session, right['frame_index'], right['detection_id'])['bbox']
    if left['frame_index'] == right['frame_index']:
        return a
    start, end = (gt.frame(session, p['frame_index'])['pts'] for p in (left, right))
    fraction = (gt.frame(session, index)['pts']-start)/(end-start)
    return [x+(y-x)*fraction for x,y in zip(a,b)]


def _conflict(session, track, dancer_id, allow_selected_anchor=False, frame_range=None):
    points = _points(track)
    start, end = frame_range or (points[0]['frame_index'], points[-1]['frame_index'])
    keys = {(p['frame_index'], p['detection_id']) for p in points}
    if any((r['frame_index'], r['detection_id']) in keys for r in session.get('ignored_detections', [])):
        return '遇到人工删除的候选框，停止自动延续'
    if any(start <= i <= end for i in session['reviewed_frames']):
        return '遇到已确认帧，停止自动延续'
    for row in session['truth']:
        if not start <= row['frame_index'] <= end:
            continue
        same_person = row['role'] == 'target' and row['dancer_id'] == dancer_id
        same_detection = (row['frame_index'], row['detection_id']) in keys
        if allow_selected_anchor and same_person and same_detection and row['provenance'] == 'user_detection':
            continue
        if row['provenance'] in ('manual_box', 'user_detection') and row['bbox'] is not None and not same_person:
            if gt.iou(row['bbox'], _box_at(session, points, row['frame_index'])) >= .5:
                return '后续位置与其他身份或角色的人工框重叠，停止自动延续'
        if (same_person or same_detection) and (row['source_tracklet'] != track['id'] or
                row['provenance'] in ('manual_box', 'user_detection', 'user_visibility')):
            return '遇到已有人工标注或身份/角色分配，停止自动延续'
    return None


def assign_with_continuation(session, tracklet_id, role, dancer_id, appearance, enabled=True):
    if appearance is not None:
        _validate_identity(appearance, session, session['bundle_sha256'])
    gt.assign_tracklet(session, tracklet_id, role, dancer_id)
    assigned, links = [tracklet_id], []
    result = dict(assigned=assigned, links=links, reason='已分配当前短轨迹；未自动确认')
    if not enabled or role != 'target':
        result['reason'] = '自动延续已关闭或当前不是主舞角色；仅分配当前短轨迹'
        return result
    if appearance is None:
        result['reason'] = '缺少 OSNet 外观旁车；仅分配当前短轨迹，不以空间相邻代替外观连续'
        return result
    while True:
        current = gt.tracklet(session, assigned[-1])
        conflict = _conflict(session, current, dancer_id, allow_selected_anchor=current['id'] == tracklet_id)
        if conflict:
            result['reason'] = conflict
            return result
        points = _points(current)
        tail = points[-1]
        end_pts = gt.frame(session, tail['frame_index'])['pts']
        candidates = []
        for track in session['tracklets']:
            other = _points(track)
            if track['id'] in assigned or not other or other[0]['frame_index'] <= tail['frame_index']:
                continue
            gap = gt.frame(session, other[0]['frame_index'])['pts']-end_pts
            distance, ratio = _geometry(session, tail, other[0])
            candidates.append(dict(from_tracklet=current['id'], to_tracklet=track['id'], gap_seconds=gap,
                                   center_distance_heights=distance, area_ratio=ratio, cosine=None, margin=None,
                                   accepted=False, start_frame=other[0]['frame_index'], end_frame=other[-1]['frame_index']))
        if not candidates:
            result['reason'] = '没有后续短轨迹；已生成的分配均待人工复核'
            return result
        timely = [c for c in candidates if 0 < c['gap_seconds'] <= PARAMETERS['max_gap_seconds']+1e-9]
        if not timely:
            links.append(dict(min(candidates, key=lambda c: c['gap_seconds']), reason='time_gap'))
            result['reason'] = '后续时间间隔超过 0.5 秒，停止自动延续'
            return result
        nearby = [c for c in timely if c['center_distance_heights'] <= PARAMETERS['max_center_distance_heights'] and
                  c['area_ratio'] <= PARAMETERS['max_area_ratio']]
        if not nearby:
            links.extend(dict(c, reason='spatial_gate') for c in timely)
            result['reason'] = '后续空间位移或框面积变化过大，停止自动延续'
            return result
        # Sequential non-overlapping segments are not competing identity hypotheses.
        frontier_end = min(nearby, key=lambda c: (c['start_frame'], c['end_frame']))['end_frame']
        frontier = [c for c in nearby if c['start_frame'] <= frontier_end]
        tail_vector = _endpoint_vector(points[-PARAMETERS['endpoint_points']:], appearance)
        for candidate in frontier:
            track = gt.tracklet(session, candidate['to_tracklet'])
            vector = _endpoint_vector(_points(track)[:PARAMETERS['endpoint_points']], appearance)
            if tail_vector is not None and vector is not None:
                candidate['cosine'] = max(-1., min(1., math.fsum(a*b for a, b in zip(tail_vector, vector))))
        if any(c['cosine'] is None for c in frontier):
            links.extend(dict(c, reason='missing_appearance') for c in frontier)
            result['reason'] = '当前或候选检测缺少有效 OSNet 外观，停止自动延续'
            return result
        frontier.sort(key=lambda c: (-c['cosine'], c['start_frame'], c['to_tracklet']))
        best = frontier[0]
        best['margin'] = best['cosine']-frontier[1]['cosine'] if len(frontier) > 1 else None
        if best['cosine'] < PARAMETERS['min_cosine']:
            best['reason'] = 'appearance_gate'
            result['reason'] = 'OSNet 外观相似度不足，停止自动延续'
        elif best['margin'] is not None and best['margin'] < PARAMETERS['min_margin']-1e-9:
            best['reason'] = 'ambiguous_margin'
            result['reason'] = '候选外观差距不足，存在身份歧义，停止自动延续'
        else:
            track = gt.tracklet(session, best['to_tracklet'])
            conflict = _conflict(session, track, dancer_id)
            head = _points(track)[0]
            if not conflict and head['frame_index'] > tail['frame_index']+1:
                conflict = _conflict(session, dict(id='continuation-gap', points=[tail, head]), dancer_id,
                                     frame_range=(tail['frame_index']+1, head['frame_index']-1))
            if track.get('role') is not None or track.get('dancer_id') is not None:
                conflict = '后续短轨迹已有角色/身份分配，停止自动延续'
            if conflict:
                best['reason'], result['reason'] = 'existing_assignment', conflict
            else:
                gt.assign_tracklet(session, track['id'], role, dancer_id)
                for row in session['truth']:
                    if row['source_tracklet'] == track['id']:
                        row['provenance'] = (('interpolated_proposal' if row['frame_index'] in session['annotation_frame_indices'] else 'interpolated')
                                             if row['detection_id'] is None else 'auto_continuation_proposal')
                track['continuation'] = dict(from_tracklet=current['id'], status='DRAFT_NOT_GROUND_TRUTH',
                                             cosine=best['cosine'], margin=best['margin'], parameters=dict(PARAMETERS))
                best.update(accepted=True, reason='unreviewed_proposal')
                assigned.append(track['id'])
        links.extend(frontier)
        if not best['accepted']:
            return result
