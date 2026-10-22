"""Metadata authorization must precede every media open, including hash reads."""
import hashlib
import json
import os
import re
from pathlib import Path


def host_path(value):
    text = str(value).replace('\\', '/')
    if os.name != 'nt' and re.match(r'^[A-Za-z]:/', text):
        text = '/mnt/' + text[0].lower() + text[2:]
    elif os.name == 'nt' and text.startswith('/mnt/'):
        text = text[5].upper() + ':' + text[6:]
    return Path(text)


def digest(path):
    with host_path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_json(path):
    return json.loads(host_path(path).read_text(encoding='utf-8-sig'))


def authorize_asset(policy, asset_id, purpose, *, persist_frames=False):
    if policy.get('schema') not in ('choreostage-fixed-camera-suite-policy-v2', 'choreostage-fixed-camera-suite-policy-v3', 'choreostage-fixed-camera-suite-policy-v4'):
        raise ValueError('Fixed-camera policy required; legacy runners are not authorized')
    scope = policy['fixedCameraScope']
    if purpose not in ('annotation', 'tracking', 'scoring', 'camera-check'):
        raise ValueError('Unknown media purpose')
    rows = [r for r in policy['studioCases'] + policy['legacyPolicy']['cases'] if r['id'] == asset_id]
    row = dict(rows[0]) if len(rows) == 1 else {}
    if asset_id in scope['sealedIds'] or row.get('partition') == 'sealed':
        raise ValueError('DENY_SEALED')
    if asset_id in scope['excludedRecordingIds'] or row.get('partition') == 'excluded':
        raise ValueError('DENY_EXCLUDED')
    if len(rows) != 1:
        raise ValueError('DENY_UNREGISTERED')
    if row['partition'] == 'camera-check':
        if purpose != 'camera-check' or asset_id not in scope.get('cameraCheckIds', []):
            raise ValueError('DENY_CAMERA_CHECK_ONLY')
    elif purpose == 'camera-check':
        raise ValueError('DENY_CAMERA_CHECK_SCOPE')
    elif row['partition'] != 'development' or asset_id not in scope['developmentIds']:
        raise ValueError('DENY_OUT_OF_SCOPE')
    if purpose == 'annotation':
        annotation = policy['annotation']
        if asset_id not in annotation['allowedIds']:
            raise ValueError('HOLD_PILOT_CONFIRMATION')
        general = annotation.get('accessMode') == 'ALL_REGISTERED_DEVELOPMENT' and annotation.get('userPilotConfirmed') is True
        if not general and asset_id in annotation.get('studioOrder', []) and asset_id != annotation['currentStudioId']:
            raise ValueError('HOLD_ANNOTATION_ORDER')
    if persist_frames and asset_id in policy.get('mediaHandling', {}).get('hashReferenceOnlyIds', []):
        raise ValueError('DENY_MEDIA_CONTENT_COPY')
    if 'sourcePath' not in row and 'file' in row:
        row['sourcePath'] = policy['legacyPolicy']['authorizedCaseDirectory'] + '/' + row['file']
    metadata = policy.get('developmentSourceMetadata', {}).get(asset_id, {})
    row.update({key: metadata[key] for key in ('sourceSHA256', 'byteSize', 'width', 'height', 'declaredK') if key in metadata})
    return row


def verify_asset(policy, asset_id, purpose, source_override=None, *, persist_frames=False):
    row = authorize_asset(policy, asset_id, purpose, persist_frames=persist_frames)
    if 'sourcePath' not in row:
        inventory_path = policy['studioInventoryPath']
        if digest(inventory_path) != policy['studioInventorySHA256']:
            raise ValueError('Inventory hash mismatch')
        matches = [item for item in read_json(inventory_path)['files']
                   if item['id'] == asset_id and item['sha256'] == row.get('sourceSHA256')]
        if len(matches) != 1:
            raise ValueError('Hash reference requires one pinned inventory source')
        row['sourcePath'] = matches[0]['sourcePath']
    expected = host_path(row['sourcePath']).resolve()
    if source_override is not None and host_path(source_override).resolve() != expected:
        if policy.get('version', 0) < 5 or host_path(source_override).resolve().parent != expected.parent:
            raise ValueError('Source path differs from authorized recording')
        inventory_path = policy.get('studioInventoryPath')
        if not inventory_path:
            raise ValueError('Source path differs from authorized recording')
        if digest(inventory_path) != policy['studioInventorySHA256']:
            raise ValueError('Inventory hash mismatch')
        aliases = [item for item in read_json(inventory_path)['files']
                   if item['id'] == asset_id and item['sha256'] == row.get('sourceSHA256')
                   and item.get('renamedFromPath') and item.get('sourcePath')
                   and host_path(item['sourcePath']).resolve() == expected
                   and host_path(item['renamedFromPath']).resolve() == host_path(source_override).resolve()]
        if len(aliases) != 1:
            raise ValueError('Source path differs from authorized recording')
    if not row.get('sourceSHA256'):
        raise ValueError('Asset requires a pinned source hash before media access')
    if expected.stat().st_size != row['byteSize'] or digest(expected) != row['sourceSHA256']:
        raise ValueError('Source hash/size differs from inventory; no substitutions allowed')
    return row
