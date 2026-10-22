"""Score already matched, independently reviewed truth against frozen signals."""
import copy
from ground_truth import iou, reviewed_row, scoring_row


def scoring_frames(value, require_complete=True):
    if (value.get('schema') != 'fixed-camera-human-truth-v2' or
            value.get('truth_authority') not in ('human_image_review', 'human_and_agent_image_review', 'mixed_review_with_rule_completion') or
            value.get('status') not in ('COMPLETE', 'PENDING_HUMAN_CONFIRMATION')):
        raise ValueError('评分只接受检测采样帧的 v2 人工真值；请先重新导出，不能读取演示或旧插值真值。')
    if require_complete and value['status'] != 'COMPLETE':
        raise ValueError('真值仍待人工补确认；只能做缺口诊断，不能发布正式评分。')
    indices = set(value['annotation_frame_indices'])
    frames = []
    for source in value['frames']:
        if source['source_frame_index'] in indices:
            row = copy.deepcopy(source)
            row['review_states'] = [r for r in row['truth'] if reviewed_row(r)]
            uncertain = any(r.get('role') == 'target' and r.get('visibility') in ('uncertain', 'unverifiable')
                            for r in row['review_states'])
            row['score_exclusion'] = 'uncertain_frame' if uncertain else None
            row['excluded_dancer_ids'] = sorted(r['dancer_id'] for r in row['review_states']
                                               if r.get('role') == 'target' and not scoring_row(r))
            row['truth'] = [] if uncertain else [r for r in row['review_states'] if scoring_row(r)]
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
            ids = sorted(r['dancer_id'] for r in source['review_states'] if r['role'] == 'target')
            if ids != list(range(1, expected_k+1)):
                raise ValueError('完整真值中仍存在被剔除的插值或缺少主舞；不能发布正式评分。')
    return frames


def classify_predictions(value, predictions, require_complete=True):
    """Apply the same truth-derived exclusion mask to every tracker, before matching."""
    frames = {f['source_frame_index']: f for f in scoring_frames(value, require_complete)}
    result = []
    for original in predictions:
        row = copy.deepcopy(original)
        if row['frame_index'] not in frames:
            raise ValueError('跟踪输出不在真值的检测采样帧上；请先按同一采样时间对齐。')
        frame = frames[row['frame_index']]
        row.update(evaluation='scored', exclusion_reason=None, overlapping_truth_ids=[])
        if frame['score_exclusion']:
            row.update(evaluation='excluded', exclusion_reason=frame['score_exclusion'])
        elif row['dancer_id'] in frame['excluded_dancer_ids']:
            state = next(r for r in frame['review_states'] if r.get('role') == 'target' and r['dancer_id'] == row['dancer_id'])
            if state.get('visibility') == 'interpolated':
                row.update(evaluation='excluded', exclusion_reason='interpolated_identity')
                result.append(row)
                continue
            overlaps = sorted(r['dancer_id'] for r in frame['truth'] if r.get('role') == 'target' and
                              r['dancer_id'] != row['dancer_id'] and r.get('bbox') is not None and
                              row.get('bbox') is not None and iou(row['bbox'], r['bbox']) > .3)
            row.update(evaluation='predicted' if overlaps else 'excluded',
                       exclusion_reason='occluded_identity', overlapping_truth_ids=overlaps)
        result.append(row)
    return result


def score_identity_frames(value, predictions):
    """Per-video visible identity coverage; not a substitute for IDF1/IDSW."""
    frames = scoring_frames(value)
    classified = classify_predictions(value, predictions)
    counts = {}
    for frame in frames:
        index = frame['source_frame_index']
        truth = [r for r in frame['truth'] if r['role'] == 'target']
        output = [p for p in classified if p['frame_index'] == index and p['evaluation'] == 'scored']
        pairs = sorted((iou(r['bbox'], p['bbox']), j, k) for j, r in enumerate(truth)
                       for k, p in enumerate(output) if p.get('bbox') is not None)
        matched, used = {}, set()
        for overlap, j, k in reversed(pairs):
            if overlap >= .5 and j not in matched and k not in used:
                matched[j] = output[k]['dancer_id']
                used.add(k)
        for j, row in enumerate(truth):
            dancer = row['dancer_id']
            count = counts.setdefault(str(dancer), dict(visible_identity_frames=0, correct_identity_frames=0))
            count['visible_identity_frames'] += 1
            count['correct_identity_frames'] += matched.get(j) == dancer
    for count in counts.values():
        count['identity_accuracy'] = count['correct_identity_frames']/count['visible_identity_frames']
    return dict(per_dancer=counts, predicted_outputs=sum(p['evaluation'] == 'predicted' for p in classified),
                excluded_outputs=sum(p['evaluation'] == 'excluded' for p in classified),
                uncertain_video_frames=sum(f['score_exclusion'] == 'uncertain_frame' for f in frames))


def score_non_target_substitutions(matches, frozen_reviews, truth=None):
    masked = classify_predictions(truth, matches) if truth is not None else matches
    excluded = [r for r in masked if r.get('evaluation') in ('excluded', 'predicted')]
    matches = [r for r in masked if r.get('evaluation') not in ('excluded', 'predicted')]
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
    return dict(excluded_or_predicted_identity_frames=len(excluded),
                non_target_substitution_identity_frames=len(errors) if complete else None,
                non_target_substitution_video_frames=len({key[0] for key in errors}) if complete else None,
                verified_partial_identity_frames=len(errors), unverifiable_identity_frames=len(unverifiable),
                unflagged_non_target_substitution_identity_frames=missing if complete else None,
                per_main_dancer_counts=per_dancer, coverage=coverage,
                review_coverage_pass=complete and missing == 0)
