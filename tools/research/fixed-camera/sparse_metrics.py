"""稀疏身份真值评分器：冻结的稀疏真值 vs 一份「预测」。

预测统一格式（研究链与 iPhone 导出都先转成它）：
    {"frames": [{"pts": float, "source_frame_index": int,
                 "persons": [{"dancer_id": int|null, "track_id": str, "bbox_norm": [x1,y1,x2,y2]}]}],
     "review_signals": [{"pts_start": float, "pts_end": float,
                         "dancers": [int...], "track_ids": [str...], "reason": str}]}

判定按「谁的框盖住了 d 的真值点」（点归属规则，2026-11-04 用户确认为规格，取代 T1-2 原文
「看 d 号框里装的是谁」的写法；T1-2 自洽检查与现有测试一直按此规则）。每个检查点、每位可见
主舞 d，取 pts 最近的预测帧，|Δpts| ≤ 1/(2·Hz)：
- 有 `dancer_id == d` 的框盖住 d 的点                → correct
- 否则有别的主舞编号的框盖住 d 的点                  → identity_error（wrong = 那个编号）
- 否则 → missing（d 的点不在任何带编号的框里，不论别处有没有 d 号框；只被未带编号的框盖住也是 missing，
  另计 missing_with_unnumbered_box_checkpoints——「人在、号丢了」不是认错。用户 2026-11-04 决定，
  原先记 identity_error(wrong=null) 的口径作废；决定前看过的结果：studio-05/10 与 case1-640 的 ROI-off 评分）
- identity_error 时，若本检查点有非跟踪对象点落在任一非 d 号框里 → 改记 non_target_substitution
- d 为 occluded / out_of_view 而预测仍给了 d 的框 → phantom（单列，不算错认）
- 任一主舞为 uncertain 的检查点整体不计分
复核信号：与检查点 pts 相距 ≤ 1/(2·Hz) 且点名 d、或点名「带 d 编号 / 盖住 d 点」的框的 track，
或不点名任何人，即算覆盖。

主指标 `unflagged_identity_errors` = 未被任何 review_signals 区间（覆盖该 pts 且
涉及该主舞或其 track）覆盖的 identity_error 检查点数，目标 0。

自测：`python -m unittest test_sparse_metrics -v`
自洽检查：`python sparse_metrics.py --self-check studio-05`
"""
import argparse
import json
import math
from pathlib import Path

PREDICTION_SCHEMA = 'choreostage-prediction-v1'
RESULT_SCHEMA = 'choreostage-sparse-score-v1'


def _bbox_norm_from_px(bbox, image_size):
    width, height = float(image_size[0]), float(image_size[1])
    return [round(bbox[0] / width, 6), round(bbox[1] / height, 6),
            round(bbox[2] / width, 6), round(bbox[3] / height, 6)]


def _bbox_px_from_norm(bbox, image_size):
    width, height = float(image_size[0]), float(image_size[1])
    return [bbox[0] * width, bbox[1] * height, bbox[2] * width, bbox[3] * height]


def point_in_bbox(point, bbox):
    """点是否落在框内（含边界）。point 与 bbox 必须同一坐标系。"""
    if point is None or bbox is None:
        return False
    return bbox[0] <= point[0] <= bbox[2] and bbox[1] <= point[1] <= bbox[3]


def iou(a, b):
    if not a or not b:
        return 0.0
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    if x2 <= x1 or y2 <= y1:
        return 0.0
    inter = (x2 - x1) * (y2 - y1)
    area_a = max(0.0, (a[2] - a[0])) * max(0.0, (a[3] - a[1]))
    area_b = max(0.0, (b[2] - b[0])) * max(0.0, (b[3] - b[1]))
    return inter / (area_a + area_b - inter) if area_a + area_b - inter > 0 else 0.0


def convert_row_predictions(rows, image_size, review_signals=None):
    """研究链的扁平行（frame_index/pts/dancer_id/track_id/bbox 像素）→ 统一格式。

    帧号只能取自数据源自己的 `frame_index`；缺字段直接报错，不按 10 Hz 猜
    （决策 2026-10-24 18:40 第 2 项 c）。
    """
    frames = {}
    for row in rows:
        pts = float(row['pts'])
        if 'frame_index' not in row:
            raise ValueError('扁平行缺 frame_index：帧号必须来自数据源本身，不能按 10 Hz 推算')
        frame = frames.setdefault(pts, {'pts': pts,
                                        'source_frame_index': int(row['frame_index']),
                                        'persons': []})
        bbox = row.get('bbox')
        if bbox is None:
            continue
        frame['persons'].append({
            'dancer_id': row.get('dancer_id'),
            'track_id': None if row.get('track_id') is None else str(row['track_id']),
            'bbox_norm': _bbox_norm_from_px(bbox, image_size),
            'bbox_px': list(bbox),
        })
    return {'schema': PREDICTION_SCHEMA,
            'frames': [frames[pts] for pts in sorted(frames)],
            'review_signals': list(review_signals or [])}


def _iphone_analysis(project):
    """找 App 导出的帧数组：顶层 `frames` 或 `autoAnalysis`/`analysisPreview` 包装。"""
    if isinstance(project.get('frames'), list):
        return project, project['frames']
    for key in ('autoAnalysis', 'analysisPreview'):
        analysis = project.get(key)
        if isinstance(analysis, dict) and isinstance(analysis.get('frames'), list):
            return analysis, analysis['frames']
    raise ValueError('iPhone 导出里找不到 frames：需要顶层 frames 或 autoAnalysis.frames')


def _iphone_fps(project, analysis, fps):
    """帧率来源顺序：显式 fps → autoAnalysis/top 的 fps / videoFps / sampleFps。"""
    if fps is not None:
        return float(fps)
    for source in (analysis, project):
        for key in ('fps', 'videoFps', 'sampleFps'):
            value = source.get(key)
            if isinstance(value, (int, float)) and float(value) > 0:
                return float(value)
    return None


def _iphone_bbox(value):
    """App 的 bbox 是 {x1,y1,x2,y2} 对象；也接受 {x,y,width,height} 与四数序列。"""
    if isinstance(value, dict):
        if all(key in value for key in ('x1', 'y1', 'x2', 'y2')):
            return [float(value['x1']), float(value['y1']), float(value['x2']), float(value['y2'])]
        if all(key in value for key in ('x', 'y', 'width', 'height')):
            x, y = float(value['x']), float(value['y'])
            return [x, y, x + float(value['width']), y + float(value['height'])]
        raise ValueError('iPhone bbox 缺字段：需要 {x1,y1,x2,y2} 或 {x,y,width,height}')
    parts = [float(piece) for piece in value]
    if len(parts) != 4:
        raise ValueError('bbox 必须是四个数')
    return parts


def convert_iphone_export(project, image_size=None, review_signals=None, fps=None):
    """App 导出（`autoAnalysis.frames[]`，每帧 `timestamp`、`persons[]`、`identityBreaks[]`）→ 统一格式。

    对齐 App 真实导出 schema（决策 2026-10-25 03:35 第 3 项）：
    - 帧时间：`pts` / `timeSeconds` / `timestamp`；
    - bbox：`{x1,y1,x2,y2}` 对象（也接受 `{x,y,width,height}` 与四数序列）；
    - identityBreaks：`{trackId, timestamp, reason}`（兼容旧 `trackIds`/`ptsStart`）；
    - 层级：自动识别 `autoAnalysis`/`analysisPreview` 包装；
    - 帧号来源：每帧 `frameIndex` → `fps`/`videoFps`/`sampleFps`（或显式 `fps=`）→ 报错，不猜。
    """
    analysis, raw_frames = _iphone_analysis(project)
    resolved_fps = _iphone_fps(project, analysis, fps)
    frames, signals = [], list(review_signals or [])
    for frame in raw_frames:
        frame_size = image_size
        if frame_size is None:
            image = frame.get('imageSize') or {}
            if image.get('width') and image.get('height'):
                frame_size = [float(image['width']), float(image['height'])]
        persons = []
        for person in frame.get('persons') or []:
            dancer = person.get('targetDancerId', person.get('target_dancer_id'))
            bbox = person.get('bbox')
            if bbox is None:
                continue
            if frame_size is None:
                raise ValueError('iPhone 导出缺画面尺寸：需要 image_size 参数或每帧 imageSize')
            values = _iphone_bbox(bbox)
            persons.append({
                'dancer_id': dancer,
                'track_id': None if person.get('track_id', person.get('trackId')) is None
                            else str(person.get('track_id', person.get('trackId'))),
                'bbox_norm': _bbox_norm_from_px(values, frame_size),
                'bbox_px': values,
            })
        pts_value = frame.get('pts', frame.get('timeSeconds', frame.get('timestamp')))
        if pts_value is None:
            raise ValueError('iPhone 导出帧缺时间戳：需要 pts / timeSeconds / timestamp')
        pts = float(pts_value)
        explicit_index = frame.get('frameIndex', frame.get('frame_index'))
        if explicit_index is not None:
            frame_index = int(explicit_index)
        elif resolved_fps:
            frame_index = int(round(pts * float(resolved_fps)))
        else:
            raise ValueError(
                'iPhone 导出缺帧号：需要每帧 frameIndex/frame_index，或 fps/videoFps/sampleFps'
                '（缺字段的那一帧 pts=%.6f）' % pts)
        frames.append({'pts': pts, 'source_frame_index': frame_index, 'persons': persons})
        if frame.get('needsReview'):
            signals.append({'pts_start': pts, 'pts_end': pts,
                            'dancers': [], 'track_ids': [], 'reason': 'needsReview'})
        for brk in frame.get('identityBreaks') or []:
            when = brk.get('timestamp', brk.get('ptsStart', brk.get('pts_start', pts)))
            track = brk.get('trackId', brk.get('track_id'))
            if track is not None:
                track_ids = [str(track)]
            else:
                track_ids = [str(t) for t in brk.get('trackIds', brk.get('track_ids', [])) or []]
            dancers = list(brk.get('dancerIds', brk.get('dancer_ids', [])) or [])
            if not track_ids and not dancers:
                raise ValueError(
                    'iPhone 导出 identityBreak 既无 trackId 也无 trackIds/dancerIds：空信号会被当作'
                    '「该时刻所有人都已提示」（pts=%.6f，reason=%s）'
                    % (float(when), brk.get('reason', '')))
            signals.append({'pts_start': float(when),
                            'pts_end': float(brk.get('ptsEnd', brk.get('pts_end', when))),
                            'dancers': dancers,
                            'track_ids': track_ids,
                            'reason': brk.get('reason', 'identity_break')})
    frames.sort(key=lambda row: row['pts'])
    return {'schema': PREDICTION_SCHEMA, 'frames': frames, 'review_signals': signals}


def nearest_frame(prediction, pts, hz):
    """|Δpts| ≤ 1/(2·Hz) 内最近的预测帧；没有则 None。"""
    tolerance = 1.0 / (2.0 * float(hz))
    best, best_delta = None, None
    for frame in prediction['frames']:
        delta = abs(frame['pts'] - float(pts))
        if delta <= tolerance and (best_delta is None or delta < best_delta):
            best, best_delta = frame, delta
    return best


def _signal_covers(signals, pts, tolerance, dancer, track_ids):
    """|Δpts| ≤ tolerance 内是否有涉及该主舞或其 track 的复核信号。

    App 的 identityBreak / needsReview 是帧时刻上的零宽信号，而检查点 pts 是网格值，
    所以按与 nearest_frame 相同的容差窗口判定相交，不要求区间恰好包含检查点 pts。
    """
    hits = []
    for signal in signals:
        if signal['pts_end'] < float(pts) - tolerance or signal['pts_start'] > float(pts) + tolerance:
            continue
        dancers = {str(d) for d in (signal.get('dancers') or [])}
        tracks = {str(t) for t in (signal.get('track_ids') or [])}
        if not dancers and not tracks:
            hits.append(signal)
        elif str(dancer) in dancers or (track_ids & tracks):
            hits.append(signal)
    return hits


def _merge_signals(signals):
    """按时间合并重叠/相接的复核信号，返回 [(start, end)]。"""
    spans = sorted((float(s['pts_start']), float(s['pts_end'])) for s in signals)
    merged = []
    for start, end in spans:
        if merged and start <= merged[-1][1] + 1e-9:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [tuple(pair) for pair in merged]


def review_items_per_minute(signals, duration_pts):
    spans = _merge_signals(signals)
    duration = max(float(duration_pts), 1e-9)
    per_minute = len(spans) / (duration / 60.0)
    window = []
    for start in spans:
        window.append(sum(1 for other in spans if other[0] <= start[0] < other[0] + 60.0))
    return {'items': len(spans), 'items_per_minute': round(per_minute, 6),
            'max_items_in_60s': max(window) if window else 0}


def score(truth, prediction, image_size=None, duration_pts=None):
    """按 T1-2 的口径给一份预测打分，返回逐检查点明细与指标。"""
    image_size = image_size or truth['image_size']
    hz = float(truth.get('detection_hz') or 10)
    non_target_points = {}
    for entry in truth.get('non_targets') or []:
        non_target_points.setdefault(entry['pts'], []).append(entry)

    checkpoints, counts = [], {'correct': 0, 'identity_error': 0, 'missing': 0,
                               'phantom': 0, 'non_target_substitution': 0, 'skipped_uncertain': 0}
    failures = []
    for row in truth['checkpoints']:
        pts = row['pts']
        dancers = row['dancers']
        if any(entry['state'] == 'uncertain' for entry in dancers.values()):
            counts['skipped_uncertain'] += 1
            checkpoints.append({'pts': pts, 'skipped': 'uncertain'})
            continue
        frame = nearest_frame(prediction, pts, hz)
        persons = frame['persons'] if frame else []
        outcomes = {}
        for dancer, entry in sorted(dancers.items(), key=lambda kv: int(kv[0])):
            if entry['state'] == 'visible':
                point = entry['point_xy_norm']
                same = [p for p in persons if str(p.get('dancer_id')) == dancer and point_in_bbox(point, p['bbox_norm'])]
                if same:
                    outcome, wrong = 'correct', None
                else:
                    wrongs = [p for p in persons if p.get('dancer_id') is not None
                              and str(p.get('dancer_id')) != dancer and point_in_bbox(point, p['bbox_norm'])]
                    if wrongs:
                        outcome, wrong = 'identity_error', str(wrongs[0]['dancer_id'])
                    else:
                        # 只被未带编号的框盖住也算 missing：数字丢了不是认错（用户 2026-11-04 决定，
                        # 原先记 identity_error(wrong=null) 的口径作废）；另计一个细分指标便于看「人在、号丢了」
                        outcome, wrong = 'missing', None
                        if any(point_in_bbox(point, p['bbox_norm']) and p.get('dancer_id') is None for p in persons):
                            counts['missing_with_unnumbered_box'] = counts.get('missing_with_unnumbered_box', 0) + 1
                    if outcome == 'identity_error':
                        for other in non_target_points.get(pts, []):
                            if any(point_in_bbox(other['point_xy_norm'], p['bbox_norm']) for p in persons
                                   if str(p.get('dancer_id')) != dancer):
                                outcome = 'non_target_substitution'
            else:
                phantom = any(str(p.get('dancer_id')) == dancer for p in persons)
                outcome, wrong = ('phantom' if phantom else 'correct'), None
            counts[outcome] = counts.get(outcome, 0) + 1
            # 只看与该主舞有关的框：带着它编号的框，以及（可见时）盖住它真值点的框。
            point = entry.get('point_xy_norm') if entry['state'] == 'visible' else None
            track_ids = {str(p['track_id']) for p in persons if p.get('track_id') is not None
                         and (str(p.get('dancer_id')) == dancer or point_in_bbox(point, p['bbox_norm']))}
            hits = _signal_covers(prediction['review_signals'], pts, 1.0 / (2.0 * hz), dancer, track_ids)
            flagged = bool(hits)
            outcomes[dancer] = {'state': entry['state'], 'outcome': outcome,
                                'wrong_dancer_id': wrong, 'flagged': flagged,
                                'signal_reasons': [h['reason'] for h in hits]}
            if outcome in ('identity_error', 'non_target_substitution') and not flagged:
                failures.append({'pts': pts, 'dancer_id': int(dancer),
                                 'wrong_dancer_id': None if wrong is None else int(wrong),
                                 'kind': outcome})
        checkpoints.append({'pts': pts, 'source_frame_index': row.get('source_frame_index'),
                            'frame_pts': None if frame is None else frame['pts'],
                            'dancers': outcomes})

    switches = 0
    per_dancer_series = {}
    for row in checkpoints:
        if row.get('skipped'):
            continue
        for dancer, info in row['dancers'].items():
            per_dancer_series.setdefault(dancer, []).append(info['outcome'])
    for series in per_dancer_series.values():
        switches += sum(1 for a, b in zip(series, series[1:]) if a == 'correct' and b == 'identity_error')

    duration = float(duration_pts or (truth['checkpoints'][-1]['pts'] - truth['checkpoints'][0]['pts']))
    items = review_items_per_minute(prediction['review_signals'], duration)
    unflagged = sum(1 for failure in failures if failure['kind'] in ('identity_error', 'non_target_substitution'))
    return {
        'schema': RESULT_SCHEMA,
        'source_id': truth['source_id'],
        'truth_sha256': truth.get('source_sha256'),
        'checkpoints': checkpoints,
        'metrics': {
            'unflagged_identity_errors': unflagged,
            'identity_error_checkpoints': counts['identity_error'] + counts['non_target_substitution'],
            'correct_checkpoints': counts['correct'],
            'missing_checkpoints': counts['missing'],
            'missing_with_unnumbered_box_checkpoints': counts.get('missing_with_unnumbered_box', 0),
            'phantom_checkpoints': counts['phantom'],
            'non_target_substitution_checkpoints': counts['non_target_substitution'],
            'skipped_uncertain_checkpoints': counts['skipped_uncertain'],
            'identity_switches': switches,
            'review_items_per_minute': items['items_per_minute'],
            'review_items': items['items'],
            'max_review_items_in_60s': items['max_items_in_60s'],
            'duration_seconds': round(duration, 6),
        },
        'failure_cases': failures,
    }


def aggregate(results, must_include=('worst_video', 'failure_cases')):
    """多视频汇总：按主指标取最差视频；报告必须含最差视频与失败案例。"""
    if not results:
        raise ValueError('没有结果可汇总')
    worst = max(results, key=lambda row: (row['metrics']['unflagged_identity_errors'],
                                          row['metrics']['identity_error_checkpoints']))
    table = [{'source_id': row['source_id'],
              'unflagged_identity_errors': row['metrics']['unflagged_identity_errors'],
              'identity_error_checkpoints': row['metrics']['identity_error_checkpoints'],
              'review_items_per_minute': row['metrics']['review_items_per_minute']}
             for row in results]
    report = {'schema': RESULT_SCHEMA + '-report', 'videos': table,
              'worst_video': {'source_id': worst['source_id'],
                              'unflagged_identity_errors': worst['metrics']['unflagged_identity_errors']},
              'failure_cases': [{'source_id': row['source_id'], **case}
                                for row in results for case in row['failure_cases']]}
    missing = [key for key in must_include if key not in report]
    if missing:
        raise ValueError('报告缺少必填项：' + ','.join(missing))
    return report


def derive_sparse_from_dense(dense, interval=5.0, detection_hz=None):
    """用冻结的逐帧真值派生稀疏真值：网格点取最近采样帧的框中心作为点。"""
    hz = float(detection_hz or dense.get('detection_hz') or 10)
    frames = sorted(dense['frames'], key=lambda row: row['source_frame_index'])
    if not frames:
        raise ValueError('逐帧真值为空')
    duration = frames[-1]['pts']
    setup_pts = dense.get('setup', {}).get('setup_pts', frames[0]['pts']) if isinstance(dense.get('setup'), dict) else frames[0]['pts']
    k = int(dense.get('expected_k') or max(r['dancer_id'] for f in frames for r in f['truth'] if r.get('dancer_id')))
    truth = {'schema': 'choreostage-sparse-identity-truth-v1',
             'source_id': dense.get('asset_id'), 'source_sha256': dense.get('source_sha256'),
             'image_size': dense.get('image_size') or [dense['width'], dense['height']],
             'K': k, 'setup_pts': float(setup_pts), 'formal_start_pts': None,
             'checkpoint_interval_seconds': float(interval), 'detection_hz': hz,
             'checkpoints': [], 'events': [], 'non_targets': [], 'review_status': 'derived',
             'provenance': {'tool': 'sparse_metrics.derive_sparse_from_dense',
                            'note': 'derived from frozen dense truth for self-consistency only'}}
    points = grid_points(float(setup_pts), duration, interval)
    for pts in points:
        frame = min(frames, key=lambda row: (abs(row['pts'] - pts), row['source_frame_index']))
        dancers = {}
        for row in frame['truth']:
            if row.get('role') != 'target' or row.get('dancer_id') is None:
                continue
            bbox = row.get('bbox')
            visible = row.get('visibility') == 'visible' and bbox is not None
            dancers[str(row['dancer_id'])] = {
                'state': 'visible' if visible else 'occluded',
                'point_xy_norm': [round((bbox[0] + bbox[2]) / 2 / truth['image_size'][0], 6),
                                  round((bbox[1] + bbox[3]) / 2 / truth['image_size'][1], 6)] if visible else None,
                'point_xy_px': [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] if visible else None,
            }
        truth['checkpoints'].append({'pts': round(pts, 6),
                                     'source_frame_index': int(frame['source_frame_index']),
                                     'origin': 'grid', 'dancers': dancers})
    return truth


def grid_points(setup_pts, duration_pts, interval=5.0):
    count = int(math.floor((duration_pts - setup_pts) / interval)) + 1
    pts = [round(setup_pts + i * interval, 6) for i in range(count)]
    if pts[-1] < duration_pts:
        pts.append(round(duration_pts, 6))
    return pts


def dense_judgements(dense, rows, image_size, iou_threshold=0.5):
    """在逐帧口径下判定每帧每位可见主舞：correct / identity_error / missing（IoU 贪心一对一）。"""
    frames = {int(f['source_frame_index']): f for f in dense['frames']}
    by_frame = {}
    for row in rows:
        by_frame.setdefault(int(row['frame_index']), []).append(row)
    result = {}
    for index, frame in frames.items():
        truth_rows = [r for r in frame['truth'] if r.get('role') == 'target' and r.get('bbox') is not None]
        outputs = by_frame.get(index, [])
        pairs = sorted(((iou(r['bbox'], o['bbox']), j, k) for j, r in enumerate(truth_rows)
                        for k, o in enumerate(outputs) if o.get('bbox') is not None), reverse=True)
        matched, used = {}, set()
        for overlap, j, k in pairs:
            if overlap >= iou_threshold and j not in matched and k not in used:
                matched[j] = outputs[k].get('dancer_id')
                used.add(k)
        for j, row in enumerate(truth_rows):
            if row.get('visibility') != 'visible':
                continue
            dancer = str(row['dancer_id'])
            if j not in matched:
                result[(index, dancer)] = 'missing'
            else:
                result[(index, dancer)] = 'correct' if str(matched[j]) == dancer else 'identity_error'
    return result


def self_consistency(dense, sparse_truth, rows, image_size, iou_threshold=0.5):
    """同一份预测在逐帧口径与稀疏口径下的结论方向必须一致；返回差异清单。"""
    dense_by_key = dense_judgements(dense, rows, image_size, iou_threshold)
    prediction = convert_row_predictions(rows, image_size)
    sparse_result = score(sparse_truth, prediction, image_size=image_size)
    disagreements = []
    for checkpoint in sparse_result['checkpoints']:
        if checkpoint.get('skipped'):
            continue
        index = checkpoint['source_frame_index']
        for dancer, info in checkpoint['dancers'].items():
            if info['state'] != 'visible':
                continue
            dense_outcome = dense_by_key.get((index, dancer))
            if dense_outcome is None:
                continue
            sparse_outcome = info['outcome']
            dense_error = dense_outcome in ('identity_error', 'missing')
            sparse_error = sparse_outcome in ('identity_error', 'missing', 'non_target_substitution')
            if dense_error != sparse_error:
                disagreements.append({'source_frame_index': index, 'pts': checkpoint['pts'],
                                      'dancer_id': int(dancer), 'dense': dense_outcome,
                                      'sparse': sparse_outcome})
    return {'sparse': sparse_result, 'dense_judgements': len(dense_by_key),
            'disagreements': disagreements}


def main(argv=None):
    parser = argparse.ArgumentParser(description='稀疏身份真值评分器')
    parser.add_argument('--truth', required=False)
    parser.add_argument('--predictions', required=False)
    parser.add_argument('--self-check', default=None, choices=['studio-05'])
    parser.add_argument('--out', default=None)
    args = parser.parse_args(argv)
    if args.self_check == 'studio-05':
        root = Path(__file__).resolve().parent
        repo = root.parents[2]
        dense = json.loads((root / 'ground-truth' / 'studio-05.truth-10hz.frozen.json').read_text(encoding='utf-8'))
        pred_path = (repo / 'docs' / 'research' / 'fixed-camera' / '2026-10-18-roi-round2' /
                     'identity-relink-v2' / 'repaired-candidate-v2_1' / 'predictions' /
                     'studio-05-1280-10-offline-v2-roi-off.json')
        rows = json.loads(pred_path.read_text(encoding='utf-8'))['predictions']
        width = dense.get('width') or (dense.get('image_size') or [None])[0]
        height = dense.get('height') or (dense.get('image_size') or [None, None])[1]
        if not width or not height:
            bundle_path = (repo / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking' /
                           'studio-05-pilot' / 'BUNDLE.json')
            bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
            width, height = bundle['width'], bundle['height']
        dense['image_size'] = [width, height]
        sparse = derive_sparse_from_dense(dense)
        outcome = self_consistency(dense, sparse, rows, [width, height])
        # 扰动：互换 1↔2 号主舞编号，检验「真的有错」时两种口径是否同向
        swapped = {1: 2, 2: 1}
        perturbed = [dict(row, dancer_id=swapped.get(row.get('dancer_id'), row.get('dancer_id'))) for row in rows]
        perturbed_outcome = self_consistency(dense, sparse, perturbed, [width, height])
        print(json.dumps({'checkpoints': len(sparse['checkpoints']),
                          'dense_judgements': outcome['dense_judgements'],
                          'disagreements': outcome['disagreements'],
                          'sparse_metrics': outcome['sparse']['metrics'],
                          'perturbed': {'disagreements': perturbed_outcome['disagreements'],
                                        'sparse_metrics': perturbed_outcome['sparse']['metrics']}},
                         ensure_ascii=False, indent=2))
        return 0
    if not args.truth or not args.predictions:
        parser.error('需要 --truth 与 --predictions，或使用 --self-check studio-05')
    truth = json.loads(Path(args.truth).read_text(encoding='utf-8'))
    rows = json.loads(Path(args.predictions).read_text(encoding='utf-8'))
    rows = rows.get('predictions', rows)
    result = score(truth, convert_row_predictions(rows, truth['image_size']))
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + '\n', encoding='utf-8')
    else:
        print(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
