"""稀疏身份真值标注：每个检查点每位主舞只点一次躯干中心，不画框。

设计约束（见 PLAN 2026-10-23 22:05 的 T1-1）：
- 正式真值格式 `studio-XX.identity-truth.sparse.json`，schema
  `choreostage-sparse-identity-truth-v1`。
- 检查点是固定 5 秒网格（从 setup_pts 起算）；加密点只能由**真值事件**触发，
  禁止由任何跟踪器输出触发。
- 三态：visible / occluded / out_of_view / uncertain；非 visible 时点为 null。
- 任一主舞在某个检查点为 uncertain，该检查点整体不计分（评分器负责，本工具只记录）。
- 导出（frozen）要求：所有检查点、所有主舞都有状态；否则只允许存草稿。
- 帧只在内存解码，不落盘；视频读取与策略校验复用 bundle_io / policy。

自测：`python -m unittest test_sparse_annotate -v`
运行：`python sparse_annotate.py --bundle <BUNDLE.json> --policy <SUITE_POLICY.json>`
"""
import argparse
import copy
import hashlib
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = 'choreostage-sparse-identity-truth-v1'
CHECKPOINT_INTERVAL_SECONDS = 5.0
STATES = ('visible', 'occluded', 'out_of_view', 'uncertain')
POINT_STATES = ('visible',)
EVENT_TYPES = ('crossing', 'exit', 'enter', 'heavy_occlusion', 'floor_move', 'other')

try:  # 无显示环境仍可导入纯逻辑（测试只测纯函数）
    import tkinter as tk
    from tkinter import messagebox, ttk
except Exception:  # pragma: no cover
    tk = messagebox = ttk = None


def grid_pts(setup_pts, duration_pts, interval=CHECKPOINT_INTERVAL_SECONDS):
    """固定网格：setup_pts 起算，每 interval 秒一个点，含末点（不早于 duration_pts）。"""
    setup_pts, duration_pts = float(setup_pts), float(duration_pts)
    if duration_pts < setup_pts:
        raise ValueError('duration_pts 不能早于 setup_pts')
    if interval <= 0:
        raise ValueError('检查点间隔必须为正')
    count = int(math.floor((duration_pts - setup_pts) / interval)) + 1
    pts = [round(setup_pts + i * interval, 6) for i in range(count)]
    if pts[-1] < duration_pts:
        pts.append(round(duration_pts, 6))
    return pts


def frame_index_for_pts(pts, fps):
    """检查点对应的**源视频帧号**：必须用视频 fps，不能用检测采样率。

    studio-06 是 30 fps、studio-05 是 60 fps；按 10 Hz 折算会把 pts=110 算成第 1100 帧
    （实际 36.7 秒），标注看到的就是错的那一帧。
    """
    return int(round(float(pts) * float(fps)))


def bundle_fps(bundle):
    """从 bundle 的 frames 推视频 fps（frames 的 pts = index / fps）。"""
    frames = bundle.get('frames') or []
    if len(frames) < 2:
        raise ValueError('bundle 帧数不足以推算 fps')
    first = frames[0]
    last = frames[-1]
    span = float(last['pts']) - float(first['pts'])
    if span <= 0:
        raise ValueError('bundle pts 不递增，无法推算 fps')
    return (int(last['index']) - int(first['index'])) / span


def new_truth(source_id, source_sha256, image_size, k, setup_pts, duration_pts,
              formal_start_pts=None, interval=CHECKPOINT_INTERVAL_SECONDS,
              detection_hz=10, video_fps=None):
    """建一份 draft：网格检查点已生成，所有主舞状态为空（未标）。"""
    image_size = list(image_size)
    if len(image_size) != 2:
        raise ValueError('image_size 必须为 [width, height]')
    k = int(k)
    if k <= 0:
        raise ValueError('K 必须为正')
    truth = {
        'schema': SCHEMA,
        'source_id': str(source_id),
        'source_sha256': str(source_sha256),
        'image_size': image_size,
        'K': k,
        'setup_pts': float(setup_pts),
        'formal_start_pts': None if formal_start_pts is None else float(formal_start_pts),
        'checkpoint_interval_seconds': float(interval),
        'detection_hz': float(detection_hz),
        'video_fps': float(video_fps or detection_hz),
        'checkpoints': [],
        'events': [],
        'non_targets': [],
        'review_status': 'draft',
        'provenance': {
            'tool': 'sparse_annotate.py',
            'schema': SCHEMA,
            'created_at': datetime.now(timezone.utc).isoformat(),
            'note': 'points are torso-centre clicks; occluded/out_of_view/uncertain carry no point',
        },
    }
    for pts in grid_pts(setup_pts, duration_pts, interval):
        truth['checkpoints'].append({
            'pts': pts,
            'source_frame_index': frame_index_for_pts(pts, video_fps or detection_hz),
            'origin': 'grid',
            'dancers': {},
        })
    return truth


def _checkpoint_index(truth, pts):
    for index, row in enumerate(truth['checkpoints']):
        if abs(row['pts'] - float(pts)) < 1e-6:
            return index
    raise KeyError(f'没有 pts={pts} 的检查点')


def set_dancer(truth, pts, dancer, state, point_xy_norm=None, point_xy_px=None):
    """写入一位主舞在某检查点的状态；visible 必须给点，其余状态必须无点。"""
    dancer = str(dancer)
    if state not in STATES:
        raise ValueError(f'未知状态 {state}')
    if not 1 <= int(dancer) <= int(truth['K']):
        raise ValueError(f'主舞编号 {dancer} 超出 K={truth["K"]}')
    if state in POINT_STATES:
        if point_xy_norm is None or point_xy_px is None:
            raise ValueError('visible 必须同时给归一化点与像素点')
        norm = [round(float(point_xy_norm[0]), 6), round(float(point_xy_norm[1]), 6)]
        px = [round(float(point_xy_px[0]), 3), round(float(point_xy_px[1]), 3)]
        if not (0.0 <= norm[0] <= 1.0 and 0.0 <= norm[1] <= 1.0):
            raise ValueError('归一化点必须落在 [0,1]')
    else:
        if point_xy_norm is not None or point_xy_px is not None:
            raise ValueError(f'{state} 不允许带点')
        norm, px = None, None
    row = truth['checkpoints'][_checkpoint_index(truth, pts)]
    row['dancers'][dancer] = {'state': state, 'point_xy_norm': norm, 'point_xy_px': px}
    return row['dancers'][dancer]


def add_event(truth, pts_start, pts_end, event_type, dancers, note='', event_id=None):
    """记一个「舞者做了什么」的事件，并在 pts_start / pts_end 各加一个 event 检查点。"""
    if event_type not in EVENT_TYPES:
        raise ValueError(f'未知事件类型 {event_type}')
    start, end = float(pts_start), float(pts_end)
    if end < start:
        raise ValueError('事件结束不能早于开始')
    if event_id is None:
        event_id = f'E{len(truth["events"]) + 1:03d}'
    event = {
        'event_id': str(event_id),
        'pts_start': round(start, 6),
        'pts_end': round(end, 6),
        'type': event_type,
        'dancers': [str(d) for d in dancers],
        'note': str(note),
    }
    truth['events'].append(event)
    for pts in (start, end):
        if any(abs(row['pts'] - pts) < 1e-6 for row in truth['checkpoints']):
            continue
        truth['checkpoints'].append({
            'pts': round(pts, 6),
            'source_frame_index': frame_index_for_pts(pts, truth.get('video_fps') or truth.get('detection_hz', 10)),
            'origin': 'event',
            'dancers': {},
        })
    truth['checkpoints'].sort(key=lambda row: row['pts'])
    return event


def add_non_target(truth, pts, label, point_xy_norm, point_xy_px):
    """伴舞 / 镜像 / 旁观者在某检查点的点位，用于顶替判定。"""
    norm = [round(float(point_xy_norm[0]), 6), round(float(point_xy_norm[1]), 6)]
    px = [round(float(point_xy_px[0]), 3), round(float(point_xy_px[1]), 3)]
    row = truth['checkpoints'][_checkpoint_index(truth, pts)]
    entry = {
        'pts': row['pts'],
        'source_frame_index': row['source_frame_index'],
        'label': str(label),
        'point_xy_norm': norm,
        'point_xy_px': px,
    }
    truth['non_targets'].append(entry)
    return entry


def checkpoint_complete(checkpoint, k):
    """该检查点是否 K 位主舞都已标（三态任一种都算）。"""
    return len(checkpoint.get('dancers') or {}) >= int(k)


def export_gate(truth):
    """返回阻止 frozen 导出的原因列表；空列表表示可以导出。"""
    problems = []
    if not truth['checkpoints']:
        problems.append('没有检查点')
    expected = {str(i) for i in range(1, int(truth['K']) + 1)}
    for row in truth['checkpoints']:
        missing = sorted(expected - set(row['dancers']), key=int)
        if missing:
            problems.append(f"pts={row['pts']} 缺少主舞 {','.join(missing)}")
    pending = pending_items(truth)
    if pending:
        first = pending[0]
        problems.append(f"还有 {len(pending)} 个派生状态待复核（例如 pts={first['pts']} {first['dancer']} 号："
                        f"{first['reason']}；按 J 跳到下一项，Y 确认或重新标）")
    return problems


PENDING_REVIEW_KEY = 'pending_review'
DERIVED_UNCONFIRMED_STATES = ('occluded', 'out_of_view', 'uncertain')


def pending_items(truth):
    return list((truth.get('provenance') or {}).get(PENDING_REVIEW_KEY) or [])


def resolve_pending(truth, pts, dancer):
    """把某格移出待复核清单（用户已确认或重标），返回被移出的项；不在清单里返回 None。"""
    items = (truth.get('provenance') or {}).get(PENDING_REVIEW_KEY)
    if not items:
        return None
    for index, item in enumerate(items):
        if abs(float(item['pts']) - float(pts)) < 1e-6 and str(item['dancer']) == str(dancer):
            return items.pop(index)
    return None


def restore_pending(truth, item):
    """撤销时把移出的待复核项放回，按检查点与编号排序。"""
    items = truth.setdefault('provenance', {}).setdefault(PENDING_REVIEW_KEY, [])
    items.append(item)
    items.sort(key=lambda row: (float(row['pts']), int(row['dancer'])))


def draft_from_dense(dense, bundle, declared_k, dense_sha256, dense_path):
    """由冻结逐帧真值转换一份稀疏草稿，网格与标注工具新建时完全一致。

    每个检查点取 |Δpts| ≤ 1/(2·Hz) 内最近的逐帧采样帧；人工确认（`user_confirmed`）的状态照搬，
    可见点取框中心；未经人工确认（如 `agent_reviewed`）的照搬但进待复核清单；插值、缺行、
    找不到采样帧的格子留空并进清单。清单不清空不能导出。
    """
    if dense.get('asset_id') != bundle.get('asset_id') or dense.get('source_sha256') != bundle.get('source_sha256'):
        raise ValueError('逐帧真值与 bundle 不是同一段视频（asset_id / source_sha256 不一致）')
    k, setup_pts, duration_pts = bundle_grid_args(bundle, declared_k)
    image_size = [int(bundle['width']), int(bundle['height'])]
    hz = float(bundle.get('hz') or 10)
    truth = new_truth(bundle['asset_id'], bundle['source_sha256'], image_size, k, setup_pts, duration_pts,
                      detection_hz=hz, video_fps=bundle_fps(bundle))
    truth['provenance'].update({
        'tool': 'sparse_annotate.draft_from_dense',
        'derived_from': {'schema': dense.get('schema'), 'path': str(dense_path), 'sha256': str(dense_sha256)},
        'note': 'visible points are dense-truth box centres; unconfirmed / interpolated states need review',
    })
    tolerance = 1.0 / (2.0 * hz)
    frames = dense.get('frames') or []
    pending = []

    def queue(row, dancer, reason, source=None):
        pending.append({'pts': row['pts'], 'dancer': str(dancer), 'reason': reason,
                        'dense_pts': None if source is None else source['pts'],
                        'dense_source_frame_index': None if source is None else source.get('source_frame_index')})

    for row in truth['checkpoints']:
        nearest = min(frames, key=lambda frame: abs(float(frame['pts']) - row['pts']), default=None)
        if nearest is None or abs(float(nearest['pts']) - row['pts']) > tolerance + 1e-9:
            for dancer in range(1, k + 1):
                queue(row, dancer, 'no_dense_frame')
            continue
        by_dancer = {str(entry.get('dancer_id')): entry for entry in nearest.get('truth') or []
                     if entry.get('role') == 'target'}
        for dancer in range(1, k + 1):
            entry = by_dancer.get(str(dancer))
            if entry is None:
                queue(row, dancer, 'missing_in_dense', nearest)
                continue
            visibility = entry.get('visibility')
            if visibility == 'visible' and entry.get('bbox'):
                x1, y1, x2, y2 = [float(v) for v in entry['bbox']]
                px = [(x1 + x2) / 2.0, (y1 + y2) / 2.0]
                norm = [px[0] / image_size[0], px[1] / image_size[1]]
                set_dancer(truth, row['pts'], dancer, 'visible', norm, px)
            elif visibility in DERIVED_UNCONFIRMED_STATES:
                set_dancer(truth, row['pts'], dancer, visibility)
            else:
                queue(row, dancer, str(visibility or 'unknown'), nearest)
                continue
            if entry.get('user_confirmed') is not True:
                queue(row, dancer, str(entry.get('provenance') or 'unconfirmed'), nearest)
    truth['provenance'][PENDING_REVIEW_KEY] = pending
    return truth


def freeze(truth):
    """标记冻结；有任何缺项则拒绝。"""
    problems = export_gate(truth)
    if problems:
        raise ValueError('无法冻结：' + '；'.join(problems))
    truth['review_status'] = 'frozen'
    truth['provenance']['frozen_at'] = datetime.now(timezone.utc).isoformat()
    return truth


def migrate_frame_indices(truth, fps):
    """把旧草稿里按 10 Hz 算错的帧号改成按视频 fps 算。

    帧号一变，原来在错误画面上点下的点就不可信：凡帧号改变且 dancers 非空，
    整体清空该检查点的 dancers（决策 2026-10-24 18:40 第 2 项 a）。
    """
    changed = 0
    cleared = 0
    for row in truth['checkpoints']:
        new_index = frame_index_for_pts(row['pts'], fps)
        if int(row.get('source_frame_index', -1)) != new_index:
            row['source_frame_index'] = new_index
            changed += 1
            if row.get('dancers'):
                cleared += len(row['dancers'])
                row['dancers'] = {}
    truth['video_fps'] = float(fps)
    provenance = truth.setdefault('provenance', {})
    if changed:
        provenance['frame_index_recomputed'] = int(changed)
    if cleared:
        provenance['frame_index_recomputed_cleared'] = int(cleared)
    return changed


def to_json(truth):
    return json.dumps(truth, ensure_ascii=False, indent=2, sort_keys=False)


def save(truth, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(to_json(truth) + '\n', encoding='utf-8', newline='\n')
    return path


def load(path):
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    if data.get('schema') != SCHEMA:
        raise ValueError(f'不是稀疏真值文件：{data.get("schema")}')
    return data


DRAFT_SUFFIX = '.identity-truth.sparse.draft.json'
ARCHIVE_RELATIVE = Path('.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive')


def utc_stamp():
    return datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')


def sparse_draft_path(repo_root, asset_id):
    """稀疏草稿固定放在仓库根目录：`<asset_id>.identity-truth.sparse.draft.json`。"""
    return Path(repo_root) / f'{asset_id}{DRAFT_SUFFIX}'


def save_text_atomic(text, path):
    """先写同目录 .tmp，再 os.replace 原子替换，磁盘上不留半截文件。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(text, encoding='utf-8', newline='\n')
    os.replace(tmp, path)
    return path


def save_atomic(truth, path):
    return save_text_atomic(to_json(truth) + '\n', path)


def archive_text(old_text, path, archive_dir=ARCHIVE_RELATIVE):
    """把旧草稿内容写入归档目录（不删任何东西），返回归档路径。"""
    path = Path(path)
    archive_dir = Path(archive_dir)
    archive_dir.mkdir(parents=True, exist_ok=True)
    base = f'{path.stem}.{utc_stamp()}'
    target = archive_dir / f'{base}.json'
    suffix = 1
    while target.exists():
        target = archive_dir / f'{base}-{suffix}.json'
        suffix += 1
    target.write_text(old_text, encoding='utf-8', newline='\n')
    return target


class DraftStore:
    """草稿写入：会话开始时磁盘上的旧内容在第一次真正改写前归档一次，之后原子覆盖。"""

    def __init__(self, path, archive_dir=ARCHIVE_RELATIVE, repo_root=None):
        self.path = Path(path)
        self.archive_dir = Path(archive_dir)
        self.repo_root = Path(repo_root) if repo_root else None
        self.archived = None
        self._original = self.path.read_text(encoding='utf-8') if self.path.exists() else None
        self._archived_once = False

    def archived_label(self, archived):
        """归档路径写进 provenance 时优先记相对仓库根的 POSIX 路径，避免本机绝对路径与用户名。"""
        archived = Path(archived)
        if self.repo_root is not None:
            try:
                return archived.resolve().relative_to(self.repo_root.resolve()).as_posix()
            except ValueError:
                return str(archived)
        return str(archived)

    def write(self, truth):
        text = to_json(truth) + '\n'
        if self._original is not None and not self._archived_once and text != self._original:
            self.archived = archive_text(self._original, self.path, self.archive_dir)
            self._archived_once = True
            truth.setdefault('provenance', {})['previous_draft_archived_to'] = self.archived_label(
                self.archived)
            text = to_json(truth) + '\n'
        return save_text_atomic(text, self.path)


def resume_sparse_draft(bundle, repo_root, fps=None):
    """重开草稿：source_id 与 source_sha256 都一致才恢复；不一致的改名后新建，不删。

    bundle 缺 source_sha256（例如测试用的假 bundle）时不动磁盘，返回 (None, path, None, 0)；
    返回 (truth, path, renamed, recomputed)，没有可恢复草稿时 truth 为 None。
    """
    asset_id = str(bundle.get('asset_id') or '')
    path = sparse_draft_path(repo_root, asset_id) if asset_id else None
    source_sha256 = bundle.get('source_sha256')
    if path is None or not source_sha256 or not path.exists():
        return None, path, None, 0
    truth = load(path)
    if (truth.get('source_id') != bundle.get('asset_id')
            or truth.get('source_sha256') != source_sha256):
        renamed = path.with_name(f'{path.stem}.mismatch-{utc_stamp()}.json')
        path.replace(renamed)
        return None, path, renamed, 0
    fps = bundle_fps(bundle) if fps is None else fps
    recomputed = migrate_frame_indices(truth, fps)
    return truth, path, None, recomputed


def merge_into_truth_draft(truth, draft):
    """草稿重开：按 pts 对齐恢复已标状态，草稿缺的点保持未标。"""
    restored = copy.deepcopy(draft)
    for index, row in enumerate(restored['checkpoints']):
        restored['checkpoints'][index]['dancers'] = dict(row.get('dancers') or {})
    return restored


def bundle_grid_args(bundle, declared_k=None, declared_setup_pts=None):
    """从 bundle 推出 (K, setup_pts, duration_pts)；bundle 缺字段时用帧序列兜底。

    studio-06 这类 bundle 没有 declaredDancers/K/duration_pts，K 必须由 --k 给出。
    """
    frames = bundle.get('frames') or []
    k = declared_k or bundle.get('declaredDancers') or bundle.get('K')
    if not k:
        raise ValueError('bundle 没有主舞人数；请用 --k 显式给出（例如 studio-06 为 12）')
    if declared_setup_pts is not None:
        setup_pts = float(declared_setup_pts)
    else:
        setup_pts = float(bundle.get('setup_pts') or (frames[0]['pts'] if frames else 0.0))
    duration = bundle.get('duration_pts')
    if duration is None:
        duration = float(frames[-1]['pts']) if frames else 0.0
    if float(duration) <= setup_pts:
        raise ValueError('bundle 时长不晚于 setup_pts，无法生成检查点')
    return int(k), setup_pts, float(duration)


def bundle_provenance(bundle_path):
    """真值 provenance 里要记的 bundle 路径与 sha256（决策 2026-10-24 03:30 第 3 项）。"""
    path = Path(bundle_path).resolve()
    return {'bundle_path': str(path), 'bundle_sha256': hashlib.sha256(path.read_bytes()).hexdigest()}


def anchor_source_for(suggestion, index):
    """编号锚点来自建议（用户采纳）还是用户自己另选（决策 03:30 第 2 项）。"""
    if suggestion and int(index) == int(suggestion['index']):
        return 'suggested'
    return 'user'


def crop_box(point_px, image_size, half_w=120, half_h=210, lift=60):
    """竖长裁剪：点击点（躯干中心）上方多留，保证脸和上身进画面；贴边夹紧。"""
    x, y = float(point_px[0]), float(point_px[1])
    x1 = max(0, int(round(x - half_w)))
    x2 = min(int(image_size[0]), int(round(x + half_w)))
    y1 = max(0, int(round(y - half_h - lift)))
    y2 = min(int(image_size[1]), int(round(y + half_h - lift)))
    if x2 <= x1 or y2 <= y1:
        raise ValueError('裁剪框为空；点必须在画面内')
    return x1, y1, x2, y2


def crop_reference(image, point_px, half_w=120, half_h=210, lift=60):
    """定稿小图素材：内存裁剪，不落盘。image 需有 .size 与 .crop（PIL.Image）。"""
    return image.crop(crop_box(point_px, image.size, half_w, half_h, lift))


def build_reference_strip(image, checkpoint, half_w=120, half_h=210, lift=60):
    """锚点检查点用：{编号: 竖长裁剪图}，只收 visible 且有点的主舞。"""
    strip = {}
    for dancer, entry in sorted(checkpoint['dancers'].items(), key=lambda kv: int(kv[0])):
        if entry['state'] == 'visible' and entry.get('point_xy_px'):
            strip[int(dancer)] = crop_reference(image, entry['point_xy_px'], half_w, half_h, lift)
    return strip


def strip_highlight(dancer, strip):
    """参考条上应高亮的编号；不在条里返回 None（提示仍照常显示编号）。"""
    return int(dancer) if int(dancer) in strip else None


def ghost_points(previous_checkpoint):
    """上一检查点各编号的淡色点位（只收 visible），当前编号由调用方提亮。"""
    if not previous_checkpoint:
        return []
    ghosts = []
    for dancer, entry in sorted(previous_checkpoint['dancers'].items(), key=lambda kv: int(kv[0])):
        if entry['state'] == 'visible' and entry.get('point_xy_norm'):
            ghosts.append((int(dancer), list(entry['point_xy_norm'])))
    return ghosts


def ghost_fill(dancer, current_dancer):
    """虚影配色：当前提示的编号略亮，其余淡；只作提示，不预填、不自动确认。"""
    return '#8fd7ff' if int(dancer) == int(current_dancer) else '#5a6b78'


def _pair_iou(a, b):
    if not a or not b:
        return 0.0
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    if x2 <= x1 or y2 <= y1:
        return 0.0
    inter = (x2 - x1) * (y2 - y1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def max_pair_iou(boxes):
    """一帧里任意两个人的框重叠上限；越大说明越可能互相遮挡。"""
    worst = 0.0
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            worst = max(worst, _pair_iou(boxes[i], boxes[j]))
    return round(worst, 6)


def detections_by_frame(bundle):
    """bundle → {源帧号: [{'bbox':…, 'score':…}]}（只取有 bbox 的）。"""
    table = {}
    for frame in bundle.get('frames') or []:
        index = frame.get('index', frame.get('source_frame_index'))
        rows = [{'bbox': item['bbox'], 'score': float(item.get('score') or 0.0)}
                for item in (frame.get('detections') or []) if item.get('bbox')]
        if index is not None:
            table[int(index)] = rows
    return table


def bbox_values(value):
    """bundle 里的 bbox 可能是 "x1 y1 x2 y2" 字符串，也可能是四个数的列表。"""
    if isinstance(value, str):
        parts = [float(piece) for piece in value.replace(',', ' ').split()]
    else:
        parts = [float(piece) for piece in value]
    if len(parts) != 4:
        raise ValueError('bbox 必须是四个数')
    return parts


def point_in_boxes(point_norm, boxes_norm):
    """归一化点是否落在任一归一化框内（边界算内）。"""
    for box in boxes_norm:
        if box[0] <= point_norm[0] <= box[2] and box[1] <= point_norm[1] <= box[3]:
            return True
    return False


def carried_point(previous_checkpoint, dancer, boxes_norm):
    """「沿用虚影」：用用户上一检查点自己点的坐标；只有落在本帧某个检测框内才允许。

    坐标来源是用户上一次点击，不是任何模型输出；检测框只作闸门（决策 18:40 第 3 项 i）。
    """
    if not previous_checkpoint:
        return None
    entry = (previous_checkpoint.get('dancers') or {}).get(str(dancer))
    if not entry or entry.get('state') != 'visible':
        return None
    norm = entry.get('point_xy_norm')
    if not norm or len(norm) != 2:
        return None
    return list(norm) if point_in_boxes(norm, boxes_norm) else None


def nms_boxes(rows, threshold=0.5):
    """按 score 从高到低做贪心 NMS；同一人的重复候选只留一个。"""
    kept = []
    for row in sorted(rows, key=lambda item: item['score'], reverse=True):
        if all(_pair_iou(row['bbox'], other['bbox']) <= threshold for other in kept):
            kept.append(row)
    return [row['bbox'] for row in kept]


def suggest_anchor(checkpoints, boxes_by_frame, expected_k=None, threshold=0.5):
    """挑「NMS 后人数最接近 K、彼此重叠最小」的检查点作编号锚点；返回 dict 或 None。

    只用检测框排序，不当作真值；真实是否遮挡仍由人看画面判断。
    """
    target = int(expected_k) if expected_k else None
    best = None
    for index, checkpoint in enumerate(checkpoints):
        rows = boxes_by_frame.get(int(checkpoint['source_frame_index'])) or []
        boxes = nms_boxes(rows, threshold)
        count = len(boxes)
        if not count:
            continue
        shortfall = abs(count - target) if target else 0
        key = (-shortfall, -max_pair_iou(boxes), count)
        if best is None or key > best['key']:
            best = {'key': key, 'index': index, 'pts': checkpoint['pts'],
                    'count': count, 'raw_count': len(rows), 'max_iou': max_pair_iou(boxes)}
    if not best:
        return None
    best.pop('key', None)
    return best


def load_reference_dense(repo_root, asset_id):
    """找该视频的历史逐帧真值（只读）：仓库 ground-truth 优先，其次本机 user-annotations 里最新的 formal-*。"""
    repo_root = Path(repo_root)
    pattern = f'{asset_id}.truth'
    candidates = []
    bundled = repo_root / 'tools' / 'research' / 'fixed-camera' / 'ground-truth'
    if bundled.is_dir():
        candidates += [p for p in bundled.glob('*.json') if p.name.startswith(pattern) and p.name.endswith('.frozen.json')]
    local = repo_root / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking' / f'{asset_id}-pilot' / 'user-annotations'
    if local.is_dir():
        candidates += sorted([p for p in local.rglob('*.frozen.json') if p.name.startswith(pattern)],
                             key=lambda p: p.stat().st_mtime, reverse=True)
    for candidate in candidates:
        try:
            data = json.loads(Path(candidate).read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if data.get('frames'):
            return {'path': str(candidate), 'data': data}
    return None


def reference_boxes(dense, pts):
    """参照帧上各主舞的可见框：[(编号, [x1,y1,x2,y2])]，按编号排序。"""
    frames = dense.get('frames') or []
    if not frames:
        return []
    frame = min(frames, key=lambda row: abs(float(row.get('pts', 0.0)) - float(pts)))
    boxes = []
    for row in frame.get('truth') or []:
        if row.get('role') != 'target' or row.get('dancer_id') is None:
            continue
        if row.get('visibility') != 'visible' or not row.get('bbox'):
            continue
        boxes.append((int(row['dancer_id']), list(row['bbox'])))
    return sorted(boxes, key=lambda pair: pair[0])


def display_size(canvas_width, configured_width, image_width, image_height, max_width=1200):
    """画布映射前的兜底尺寸：winfo_width() 返回 1 时不能拿它算高度（会得 0 让 PIL 报错）。"""
    if canvas_width and canvas_width > 1:
        width = int(canvas_width)
    elif configured_width and configured_width > 1:
        width = int(configured_width)
    else:
        width = min(int(image_width), int(max_width))
    return width, max(1, int(int(image_height) * (width / float(image_width))))


VALUE_LABELS = {'visible': '可见', 'occluded': '遮挡', 'out_of_view': '出画', 'uncertain': '不确定'}


def clear_dancer(truth, pts, dancer):
    """撤销：删掉某位主舞在某检查点的状态（只删这一条，不动其他编号）。"""
    row = truth['checkpoints'][_checkpoint_index(truth, pts)]
    return row['dancers'].pop(str(dancer), None)


def snapshot_dancer(truth, pts, dancer):
    """改写前记下这一格原来的状态（没有则 None），供撤销恢复。"""
    row = truth['checkpoints'][_checkpoint_index(truth, pts)]
    entry = row['dancers'].get(str(dancer))
    return copy.deepcopy(entry) if entry is not None else None


def undo_last(truth, history):
    """弹出撤销栈最后一步：格子原本有状态就恢复原值，原本为空才删掉。

    栈项是 (pts, dancer[, previous[, resolved_pending]])；旧的两元组项按「原本为空」处理，
    带 resolved_pending 的项撤销时放回待复核清单。
    """
    item = history.pop()
    pts, dancer = item[0], item[1]
    previous = item[2] if len(item) > 2 else None
    resolved = item[3] if len(item) > 3 else None
    row = truth['checkpoints'][_checkpoint_index(truth, pts)]
    if previous is None:
        row['dancers'].pop(str(dancer), None)
    else:
        row['dancers'][str(dancer)] = copy.deepcopy(previous)
    if resolved is not None:
        restore_pending(truth, resolved)
    return pts, dancer, previous


def export_frozen(truth, repo_root):
    """冻结件写到仓库根 `<id>.identity-truth.sparse.json`：已有不同内容先归档，再原子替换。"""
    repo_root = Path(repo_root)
    path = repo_root / f"{truth['source_id']}.identity-truth.sparse.json"
    text = to_json(truth) + '\n'
    archived = None
    if path.exists() and path.read_text(encoding='utf-8') != text:
        archive_dir = repo_root / ARCHIVE_RELATIVE
        archive_dir.mkdir(parents=True, exist_ok=True)
        archived = archive_dir / f"{truth['source_id']}.identity-truth.sparse.{utc_stamp()}.json"
        archived.write_bytes(path.read_bytes())
    save_text_atomic(text, path)
    return path, archived


def clear_history_for(history, pts, dancer):
    """清空某个编号后，把撤销栈里同一格的历史也丢掉，免得 Ctrl+Z 去删一个已经空了的格子。"""
    return [item for item in history if not (item[0] == pts and int(item[1]) == int(dancer))]


class SparseAnnotationApp:  # pragma: no cover - 需要 Tk 与真实视频
    """一屏一个检查点的标注界面（与 annotate.py 同一套视觉：雅黑 11pt、clam、按钮带快捷键、底部按键说明）。"""

    FONT = ('Microsoft YaHei UI', 11)
    FONT_BIG = ('Microsoft YaHei UI', 15, 'bold')
    FONT_TITLE = ('Microsoft YaHei UI', 20, 'bold')

    def __init__(self, root, bundle_path, policy_path, truth_path=None, declared_k=None, repo_root=None):
        from PIL import Image, ImageTk
        from bundle_io import FrameReader

        self.tk = tk
        self.messagebox = messagebox
        self.Image, self.ImageTk = Image, ImageTk
        self.reader = FrameReader(bundle_path, policy_path)
        meta = self.reader.bundle
        self.image_size = [int(meta['width']), int(meta['height'])]
        k, setup_pts, duration_pts = bundle_grid_args(meta, declared_k)
        self.fps = bundle_fps(meta)
        if truth_path:
            self.truth = load(truth_path)
            self.recomputed = migrate_frame_indices(self.truth, self.fps)
        else:
            self.recomputed = 0
            self.truth = new_truth(
                meta['asset_id'], meta['source_sha256'], self.image_size, k,
                setup_pts, duration_pts, detection_hz=float(meta.get('hz') or 10),
                video_fps=self.fps)
        for provenance_key, provenance_value in bundle_provenance(bundle_path).items():
            self.truth.setdefault('provenance', {}).setdefault(provenance_key, provenance_value)
        self.repo_root = Path(repo_root) if repo_root else (
            Path(truth_path).resolve().parent if truth_path else Path.cwd())
        self.drafts = DraftStore(sparse_draft_path(self.repo_root, self.truth['source_id']),
                                 archive_dir=self.repo_root / ARCHIVE_RELATIVE,
                                 repo_root=self.repo_root)
        self.dirty, self.save_error = False, None
        self.boxes_by_frame = detections_by_frame(meta)
        self.suggestion = suggest_anchor(self.truth['checkpoints'], self.boxes_by_frame, k)
        self.anchor_index = self.suggestion['index'] if self.suggestion else 0
        self.anchor_pts = None
        self.index, self.dancer = self.anchor_index, 1
        self.pending_event = None
        self.display = (1200, 675)
        self.strip, self.current_image, self.history = {}, None, []
        self.reference = load_reference_dense(Path(__file__).resolve().parents[3], meta['asset_id'])
        self.show_reference = bool(self.reference)
        self.strip_photos = []

        self.root = root
        root.title('稀疏身份真值标注 · 每检查点每位主舞点一次')
        root.geometry('1420x1030')
        root.minsize(1100, 760)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', font=self.FONT)

        header = ttk.Frame(root, padding=(20, 14, 20, 4))
        header.pack(fill='x')
        ttk.Label(header, text='稀疏身份真值标注', font=self.FONT_TITLE).pack(anchor='w')
        ttk.Label(header, foreground='#35536b',
                  text='每个检查点按提示依次点每位主舞的躯干中心一次；遮挡 / 出画 / 不确定按快捷键，不点位置。遮挡=看不见躯干（该点仍计分）；不确定=认不出是谁（整点不计分，12 人队形里慎用）。'
                       '稀疏真值只用于身份正确性，不需要画框。').pack(anchor='w', pady=(4, 0))

        info = ttk.Frame(root, padding=(20, 6))
        info.pack(fill='x')
        self.counter = tk.StringVar(root)
        self.marked = tk.StringVar(root)
        self.message = tk.StringVar(root, value='就绪')
        ttk.Label(info, textvariable=self.counter, font=('Microsoft YaHei UI', 12, 'bold')).pack(anchor='w')
        self.prompt = tk.Label(info, textvariable=self.marked, font=self.FONT_BIG, fg='#0b4f8a', anchor='w')
        self.prompt.pack(fill='x', pady=(6, 4))
        self.note = tk.Label(info, textvariable=self.message, font=self.FONT, fg='#166534', anchor='w')
        self.note.pack(fill='x')
        self.progressbar = ttk.Progressbar(info, mode='determinate', maximum=100)
        self.progressbar.pack(fill='x', pady=(6, 0))

        body = ttk.Frame(root, padding=(20, 6))
        body.pack(fill='both', expand=True)
        right = ttk.Frame(body, width=270)
        right.pack(side='right', fill='y', padx=(12, 0))
        ttk.Label(right, text='定稿（1..K）', font=('Microsoft YaHei UI', 12, 'bold')).pack(anchor='w')
        ttk.Label(right, text='编号以这里为准', foreground='#526476').pack(anchor='w', pady=(0, 6))
        self.strip_frame = ttk.Frame(right)
        self.strip_frame.pack(fill='y')
        left = ttk.Frame(body)
        left.pack(side='left', fill='both', expand=True)
        chips = ttk.Frame(left)
        chips.pack(fill='x', pady=(4, 0))
        ttk.Label(chips, text='本点人物（点一下跳到该编号）：').pack(side='left', padx=(0, 6))
        self.chips = {}
        for index in range(1, int(self.truth['K']) + 1):
            chip = tk.Button(chips, text=str(index), width=3, relief='groove', font=('Microsoft YaHei UI', 10),
                             command=lambda value=index: self.jump(value))
            chip.pack(side='left', padx=2)
            self.chips[index] = chip

        self.canvas = tk.Canvas(left, bg='#111111', height=350, highlightthickness=0, cursor='crosshair')
        self.canvas.pack(fill='both', expand=True, pady=(6, 0))
        self.canvas.bind('<Button-1>', self.click)

        actions = ttk.Frame(root, padding=(20, 8, 20, 2))
        actions.pack(fill='x')
        row1 = ttk.Frame(actions)
        row1.pack(fill='x')
        ttk.Label(row1, text='这个点：').pack(side='left', padx=(0, 8))
        for text, command in (('可见（点击画面）', None), ('遮挡 O', lambda: self.mark('occluded')),
                              ('出画 X', lambda: self.mark('out_of_view')), ('不确定 U', lambda: self.mark('uncertain'))):
            button = ttk.Button(row1, text=text, command=command)
            button.pack(side='left', padx=4)
            if command is None:
                button.state(['disabled'])
        ttk.Button(row1, text='撤销上一步 Ctrl+Z', command=self.undo).pack(side='left', padx=(16, 4))
        ttk.Button(row1, text='清空当前编号 Del', command=self.clear_selected).pack(side='left', padx=4)
        ttk.Button(row1, text='非跟踪对象 N', command=self.non_target_key).pack(side='left', padx=4)
        ttk.Button(row1, text='事件开始/结束 E', command=self.event_key).pack(side='left', padx=4)

        row2 = ttk.Frame(actions)
        row2.pack(fill='x', pady=(8, 0))
        ttk.Label(row2, text='翻检查点：').pack(side='left', padx=(0, 8))
        ttk.Button(row2, text='← 上一个', command=lambda: self.move(-1)).pack(side='left', padx=4)
        ttk.Button(row2, text='下一个 →', command=lambda: self.move(1)).pack(side='left', padx=4)
        ttk.Button(row2, text='回到本点第 1 人', command=self.restart_point).pack(side='left', padx=(16, 4))
        ttk.Button(row2, text='参照 R', command=self.toggle_reference).pack(side='right', padx=4)
        ttk.Button(row2, text='跳到建议队形', command=self.goto_suggestion).pack(side='left', padx=(16, 4))
        self.jump_box = ttk.Combobox(row2, width=18, state='readonly',
                                     values=['%d: %.2fs' % (i + 1, row['pts'])
                                             for i, row in enumerate(self.truth['checkpoints'])])
        self.jump_box.pack(side='left', padx=4)
        self.jump_box.bind('<<ComboboxSelected>>', self.goto_selected)
        ttk.Button(row2, text='保存草稿 Ctrl+S', command=self.save).pack(side='right', padx=4)
        ttk.Button(row2, text='导出 Ctrl+E', command=self.export).pack(side='right', padx=4)

        footer = ttk.Frame(root, padding=(20, 6, 20, 12))
        footer.pack(fill='x')
        ttk.Label(footer, foreground='#526476', wraplength=1180, justify='left',
                  text='点击 = 可见（躯干中心）  ·  空格 = 沿用上一检查点该编号的位置  ·  O 遮挡  ·  X 出画  ·  U 不确定  ·  E 事件开始/结束  ·  N 非跟踪对象  ·  '
                       '数字键 1..9（0 = 10）选中编号  ·  Delete / Backspace = 清空当前选中编号在本检查点的标注  ·  '
                       'Ctrl+Z 撤销  ·  Ctrl+S 保存草稿  ·  Ctrl+E 导出  ·  ←/→ 切换检查点  ·  R 显示/隐藏旧编号参照  ·  '
                       'J 下一个待复核项  ·  Y 确认当前派生值').pack(anchor='w')
        ttk.Label(footer, foreground='#526476', wraplength=1180, justify='left',
                  text='右侧「定稿」区是你在锚点帧（默认为建议的最清晰队形）各编号的竖长截图，当前编号亮黄框；画面上的淡色数字是上一个检查点的点位，只作提示，不会自动填。').pack(anchor='w')

        for key, handler in (('o', lambda e: self.mark('occluded')), ('x', lambda e: self.mark('out_of_view')),
                             ('u', lambda e: self.mark('uncertain')), ('e', self.event_key),
                             ('n', self.non_target_key), ('y', self.confirm_pending),
                             ('j', self.next_pending)):
            root.bind(key, handler)
        root.bind('<Control-z>', lambda e: self.undo())
        root.bind('<Delete>', self.clear_selected)
        root.bind('<BackSpace>', self.clear_selected)
        root.bind('<r>', lambda e: self.toggle_reference())
        root.bind('<space>', lambda e: self.carry())
        root.bind('<Control-s>', lambda e: self.save())
        root.bind('<Control-e>', lambda e: self.export())
        root.bind('<Right>', lambda e: self.move(1))
        root.bind('<Left>', lambda e: self.move(-1))
        root.protocol('WM_DELETE_WINDOW', self.close_window)
        for digit in range(1, 10):
            root.bind(str(digit), lambda e, value=digit: self.jump(value))
        if int(self.truth['K']) >= 10:
            root.bind('0', lambda e: self.jump(10))
        try:
            root.update()
            root.deiconify()
            root.state('normal')
            root.geometry('+120+80')
            root.lift()
            root.attributes('-topmost', True)
            root.after(400, lambda: root.attributes('-topmost', False))
            root.focus_force()
        except Exception:
            pass
        self.render()
        if self.recomputed:
            cleared = int(self.truth.get('provenance', {}).get('frame_index_recomputed_cleared', 0) or 0)
            suffix = ('；其中 %d 个已标点因帧号修正被清空，请重标' % cleared) if cleared else ''
            self.say('帧号已按视频 fps 修正：%d 个检查点更新%s' % (self.recomputed, suffix), '#a16207')
        if pending_items(self.truth):
            self.say('本草稿由逐帧真值派生：还有 %d 项待复核，按 J 跳到第一项' % len(pending_items(self.truth)), '#a16207')

    # ── 状态 ──────────────────────────────────────────────────────────────
    def current(self):
        return self.truth['checkpoints'][self.index]

    def say(self, text, colour='#166534'):
        self.message.set(text)
        self.note.configure(fg=colour)

    def progress_value(self):
        total = len(self.truth['checkpoints']) * int(self.truth['K'])
        done = sum(len(row['dancers']) for row in self.truth['checkpoints'])
        return (100.0 * done / total) if total else 0.0

    def render(self):
        row = self.current()
        done = row['dancers']
        anchor = ('   锚点=%.2fs' % self.anchor_pts) if self.anchor_pts else ''
        anchor = anchor + ('   fps=%.2f' % self.fps)
        self.counter.set('检查点 %d/%d   pts=%.2fs   本点 K=%d   已标 %d/%d' % (
            self.index + 1, len(self.truth['checkpoints']), row['pts'], int(self.truth['K']),
            len(done), int(self.truth['K'])) + anchor)
        self.marked.set('请点 %d 号 —— 点他的躯干中心' % self.dancer)
        pending_here = [item for item in pending_items(self.truth)
                        if abs(float(item['pts']) - row['pts']) < 1e-6 and int(item['dancer']) == self.dancer]
        if pending_here:
            self.marked.set('%d 号是派生值，待复核（%s）：核对无误按 Y，不对就重新点或按 O/X/U' % (
                self.dancer, pending_here[0]['reason']))
        summary = '  '.join('%s=%s' % (key, VALUE_LABELS.get(entry['state'], entry['state']))
                            for key, entry in sorted(done.items(), key=lambda kv: int(kv[0])))
        self.progressbar.configure(value=self.progress_value())
        colours = {'visible': '#bbf7d0', 'occluded': '#d1d5db', 'out_of_view': '#fde68a', 'uncertain': '#fecaca'}
        for index, chip in getattr(self, 'chips', {}).items():
            entry = done.get(str(index))
            chip.configure(bg=colours.get(entry['state'], '#f3f4f6') if entry else '#f3f4f6',
                           fg='#111111', relief='sunken' if index == self.dancer else 'groove',
                           text=('%d %s' % (index, VALUE_LABELS.get(entry['state'], '')[:1])) if entry else str(index))
        if self.reference:
            source = Path(self.reference['path']).name
            self.counter.set(self.counter.get() + ('   参照：%s（橙色虚线框=旧编号）' % source if self.show_reference else '   参照已隐藏（R 切换）'))
        else:
            self.counter.set(self.counter.get() + '   无历史编号：1..%d 由你这次定义（R 无参照可切）' % int(self.truth['K']))
        if summary:
            self.say('本点已标：' + summary)
        image = self.reader.get(row['source_frame_index']).convert('RGB')
        self.current_image = image
        width = self.canvas.winfo_width()
        try:
            configured = int(self.canvas['width'])
        except (TypeError, ValueError):
            configured = 0
        width, height = display_size(width, configured, image.width, image.height, max_width=1240)
        self.display = (width, height)
        self.photo = self.ImageTk.PhotoImage(image.resize((width, height)))
        self.canvas.delete('all')
        self.canvas.create_image(0, 0, anchor='nw', image=self.photo)
        for dancer, entry in sorted(done.items(), key=lambda kv: int(kv[0])):
            point = entry['point_xy_norm']
            if point:
                x, y = point[0] * width, point[1] * height
                self.canvas.create_oval(x - 7, y - 7, x + 7, y + 7, outline='#3cc7ff', width=2)
                self.canvas.create_text(x + 10, y, text=dancer, fill='#3cc7ff', font=('Microsoft YaHei UI', 12, 'bold'), anchor='w')
        if self.show_reference and self.reference:
            scale_x = width / float(self.image_size[0])
            scale_y = height / float(self.image_size[1])
            for dancer, bbox in reference_boxes(self.reference['data'], row['pts']):
                x1, y1 = bbox[0] * scale_x, bbox[1] * scale_y
                x2, y2 = bbox[2] * scale_x, bbox[3] * scale_y
                self.canvas.create_rectangle(x1, y1, x2, y2, outline='#f59e0b', width=2, dash=(6, 3))
                self.canvas.create_text(x1 + 4, y1 + 10, text='参%d' % dancer, fill='#f59e0b',
                                        font=('Microsoft YaHei UI', 11, 'bold'), anchor='w')
        previous = self.truth['checkpoints'][self.index - 1] if self.index > 0 else None
        for dancer, point in ghost_points(previous):
            gx, gy = point[0] * width, point[1] * height
            self.canvas.create_text(gx + 12, gy - 14, text='%s号(上一点)' % dancer,
                                    fill=ghost_fill(dancer, self.dancer), font=('Microsoft YaHei UI', 11))
        try:
            self.jump_box.set('%d: %.2fs' % (self.index + 1, row['pts']))
        except Exception:
            pass
        self.draw_strip()
        if self.anchor_pts is None and self.index == self.anchor_index and self.suggestion:
            self.say('建议起点 pts=%.2fs：检出 %d 人、最大重叠 %.2f；把这一帧 %d 个人点完即定稿' % (
                self.suggestion['pts'], self.suggestion['count'], self.suggestion['max_iou'], int(self.truth['K'])))

    def draw_strip(self):
        for child in self.strip_frame.winfo_children():
            child.destroy()
        self.strip_photos = []
        if not self.strip:
            return
        highlight = strip_highlight(self.dancer, self.strip)
        if highlight is not None:
            ttk.Label(self.strip_frame, text='当前 %d 号' % self.dancer,
                      font=('Microsoft YaHei UI', 12, 'bold')).pack(anchor='w')
            big_photo = self.ImageTk.PhotoImage(self.strip[highlight].resize((200, 350)))
            self.strip_photos.append(big_photo)
            tk.Label(self.strip_frame, image=big_photo, bd=3, relief='solid',
                     bg='#ffe14d').pack(anchor='w', pady=(0, 8))
        holder = ttk.Frame(self.strip_frame)
        holder.pack(fill='both', expand=True)
        scroll = tk.Canvas(holder, width=230, height=200, highlightthickness=0)
        bar = ttk.Scrollbar(holder, orient='vertical', command=scroll.yview)
        scroll.configure(yscrollcommand=bar.set)
        bar.pack(side='right', fill='y')
        scroll.pack(side='left', fill='both', expand=True)
        inner = ttk.Frame(scroll)
        scroll.create_window((0, 0), window=inner, anchor='nw')
        inner.bind('<Configure>', lambda event: scroll.configure(scrollregion=scroll.bbox('all')))
        scroll.bind_all('<MouseWheel>', lambda event: scroll.yview_scroll(int(-event.delta / 120), 'units'))
        column = 0
        row = None
        for dancer in range(1, int(self.truth['K']) + 1):
            if column == 0:
                row = ttk.Frame(inner)
                row.pack(side='top', anchor='w')
            cell = ttk.Frame(row, padding=2)
            cell.pack(side='left', anchor='n')
            column = (column + 1) % 2
            if dancer not in self.strip:
                ttk.Label(cell, text='%d 号 未截取' % dancer, width=12, anchor='center',
                          foreground='#a16207').pack()
                continue
            photo = self.ImageTk.PhotoImage(self.strip[dancer].resize((100, 175)))
            self.strip_photos.append(photo)
            tk.Label(cell, image=photo, bd=3,
                     relief='solid', bg='#ffe14d' if dancer == highlight else '#333333').pack()
            ttk.Label(cell, text='%d 号' % dancer, font=('Microsoft YaHei UI', 11, 'bold')).pack()

    # ── 交互 ──────────────────────────────────────────────────────────────
    def click(self, event):
        row = self.current()
        width, height = self.display
        norm = [min(1.0, max(0.0, event.x / width)), min(1.0, max(0.0, event.y / height))]
        px = [norm[0] * self.image_size[0], norm[1] * self.image_size[1]]
        previous = snapshot_dancer(self.truth, row['pts'], self.dancer)
        set_dancer(self.truth, row['pts'], self.dancer, 'visible', norm, px)
        resolved = resolve_pending(self.truth, row['pts'], self.dancer)
        self.history.append((row['pts'], self.dancer, previous, resolved))
        if self.index == self.anchor_index and self.current_image is not None:
            visible = [e for e in row['dancers'].values() if e['state'] == 'visible']
            if len(visible) == int(self.truth['K']):
                self.strip = build_reference_strip(self.current_image, row)
                self.anchor_pts = row['pts']
                provenance = self.truth.setdefault('provenance', {})
                provenance['anchor_pts'] = row['pts']
                provenance['anchor_source'] = anchor_source_for(self.suggestion, self.index)
                self.say('第 %d 号…%d 号已定稿（pts=%.2fs）；右侧小图就是后续每个检查点的编号依据' % (1, int(self.truth['K']), row['pts']))
        self.advance()
        self.autosave()

    def mark(self, state):
        previous = snapshot_dancer(self.truth, self.current()['pts'], self.dancer)
        set_dancer(self.truth, self.current()['pts'], self.dancer, state)
        resolved = resolve_pending(self.truth, self.current()['pts'], self.dancer)
        self.history.append((self.current()['pts'], self.dancer, previous, resolved))
        self.say('%d 号标为 %s' % (self.dancer, VALUE_LABELS.get(state, state)))
        self.advance()
        self.autosave()

    def carry(self, _event=None):
        """空格：沿用上一检查点这位主舞的点位；只有落在本帧某个检测框内才允许（只作提示与闸门）。"""
        row = self.current()
        previous = self.truth['checkpoints'][self.index - 1] if self.index > 0 else None
        boxes = []
        for item in self.boxes_by_frame.get(int(row['source_frame_index'])) or []:
            try:
                values = bbox_values(item['bbox'])
            except (TypeError, ValueError):
                continue
            boxes.append([values[0] / self.image_size[0], values[1] / self.image_size[1],
                          values[2] / self.image_size[0], values[3] / self.image_size[1]])
        norm = carried_point(previous, self.dancer, boxes)
        if norm is None:
            self.say('这个检查点没有可沿用的虚影（或虚影位置不在任何检测框内），请重新点击', '#a16207')
            return
        px = [norm[0] * self.image_size[0], norm[1] * self.image_size[1]]
        previous = snapshot_dancer(self.truth, row['pts'], self.dancer)
        set_dancer(self.truth, row['pts'], self.dancer, 'visible', norm, px)
        resolved = resolve_pending(self.truth, row['pts'], self.dancer)
        self.history.append((row['pts'], self.dancer, previous, resolved))
        self.advance()
        self.autosave()

    def advance(self):
        if self.dancer < int(self.truth['K']):
            self.dancer += 1
            self.render()
            return
        row = self.current()
        if checkpoint_complete(row, int(self.truth['K'])) and self.index < len(self.truth['checkpoints']) - 1:
            self.index += 1
            self.dancer = 1
            self.say('本检查点 %d 人已点满，自动跳到下一个检查点' % int(self.truth['K']))
        self.render()

    def toggle_reference(self):
        if not self.reference:
            self.say('本视频没有历史真值可作参照；第 1 个检查点的参考条就是编号依据', '#a16207')
            return
        self.show_reference = not self.show_reference
        self.say('参照%s' % ('已显示' if self.show_reference else '已隐藏'))
        self.render()

    def undo(self):
        if not self.history:
            self.say('没有可撤销的步骤', '#a16207')
            return
        pts, dancer, previous = undo_last(self.truth, self.history)
        self.index = _checkpoint_index(self.truth, pts)
        self.dancer = dancer
        if previous is None:
            self.say('已撤销 %d 号在 pts=%.2fs 的标注' % (dancer, pts))
        else:
            self.say('已撤销 %d 号在 pts=%.2fs 的改动，恢复为%s' % (
                dancer, pts, VALUE_LABELS.get(previous['state'], previous['state'])))
        self.render()
        self.autosave()

    def clear_selected(self, _event=None):
        """Delete / Backspace：先选编号（数字键或点上方数字按钮），再按这个键清空该编号在本检查点的标注。"""
        row = self.current()
        entry = row['dancers'].get(str(self.dancer))
        if entry is None:
            self.say('%d 号在 pts=%.2fs 还没有标注，不用清空；按数字键选中要清的编号' % (self.dancer, row['pts']), '#a16207')
            return
        clear_dancer(self.truth, row['pts'], str(self.dancer))
        self.history = clear_history_for(self.history, row['pts'], self.dancer)
        self.say('已清空 %d 号在 pts=%.2fs 的标注（原状态：%s）；可直接重新点，或按数字键换编号' % (
            self.dancer, row['pts'], VALUE_LABELS.get(entry['state'], entry['state'])))
        self.render()
        self.autosave()

    def confirm_pending(self, _event=None):
        """Y：当前编号的派生值核对无误，原样保留并移出待复核清单。"""
        row = self.current()
        item = resolve_pending(self.truth, row['pts'], self.dancer)
        if item is None:
            self.say('%d 号在 pts=%.2fs 不在待复核清单里，不用确认' % (self.dancer, row['pts']), '#a16207')
            return
        self.history.append((row['pts'], self.dancer, snapshot_dancer(self.truth, row['pts'], self.dancer), item))
        self.say('已确认 %d 号在 pts=%.2fs 的派生值；还剩 %d 项待复核（J 跳到下一项）' % (
            self.dancer, row['pts'], len(pending_items(self.truth))))
        self.render()
        self.autosave()

    def next_pending(self, _event=None):
        """J：跳到下一个待复核的检查点与编号。"""
        items = pending_items(self.truth)
        if not items:
            self.say('没有待复核项了')
            return
        item = items[0]
        self.index = _checkpoint_index(self.truth, item['pts'])
        self.dancer = int(item['dancer'])
        self.render()
        self.say('待复核 %d 项：pts=%.2fs %d 号（%s）——核对无误按 Y，不对就重新点或按 O/X/U' % (
            len(items), item['pts'], self.dancer, item['reason']), '#a16207')

    def restart_point(self):
        self.dancer = 1
        self.render()

    def jump(self, dancer):
        if dancer > int(self.truth['K']):
            return
        self.dancer = dancer
        self.render()

    def goto_suggestion(self):
        if not self.suggestion:
            self.say('没有检测框可用于建议，请手动选检查点', '#a16207')
            return
        self.index = self.suggestion['index']
        self.dancer = 1
        self.render()
        self.say('建议从 pts=%.2fs 开始：该帧检出 %d 人、最大重叠 %.2f（越小越不像互相遮挡）' % (
            self.suggestion['pts'], self.suggestion['count'], self.suggestion['max_iou']))
        self.say('建议 pts=%.2fs：NMS 后 %d 人（原始候选 %d）、最大重叠 %.2f' % (
            self.suggestion['pts'], self.suggestion['count'], self.suggestion.get('raw_count', self.suggestion['count']),
            self.suggestion['max_iou']))

    def goto_selected(self, _event=None):
        value = self.jump_box.get().split(':')[0].strip()
        if value.isdigit():
            self.index = max(0, min(len(self.truth['checkpoints']) - 1, int(value) - 1))
            self.dancer = 1
            self.render()

    def move(self, step):
        self.index = max(0, min(len(self.truth['checkpoints']) - 1, self.index + step))
        self.dancer = 1
        self.render()

    def event_key(self, _event=None):
        pts = self.current()['pts']
        if self.pending_event is None:
            self.pending_event = pts
            self.say('事件开始于 %.2fs；到结束处再按 E（Esc 取消）。' % pts, '#a16207')
            return
        event_type = self.messagebox.askstring('事件类型', ' / '.join(EVENT_TYPES), initialvalue='crossing')
        if not event_type:
            event_type = 'other'
        if event_type not in EVENT_TYPES:
            self.say('未知事件类型 %s，未记录' % event_type, '#b91c1c')
            return
        add_event(self.truth, self.pending_event, pts, event_type, [], note='')
        self.say('已记事件 %s：%.2f–%.2fs' % (event_type, self.pending_event, pts))
        self.pending_event = None
        self.render()
        self.autosave()

    def non_target_key(self, _event=None):
        label = self.messagebox.askstring('非跟踪对象', '伴舞 / 镜像 / 旁观者', initialvalue='bystander')
        if not label:
            return
        row = self.current()
        width, height = self.display
        add_non_target(self.truth, row['pts'], label, [0.5, 0.5],
                       [self.image_size[0] / 2, self.image_size[1] / 2])
        self.say('已记录该检查点的一个非跟踪对象（%s），位置可在导出前手工校正' % label)
        self.autosave()

    def _write_draft(self):
        """写草稿：首次覆盖前归档、原子替换；失败返回 None 并留下 save_error。"""
        self.save_error = None
        try:
            path = self.drafts.write(self.truth)
        except Exception as error:  # 磁盘满 / 权限 / 文件被占用：不打断当前操作
            self.dirty, self.save_error = True, error
            return None
        self.dirty = False
        if self.drafts.archived is not None and not getattr(self, '_archive_announced', False):
            self._archive_announced = True
            self.say('已把旧草稿归档到 %s' % self.drafts.archived)
        return path

    def autosave(self):
        """每次状态变更后立即写草稿；失败只红字提示，不打断操作。"""
        if self._write_draft() is None:
            self.say('草稿自动保存失败：%s（可按 Ctrl+S 重试，关闭窗口前会再问一次）' % self.save_error, '#b91c1c')

    def save(self):
        path = self._write_draft()
        if path is None:
            self.say('草稿保存失败：%s' % self.save_error, '#b91c1c')
            return None
        self.say('草稿已保存：%s' % path)
        return path

    def close_window(self):
        """关窗前先自动保存；保存失败再问「仍要关闭吗」。"""
        if self._write_draft() is None:
            keep = self.messagebox.askyesno(
                '草稿保存失败',
                '草稿未能保存：%s\n\n仍要关闭窗口吗？选「是」会丢弃未保存的改动。' % self.save_error,
                parent=self.root)
            if not keep:
                return
        try:
            self.reader.close()
        except Exception:
            pass
        self.root.destroy()

    def export(self):
        problems = export_gate(self.truth)
        if problems:
            self.say('还不能导出：还有 %d 处没标完（例如 %s）；草稿已自动保存，关窗后可从视频库重开继续'
                     % (len(problems), problems[0]), '#b91c1c')
            return None
        freeze(self.truth)
        path, archived = export_frozen(self.truth, self.repo_root)
        if archived is not None:
            self.say('已导出冻结真值：%s（原文件已归档到 %s）' % (path, archived))
        else:
            self.say('已导出冻结真值：%s' % path)
        return path


def main(argv=None):
    parser = argparse.ArgumentParser(description='稀疏身份真值标注（每检查点每位主舞点一次）')
    parser.add_argument('--bundle', required=True)
    parser.add_argument('--policy', required=True)
    parser.add_argument('--truth', default=None, help='要重开的草稿或已导出文件')
    parser.add_argument('--k', type=int, default=None, help='主舞人数；bundle 没有该字段时必须给')
    args = parser.parse_args(argv)
    import tkinter as tk
    repo_root = Path(__file__).resolve().parents[3]
    truth_path, renamed = args.truth, None
    if truth_path is None:
        meta = json.loads(Path(args.bundle).read_text(encoding='utf-8'))
        draft, draft_path, renamed, _recomputed = resume_sparse_draft(meta, repo_root)
        truth_path = str(draft_path) if draft else None
    root = tk.Tk()
    app = SparseAnnotationApp(root, args.bundle, args.policy, truth_path, declared_k=args.k,
                              repo_root=repo_root)
    if truth_path:
        app.say('已恢复草稿：%s' % truth_path)
    if renamed:
        app.say('身份不一致的旧草稿已改名：%s，本次从新建开始' % renamed, '#a16207')
    root.mainloop()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
