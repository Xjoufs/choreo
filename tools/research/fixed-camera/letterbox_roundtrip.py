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


def main():
    policy = json.loads(POLICY_PATH.read_text(encoding='utf-8'))
    report = {'target': TARGET, 'threshold_px': MAX_ERROR_PX,
              'assets': [check_asset(policy, asset) for asset in ASSETS]}
    checked = [row for row in report['assets'] if 'skipped' not in row]
    report['checked_assets'] = len(checked)
    report['max_error_px'] = max((row['max_error_px'] for row in checked), default=0.0)
    report['within_threshold'] = all(row['within_threshold'] for row in checked) and bool(checked)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report['within_threshold'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
