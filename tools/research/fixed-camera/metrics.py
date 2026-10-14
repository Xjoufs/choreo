"""Score already matched, independently reviewed truth against frozen signals."""
import copy
from ground_truth import scoring_row


def scoring_frames(value, require_complete=True):
    if (value.get('schema') != 'fixed-camera-human-truth-v2' or
            value.get('truth_authority') != 'human_image_review' or
            value.get('status') not in ('COMPLETE', 'PENDING_HUMAN_CONFIRMATION')):
        raise ValueError('评分只接受检测采样帧的 v2 人工真值；请先重新导出，不能读取演示或旧插值真值。')
    if require_complete and value['status'] != 'COMPLETE':
        raise ValueError('真值仍待人工补确认；只能做缺口诊断，不能发布正式评分。')
    indices = set(value['annotation_frame_indices'])
    frames = []
    for source in value['frames']:
        if source['source_frame_index'] in indices:
            row = copy.deepcopy(source)
            row['truth'] = [r for r in row['truth'] if scoring_row(r)]
            # Old association arrays must never smuggle excluded interpolation into metrics.
            row.pop('detection_assignments', None)
            frames.append(row)
    if require_complete:
        expected_k = value.get('expected_k')
        if (type(expected_k) is not int or not 1 <= expected_k <= 15 or
                len(frames) != len(indices) or {f['source_frame_index'] for f in frames} != indices or
                value.get('pending', {}).get('unreviewed_frame_indices')):
            raise ValueError('完整真值的检测帧或人数记录不完整；请重新导出。')
        for source in frames:
            ids = sorted(r['dancer_id'] for r in source['truth'] if r['role'] == 'target')
            if ids != list(range(1, expected_k+1)):
                raise ValueError('完整真值中仍存在被剔除的插值或缺少主舞；不能发布正式评分。')
    return frames


def score_non_target_substitutions(matches, frozen_reviews):
    errors = {}
    unverifiable = set()
    for row in matches:
        key = (row['frame_index'], row['dancer_id'])
        if not row.get('verified') or row.get('truth_role') is None:
            unverifiable.add(key)
        elif row['truth_role'] == 'non_target':
            errors.setdefault(key, []).append(row)
    coverage = []
    per_dancer = {}
    for (index, dancer), rows in sorted(errors.items()):
        issue_ids = sorted({issue['issue_id'] for row in rows for issue in frozen_reviews
                            if issue['start_pts'] <= row['pts'] <= issue['end_pts']
                            and (dancer in issue.get('dancer_ids', []) or row['track_id'] in issue.get('track_ids', []))})
        coverage.append(dict(frame_index=index, dancer_id=dancer, issue_ids=issue_ids))
        per_dancer[str(dancer)] = per_dancer.get(str(dancer), 0)+1
    missing = sum(not row['issue_ids'] for row in coverage)
    complete = bool(matches) and not unverifiable
    return dict(non_target_substitution_identity_frames=len(errors) if complete else None,
                non_target_substitution_video_frames=len({key[0] for key in errors}) if complete else None,
                verified_partial_identity_frames=len(errors), unverifiable_identity_frames=len(unverifiable),
                unflagged_non_target_substitution_identity_frames=missing if complete else None,
                per_main_dancer_counts=per_dancer, coverage=coverage,
                review_coverage_pass=complete and missing == 0)
