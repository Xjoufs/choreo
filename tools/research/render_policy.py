"""Read-only development partition and path gate for research renderers."""
import hashlib
import json
import os
from pathlib import Path
import re


def host_path(value, parent=None):
    text = str(value).replace('\\', '/')
    if os.name == 'nt' and re.match(r'^/mnt/[a-zA-Z]/', text):
        text = text[5].upper() + ':' + text[6:]
    elif os.name != 'nt' and re.match(r'^[A-Za-z]:/', text):
        text = '/mnt/' + text[0].lower() + text[2:]
    path = Path(text)
    return (parent / path if parent and not path.is_absolute() else path).resolve()


def assert_allowed_path(value, context, parent=None):
    resolved = host_path(value, parent)
    for spelling in [str(value), str(resolved)]:
        normalized = spelling.replace('\\', '/').lower()
        for case_id in context['deniedIds']:
            if re.search(r'(?<![a-z0-9])' + re.escape(case_id.lower()) + r'(?![a-z0-9])', normalized):
                raise ValueError('Sealed case path rejected before file content read: ' + str(value))
        tokens = re.findall(r'(?<![a-z0-9])(case\d+)(?![a-z0-9])', normalized)
        if any(token not in context['allowedIds'] for token in tokens):
            raise ValueError('Unknown or non-development case path rejected: ' + str(value))
    return resolved


def authorize_results(results, results_path):
    if not results.get('policyPath') or not results.get('policySHA256'):
        raise ValueError('A pinned policyPath and policySHA256 are required before rendering')
    policy_path = host_path(results['policyPath'], results_path.parent)
    data = policy_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != results['policySHA256'].lower():
        raise ValueError('SUITE_POLICY SHA-256 mismatch')
    policy = json.loads(data.decode('utf-8-sig'))
    original = host_path(policy['mandatoryOriginalVideo'], policy_path.parent)
    sources = {original.stem: original}
    denied = set()
    case_root = host_path(policy['authorizedCaseDirectory'], policy_path.parent)
    for case in policy['cases']:
        if case['partition'] == 'development':
            sources[case['id']] = host_path(case['file'], case_root)
        else:
            denied.add(case['id'])
    denied.update(policy.get('sealedCases', []))
    allowed = set(sources) - denied
    context = dict(allowedIds={case_id.lower() for case_id in allowed}, deniedIds=denied,
                   sources=sources, originalId=original.stem,
                   originalSHA256=policy.get('mandatoryOriginalVideoSHA256'), policySHA256=digest)
    ids = [case['id'] for case in results['cases']]
    if len(set(ids)) != len(ids) or any(case_id not in allowed for case_id in ids):
        raise ValueError('Unknown/sealed case rejected by SUITE_POLICY.partition before manifest read')
    for case in results['cases']:
        for key in ['rawPath', 'setupPath', 'frameManifestPath', 'oldComparisonPath']:
            if case.get(key):
                assert_allowed_path(case[key], context, results_path.parent)
    return context


def authorize_manifest(case_id, manifest, manifest_path, context):
    if case_id.lower() not in context['allowedIds'] or manifest.get('caseId', case_id) != case_id:
        raise ValueError('Manifest case identity is not authorized')
    if manifest.get('partition', 'development') != 'development':
        raise ValueError('Manifest partition is not development')
    source = assert_allowed_path(manifest['sourcePath'], context, manifest_path.parent)
    if os.path.normcase(str(source)) != os.path.normcase(str(context['sources'][case_id])):
        raise ValueError('Manifest source differs from the SUITE_POLICY case source')
    if case_id == context['originalId'] and context['originalSHA256'] and manifest.get('sourceSHA256') != context['originalSHA256']:
        raise ValueError('Original video manifest SHA-256 differs from SUITE_POLICY')
    for frame in manifest['frames']:
        assert_allowed_path(frame['framePath'], context, manifest_path.parent)
