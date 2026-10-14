"""Guarded bundle and independent annotation persistence."""
import copy
import json
import math
from pathlib import Path

import ground_truth as gt
from policy import digest, host_path, read_json, verify_asset

EDITABLE = ('setup', 'truth', 'reviewed_frames', 'tracklets', 'gap_reviews')


def validate_bundle_policy(bundle, bundle_hash, policy, policy_hash):
    if bundle.get('schema') != 'fixed-camera-pilot-v1':
        raise ValueError('Bundle policy/schema mismatch')
    if bundle['policy_sha256'] == policy_hash:
        return
    for entry in policy['annotation'].get('acceptedExistingBundles', []):
        if (entry['assetId'] == bundle['asset_id'] and entry['bundleSHA256'] == bundle_hash
                and entry['sourceSHA256'] == bundle['source_sha256']
                and entry['policySHA256'] == bundle['policy_sha256']):
            return
    raise ValueError('Bundle policy/schema mismatch')


def load_bundle(bundle_path, policy_path):
    bundle_path = Path(bundle_path).resolve()
    bundle, policy = read_json(bundle_path), read_json(policy_path)
    record = verify_asset(policy, bundle['asset_id'], 'annotation', bundle['source_path'], persist_frames=True)
    validate_bundle_policy(bundle, digest(bundle_path), policy, digest(policy_path))
    if bundle['source_sha256'] != record['sourceSHA256']:
        raise ValueError('Bundle source hash mismatch')
    if not bundle['frames']:
        raise ValueError('Empty source frame manifest')
    previous = -math.inf
    for index, frame in enumerate(bundle['frames']):
        if frame['index'] != index or not math.isfinite(frame['pts']) or frame['pts'] <= previous:
            raise ValueError('Invalid source frame timeline')
        previous = frame['pts']
        image = (bundle_path.parent/frame['image']).resolve()
        if not image.is_relative_to(bundle_path.parent):
            raise ValueError('Preview escapes the authorized bundle directory')
    for frame in bundle['frames']:
        if digest(bundle_path.parent/frame['image']) != frame['image_sha256']:
            raise ValueError('Preview hash mismatch')
    return bundle


def save_json_new(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
        stream.write('\n')


def save_draft(session, path):
    value = {key:copy.deepcopy(session[key]) for key in ('schema','asset_id','source_sha256','bundle_sha256',*EDITABLE)}
    if 'ignored_detections' in session:
        value['ignored_detections'] = copy.deepcopy(session['ignored_detections'])
    value['status'] = 'DRAFT_NOT_GROUND_TRUTH'
    if 'expected_k' in session:
        value['expected_k'] = session['expected_k']
    save_json_new(path, value)


def open_draft(bundle, bundle_hash, path):
    data = read_json(path)
    if data.get('schema') in ('fixed-camera-human-truth-v1', 'fixed-camera-human-truth-v2'):
        return session_from_truth(bundle, bundle_hash, data)
    if data.get('schema') != 'fixed-camera-human-session-v1' or data.get('bundle_sha256') != bundle_hash:
        raise ValueError('Draft belongs to a different bundle')
    if data['asset_id'] != bundle['asset_id'] or data['source_sha256'] != bundle['source_sha256']:
        raise ValueError('Draft belongs to a different video')
    session = gt.new_session(bundle, bundle_hash)
    if 'expected_k' in data:
        if type(data['expected_k']) is not int or not 1 <= data['expected_k'] <= 15:
            raise ValueError('Main dancer count must be 1..15')
        session['expected_k'] = data['expected_k']
    if 'ignored_detections' in data:
        ignored = data['ignored_detections']
        if not isinstance(ignored,list) or any(not isinstance(row,dict) or set(row) != {'frame_index','detection_id'} for row in ignored):
            raise ValueError('Invalid ignored detection records')
        for row in ignored:
            gt.detection(session,row['frame_index'],row['detection_id'])
        session['ignored_detections'] = copy.deepcopy(ignored)
    for key in EDITABLE:
        session[key] = copy.deepcopy(data.get(key, session[key]))
    for track in session['tracklets']:
        for point in track['points']:
            gt.detection(session, point['frame_index'], point['detection_id'])
    for row in session['truth']:
        gt.frame(session,row['frame_index'])
        gt.validate_role(session,row['role'],row['dancer_id'])
        if row['bbox'] is not None:
            gt.validate_box(session,row['bbox'])
    session['reviewed_frames'] = sorted(set(session['reviewed_frames']) & set(session['annotation_frame_indices']))
    for index in list(session['reviewed_frames']):
        gt.confirm_range(session,index,index)
    return session


def session_from_truth(bundle, bundle_hash, data):
    if (data.get('schema') not in ('fixed-camera-human-truth-v1', 'fixed-camera-human-truth-v2') or
            data.get('truth_authority') != 'human_image_review' or
            data.get('status') not in (None, 'COMPLETE', 'PENDING_HUMAN_CONFIRMATION') or
            data.get('bundle_sha256') != bundle_hash or data.get('asset_id') != bundle['asset_id'] or
            data.get('source_sha256') != bundle['source_sha256']):
        raise ValueError('只能重开同一视频、同一 BUNDLE 的人工真值；演示数据不可转成真值。')
    session = gt.new_session(bundle, bundle_hash)
    legacy = data['schema'] == 'fixed-camera-human-truth-v1'
    rows = []
    for source in data['frames']:
        index = source['source_frame_index']
        if abs(gt.frame(session, index)['pts']-source['pts']) > 1e-7:
            raise ValueError('真值时间戳与 BUNDLE 不一致；请核对输入文件。')
        for original in source['truth']:
            row = copy.deepcopy(original)
            if row['frame_index'] != index:
                raise ValueError('真值行与源帧索引不一致。')
            if row['bbox'] is not None:
                gt.validate_box(session, row['bbox'])
            if row['detection_id'] is not None:
                gt.detection(session, index, row['detection_id'])
            if 'interpolated' in row['provenance']:
                row['original_provenance'] = row['provenance']
                row['provenance'] = 'interpolated_proposal' if index in session['annotation_frame_indices'] else 'interpolated'
                row['user_confirmed'] = False
            elif legacy:
                gt.confirm_row(row)
            rows.append(row)
    ids = sorted({r['dancer_id'] for r in rows if r['role'] == 'target'})
    session['expected_k'] = data.get('expected_k', len(ids))
    if data.get('setup'):
        session['setup'] = copy.deepcopy(data['setup'])
    else:
        setup_frame = next((f for f in data['frames'] if {r['dancer_id'] for r in f['truth']
                           if r['role'] == 'target' and r['bbox'] is not None} == set(ids)), None)
        if setup_frame is None or not ids:
            raise ValueError('旧真值缺少可恢复的选人帧；请从原草稿打开，不要猜测主舞编号。')
        for row in setup_frame['truth']:
            if row['role'] == 'target':
                gt.set_setup_selection(session, row['dancer_id'], row['bbox'], setup_frame['source_frame_index'])
    session['truth'] = rows
    for row in rows:
        gt.validate_role(session, row['role'], row['dancer_id'])
    supplied = {f['source_frame_index'] for f in data['frames']}
    unreviewed = set(data.get('pending', {}).get('unreviewed_frame_indices', []))
    session['reviewed_frames'] = sorted((set(session['annotation_frame_indices']) & supplied)-unreviewed)
    return session
