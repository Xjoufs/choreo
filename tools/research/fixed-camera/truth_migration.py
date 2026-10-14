"""Read-only input audit and versioned detection-grid export; never run a detector."""
import argparse
from collections import Counter
from pathlib import Path

import ground_truth as gt
from bundle_io import load_bundle, save_draft, save_json_new, session_from_truth
from metrics import scoring_frames
from policy import digest, read_json


def audit_identity(bundle, value, dancer_id):
    grid = set(gt.annotation_indices(bundle))
    adopted = {(r['frame_index'], r['detection_id']): r['track_id'] for r in bundle.get('tracker_rows', [])}
    references = {f['source_frame_index']: next((r for r in f['truth'] if r['role'] == 'target' and
                  r['dancer_id'] == dancer_id), None) for f in value['frames']}
    rows = []
    for source in bundle['frames']:
        index = source['index']
        ref = references.get(index)
        matches = []
        if ref and ref['bbox'] is not None:
            for d in source['detections']:
                overlap = gt.iou(ref['bbox'], d['bbox'])
                if overlap >= .5:
                    matches.append(dict(detection_id=d['id'], score=d['score'], iou=overlap,
                                        tracker_id=adopted.get((index, d['id']))))
        matches.sort(key=lambda r: (-r['iou'], r['detection_id']))
        independent = bool(ref and ref['provenance'] in ('user_detection', 'manual_box', 'tracklet_proposal', 'auto_continuation_proposal'))
        explicit = next((r for r in matches if independent and r['detection_id'] == ref.get('detection_id')), None)
        if explicit is not None:
            matches.remove(explicit)
            matches.insert(0, explicit)
        if not source['detector_ran']:
            spatial_status = 'detector_not_run'
        elif not ref or ref['bbox'] is None:
            spatial_status = 'no_reference'
        elif not matches:
            spatial_status = 'no_spatial_match'
        elif explicit is None and len(matches) > 1 and matches[0]['iou']-matches[1]['iou'] < .05:
            spatial_status = 'ambiguous_reference'
        else:
            spatial_status = 'matched'
        if index not in grid:
            classification = 'not_scheduled'
        elif spatial_status != 'matched':
            classification = spatial_status
        elif matches[0]['tracker_id'] is not None:
            classification = 'adopted'
        elif matches[0]['score'] < .1:
            classification = 'low_score_not_adopted'
        else:
            classification = 'detection_not_adopted'
        rows.append(dict(frame_index=index, pts=source['pts'], sampled=index in grid,
                         detector_ran=source['detector_ran'], spatial_match_status=spatial_status,
                         reference_provenance=ref['provenance'] if ref else None,
                         selected_detection_id=matches[0]['detection_id'] if spatial_status == 'matched' else None,
                         independent_reference=independent, classification=classification, candidates=matches))
    def summarize(selected):
        return dict(frame_count=len(selected), counts=dict(Counter(r['classification'] for r in selected)),
                    detector_match_counts=dict(Counter(r['spatial_match_status'] for r in selected)),
                    no_spatial_match_frames=[r['frame_index'] for r in selected if r['spatial_match_status'] == 'no_spatial_match'],
                    low_score_not_adopted_frames=[r['frame_index'] for r in selected if r['classification'] == 'low_score_not_adopted'],
                    detection_not_adopted_frames=[r['frame_index'] for r in selected if r['classification'] == 'detection_not_adopted'],
                    ambiguous_frames=[r['frame_index'] for r in selected if r['spatial_match_status'] in ('no_reference', 'ambiguous_reference')])
    return dict(schema='fixed-camera-detection-gap-audit-v1', dancer_id=dancer_id,
                candidate_confidence_floor=bundle.get('candidate_config', {}).get('confidence_floor'),
                method='Explicit human detection ID first; otherwise existing boxes matched to ALL retained scores by IoU>=0.5, margin<0.05 ambiguous. No image inference.',
                limitation='Interpolated references are diagnostic only. No spatial match is not a verified model miss. Scores below the saved confidence floor are unknown.',
                sampled=summarize([r for r in rows if r['sampled']]), all_source_frames=summarize(rows), rows=rows)


def migrate(bundle_path, policy_path, input_path, output_dir):
    before = digest(input_path)
    bundle = load_bundle(bundle_path, policy_path)
    original = read_json(input_path)
    session = session_from_truth(bundle, digest(bundle_path), original)
    exported = gt.export_truth(session, allow_partial=True)
    exported['derived_from'] = dict(path=str(Path(input_path).resolve()), sha256=before,
                                   rule='Only recorded sampling indices; interpolation excluded; legacy human-confirmed detection proposals normalized with original_provenance.')
    audit = audit_identity(bundle, original, 2)
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=False)
    truth_path = output/'studio-05.truth-10hz.json'
    save_json_new(truth_path, exported)
    for dancer in sorted({r['dancer_id'] for r in exported['pending']['rows']}):
        gt.propose_gaps(session, dancer)
    draft_path = output/'studio-05.pending-review-draft.json'
    save_draft(session, draft_path)
    audit_path = output/'studio-05.dancer-2-audit.json'
    save_json_new(audit_path, audit)
    reopened = read_json(truth_path)
    scored = scoring_frames(reopened, require_complete=False)
    if [f['source_frame_index'] for f in scored] != session['annotation_frame_indices']:
        raise ValueError('Reopened export does not match the recorded sampling grid')
    if digest(input_path) != before:
        raise ValueError('Original truth changed during migration; do not accept this export')
    by_index = {r['frame_index']:r for r in audit['rows']}
    gap_evidence = []
    for pending in exported['pending']['rows']:
        row = by_index.get(pending['frame_index']) if pending['dancer_id'] == 2 else None
        gap_evidence.append(dict(pending, evidence=row))
    result = dict(input_sha256=before, output=str(truth_path.resolve()), output_sha256=digest(truth_path),
                  source_frames=len(bundle['frames']), sampling_frames=len(scored),
                  retained_identity_frames=sum(len(f['truth']) for f in scored), pending=exported['pending'],
                  dancer_2_sampled=audit['sampled'], dancer_2_all_frames=audit['all_source_frames'],
                  pending_evidence=gap_evidence, draft=str(draft_path.resolve()), audit=str(audit_path.resolve()))
    save_json_new(output/'MIGRATION.json', result)
    read_json(draft_path)
    read_json(audit_path)
    print(__import__('json').dumps(result, ensure_ascii=False, separators=(',', ':')))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('bundle', 'policy', 'input', 'output'):
        parser.add_argument('--'+name, required=True)
    args = parser.parse_args()
    migrate(args.bundle, args.policy, args.input, args.output)
