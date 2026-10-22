"""Independent human truth. Tracklets and interpolation are unreviewed proposals."""
import copy
import math
import uuid

ROLES = ('target', 'non_target', 'mirror', 'bystander')
VISIBILITY = ('visible', 'occluded', 'uncertain', 'out_of_view', 'unverifiable', 'interpolated')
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
    if 'interpolated' in row['provenance'] and interpolation_blocked(session, row):
        if row['frame_index'] not in session['annotation_frame_indices'] or row['role'] != 'target':
            return
        if any(r['frame_index'] == row['frame_index'] and r['role'] == 'target' and
               r['dancer_id'] == row['dancer_id'] and r['visibility'] != 'visible' for r in session['truth']):
            return
        original = row
        row = make_row(row['frame_index'], 'target', row['dancer_id'], None, 'occluded_proposal')
        row.update(visibility='occluded', suggestion_reasons=['overlap_iou_gt_0.3'], suggested_from=original)
    if proposal and dict(frame_index=row['frame_index'], detection_id=row['detection_id']) in session.get('ignored_detections', []):
        return
    rows = session['truth']
    old = [r for r in rows if r['frame_index'] == row['frame_index'] and
           (r['object_id'] == row['object_id'] or (row['detection_id'] is not None and r['detection_id'] == row['detection_id']))]
    if proposal and any(reviewed_row(r) for r in old):
        return
    for previous in old:
        invalidate_rule_anchors(session, previous['frame_index'], previous['dancer_id'])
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
    row['user_confirmed'] = True
    put_truth(session, row)


def interpolation_blocked(session, candidate):
    rows = [r for r in session['truth'] if r['frame_index'] == candidate['frame_index'] and
            r['role'] == 'target' and r['bbox'] is not None and
            (r['dancer_id'] != candidate['dancer_id'] or r['object_id'] != candidate['object_id'])]
    if candidate['role'] == 'target' and candidate['bbox'] is not None:
        rows.append(candidate)
    if any(r['frame_index'] == candidate['frame_index'] and r['dancer_id'] == candidate['dancer_id'] and
           r['role'] == 'target' and r['visibility'] != 'visible' for r in session['truth']):
        return True
    return any(a['dancer_id'] != b['dancer_id'] and iou(a['bbox'], b['bbox']) > .3
               for j, a in enumerate(rows) for b in rows[j+1:])


def occlusion_ranges(session, merge_seconds=.5):
    grouped = {}
    for row in session['truth']:
        if row['provenance'] == 'occluded_proposal':
            review_id = row.get('review_id', '') if row.get('review_state') == 'needs_human' else ''
            grouped.setdefault((row['dancer_id'], review_id), {})[row['frame_index']] = row
    ranges = []
    for (dancer, review_id), rows in sorted(grouped.items()):
        current = None
        grid = session['annotation_frame_indices']
        for position, index in enumerate(grid):
            if index not in rows:
                continue
            adjacent = current is not None and position > 0 and grid[position-1] == current['end_frame']
            if current is None or (not review_id and not adjacent and
                    frame(session, index)['pts']-frame(session, current['end_frame'])['pts'] > merge_seconds+1e-9):
                current = dict(dancer_id=dancer, start_frame=index, end_frame=index, frame_indices=[], reasons=[])
                if review_id:
                    current.update({key: copy.deepcopy(rows[index].get(key)) for key in
                                    ('review_id', 'review_state', 'review_tendency', 'review_basis', 'review_images')})
                ranges.append(current)
            current['end_frame'] = index
            current['frame_indices'].append(index)
            current['reasons'] = sorted(set(current['reasons']) | set(rows[index]['suggestion_reasons']))
    return sorted(ranges, key=lambda r: (r['start_frame'], r['dancer_id']))


def filter_short_occlusions(session):
    grid = session['annotation_frame_indices']
    for segment in occlusion_ranges(session, merge_seconds=0):
        indices, dancer = segment['frame_indices'], segment['dancer_id']
        if segment.get('review_id'):
            continue
        if len(indices) != 2 or 'overlap_iou_gt_0.3' in segment['reasons']:
            continue
        first, last = grid.index(indices[0]), grid.index(indices[-1])
        if first == 0 or last == len(grid)-1:
            continue
        left, right = grid[first-1], grid[last+1]
        anchors = [[r for r in session['truth'] if r['frame_index'] == i and r['dancer_id'] == dancer
                    and r['role'] == 'target' and r['bbox'] is not None and 'interpolated' not in r['provenance']]
                   for i in (left, right)]
        if any(len(rows) != 1 for rows in anchors) or iou(anchors[0][0]['bbox'], anchors[1][0]['bbox']) <= .5:
            continue
        replacements = []
        gap_id = f'{dancer}:{left}:{right}'
        for index in indices:
            fraction = (frame(session, index)['pts']-frame(session, left)['pts']) / (frame(session, right)['pts']-frame(session, left)['pts'])
            box = [a+(b-a)*fraction for a, b in zip(anchors[0][0]['bbox'], anchors[1][0]['bbox'])]
            # A short gap does not override the existing no-interpolation-in-overlap rule.
            if any(r['frame_index'] == index and r['role'] == 'target' and r['dancer_id'] != dancer
                   and r['bbox'] is not None and iou(box, r['bbox']) > .3 for r in session['truth']):
                break
            row = make_row(index, 'target', dancer, box, 'interpolated_proposal')
            row.update(gap_id=gap_id, occlusion_filter='two_sample_continuous_gap')
            replacements.append(row)
        if len(replacements) != 2:
            continue
        mapping = {r['frame_index']: r for r in replacements}
        session['truth'] = [mapping[r['frame_index']] if r['frame_index'] in mapping and
                            r['role'] == 'target' and r['dancer_id'] == dancer and
                            r['provenance'] == 'occluded_proposal' else r for r in session['truth']]
        if not any(g['id'] == gap_id for g in session['gap_reviews']):
            session['gap_reviews'].append(dict(id=gap_id, dancer_id=dancer, start_frame=left, end_frame=right,
                                               midpoint_frame=indices[0], checked=False))


def propose_occlusions(session):
    """Missing/overlapping proposals are suggestions, never human observations."""
    grid = session['annotation_frame_indices']
    grouped = {}
    for row in session['truth']:
        if row['role'] == 'target':
            grouped.setdefault(row['frame_index'], []).append(row)
    suggestions, overlaps = {}, set()
    for index, rows in grouped.items():
        boxes = [r for r in rows if r['bbox'] is not None]
        for j, a in enumerate(boxes):
            for b in boxes[j+1:]:
                if a['dancer_id'] != b['dancer_id'] and iou(a['bbox'], b['bbox']) > .3:
                    overlaps.add(index)
                    for r in (a, b):
                        suggestions.setdefault((index, r['dancer_id']), set()).add('overlap_iou_gt_0.3')
    for selected in session['setup']:
        dancer, run = selected['dancer_id'], []
        for index in [*grid, None]:
            rows = [r for r in grouped.get(index, []) if r['dancer_id'] == dancer]
            has_state = any(reviewed_row(r) or (r.get('suggested_from', r)['bbox'] is not None and
                            'interpolated' not in r.get('suggested_from', r)['provenance']) for r in rows)
            if index is not None and not has_state:
                run.append(index)
                continue
            if len(run) >= 2:
                for missing in run:
                    suggestions.setdefault((missing, dancer), set()).add('consecutive_missing_sampled_boxes')
            run = []
    # Remove only synthetic display boxes; confirmed human geometry is immutable.
    session['truth'] = [r for r in session['truth'] if not
                        (r['frame_index'] in overlaps and 'interpolated' in r['provenance'] and
                         r['frame_index'] not in grid)]
    for (index, dancer), reasons in sorted(suggestions.items()):
        if index not in grid:
            continue
        old = [r for r in grouped.get(index, []) if r['dancer_id'] == dancer]
        if any(reviewed_row(r) for r in old) or len(old) > 1:
            continue
        if old and old[0]['provenance'] == 'occluded_proposal':
            continue
        row = make_row(index, 'target', dancer, None, 'occluded_proposal')
        row.update(visibility='occluded', suggestion_reasons=sorted(reasons))
        if old:
            row['suggested_from'] = copy.deepcopy(old[0])
        put_truth(session, row, proposal=True)
    filter_short_occlusions(session)
    midpoints = {(r['frame_index'], r['dancer_id']) for r in session['truth'] if r['bbox'] is not None}
    session['gap_reviews'] = [g for g in session.get('gap_reviews', []) if g['checked'] or
                              (g['midpoint_frame'], g['dancer_id']) in midpoints]
    return occlusion_ranges(session)


def update_reviewed_frames(session, start, end):
    indices = set(review_indices(session, start, end))
    grouped = {i: [] for i in indices}
    for row in session['truth']:
        if row['frame_index'] in grouped:
            grouped[row['frame_index']].append(row)
    reviewed = set(session['reviewed_frames'])-indices
    for index, rows in grouped.items():
        try:
            validate_review_frame(session, index, rows)
        except ValueError:
            continue
        if all(reviewed_row(r) for r in rows):
            reviewed.add(index)
    session['reviewed_frames'] = sorted(reviewed)


def confirm_occlusion_suggestion(session, dancer_id, start, end):
    indices = set(review_indices(session, start, end))
    rows = [r for r in session['truth'] if r['frame_index'] in indices and r['dancer_id'] == dancer_id and
            r['provenance'] == 'occluded_proposal']
    if not rows:
        raise ValueError('此范围没有该编号的遮挡建议；请按 J 跳到下一段建议，再确认或改为可见/分不清。')
    for row in rows:
        confirm_row(row)
    update_reviewed_frames(session, start, end)


def assign_tracklet(session, tracklet_id, role, dancer_id):
    validate_role(session, role, dancer_id)
    track = tracklet(session, tracklet_id)
    points = sorted(track['points'], key=lambda p: p['frame_index'])
    anchors = {p['frame_index']: detection(session, p['frame_index'], p['detection_id']) for p in points}
    start, end = min(anchors), max(anchors)
    for row in session['truth']:
        if row['source_tracklet'] == tracklet_id:
            invalidate_rule_anchors(session, row['frame_index'], row['dancer_id'])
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
    return reviewed_row(row) and row.get('visibility', 'occluded' if row.get('provenance') == 'occluded' else 'visible') == 'visible'


def reviewed_row(row):
    if 'rule_review' in row:
        return rule_completed(row)
    if row.get('provenance') == 'agent_reviewed':
        return bool(row.get('review_basis') and row.get('review_id') and len(row.get('review_images', [])) >= 3)
    if row.get('provenance') == 'user_visibility':
        return row.get('visibility') in VISIBILITY[1:] and row.get('user_confirmed') is True
    return row.get('provenance') in SCORING_PROVENANCE and (
        row['provenance'] != 'tracklet_proposal' or row.get('user_confirmed') is True)


def confirm_row(row):
    if 'rule_review' in row:
        return
    if row['provenance'] == 'occluded_proposal':
        row['original_provenance'], row['provenance'] = 'occluded_proposal', 'occluded'
    if row['provenance'] in ('auto_continuation_proposal', 'detection_proposal'):
        row['original_provenance'] = row['provenance']
        row['provenance'] = 'tracklet_proposal' if row['source_tracklet'] else 'user_detection'
    if row['provenance'] == 'user_visibility' and row['visibility'] == 'occluded':
        row['original_provenance'], row['provenance'] = 'user_visibility', 'occluded'
    if row['provenance'] in (*SCORING_PROVENANCE, 'user_visibility'):
        row['user_confirmed'] = True


def review_indices(session, start, end):
    expected = session.get('expected_k')
    if expected is not None and (type(expected) is not int or not 1 <= expected <= 15 or
            len(session['setup']) != expected or {s['dancer_id'] for s in session['setup']} != set(range(1, expected+1))):
        raise ValueError('请先在①选人中选满 K 位主舞，再逐段确认和导出；人数不符时修改 K 并应用。')
    frame(session, start)
    frame(session, end)
    if start > end or not session['setup']:
        raise ValueError('Select main dancers and a valid review range first')
    return [i for i in session['annotation_frame_indices'] if start <= i <= end]


def validate_review_frame(session, index, rows):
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
        elif row['visibility'] == 'interpolated' and rule_completed(row):
            if row['bbox'] is not None:
                validate_box(session, row['bbox'])
        elif row['visibility'] not in VISIBILITY or row['bbox'] is not None:
            raise ValueError('Invalid visibility truth')


def confirm_range(session, start, end):
    indices = review_indices(session, start, end)
    for index in indices:
        rows = [r for r in session['truth'] if r['frame_index'] == index]
        validate_review_frame(session, index, rows)
    for row in session['truth']:
        if row['frame_index'] in indices:
            confirm_row(row)
    session['reviewed_frames'] = sorted((set(session['reviewed_frames']) | set(indices)) & set(session['annotation_frame_indices']))


def review_range(session, start, end):
    indices = review_indices(session, start, end)
    if not indices:
        raise ValueError('此范围没有检测采样帧；请用左右方向键跳到检测帧后重新选择范围。')
    grouped = {i: [] for i in indices}
    for row in session['truth']:
        if row['frame_index'] in grouped:
            grouped[row['frame_index']].append(row)
    accepted, unresolved = [], []
    for index, rows in grouped.items():
        issues = []
        for selected in session['setup']:
            dancer = selected['dancer_id']
            matches = [r for r in rows if r['role'] == 'target' and r['dancer_id'] == dancer]
            if len(matches) != 1:
                issues.append(dict(dancer_id=dancer, kind='missing_box' if not matches else 'duplicate_identity',
                                   reason='缺框' if not matches else '编号重复'))
            else:
                candidate = copy.deepcopy(matches[0])
                confirm_row(candidate)
                if not reviewed_row(candidate):
                    issues.append(dict(dancer_id=dancer, kind='interpolated' if 'interpolated' in candidate['provenance'] else 'not_scorable',
                                       reason='仅插值，请选检测框或明确遮挡/分不清' if 'interpolated' in candidate['provenance'] else '尚无确认状态'))
        try:
            validate_review_frame(session, index, rows)
        except ValueError as error:
            # Keep every missing identity, not just the first validation exception.
            if not issues or 'needs one box or explicit visibility state' not in str(error):
                issues.append(dict(dancer_id=None, kind='invalid_frame', reason=str(error)))
        if issues:
            unresolved.append(dict(frame_index=index, pts=frame(session,index)['pts'], issues=issues))
        else:
            accepted.append(index)
    pending = []
    for item in unresolved:
        index = item['frame_index']
        if not any(p['kind'] in ('missing_box', 'interpolated', 'not_scorable') for p in item['issues']):
            continue
        assigned = [r for r in grouped[index] if r['bbox'] is not None and 'interpolated' not in r['provenance']]
        ignored = {r['detection_id'] for r in session.get('ignored_detections', []) if r['frame_index'] == index}
        used = {r['detection_id'] for r in assigned if r['detection_id'] is not None} | ignored
        manual = [r for r in assigned if r['detection_id'] is None]
        pairs = sorted((iou(d['bbox'], r['bbox']), d['id'], j) for d in frame_candidates(session, index)
                       for j, r in enumerate(manual) if d['id'] not in used)
        matched = set()
        for overlap, detection_id, j in reversed(pairs):
            if overlap >= .5 and detection_id not in used and j not in matched:
                used.add(detection_id)
                matched.add(j)
        unused = [d['id'] for d in frame_candidates(session, index) if d['id'] not in used]
        if unused:
            pending.append(dict(item, detection_ids=unused))
    return dict(scheduled_frame_count=len(indices), confirmed_frame_indices=accepted, pending=pending, unresolved=unresolved)


def confirm_available_range(session, start, end):
    result = review_range(session, start, end)
    accepted = set(result['confirmed_frame_indices'])
    before = set(session['reviewed_frames'])
    for row in session['truth']:
        if row['frame_index'] in accepted:
            confirm_row(row)
    pending = {p['frame_index'] for p in result['unresolved']}
    session['reviewed_frames'] = sorted(((before | accepted)-pending) & set(session['annotation_frame_indices']))
    result['newly_confirmed_frame_count'] = len(accepted-before)
    result['reviewed_frame_count'] = len(session['reviewed_frames'])
    return result


def export_truth(session, allow_partial=False):
    indices = session['annotation_frame_indices']
    ids = sorted(s['dancer_id'] for s in session['setup'])
    if not ids or ids != list(range(1, session.get('expected_k', len(ids))+1)):
        raise ValueError('请先在①选人中选满 K 位主舞，再导出。')
    if not allow_partial:
        if not set(indices) <= set(session['reviewed_frames']):
            raise ValueError('检测采样帧尚未全部确认；请到③逐段确认，或导出待补确认版本。')
        if occlusion_ranges(session):
            raise ValueError('仍有未确认的遮挡建议；请观看对应范围后确认，不能直接导出为人工真值。')
        confirm_range(session, 0, len(session['frames'])-1)
    frames = []
    missing = []
    for index in indices:
        source = frame(session, index)
        rows = [r for r in session['truth'] if r['frame_index'] == index and reviewed_row(r)]
        for dancer in ids:
            matches = [r for r in rows if r['role'] == 'target' and r['dancer_id'] == dancer]
            if len(matches) != 1:
                missing.append(dict(frame_index=index, pts=source['pts'], dancer_id=dancer))
        ignored = {r['detection_id'] for r in session.get('ignored_detections', []) if r['frame_index'] == source['index']}
        possible = sorted([(iou(d['bbox'], r['bbox']), d['id'], j) for d in source['detections']
                           for j,r in enumerate(rows) if d['id'] not in ignored and r['bbox'] is not None and scoring_row(r)], reverse=True)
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
    pending = review_range(session, 0, len(session['frames'])-1)['pending']
    agent_rows = [r for r in session['truth'] if r['provenance'] == 'agent_reviewed' and reviewed_row(r)]
    rule_rows = [r for r in session['truth'] if rule_completed(r)]
    return dict(schema='fixed-camera-human-truth-v2',
                truth_authority='mixed_review_with_rule_completion' if rule_rows else
                                'human_and_agent_image_review' if agent_rows else 'human_image_review',
                agent_review_notice='agent_reviewed rows have not been individually verified by a human' if agent_rows else None,
                rule_review_notice='rule-completed rows are machine-derived, not human or agent image review' if rule_rows else None,
                status='PENDING_HUMAN_CONFIRMATION' if missing or unreviewed else 'COMPLETE',
                annotation_frame_indices=list(indices), expected_k=len(ids),
                setup=copy.deepcopy(session['setup']),
                pending=dict(frame_indices=[r['frame_index'] for r in pending], detection_frames=pending,
                             identity_frame_count=len(missing), rows=missing, unreviewed_frame_indices=unreviewed,
                             occlusion_suggestions=occlusion_ranges(session)),
                completion_policy='explicit states or authorized short-gap-v1 rules; rule results are machine, not human review',
                evaluation_policy='visible-only; interpolated and occluded identities excluded; any uncertain makes entire sampled frame unscored',
                asset_id=session['asset_id'], source_sha256=session['source_sha256'], bundle_sha256=session['bundle_sha256'],
                matching='greedy descending IoU>=0.5, one-to-one; independent truth boxes retained for other detectors',
                frames=frames)


def invalidate_rule_anchors(session, index, dancer):
    invalidated = set()
    for row in session['truth']:
        rule = row.get('rule_review', {})
        if row['dancer_id'] == dancer and index in rule.get('anchor_frames', []):
            rule['invalidated'] = True
            invalidated.add(row['frame_index'])
    session['reviewed_frames'] = [i for i in session['reviewed_frames'] if i not in invalidated]


def rule_completed(row):
    rule = row.get('rule_review', {})
    anchors = rule.get('anchor_frames', [])
    index = row.get('frame_index')
    if (rule.get('version') != 'short-gap-v1' or rule.get('invalidated') or row.get('source_class') != 'machine' or
            len(anchors) != 2 or not all(type(i) is int for i in anchors) or type(index) is not int or
            not anchors[0] < index < anchors[1] or rule.get('gap_samples') not in (1, 2)):
        return False
    method, visibility, provenance = rule.get('method'), row.get('visibility'), row.get('provenance')
    if method == 'interpolation':
        return visibility == provenance == 'interpolated' and row.get('detection_id') is None
    if method == 'occluded_bracket':
        return visibility == provenance == 'occluded' and row.get('bbox') is None
    if method == 'candidate_iou':
        overlaps = rule.get('ious', [])
        return (visibility == 'visible' and provenance == 'rule_confirmed_detection' and len(overlaps) == 2 and
                all(isinstance(v, (int, float)) and math.isfinite(v) and .5 < v <= 1 for v in overlaps))
    return False


def complete_short_gaps(session):
    """Complete bounded states from fixed reviewed anchors; never cascade rule anchors."""
    grid = session['annotation_frame_indices']
    positions = {index: pos for pos, index in enumerate(grid)}
    by_key = {}
    for row in session['truth']:
        if row['role'] == 'target' and row['frame_index'] in positions:
            by_key.setdefault((row['frame_index'], row['dancer_id']), []).append(row)
    anchors = {}
    for (index, dancer), rows in by_key.items():
        if len(rows) == 1 and reviewed_row(rows[0]) and 'rule_review' not in rows[0]:
            anchors.setdefault(dancer, {})[index] = copy.deepcopy(rows[0])
    before = set(session['reviewed_frames'])
    changed, unresolved = [], []
    for index in grid:
        if index in before:
            continue
        for selected in session['setup']:
            dancer = selected['dancer_id']
            rows = by_key.get((index, dancer), [])
            if len(rows) == 1 and reviewed_row(rows[0]):
                continue
            item = dict(frame_index=index, pts=frame(session, index)['pts'], dancer_id=dancer)
            known = anchors.get(dancer, {})
            left = max((i for i in known if i < index), default=None)
            right = min((i for i in known if i > index), default=None)
            if len(rows) > 1 or left is None or right is None or positions[right]-positions[left]-1 not in (1, 2):
                unresolved.append(dict(item, reason='重复编号、缺少两端已复核锚点，或缺口超过 2 个采样帧'))
                continue
            a, b = known[left], known[right]
            states = (a['visibility'], b['visibility'])
            original = copy.deepcopy(rows[0]) if rows else None
            rule = dict(version='short-gap-v1', anchor_frames=[left, right],
                        gap_samples=positions[right]-positions[left]-1, anchor_states=list(states),
                        anchor_provenance=[a['provenance'], b['provenance']],
                        anchor_human_confirmed=[a.get('user_confirmed', False), b.get('user_confirmed', False)])
            if states == ('occluded', 'occluded'):
                row = make_row(index, 'target', dancer, None, 'occluded')
                row['visibility'] = 'occluded'
                rule['method'] = 'occluded_bracket'
            elif set(states) <= {'visible', 'occluded'} and (states != ('visible', 'visible') or
                    not rows or rows[0]['bbox'] is None or 'interpolated' in rows[0]['provenance']):
                box = None
                if states == ('visible', 'visible'):
                    fraction = (frame(session, index)['pts']-frame(session, left)['pts']) / (frame(session, right)['pts']-frame(session, left)['pts'])
                    box = [x+(y-x)*fraction for x, y in zip(a['bbox'], b['bbox'])]
                    if any(r['frame_index'] == index and r['role'] == 'target' and r['dancer_id'] != dancer and
                           r['bbox'] is not None and iou(box, r['bbox']) > .3 for r in session['truth']):
                        box = None
                row = make_row(index, 'target', dancer, box, 'interpolated')
                row['visibility'] = 'interpolated'
                rule['method'] = 'interpolation'
            elif states == ('visible', 'visible') and rows and rows[0]['bbox'] is not None:
                overlaps = [iou(rows[0]['bbox'], r['bbox']) for r in (a, b)]
                if not all(v > .5 for v in overlaps):
                    unresolved.append(dict(item, reason='候选框与前后已复核框的 IoU 未同时 > 0.5',
                                           anchor_frames=[left, right], ious=overlaps))
                    continue
                row = copy.deepcopy(rows[0])
                row['provenance'] = 'rule_confirmed_detection'
                rule.update(method='candidate_iou', ious=overlaps)
            else:
                unresolved.append(dict(item, reason='锚点状态不适用自动规则', anchor_states=states))
                continue
            row.update(rule_review=rule, source_class='machine', user_confirmed=False,
                       original_provenance=original['provenance'] if original else None)
            for old in rows:
                session['truth'].remove(old)
            session['truth'].append(row)
            changed.append(dict(item, before=original, after=copy.deepcopy(row)))
    update_reviewed_frames(session, grid[0], grid[-1])
    return dict(changed=changed, unresolved=unresolved, newly_completed_frames=sorted(set(session['reviewed_frames'])-before),
                reviewed_frame_count=len(session['reviewed_frames']), rule_version='short-gap-v1')
