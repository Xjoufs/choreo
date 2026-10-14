"""Independent human truth. Tracklets and interpolation are unreviewed proposals."""
import copy
import math
import uuid

ROLES = ('target', 'non_target', 'mirror', 'bystander')
VISIBILITY = ('visible', 'occluded', 'out_of_view', 'unverifiable')
SCORING_PROVENANCE = ('user_detection', 'tracklet_proposal', 'manual_box', 'occluded')


def annotation_indices(bundle):
    indices = bundle.get('pilot_config', {}).get('sampled_source_indices')
    if indices is None:
        indices = [f['index'] for f in bundle['frames'] if f['detector_ran']]
    if not indices or indices != sorted(set(indices)) or any(
            type(i) is not int or not 0 <= i < len(bundle['frames']) or not bundle['frames'][i]['detector_ran'] for i in indices):
        raise ValueError('检测采样索引无效；请核对原始 BUNDLE，不要按帧号猜测采样点。')
    return list(indices)


def new_session(bundle, bundle_hash):
    return dict(schema='fixed-camera-human-session-v1', asset_id=bundle['asset_id'],
                source_sha256=bundle['source_sha256'], bundle_sha256=bundle_hash,
                width=bundle['width'], height=bundle['height'], frames=copy.deepcopy(bundle['frames']),
                tracklets=copy.deepcopy(bundle['tracklets']), setup=[], truth=[], reviewed_frames=[],
                annotation_frame_indices=annotation_indices(bundle), gap_reviews=[])


def frame(session, index):
    if type(index) is not int or not 0 <= index < len(session['frames']):
        raise ValueError('Unknown source frame')
    result = session['frames'][index]
    if result['index'] != index:
        raise ValueError('Source frame indices must be contiguous')
    return result


def frame_candidates(session, index):
    return frame(session, index)['detections']


def iou(a, b):
    intersection = max(0, min(a[2], b[2])-max(a[0], b[0])) * max(0, min(a[3], b[3])-max(a[1], b[1]))
    union = (a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1])-intersection
    return intersection / union if union > 0 else 0


def validate_box(session, box):
    if len(box) != 4 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in box):
        raise ValueError('Invalid box coordinates')
    x1, y1, x2, y2 = box
    if not (0 <= x1 < x2 <= session['width'] and 0 <= y1 < y2 <= session['height']):
        raise ValueError('Box must be inside the source frame')


def detection(session, index, detection_id):
    rows = [r for r in frame_candidates(session, index) if r['id'] == detection_id]
    if len(rows) != 1:
        raise ValueError('Unknown detection ID on this source frame')
    return rows[0]


def tracklet(session, tracklet_id):
    rows = [r for r in session['tracklets'] if r['id'] == tracklet_id]
    if len(rows) != 1:
        raise ValueError('Unknown tracklet')
    return rows[0]


def seed_candidates(session, box, setup_pts):
    candidates = []
    for track in session['tracklets']:
        near = [p for p in track['points'] if abs(frame(session, p['frame_index'])['pts']-setup_pts) <= 2+1e-9]
        if not near:
            continue
        point = min(near, key=lambda p: abs(frame(session, p['frame_index'])['pts']-setup_pts))
        if iou(box, detection(session, point['frame_index'], point['detection_id'])['bbox']) >= .3:
            candidates.append(track['id'])
    return candidates


def set_setup_selection(session, dancer_id, box, index):
    validate_box(session, box)
    at = frame(session, index)
    if type(dancer_id) is not int or not 1 <= dancer_id <= 15:
        raise ValueError('Main dancer ID must be 1..15')
    if any(s['frame_index'] != index for s in session['setup'] if s['dancer_id'] != dancer_id):
        raise ValueError('All main dancers must be selected on the same setup frame')
    candidates = seed_candidates(session, box, at['pts'])
    selection = dict(dancer_id=dancer_id, bbox=list(box), frame_index=index, pts=at['pts'],
                     candidate_tracklet_ids=candidates, seed_tracklet_id=None)
    session['setup'] = [s for s in session['setup'] if s['dancer_id'] != dancer_id] + [selection]
    session['reviewed_frames'] = []
    return candidates


def choose_seed(session, dancer_id, tracklet_id):
    selected = next((s for s in session['setup'] if s['dancer_id'] == dancer_id), None)
    if selected is None or tracklet_id not in selected['candidate_tracklet_ids']:
        raise ValueError('Seed must match an explicit setup selection within +/-2 seconds')
    selected['seed_tracklet_id'] = tracklet_id


def validate_role(session, role, dancer_id):
    if role not in ROLES:
        raise ValueError('Unknown role')
    if role == 'target' and dancer_id not in [s['dancer_id'] for s in session['setup']]:
        raise ValueError('Select this main dancer on the setup frame first')
    if role != 'target' and dancer_id is not None:
        raise ValueError('Non-target roles must not receive a main dancer ID')


def put_truth(session, row, proposal=False):
    if proposal and dict(frame_index=row['frame_index'], detection_id=row['detection_id']) in session.get('ignored_detections', []):
        return
    rows = session['truth']
    old = [r for r in rows if r['frame_index'] == row['frame_index'] and
           (r['object_id'] == row['object_id'] or (row['detection_id'] is not None and r['detection_id'] == row['detection_id']))]
    if proposal and any(scoring_row(r) or r['provenance'] == 'user_visibility' for r in old):
        return
    for previous in old:
        rows.remove(previous)
    rows.append(row)
    session['reviewed_frames'] = [i for i in session['reviewed_frames'] if i != row['frame_index']]
    for gap in session.get('gap_reviews', []):
        if gap['dancer_id'] == row['dancer_id'] and gap['start_frame'] <= row['frame_index'] <= gap['end_frame']:
            gap['checked'] = False


def make_row(index, role, dancer_id, box, provenance, detection_id=None, object_id=None, source_tracklet=None):
    return dict(frame_index=index, object_id=f'main-{dancer_id}' if role == 'target' else object_id or uuid.uuid4().hex,
                role=role, dancer_id=dancer_id, bbox=list(box) if box is not None else None,
                visibility='visible', provenance=provenance, detection_id=detection_id, source_tracklet=source_tracklet,
                user_confirmed=provenance in ('user_detection', 'manual_box', 'occluded'))


def label_detection(session, index, detection_id, role, dancer_id):
    validate_role(session, role, dancer_id)
    box = detection(session, index, detection_id)['bbox']
    put_truth(session, make_row(index, role, dancer_id, box, 'user_detection', detection_id, f'detection-{detection_id}'))


def add_manual_box(session, index, bbox, dancer_id, role='target'):
    frame(session, index)
    validate_box(session, bbox)
    validate_role(session, role, dancer_id)
    put_truth(session, make_row(index, role, dancer_id, bbox, 'manual_box'))


def mark_visibility(session, index, dancer_id, visibility):
    frame(session, index)
    validate_role(session, 'target', dancer_id)
    if visibility not in VISIBILITY[1:]:
        raise ValueError('Use a visible box for visible truth')
    row = make_row(index, 'target', dancer_id, None, 'occluded' if visibility == 'occluded' else 'user_visibility')
    row['visibility'] = visibility
    put_truth(session, row)


def assign_tracklet(session, tracklet_id, role, dancer_id):
    validate_role(session, role, dancer_id)
    track = tracklet(session, tracklet_id)
    points = sorted(track['points'], key=lambda p: p['frame_index'])
    anchors = {p['frame_index']: detection(session, p['frame_index'], p['detection_id']) for p in points}
    start, end = min(anchors), max(anchors)
    session['truth'] = [r for r in session['truth'] if r['source_tracklet'] != tracklet_id]
    for index in range(start, end+1):
        if index in anchors:
            box, det_id, provenance = anchors[index]['bbox'], anchors[index]['id'], 'tracklet_proposal'
        else:
            left = max(i for i in anchors if i < index)
            right = min(i for i in anchors if i > index)
            fraction = (frame(session,index)['pts']-frame(session,left)['pts'])/(frame(session,right)['pts']-frame(session,left)['pts'])
            box = [a+(b-a)*fraction for a,b in zip(anchors[left]['bbox'], anchors[right]['bbox'])]
            det_id = None
            provenance = 'interpolated_proposal' if index in session['annotation_frame_indices'] else 'interpolated'
        put_truth(session, make_row(index, role, dancer_id, box, provenance, det_id,
                                   f'object-{tracklet_id}', tracklet_id), proposal=True)
    track.update(role=role, dancer_id=dancer_id)


def split_tracklet(session, tracklet_id, index):
    frame(session, index)
    track = tracklet(session, tracklet_id)
    left = [p for p in track['points'] if p['frame_index'] < index]
    right = [p for p in track['points'] if p['frame_index'] >= index]
    if not left or not right:
        raise ValueError('Split must leave detections on both sides')
    new_id = tracklet_id + '-' + uuid.uuid4().hex[:8]
    session['tracklets'].append(dict(track, id=new_id, points=right))
    track['points'] = left
    for row in session['truth']:
        if row['source_tracklet'] == tracklet_id and row['frame_index'] >= index:
            row['source_tracklet'] = new_id
    session['reviewed_frames'] = []
    return new_id


def propose_gaps(session, dancer_id):
    validate_role(session, 'target', dancer_id)
    known = {r['frame_index']: r for r in session['truth'] if r['role'] == 'target' and r['dancer_id'] == dancer_id}
    anchors = sorted(i for i, r in known.items() if scoring_row(r) and r['bbox'] is not None)
    grid = set(session['annotation_frame_indices'])
    reviews = session.setdefault('gap_reviews', [])
    for left, right in zip(anchors, anchors[1:]):
        missing = [i for i in sorted(grid) if left < i < right and not scoring_row(known.get(i, {}))]
        if not missing or any(r['visibility'] != 'visible' for i, r in known.items() if left < i < right):
            continue
        gap_id = f'{dancer_id}:{left}:{right}'
        if any(g['id'] == gap_id and g['checked'] for g in reviews):
            continue
        reviews[:] = [g for g in reviews if g['id'] != gap_id]
        midpoint = (frame(session, left)['pts'] + frame(session, right)['pts']) / 2
        for index in range(left+1, right):
            if scoring_row(known.get(index, {})):
                continue
            t = (frame(session, index)['pts']-frame(session, left)['pts'])/(frame(session, right)['pts']-frame(session, left)['pts'])
            box = [a+(b-a)*t for a, b in zip(known[left]['bbox'], known[right]['bbox'])]
            candidate = nearby_detection(session, index, dancer_id, box) if index in grid else None
            row = make_row(index, 'target', dancer_id, candidate['bbox'] if candidate else box,
                           'detection_proposal' if candidate else 'interpolated_proposal' if index in grid else 'interpolated',
                           candidate['id'] if candidate else None)
            row['gap_id'] = gap_id
            put_truth(session, row, proposal=True)
        reviews.append(dict(id=gap_id, dancer_id=dancer_id, start_frame=left, end_frame=right,
                            midpoint_frame=min(missing, key=lambda i: abs(frame(session, i)['pts']-midpoint)), checked=False))


def nearby_detection(session, index, dancer_id, box):
    occupied = {r['detection_id'] for r in session['truth'] if r['frame_index'] == index and
                (r['role'] != 'target' or r['dancer_id'] != dancer_id)}
    ignored = {r['detection_id'] for r in session.get('ignored_detections', []) if r['frame_index'] == index}
    choices = sorted(((iou(box, d['bbox']), d['id'], d) for d in frame_candidates(session, index)
                      if d['id'] not in occupied | ignored), reverse=True)
    # This is a visual-review proposal gate, not a tracker or scoring threshold.
    if choices and choices[0][0] >= .3 and (len(choices) == 1 or choices[0][0]-choices[1][0] >= .05):
        return choices[0][2]
    return None


def scoring_row(row):
    return row.get('provenance') in SCORING_PROVENANCE and (
        row['provenance'] != 'tracklet_proposal' or row.get('user_confirmed') is True)


def confirm_row(row):
    if row['provenance'] in ('auto_continuation_proposal', 'detection_proposal'):
        row['original_provenance'] = row['provenance']
        row['provenance'] = 'tracklet_proposal' if row['source_tracklet'] else 'user_detection'
    if row['provenance'] == 'user_visibility' and row['visibility'] == 'occluded':
        row['original_provenance'], row['provenance'] = 'user_visibility', 'occluded'
    if row['provenance'] in SCORING_PROVENANCE:
        row['user_confirmed'] = True


def confirm_range(session, start, end):
    expected = session.get('expected_k')
    if expected is not None and (type(expected) is not int or not 1 <= expected <= 15 or
            len(session['setup']) != expected or {s['dancer_id'] for s in session['setup']} != set(range(1, expected+1))):
        raise ValueError('请先在①选人中选满 K 位主舞，再逐段确认和导出；人数不符时修改 K 并应用。')
    frame(session, start)
    frame(session, end)
    if start > end or not session['setup']:
        raise ValueError('Select main dancers and a valid review range first')
    indices = [i for i in session['annotation_frame_indices'] if start <= i <= end]
    for index in indices:
        rows = [r for r in session['truth'] if r['frame_index'] == index]
        assigned_detections = [r['detection_id'] for r in rows if r['detection_id'] is not None]
        if len(assigned_detections) != len(set(assigned_detections)):
            raise ValueError(f'Frame {index}: one detection has conflicting truth assignments')
        for detection_id in assigned_detections:
            detection(session,index,detection_id)
        for selected in session['setup']:
            matches = [r for r in rows if r['role'] == 'target' and r['dancer_id'] == selected['dancer_id']]
            if len(matches) != 1:
                raise ValueError(f'Frame {index}: main dancer {selected["dancer_id"]} needs one box or explicit visibility state')
        for row in rows:
            validate_role(session, row['role'], row['dancer_id'])
            if row['visibility'] == 'visible':
                validate_box(session, row['bbox'])
            elif row['visibility'] not in VISIBILITY or row['bbox'] is not None:
                raise ValueError('Invalid visibility truth')
    for row in session['truth']:
        if row['frame_index'] in indices:
            confirm_row(row)
    session['reviewed_frames'] = sorted((set(session['reviewed_frames']) | set(indices)) & set(session['annotation_frame_indices']))


def export_truth(session, allow_partial=False):
    indices = session['annotation_frame_indices']
    ids = sorted(s['dancer_id'] for s in session['setup'])
    if not ids or ids != list(range(1, session.get('expected_k', len(ids))+1)):
        raise ValueError('请先在①选人中选满 K 位主舞，再导出。')
    if not allow_partial:
        if not set(indices) <= set(session['reviewed_frames']):
            raise ValueError('检测采样帧尚未全部确认；请到③逐段确认，或导出待补确认版本。')
        confirm_range(session, 0, len(session['frames'])-1)
    frames = []
    missing = []
    for index in indices:
        source = frame(session, index)
        rows = [r for r in session['truth'] if r['frame_index'] == index and scoring_row(r)]
        for dancer in ids:
            matches = [r for r in rows if r['role'] == 'target' and r['dancer_id'] == dancer]
            if len(matches) != 1:
                missing.append(dict(frame_index=index, pts=source['pts'], dancer_id=dancer))
        ignored = {r['detection_id'] for r in session.get('ignored_detections', []) if r['frame_index'] == source['index']}
        possible = sorted([(iou(d['bbox'], r['bbox']), d['id'], j) for d in source['detections']
                           for j,r in enumerate(rows) if d['id'] not in ignored and r['bbox'] is not None], reverse=True)
        matches, used = {}, set()
        for score, det_id, j in possible:
            if score >= .5 and det_id not in matches and j not in used:
                matches[det_id] = rows[j]
                used.add(j)
        assignments = [dict(detection_id=d['id'], dancer_id=matches.get(d['id'], {}).get('dancer_id'),
                            role=matches.get(d['id'], {}).get('role', 'unmatched')) for d in source['detections']]
        frames.append(dict(source_frame_index=source['index'], pts=source['pts'], truth=copy.deepcopy(rows),
                           detector_ran=source['detector_ran'], detection_assignments=assignments))
    unreviewed = sorted(set(indices)-set(session['reviewed_frames']))
    if missing and not allow_partial:
        raise ValueError(f'仍有 {len(missing)} 个人物帧仅有插值或缺少确认；请选检测框、手动补框或标遮挡。')
    return dict(schema='fixed-camera-human-truth-v2', truth_authority='human_image_review',
                status='PENDING_HUMAN_CONFIRMATION' if missing or unreviewed else 'COMPLETE',
                annotation_frame_indices=list(indices), expected_k=len(ids),
                setup=copy.deepcopy(session['setup']),
                pending=dict(frame_indices=sorted({r['frame_index'] for r in missing}), identity_frame_count=len(missing),
                             rows=missing, unreviewed_frame_indices=unreviewed),
                asset_id=session['asset_id'], source_sha256=session['source_sha256'], bundle_sha256=session['bundle_sha256'],
                matching='greedy descending IoU>=0.5, one-to-one; independent truth boxes retained for other detectors',
                frames=frames)
