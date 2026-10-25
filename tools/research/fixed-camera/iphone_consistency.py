"""iPhone 导出 vs 桌面 YOLO-960 检测的一致性判读（T1-4 22:05 判读规则）。

输入：
- iPhone 项目导出 JSON（App `exportProjectJSON`，帧在 `autoAnalysis.frames`）；
- 桌面研究链 960 检测缓存（`formal-baseline-20261017/detections/studio-XX-960.json`）；
- 可选：studio-05 冻结逐帧真值（只限 studio-05，不碰验证集与封存集）。

规则（PLAN 2026-10-25 03:35 第 3 项 e）：**一律按 `pts` 用 `nearest_frame()` 配对**，
不按 `source_frame_index` 跨源配对（iPhone 是采样帧号、桌面是源视频帧号，不可互比）。
判读门槛（22:05 T1-4）：一对一匹配 IoU 中位数 ≥ 0.9 且召回差 ≤ 2 个百分点 → 视为一致。
"""
import argparse
import json
import statistics
from pathlib import Path

from sparse_metrics import iou, nearest_frame

MATCH_IOU = 0.5


def _required_number(row, keys, context):
    for key in keys:
        if key in row and row[key] is not None:
            try:
                return float(row[key])
            except (TypeError, ValueError):
                raise ValueError('%s 的 %s 不是数字：%r' % (context, key, row[key]))
    raise ValueError('%s 缺少 %s（不得默认 0.0）' % (context, '/'.join(keys)))


def load_iphone_frames(path):
    """App 导出 JSON → [{pts, boxes_norm, confidences, keypoints_px}]（按 pts 排序）。"""
    project = json.loads(Path(path).read_text(encoding='utf-8'))
    analysis = project.get('autoAnalysis') or project.get('analysisPreview') or project
    size = None
    frames = []
    for index, frame in enumerate(analysis.get('frames') or []):
        context = 'iPhone 导出第 %d 帧' % index
        image = frame.get('imageSize') or {}
        width = image.get('width')
        height = image.get('height')
        if not width or not height:
            raise ValueError('%s 缺少 imageSize.width/height，无法反归一化 bbox' % context)
        pts = _required_number(frame, ('timestamp', 'pts'), context)
        boxes, confidences, keypoints = [], [], []
        for person_index, person in enumerate(frame.get('persons') or []):
            person_context = '%s 第 %d 人' % (context, person_index)
            bbox = person.get('bbox') or {}
            missing = [key for key in ('x1', 'y1', 'x2', 'y2') if key not in bbox]
            if missing:
                raise ValueError('%s 的 bbox 缺 %s（不得默认 0.0）' % (person_context, '/'.join(missing)))
            values = [float(bbox[key]) for key in ('x1', 'y1', 'x2', 'y2')]
            boxes.append(values)
            confidences.append(_required_number(person, ('confidence',), person_context))
            points = person.get('keypoints') or []
            points_px = []
            for point_index, point in enumerate(points):
                missing = [key for key in ('x', 'y') if key not in point]
                if missing:
                    raise ValueError('%s 的第 %d 个关键点缺 %s（不得默认 0.0）'
                                     % (person_context, point_index, '/'.join(missing)))
                points_px.append([float(point['x']), float(point['y'])])
            keypoints.append(points_px)
        frames.append({'pts': pts,
                       'image_size': [width, height], 'boxes_px': boxes,
                       'confidences': confidences, 'keypoints_px': keypoints})
        if size is None:
            size = [width, height]
    frames.sort(key=lambda row: row['pts'])
    return frames, size


def load_desktop_frames(path):
    """桌面 960 检测缓存 → 同结构（bbox 已是原图像素）。"""
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    frames = []
    for index, frame in enumerate(data.get('frames') or []):
        context = '桌面检测缓存第 %d 帧' % index
        pts = _required_number(frame, ('pts',), context)
        boxes, confidences, keypoints = [], [], []
        for detection_index, detection in enumerate(frame.get('detections') or []):
            detection_context = '%s 第 %d 个检测' % (context, detection_index)
            bbox = detection.get('bbox')
            if not isinstance(bbox, list) or len(bbox) != 4:
                raise ValueError('%s 的 bbox 不是 4 个数：%r' % (detection_context, bbox))
            boxes.append([float(value) for value in bbox])
            confidences.append(_required_number(detection, ('score',), detection_context))
            keypoints.append([[float(k[0]), float(k[1])] for k in detection.get('keypoints') or []])
        frames.append({'pts': pts,
                       'source_frame_index': frame.get('frame_index'),
                       'boxes_px': boxes, 'confidences': confidences, 'keypoints_px': keypoints})
    frames.sort(key=lambda row: row['pts'])
    return frames


def pair_frames(iphone_frames, desktop_frames, hz):
    """按 pts 配对（容差 1/(2·Hz)），返回 [(iphone_frame, desktop_frame, |Δpts|)]。"""
    tolerance = 1.0 / (2.0 * float(hz))
    pairs = []
    for frame in iphone_frames:
        nearest = min(desktop_frames, key=lambda row: abs(row['pts'] - frame['pts']), default=None)
        if nearest is None:
            continue
        delta = abs(nearest['pts'] - frame['pts'])
        if delta <= tolerance + 1e-9:
            pairs.append((frame, nearest, delta))
    return pairs


def greedy_matches(iphone_boxes, desktop_boxes):
    """按 IoU 从大到小贪心一对一匹配（IoU ≥ 0.5）。"""
    candidates = []
    for i, left in enumerate(iphone_boxes):
        for j, right in enumerate(desktop_boxes):
            score = iou(left, right)
            if score >= MATCH_IOU:
                candidates.append((score, i, j))
    candidates.sort(reverse=True)
    used_i, used_j, matches = set(), set(), []
    for score, i, j in candidates:
        if i in used_i or j in used_j:
            continue
        used_i.add(i)
        used_j.add(j)
        matches.append({'iphone': i, 'desktop': j, 'iou': score})
    return matches


def frame_metrics(iphone_frame, desktop_frame):
    matches = greedy_matches(iphone_frame['boxes_px'], desktop_frame['boxes_px'])
    conf_diffs = [abs(iphone_frame['confidences'][m['iphone']] - desktop_frame['confidences'][m['desktop']])
                  for m in matches]
    kpt_diffs = []
    for match in matches:
        left = iphone_frame['keypoints_px'][match['iphone']]
        right = desktop_frame['keypoints_px'][match['desktop']]
        for a, b in zip(left, right):
            kpt_diffs.append(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5)
    return {
        'iphone_count': len(iphone_frame['boxes_px']),
        'desktop_count': len(desktop_frame['boxes_px']),
        'count_equal': len(iphone_frame['boxes_px']) == len(desktop_frame['boxes_px']),
        'matches': matches,
        'iou_median': statistics.median([m['iou'] for m in matches]) if matches else None,
        'confidence_diff_median': statistics.median(conf_diffs) if conf_diffs else None,
        'keypoint_mean_px': statistics.fmean(kpt_diffs) if kpt_diffs else None,
    }


def aggregate(pairs):
    """22:05 T1-4 的四项桌面/iOS 一致性指标 + 最差帧列表。"""
    rows = []
    for iphone_frame, desktop_frame, delta in pairs:
        metrics = frame_metrics(iphone_frame, desktop_frame)
        metrics.update({'pts_iphone': iphone_frame['pts'], 'pts_desktop': desktop_frame['pts'],
                        'delta_pts': delta})
        rows.append(metrics)
    count_equal = [row['count_equal'] for row in rows]
    ious = [row['iou_median'] for row in rows if row['iou_median'] is not None]
    confs = [row['confidence_diff_median'] for row in rows if row['confidence_diff_median'] is not None]
    kpts = [row['keypoint_mean_px'] for row in rows if row['keypoint_mean_px'] is not None]
    worst = sorted(rows, key=lambda row: (row['iou_median'] is not None, row['iou_median'] or 0.0))[:5]
    return {
        'paired_frames': len(rows),
        'box_count_match_rate': (sum(1 for value in count_equal if value) / len(rows)) if rows else None,
        'iou_median': statistics.median(ious) if ious else None,
        'confidence_diff_median': statistics.median(confs) if confs else None,
        'keypoint_mean_px': statistics.fmean(kpts) if kpts else None,
        'worst_frames': [{'pts_iphone': row['pts_iphone'], 'pts_desktop': row['pts_desktop'],
                          'iou_median': row['iou_median']} for row in worst],
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description='iPhone 导出 vs 桌面 YOLO-960 一致性判读')
    parser.add_argument('--iphone', required=True, help='App 导出的项目 JSON')
    parser.add_argument('--desktop', required=True, help='桌面 960 检测缓存 JSON')
    parser.add_argument('--hz', type=float, default=10.0, help='检测采样率（配对容差 1/(2·Hz)）')
    args = parser.parse_args(argv)
    iphone_frames, _size = load_iphone_frames(args.iphone)
    desktop_frames = load_desktop_frames(args.desktop)
    report = aggregate(pair_frames(iphone_frames, desktop_frames, args.hz))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
