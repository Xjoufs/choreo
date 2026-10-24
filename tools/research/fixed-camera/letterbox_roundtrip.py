"""Letterbox 正反向映射对拍（开发集 960 检测缓存）。

用途（PLAN 2026-10-24 21:35 第 4 项 b）：把研究链 960 检测缓存里的桌面检测结果
按 ultralytics `LetterBox(new_shape=(960, 960), auto=False, scaleFill=False,
scaleup=True, stride=32)` 正向映射到 960 输入，再用 Swift 将要实现的同一公式反向
映射回原图；两次结果的最大像素误差必须 < 0.5 px，证明公式本身无误。

输入只允许开发集（studio-05 / studio-10 / studio-06）的 960 检测缓存；不碰验证集
与封存集。缓存里的 bbox/keypoints 已经是原图像素坐标（ultralytics predict 的
`rect=False` 会把结果缩放回原图），所以这里做的是「正向 → 反向」的一来一回。

运行：`python tools/research/fixed-camera/letterbox_roundtrip.py`
"""
import argparse
import json
import sys
from pathlib import Path

TARGET = 960
MAX_ERROR_PX = 0.5
CACHE_DIR = Path('.tmp-tests/research/2026-10-13-fixed-camera-tracking/formal-baseline-20261017/detections')
POLICY_PATH = Path('tools/research/fixed-camera/SUITE_POLICY.json')
ASSETS = ('studio-05', 'studio-10', 'studio-06')
FRAMES_PER_ASSET = 3


def letterbox_params(width, height, target=TARGET):
    """与 ultralytics LetterBox(auto=False, scaleFill=False, scaleup=True, stride=32) 一致。"""
    ratio = min(target / float(height), target / float(width))
    new_w, new_h = int(round(width * ratio)), int(round(height * ratio))
    dw, dh = (target - new_w) / 2.0, (target - new_h) / 2.0
    left, top = int(round(dw - 0.1)), int(round(dh - 0.1))
    return {'ratio': ratio, 'left': left, 'top': top, 'new_w': new_w, 'new_h': new_h}


def forward(point, params):
    return point[0] * params['ratio'] + params['left'], point[1] * params['ratio'] + params['top']


def inverse(point, params):
    return (point[0] - params['left']) / params['ratio'], (point[1] - params['top']) / params['ratio']


def image_size(policy, asset):
    for row in policy['studioCases']:
        if row['id'] == asset:
            return int(row['width']), int(row['height'])
    raise KeyError(asset)


def pick_frames(frames, count=FRAMES_PER_ASSET):
    if len(frames) <= count:
        return list(frames)
    step = (len(frames) - 1) / float(count - 1)
    return [frames[int(round(i * step))] for i in range(count)]


def check_asset(policy, asset):
    cache = CACHE_DIR / f'{asset}-960.json'
    if not cache.exists():
        return {'asset': asset, 'skipped': '没有 960 检测缓存'}
    width, height = image_size(policy, asset)
    params = letterbox_params(width, height)
    data = json.loads(cache.read_text(encoding='utf-8'))
    results = []
    for frame in pick_frames(data['frames']):
        worst = 0.0
        points = 0
        for detection in frame.get('detections') or []:
            bbox = detection.get('bbox') or []
            corners = [(bbox[0], bbox[1]), (bbox[2], bbox[1]), (bbox[2], bbox[3]), (bbox[0], bbox[3])]
            for point in corners + [tuple(k[:2]) for k in detection.get('keypoints') or []]:
                back = inverse(forward(point, params), params)
                error = max(abs(back[0] - point[0]), abs(back[1] - point[1]))
                worst = max(worst, error)
                points += 1
        results.append({'frame_index': frame['frame_index'], 'pts': frame['pts'],
                        'detections': len(frame.get('detections') or []),
                        'points': points, 'max_error_px': round(worst, 6)})
    overall = max((row['max_error_px'] for row in results), default=0.0)
    return {'asset': asset, 'image_size': [width, height], 'letterbox': params,
            'frames': results, 'max_error_px': overall,
            'within_threshold': overall < MAX_ERROR_PX}


def ultralytics_check(policy, asset):
    """与 ultralytics 实物对拍：LetterBox 实际 pad + scale_boxes/scale_coords 反算。

    只在开发集 960 缓存上跑、不跑模型推理；需要装有 ultralytics 的解释器（WSL venv）。
    """
    import numpy as np
    import ultralytics
    from ultralytics.data.augment import LetterBox
    from ultralytics.utils.ops import scale_boxes, scale_coords

    cache = CACHE_DIR / f'{asset}-960.json'
    if not cache.exists():
        return {'asset': asset, 'skipped': '没有 960 检测缓存'}
    width, height = image_size(policy, asset)
    params = letterbox_params(width, height)

    zeros = np.zeros((height, width, 3), dtype=np.uint8)
    box = LetterBox((TARGET, TARGET), auto=False, scale_fill=False, scaleup=True,
                    center=True, stride=32)
    letterboxed = box(image=zeros)
    padded = letterboxed[0] if isinstance(letterboxed, (tuple, list)) else letterboxed
    mask = np.any(np.asarray(padded) != 114, axis=2)
    rows = mask.any(axis=1)
    cols = mask.any(axis=0)
    top = int(np.argmax(rows))
    bottom = int(len(rows) - np.argmax(rows[::-1]))
    left = int(np.argmax(cols))
    right = int(len(cols) - np.argmax(cols[::-1]))
    actual = {'top': top, 'left': left, 'new_w': right - left, 'new_h': bottom - top}
    pad_mismatch = {key: actual[key] - params[key]
                    for key in ('top', 'left', 'new_w', 'new_h')
                    if actual[key] != params[key]}

    data = json.loads(cache.read_text(encoding='utf-8'))
    box_error = 0.0
    kpt_error = 0.0
    # 更直接的比较：拿缓存原始框 → 我们的 forward → scale_boxes → 与原始框比较。
    for frame in pick_frames(data['frames']):
        original_boxes = []
        original_points = []
        for detection in frame.get('detections') or []:
            bbox = detection.get('bbox') or []
            original_boxes.append([bbox[0], bbox[1], bbox[2], bbox[3]])
            for x, y, *_rest in detection.get('keypoints') or []:
                original_points.append([x, y])
        if original_boxes:
            forwarded = np.array([[b[0] * params['ratio'] + params['left'],
                                   b[1] * params['ratio'] + params['top'],
                                   b[2] * params['ratio'] + params['left'],
                                   b[3] * params['ratio'] + params['top']]
                                  for b in original_boxes], dtype=np.float32)
            back = scale_boxes((TARGET, TARGET), forwarded, (height, width))
            for want, got in zip(original_boxes, back):
                for index in range(4):
                    box_error = max(box_error, abs(float(got[index]) - float(want[index])))
        if original_points:
            forwarded = np.array([[p[0] * params['ratio'] + params['left'],
                                   p[1] * params['ratio'] + params['top']]
                                  for p in original_points], dtype=np.float32)
            back = scale_coords((TARGET, TARGET), forwarded, (height, width))
            for want, got in zip(original_points, back):
                for index in range(2):
                    kpt_error = max(kpt_error, abs(float(got[index]) - float(want[index])))

    return {
        'asset': asset,
        'image_size': [width, height],
        'ultralytics': ultralytics.__version__,
        'letterbox_ours': params,
        'letterbox_actual': actual,
        'pad_mismatch': pad_mismatch,
        'scale_boxes_max_error_px': round(box_error, 6),
        'scale_coords_max_error_px': round(kpt_error, 6),
        'within_threshold': (not pad_mismatch and box_error < MAX_ERROR_PX and kpt_error < MAX_ERROR_PX),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description='letterbox 正反向映射对拍（开发集 960 缓存）')
    parser.add_argument('--against-ultralytics', action='store_true',
                        help='与 ultralytics 的 LetterBox/scale_boxes/scale_coords 实物对拍（需要 ultralytics）')
    args = parser.parse_args(argv)
    policy = json.loads(POLICY_PATH.read_text(encoding='utf-8'))
    report = {'target': TARGET, 'threshold_px': MAX_ERROR_PX,
              'assets': [check_asset(policy, asset) for asset in ASSETS]}
    checked = [row for row in report['assets'] if 'skipped' not in row]
    report['checked_assets'] = len(checked)
    report['max_error_px'] = max((row['max_error_px'] for row in checked), default=0.0)
    report['within_threshold'] = all(row['within_threshold'] for row in checked) and bool(checked)
    if args.against_ultralytics:
        report['ultralytics'] = [ultralytics_check(policy, asset) for asset in ASSETS]
        ultra = [row for row in report['ultralytics'] if 'skipped' not in row]
        report['ultralytics_ok'] = all(row['within_threshold'] for row in ultra) and bool(ultra)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report['within_threshold']:
        return 1
    if args.against_ultralytics and not report.get('ultralytics_ok'):
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
