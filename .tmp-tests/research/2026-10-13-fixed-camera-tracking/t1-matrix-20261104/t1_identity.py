"""T1 身份阶段（离线）：干净短轨迹 → 交叉判定（短轨迹拼接）→ 全局分配（K 固定、同一时刻一号一框）。

与检测器无关：只吃「每个 10 Hz 评估帧的检测框 + 可选 COCO-17 关键点 + 可选外观向量」。换检测器时，
按 DETECTIONS 格式产出检测文件，再用 t1_colour 生成颜色描述子（有关键点按关键点分区，没有按框比例分区），
本阶段代码不改；没有外观向量的检测器只能用 colour 模式。不使用 BoxMOT，短轨迹由本文件自己生成。

DETECTIONS（与 T1 检测缓存 features/<asset>-<size>.json 相同）：
  {"frames": [{"frame_index": int, "pts": float,
               "detections": [{"bbox": [x1,y1,x2,y2] 源图像素, "score": float,
                               "keypoints": [[x,y,conf]×17] COCO 顺序 | 缺省,
                               "embedding": [512] | 缺省}]}]}
  颜色描述子 colour/<asset>-<size>.npz（键 = frame_index + 原检测下标）；评估帧表与 setup 取 controls/。

步骤
1. 检测：分数 ≥ min_score，按分数做 NMS（IoU nms_iou）。与本帧其他框 IoU > overlap_iou 记「重叠」；
   不重叠且分数 ≥ clean_min_score 的检测是「干净样本」，只有干净样本进外观计算。
2. 短轨迹：相邻评估帧之间按 IoU 连接，必须互为最优、且比次优高出 link_margin_iou；任一端重叠时要求
   IoU ≥ link_iou_overlapped（否则 link_iou）。连不上就断——交叉处宁可断成很多段，也不让一段里混进两个人。
3. 外观标定（每段视频自动）：同一短轨迹前后两半 = 同一人；同一帧里同时出现的两条短轨迹 = 不同人。
   两组分数的中位数 μ_pos / μ_neg 把原始相似度换成 z = (s − μ_neg)/(μ_pos − μ_neg)，0 ≈ 他人、1 ≈ 本人，
   不同视频、不同外观模式（colour / osnet / fused）的阈值因此可比。
4. 交叉判定（拼接）：短轨迹 e 结束后 stitch_gap 秒内、位置够近的新短轨迹 s 是候选；用 e 末尾与 s 开头的
   干净样本算外观 z，减去少量距离惩罚得到分数。按分数从高到低贪心接受：z ≥ link_min 且比尚未用掉的
   竞争者高出 link_margin（两人交叉 = 「换没换」二选一）；不能把两个不同 setup 编号的轨迹拼到一起。
   两端都没有外观时，只在间隔 ≤ motion_only_gap、双方唯一候选、距离 ≤ 0.5 框高时按运动接上。
5. 全局分配：拼好的链对每个主舞算 z（链样本 vs 该主舞外观库，取每个样本取最像的前 25% 平均再平均）。
   MILP：每条链至多一个编号；同一帧、同一编号至多一条链；setup 链固定；收益 = 链长 × (z − tau)，
   assign_margin 非空时还要求 z 比该链对其他主舞的最高 z 高出 assign_margin。解完后把高置信链并进外观库
   （自训练）再解一次。
6. 补桥：没有外观的短链，若前后紧邻（≤ motion_only_gap、唯一、近）的两条链分到同一编号且该编号在
   它的帧上空闲，就给它这个编号。
7. 复核信号：非 setup 链分配裕度 < flag_margin、以及补桥链，各发一条覆盖整条链的信号。

python t1_identity.py selftest
python t1_identity.py [--assets a,b] [--sizes 640,960,1280] [--grid name,...] [--dump]
  -> scores-identity/<asset>-<size>.<grid>.json、MATRIX_IDENTITY.json、REPORT_IDENTITY.md
"""
import argparse
import bisect
import json
import math
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import coo_matrix

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
BASE = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking'
RUN = BASE / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import t1_colour as tcol  # noqa: E402
import t1_score as base  # noqa: E402
import sparse_metrics as sm  # noqa: E402

DEFAULTS = dict(min_score=0.3, nms_iou=0.7, overlap_iou=0.3, clean_min_score=0.5,
                link_iou=0.4, link_iou_overlapped=0.7, link_margin_iou=0.15,
                stitch_gap=1.5, stitch_window=3.0, stitch_samples=10, motion_only_gap=0.3, link_min=0.5,
                min_samples=3, gallery_max=150, sample_max=20, topq=0.25,
                self_train_margin=0.5, self_train_min_samples=5, iterations=2,
                flag_margin=0.5, alpha=0.5, ilp_time_limit=120.0)
GRID = [dict(name=f"{mode}-t{int(round(tau * 100))}-a{'x' if am is None else int(round(am * 100))}-l{int(round(lm * 100))}",
             mode=mode, tau=tau, assign_margin=am, link_margin=lm)
        for mode in ('colour', 'osnet', 'fused') for tau in (0.6, 0.9) for am in (None, 0.3) for lm in (0.3, 0.6)]
FALLBACK_CALIBRATION = {'osnet': (0.89, 0.78), 'colour': (0.80, 0.57)}  # 样本不够时用（studio-10 真值框可分性测试的中位数）


# ---------- 几何 ----------

def iou_matrix(a, b):
    a, b = np.asarray(a, dtype=np.float64).reshape(-1, 4), np.asarray(b, dtype=np.float64).reshape(-1, 4)
    if not len(a) or not len(b):
        return np.zeros((len(a), len(b)))
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    union = area_a[:, None] + area_b[None, :] - inter
    return np.where(union > 0, inter / np.maximum(union, 1e-9), 0.0)


def nms(boxes, scores, threshold):
    order = list(np.argsort(-np.asarray(scores)))
    keep = []
    while order:
        i = order.pop(0)
        keep.append(i)
        if order:
            ious = iou_matrix(boxes[i:i + 1], boxes[order])[0]
            order = [j for j, v in zip(order, ious) if v <= threshold]
    return sorted(keep)


def centre(box):
    return np.array([(box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0])


# ---------- 输入 ----------

def prepare_frames(raw_frames, colour, P):
    """raw_frames: [{frame_index, pts, detections:[{bbox, score, keypoints?, embedding?}]}]（只含评估帧，按 pts 升序）。"""
    frames = []
    for raw in raw_frames:
        dets_in = raw['detections']
        keep_idx = [j for j, d in enumerate(dets_in) if float(d['score']) >= P['min_score']]
        boxes = np.array([dets_in[j]['bbox'] for j in keep_idx], dtype=np.float64).reshape(-1, 4)
        if len(keep_idx) > 1:
            kept = nms(boxes, [dets_in[j]['score'] for j in keep_idx], P['nms_iou'])
            keep_idx, boxes = [keep_idx[k] for k in kept], boxes[kept]
        ious = iou_matrix(boxes, boxes)
        np.fill_diagonal(ious, 0.0)
        dets = []
        for n, j in enumerate(keep_idx):
            d = dets_in[j]
            emb = d.get('embedding')
            vector = None
            if emb is not None:
                vector = np.asarray(emb, dtype=np.float32)
                norm = float(np.linalg.norm(vector))
                vector = vector / norm if norm > 0 else None
            hist, valid = colour.get((raw['frame_index'], j), (None, None)) if colour else (None, None)
            overlapped = bool(len(keep_idx) > 1 and ious[n].max() > P['overlap_iou'])
            dets.append(dict(index=j, bbox=boxes[n], score=float(d['score']), emb=vector,
                             col=None if hist is None or not np.any(valid) else np.asarray(hist, dtype=np.float32),
                             colv=None if hist is None else np.asarray(valid, dtype=bool),
                             overlapped=overlapped, clean=(not overlapped and float(d['score']) >= P['clean_min_score'])))
        frames.append(dict(frame_index=int(raw['frame_index']), pts=float(raw['pts']), dets=dets))
    return frames


def load_t1_cache(asset_row, size, P):
    """T1 检测缓存（YOLO26s-pose）→ prepare_frames。换检测器时写一个同样返回 raw_frames 的适配器即可。"""
    reuse = asset_row.get('reuse')
    det_path = (Path(reuse['features_dir']) if reuse else RUN / 'features') / f"{asset_row['asset_id']}-{size}.json"
    data = base.read(det_path)
    by_index = {f['frame_index']: f for f in data['frames']}
    schedule = base.read(asset_row['schedule_path'])['frames']
    raw = [dict(frame_index=s['frame_index'], pts=s['pts'], detections=(by_index.get(s['frame_index']) or {}).get('detections', []))
           for s in schedule]
    colour_path = RUN / 'colour' / f"{asset_row['asset_id']}-{size}.npz"
    colour = tcol.load_colour(colour_path) if colour_path.exists() else {}
    return prepare_frames(raw, colour, P), {'detections': str(det_path), 'colour': str(colour_path) if colour else None}


# ---------- 短轨迹 ----------

def build_tracklets(frames, P):
    prev_link = {}
    for pos in range(1, len(frames)):
        prev, cur = frames[pos - 1]['dets'], frames[pos]['dets']
        if not prev or not cur:
            continue
        M = iou_matrix([d['bbox'] for d in prev], [d['bbox'] for d in cur])
        for i in range(len(prev)):
            j = int(np.argmax(M[i]))
            best = M[i, j]
            if int(np.argmax(M[:, j])) != i:
                continue
            row = np.sort(M[i])[-2] if M.shape[1] > 1 else 0.0
            col = np.sort(M[:, j])[-2] if M.shape[0] > 1 else 0.0
            need = P['link_iou_overlapped'] if (prev[i]['overlapped'] or cur[j]['overlapped']) else P['link_iou']
            if best >= need and best - row >= P['link_margin_iou'] and best - col >= P['link_margin_iou']:
                prev_link[(pos, j)] = (pos - 1, i)
    track_of, tracks = {}, []
    for pos, frame in enumerate(frames):
        for n in range(len(frame['dets'])):
            parent = prev_link.get((pos, n))
            if parent is not None and parent in track_of:
                t = track_of[parent]
                tracks[t].append((pos, n))
            else:
                t = len(tracks)
                tracks.append([(pos, n)])
            track_of[(pos, n)] = t
    return tracks, track_of


# ---------- 外观 ----------

class Samples:
    """一组干净样本的外观数组；refs 为 (pos, n)。"""

    def __init__(self, frames, refs, limit):
        refs = [r for r in refs if frames[r[0]]['dets'][r[1]]['clean']]
        if len(refs) > limit:
            refs = [refs[int(round(i))] for i in np.linspace(0, len(refs) - 1, limit)]
        dets = [frames[p]['dets'][n] for p, n in refs]
        embs = [d['emb'] for d in dets if d['emb'] is not None]
        cols = [(d['col'], d['colv']) for d in dets if d['col'] is not None]
        self.refs = refs
        self.emb = np.stack(embs) if embs else None
        self.col = np.stack([c[0] for c in cols]) if cols else None
        self.colv = np.stack([c[1] for c in cols]) if cols else None

    def count(self, mode):
        if mode == 'osnet':
            return 0 if self.emb is None else len(self.emb)
        if mode == 'colour':
            return 0 if self.col is None else len(self.col)
        return min(self.count('osnet'), self.count('colour'))


def _topq_mean(S, q):
    """每个 a 样本取它与 b 中最像的前 q 比例（至少 1 个）的平均，再对 a 求平均：分数尺度不随样本数漂移，
    标定（半条轨迹对半条）与使用（链对外观库）因此可比。"""
    k = max(1, int(round(q * S.shape[1])))
    return float(np.sort(S, axis=1)[:, -k:].mean())


def raw_score(a, b, mode, topq):
    if mode == 'osnet':
        return _topq_mean(a.emb @ b.emb.T, topq)
    inter = np.minimum(a.col[:, None], b.col[None]).sum(axis=-1)
    both = a.colv[:, None, :] & b.colv[None, :, :]
    w = both * tcol.REGION_WEIGHTS
    den = w.sum(axis=-1)
    S = np.where(den > 0, (inter * w).sum(axis=-1) / np.maximum(den, 1e-9), 0.0)
    return _topq_mean(S, topq)


class Appearance:
    def __init__(self, calibration, mode, alpha, topq, min_samples):
        self.cal, self.mode, self.alpha, self.topq, self.min = calibration, mode, alpha, topq, min_samples

    def z_single(self, a, b, mode):
        if a.count(mode) < self.min or b.count(mode) < self.min:
            return None
        pos, neg = self.cal[mode]
        return (raw_score(a, b, mode, self.topq) - neg) / max(pos - neg, 0.02)

    def z(self, a, b):
        if self.mode != 'fused':
            return self.z_single(a, b, self.mode)
        zo, zc = self.z_single(a, b, 'osnet'), self.z_single(a, b, 'colour')
        if zo is None or zc is None:
            return zo if zc is None else zc
        return self.alpha * zo + (1 - self.alpha) * zc


def calibrate(frames, tracks, P):
    """同一短轨迹前后两半 = 正例；同帧共存的两条短轨迹 = 负例。返回 {mode: (μ_pos, μ_neg)} 与样本数。"""
    samples = [Samples(frames, t, 10 ** 9) for t in tracks]
    out, counts = {}, {}
    present = defaultdict(set)
    for t, refs in enumerate(tracks):
        for p, _n in refs:
            present[p].add(t)
    pairs = set()
    for ts in present.values():
        ts = sorted(ts)
        for i in range(len(ts)):
            for j in range(i + 1, len(ts)):
                pairs.add((ts[i], ts[j]))
    pairs = sorted(pairs)
    for mode in ('osnet', 'colour'):
        pos_scores, neg_scores = [], []
        for t, refs in enumerate(tracks):
            if samples[t].count(mode) < 8:
                continue
            clean = [r for r in refs if frames[r[0]]['dets'][r[1]]['clean']]
            half = len(clean) // 2
            a, b = Samples(frames, clean[:half], P['sample_max']), Samples(frames, clean[half:], P['sample_max'])
            if a.count(mode) >= 3 and b.count(mode) >= 3 and frames[clean[-1][0]]['pts'] - frames[clean[0][0]]['pts'] >= 1.0:
                pos_scores.append(raw_score(a, b, mode, P['topq']))
            if len(pos_scores) >= 300:
                break
        usable = [(i, j) for i, j in pairs if samples[i].count(mode) >= 3 and samples[j].count(mode) >= 3]
        if len(usable) > 600:
            usable = [usable[int(k)] for k in np.linspace(0, len(usable) - 1, 600)]
        for i, j in usable:
            a = Samples(frames, tracks[i], P['sample_max'])
            b = Samples(frames, tracks[j], P['sample_max'])
            neg_scores.append(raw_score(a, b, mode, P['topq']))
        if len(pos_scores) >= 3 and len(neg_scores) >= 3 and np.median(pos_scores) > np.median(neg_scores):
            out[mode] = (float(np.median(pos_scores)), float(np.median(neg_scores)))
            counts[mode] = {'positive': len(pos_scores), 'negative': len(neg_scores), 'source': 'video'}
        else:
            out[mode] = FALLBACK_CALIBRATION[mode]
            counts[mode] = {'positive': len(pos_scores), 'negative': len(neg_scores), 'source': 'fallback'}
    return out, counts


# ---------- setup 认领 ----------

def map_seeds(frames, track_of, selections):
    by_index = {f['frame_index']: p for p, f in enumerate(frames)}
    pts_list = [f['pts'] for f in frames]
    seeds, missing = {}, []
    for sel in selections:
        pos = by_index.get(sel['frame_index'])
        if pos is None:
            k = bisect.bisect_left(pts_list, sel['pts'])
            near = [c for c in (k - 1, k) if 0 <= c < len(frames) and abs(frames[c]['pts'] - sel['pts']) <= 0.1]
            pos = near[0] if near else None
        if pos is None or not frames[pos]['dets']:
            missing.append(sel['dancer_id'])
            continue
        ious = iou_matrix([sel['bbox']], [d['bbox'] for d in frames[pos]['dets']])[0]
        order = np.argsort(-ious)
        best = int(order[0])
        second = ious[order[1]] if len(order) > 1 else 0.0
        if ious[best] >= 0.5 and second < 0.5:
            seeds.setdefault(track_of[(pos, best)], set()).add(int(sel['dancer_id']))
        else:
            missing.append(sel['dancer_id'])
    conflicted = [t for t, ds in seeds.items() if len(ds) > 1]
    for t in conflicted:
        missing.extend(seeds.pop(t))
    return {t: next(iter(ds)) for t, ds in seeds.items()}, sorted(set(missing))


# ---------- 交叉判定（拼接） ----------

def stitch(frames, tracks, seeds, app, P, link_margin, log=None):
    """log 给了 dict 时（导出开关，默认关闭），记录每次外观交叉判定的原始量；不改任何判定。"""
    info = []
    for refs in tracks:
        first, last = refs[0], refs[-1]
        info.append(dict(start=frames[first[0]]['pts'], end=frames[last[0]]['pts'],
                         first_box=frames[first[0]]['dets'][first[1]]['bbox'], last_box=frames[last[0]]['dets'][last[1]]['bbox']))
    order = sorted(range(len(tracks)), key=lambda t: info[t]['start'])
    starts = [info[t]['start'] for t in order]
    window = P['stitch_window']

    def edge_samples(t, at_end):
        refs = tracks[t]
        if at_end:
            limit = info[t]['end'] - window
            chosen = [r for r in refs if frames[r[0]]['pts'] >= limit][-P['stitch_samples'] * 3:]
        else:
            limit = info[t]['start'] + window
            chosen = [r for r in refs if frames[r[0]]['pts'] <= limit][:P['stitch_samples'] * 3]
        return Samples(frames, chosen, P['stitch_samples'])

    end_cache, start_cache = {}, {}
    cands = []
    for e in range(len(tracks)):
        lo = bisect.bisect_right(starts, info[e]['end'] + 1e-9)
        hi = bisect.bisect_right(starts, info[e]['end'] + P['stitch_gap'] + 1e-9)
        for s in (order[k] for k in range(lo, hi)):
            gap = info[s]['start'] - info[e]['end']
            box_e, box_s = info[e]['last_box'], info[s]['first_box']
            height = max(box_e[3] - box_e[1], box_s[3] - box_s[1], 1e-6)
            dist = float(np.linalg.norm(centre(box_e) - centre(box_s)))
            if dist > (0.5 + 1.5 * gap) * height:
                continue
            if e not in end_cache:
                end_cache[e] = edge_samples(e, True)
            if s not in start_cache:
                start_cache[s] = edge_samples(s, False)
            z = app.z(end_cache[e], start_cache[s])
            score = (z if z is not None else 0.0) - 0.1 * dist / height
            cands.append(dict(e=e, s=s, z=z, score=score, gap=gap, dist=dist / height))
    by_e, by_s = defaultdict(list), defaultdict(list)
    for c in cands:
        by_e[c['e']].append(c)
        by_s[c['s']].append(c)
    parent = list(range(len(tracks)))
    label = {t: d for t, d in seeds.items()}

    def root(t):
        while parent[t] != t:
            parent[t] = parent[parent[t]]
            t = parent[t]
        return t

    nxt, prv, links = {}, {}, []

    def accept(c, kind):
        re, rs = root(c['e']), root(c['s'])
        if re in label and rs in label and label[re] != label[rs]:
            return False
        parent[rs] = re
        if rs in label:
            label[re] = label.pop(rs)
        nxt[c['e']], prv[c['s']] = c['s'], c['e']
        links.append(dict(kind=kind, e=c['e'], s=c['s'], z=None if c['z'] is None else round(c['z'], 3),
                          margin=c.get('margin'), at=info[c['e']]['end']))
        return True

    if log is not None:
        log['decisions'] = []
    appearance = sorted((c for c in cands if c['z'] is not None), key=lambda c: -c['score'])
    for c in appearance:
        if c['e'] in nxt or c['s'] in prv or c['z'] < P['link_min']:
            continue
        if log is not None:  # 与下面 alts 同一组竞争者（接受之前取），只为导出
            rivals = [o for o in by_e[c['e']] if o is not c and o['s'] not in prv and o['z'] is not None]
            rivals += [o for o in by_s[c['s']] if o is not c and o['e'] not in nxt and o['z'] is not None]
        alts = [o['score'] for o in by_e[c['e']] if o is not c and o['s'] not in prv and o['z'] is not None]
        alts += [o['score'] for o in by_s[c['s']] if o is not c and o['e'] not in nxt and o['z'] is not None]
        margin = c['score'] - max(alts, default=-math.inf)
        joined = False
        if margin >= link_margin:
            c['margin'] = None if math.isinf(margin) else round(margin, 3)
            joined = accept(c, 'appearance')
        if log is not None:
            log['decisions'].append(dict(
                at=float(info[c['e']]['end']), s_start=float(info[c['s']]['start']), e=int(c['e']), s=int(c['s']),
                z=float(c['z']), score=float(c['score']), gap=float(c['gap']), dist=float(c['dist']),
                rivals=[dict(e=int(o['e']), s=int(o['s']), z=float(o['z']), score=float(o['score'])) for o in rivals],
                margin=None if math.isinf(margin) else float(margin), margin_infinite=bool(math.isinf(margin)),
                threshold=float(link_margin), joined=bool(joined),
                refused_by=None if joined else ('margin' if margin < link_margin else 'setup-label-conflict')))
    for c in cands:
        if c['z'] is not None or c['e'] in nxt or c['s'] in prv:
            continue
        if c['gap'] <= P['motion_only_gap'] + 1e-9 and c['dist'] <= 0.5 and len(by_e[c['e']]) == 1 and len(by_s[c['s']]) == 1:
            accept(c, 'motion')
    chains = []
    for t in range(len(tracks)):
        if t in prv:
            continue
        members, cur = [], t
        while cur is not None:
            members.append(cur)
            cur = nxt.get(cur)
        chains.append(members)
    if log is not None:
        log['tracklets'] = [dict(id=t, start=float(info[t]['start']), end=float(info[t]['end']), length=len(tracks[t])) for t in range(len(tracks))]
        log['chain_members'] = [[int(t) for t in members] for members in chains]
    return chains, links, cands


# ---------- 全局分配 ----------

def chain_records(frames, tracks, chains, seeds, P):
    recs = []
    for c, members in enumerate(chains):
        refs = [r for t in members for r in tracks[t]]
        seed_ids = {seeds[t] for t in members if t in seeds}
        recs.append(dict(id=c, members=members, refs=refs, positions=sorted({p for p, _n in refs}),
                         length=len(refs), start=frames[refs[0][0]]['pts'], end=frames[refs[-1][0]]['pts'],
                         seed=next(iter(seed_ids)) if len(seed_ids) == 1 else None,
                         samples=Samples(frames, refs, P['sample_max'])))
    return recs


def solve(recs, dancers, galleries, app, P, grid):
    K = len(dancers)
    Z = np.full((len(recs), K), np.nan)
    for c, rec in enumerate(recs):
        for k, d in enumerate(dancers):
            if galleries[d] is not None:
                z = app.z(rec['samples'], galleries[d])
                if z is not None:
                    Z[c, k] = z
    var_index, weights, lb = {}, [], []
    for c, rec in enumerate(recs):
        if rec['seed'] is not None:
            k = dancers.index(rec['seed'])
            var_index[(c, k)] = len(weights)
            weights.append(rec['length'] * 2.0)
            lb.append(1.0)
            continue
        row = Z[c]
        for k in range(K):
            if np.isnan(row[k]) or row[k] < grid['tau']:
                continue
            others = [row[o] for o in range(K) if o != k and not np.isnan(row[o])]
            if grid['assign_margin'] is not None and others and row[k] - max(others) < grid['assign_margin']:
                continue
            var_index[(c, k)] = len(weights)
            weights.append(rec['length'] * (row[k] - grid['tau']))
            lb.append(0.0)
    if not weights:
        return {}, Z, {'status': 'no-variables', 'variables': 0}
    rows, cols, r = [], [], 0
    per_chain = defaultdict(list)
    for (c, k), v in var_index.items():
        per_chain[c].append(v)
    for vs in per_chain.values():
        if len(vs) > 1:
            rows.extend([r] * len(vs)); cols.extend(vs); r += 1
    active = defaultdict(set)
    for c, rec in enumerate(recs):
        for p in rec['positions']:
            active[p].add(c)
    seen = set()
    for chains_here in active.values():
        key = frozenset(chains_here)
        if len(key) < 2 or key in seen:
            continue
        seen.add(key)
        for k in range(K):
            vs = [var_index[(c, k)] for c in key if (c, k) in var_index]
            if len(vs) > 1:
                rows.extend([r] * len(vs)); cols.extend(vs); r += 1
    n = len(weights)
    started = time.perf_counter()
    constraints = []
    if r:
        A = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(r, n)).tocsr()
        constraints.append(LinearConstraint(A, -np.inf, 1.0))
    result = milp(c=-np.asarray(weights), integrality=np.ones(n), bounds=Bounds(np.asarray(lb), np.ones(n)),
                  constraints=constraints, options={'time_limit': P['ilp_time_limit'], 'mip_rel_gap': 1e-4})
    meta = {'status': int(result.status), 'message': str(result.message), 'variables': n, 'constraints': r,
            'seconds': round(time.perf_counter() - started, 2)}
    if result.x is None:
        return {}, Z, meta
    assignment = {c: dancers[k] for (c, k), v in var_index.items() if result.x[v] > 0.5}
    return assignment, Z, meta


def merge_samples(frames, refs_list, P):
    refs = [r for refs in refs_list for r in refs]
    return Samples(frames, refs, P['gallery_max'])


def bridge(frames, recs, assignment, P, neighbours=None):
    """没有外观的短链：前后紧邻、唯一的两条链同号且该号空闲 → 给它这个号。

    neighbours 给了 dict 时，记下每条补桥链的前后两条链 {c: (a, b)}（只记录，不改行为）。"""
    used = defaultdict(set)  # dancer -> positions
    for c, d in assignment.items():
        used[d].update(recs[c]['positions'])
    by_end, by_start = defaultdict(list), defaultdict(list)
    for c, rec in enumerate(recs):
        by_end[rec['positions'][-1]].append(c)
        by_start[rec['positions'][0]].append(c)
    gap_frames = max(1, int(round(P['motion_only_gap'] / 0.1)))
    bridged = []

    def neighbour(rec, before):
        box_ref = frames[rec['refs'][0][0]]['dets'][rec['refs'][0][1]]['bbox'] if before else frames[rec['refs'][-1][0]]['dets'][rec['refs'][-1][1]]['bbox']
        anchor = rec['positions'][0] if before else rec['positions'][-1]
        found = []
        for step in range(1, gap_frames + 1):
            pos = anchor - step if before else anchor + step
            for o in (by_end if before else by_start).get(pos, []):
                other = recs[o]
                ref = other['refs'][-1] if before else other['refs'][0]
                box = frames[ref[0]]['dets'][ref[1]]['bbox']
                height = max(box[3] - box[1], box_ref[3] - box_ref[1], 1e-6)
                if np.linalg.norm(centre(box) - centre(box_ref)) <= 0.5 * height:
                    found.append(o)
        return found[0] if len(found) == 1 else None

    for c, rec in enumerate(recs):
        if c in assignment or rec['samples'].count('colour') >= P['min_samples'] or rec['samples'].count('osnet') >= P['min_samples']:
            continue
        a, b = neighbour(rec, True), neighbour(rec, False)
        if a is None or b is None or a not in assignment or b not in assignment or assignment[a] != assignment[b]:
            continue
        d = assignment[a]
        if used[d] & set(rec['positions']):
            continue
        assignment[c] = d
        used[d].update(rec['positions'])
        bridged.append(c)
        if neighbours is not None:
            neighbours[c] = (a, b)
    return bridged


# ---------- 二次认领（全局分配之后；只用位置续接与排他，不用外观） ----------

def _bottom(box):
    return ((float(box[0]) + float(box[2])) / 2.0, float(box[3]))


def _span_overlap(a, b):
    return max(0.0, min(a['end'], b['end']) - max(a['start'], b['start']))


def _union_cover(spans, start, end):
    clipped = sorted((max(s, start), min(e, end)) for s, e in spans if min(e, end) > max(s, start))
    total, cur_s, cur_e = 0.0, None, None
    for s, e in clipped:
        if cur_e is None or s > cur_e:
            if cur_e is not None:
                total += cur_e - cur_s
            cur_s, cur_e = s, e
        else:
            cur_e = max(cur_e, e)
    if cur_e is not None:
        total += cur_e - cur_s
    return total


def second_claim(chains, numbers, params, median_h):
    """chains: [{id, start, end, dancer(None=未认领), first_box, last_box, z}]；numbers：K 个编号（z 与之同序，None = 没有外观样本）；
    median_h：该视频该分辨率的中位框高（像素）。

    规则 2 排他（params['exclusion']）：未认领链时长 ≥ min_len；候选编号 = 在它时间段内没有任何已认领链与之重叠 > overlap_max 秒的编号
      （即被 H1 排除后剩下的编号）；恰剩一个 → 认领。
    规则 1 位置续接（前向：编号链结束 → 未认领链开始；后向：未认领链结束 → 编号链开始）：间隔 ∈ (0, gap_t]，
      两端框底边中点距离 ≤ gap_d × median_h。H3 择一：同一断点（锚链 × 方向）满足门限的未认领链里，前向取开始最早者、后向取结束最晚者；
      另有一条候选与它的开始（后向：结束）相差 ≤ ambiguity_s 秒才判歧义、这个断点全弃。H1：该编号在此时间段已有已认领链重叠 > overlap_max
      → 不认领；H2：一条链仍有 ≥ 2 个编号满足 → 不认领。
    规则 3 残余池外观分配（params['residual'] = m_res；None 关闭）：时长 ≥ min_len、规则 2 的候选编号 m ≥ 2 时，比该链对这 m 个编号的外观 z
      （全局分配已算的 z）；最高者领先次高 ≥ m_res 且最高 z > 0 → 认领。没有外观样本的链不参与。
    每一轮依次执行 规则 2 → 规则 1 → 规则 3，每一步按该步开始时的状态找候选；同一步新认领里同号且时间重叠 > overlap_max 的都不认领。
    迭代直到一整轮没有新认领。返回 ({链: 编号}, 记录列表)。"""
    by_id = {c['id']: c for c in chains}
    label = {c['id']: c['dancer'] for c in chains}
    gap_t, limit, slack = float(params['gap_t']), float(params['gap_d']) * float(median_h), float(params['overlap_max'])
    ambiguity, min_len = float(params.get('ambiguity_s', 0.5)), float(params['min_len'])
    residual = params.get('residual')
    index_of = {k: i for i, k in enumerate(numbers)}
    claims, records = {}, []
    state = {'order': 0, 'iteration': 0}

    def overlap_of(u, d):
        return max([_span_overlap(by_id[u], by_id[o]) for o, n in label.items() if n == d and o != u] or [0.0])

    def h1_ok(u, d):
        return overlap_of(u, d) <= slack + 1e-9

    def pool_of(u):
        """H1 排除后的候选编号，以及排除依据（与 u 重叠 > overlap_max 的已认领链、各被排除编号的最大重叠秒数）。"""
        pool, excluders, excluded = [], [], []
        for k in numbers:
            ov = overlap_of(u, k)
            if ov > slack + 1e-9:
                excluded.append(ov)
                excluders.extend(o for o, n in label.items() if n == k and _span_overlap(by_id[u], by_id[o]) > slack + 1e-9)
            else:
                pool.append(k)
        return pool, sorted(set(excluders)), excluded

    def long_enough(u):
        duration = by_id[u]['end'] - by_id[u]['start']
        return duration > 0 and duration >= min_len - 1e-9

    def apply(cands):
        bad = set()
        for i, (u1, d1, _r1) in enumerate(cands):
            for u2, d2, _r2 in cands[i + 1:]:
                if d1 == d2 and _span_overlap(by_id[u1], by_id[u2]) > slack + 1e-9:
                    bad.update((u1, u2))
        done = 0
        for u, d, rec in cands:
            if u in bad:
                continue
            state['order'] += 1
            label[u] = d
            claims[u] = d
            records.append(dict(rec, order=state['order'], iteration=state['iteration']))
            done += 1
        return done

    def base_record(u, d, rule, rule_no):
        c = by_id[u]
        return dict(chain=u, start=c['start'], end=c['end'], number=d, rule=rule, rule_no=rule_no, anchors=[], gap_s=None,
                    distance_over_median_height=None, break_candidates=None, min_overlap_of_other_numbers_s=None,
                    m=None, pool=None, z_top=None, z_second=None, z_margin=None, median_height_px=float(median_h),
                    thresholds=dict(gap_t=gap_t, gap_d=float(params['gap_d']), min_len=min_len, overlap_max=slack, ambiguity_s=ambiguity,
                                    exclusion=bool(params.get('exclusion')), residual=None if residual is None else float(residual)))

    def unclaimed():
        return sorted(c for c, n in label.items() if n is None)

    def rule2():
        cands = []
        for u in unclaimed():
            if not long_enough(u):
                continue
            pool, excluders, excluded = pool_of(u)
            if len(pool) == 1:
                rec = base_record(u, pool[0], 'exclusion', 2)
                rec.update(anchors=excluders, min_overlap_of_other_numbers_s=min(excluded) if excluded else None, m=1, pool=pool)
                cands.append((u, pool[0], rec))
        return apply(cands)

    def rule1():
        claimed = sorted(c for c, n in label.items() if n is not None)
        by_end = sorted((by_id[a]['end'], a) for a in claimed)
        by_start = sorted((by_id[a]['start'], a) for a in claimed)
        ends, starts = [e for e, _a in by_end], [s for s, _a in by_start]
        found = []
        for u in unclaimed():
            U = by_id[u]
            lo = bisect.bisect_left(ends, U['start'] - gap_t - 1e-9)
            for e, a in by_end[lo:bisect.bisect_left(ends, U['start'])]:
                gap = U['start'] - e
                if 0 < gap <= gap_t + 1e-9:
                    pa, pu = _bottom(by_id[a]['last_box']), _bottom(U['first_box'])
                    dist = math.hypot(pa[0] - pu[0], pa[1] - pu[1])
                    if dist <= limit + 1e-9:
                        found.append((u, label[a], a, 'forward', gap, dist / median_h))
            for s, a in by_start[bisect.bisect_right(starts, U['end']):bisect.bisect_right(starts, U['end'] + gap_t + 1e-9)]:
                gap = s - U['end']
                if 0 < gap <= gap_t + 1e-9:
                    pu, pa = _bottom(U['last_box']), _bottom(by_id[a]['first_box'])
                    dist = math.hypot(pa[0] - pu[0], pa[1] - pu[1])
                    if dist <= limit + 1e-9:
                        found.append((u, label[a], a, 'backward', gap, dist / median_h))
        per_break = defaultdict(set)
        for u, _d, a, direction, _g, _r in found:
            per_break[(a, direction)].add(u)
        chosen = {}
        for (a, direction), us in per_break.items():
            if direction == 'forward':
                best = min(us, key=lambda v: (by_id[v]['start'], v))
                rivals = [v for v in us if v != best and by_id[v]['start'] - by_id[best]['start'] <= ambiguity + 1e-9]
            else:
                best = max(us, key=lambda v: (by_id[v]['end'], -v))
                rivals = [v for v in us if v != best and by_id[best]['end'] - by_id[v]['end'] <= ambiguity + 1e-9]
            if not rivals:
                chosen[(a, direction)] = (best, len(us))
        found = [f for f in found if chosen.get((f[2], f[3]), (None,))[0] == f[0] and h1_ok(f[0], f[1])]
        numbers_of = defaultdict(set)
        for f in found:
            numbers_of[f[0]].add(f[1])
        cands = []
        for u in sorted(numbers_of):
            if len(numbers_of[u]) != 1:
                continue
            fs = sorted((f for f in found if f[0] == u), key=lambda f: (f[4], f[2]))
            best = fs[0]
            rec = base_record(u, best[1], 'continuation-' + best[3], 1)
            rec.update(anchors=sorted({f[2] for f in fs}), gap_s=best[4], distance_over_median_height=best[5],
                       break_candidates=chosen[(best[2], best[3])][1])
            cands.append((u, best[1], rec))
        return apply(cands)

    def rule3():
        cands = []
        for u in unclaimed():
            z = by_id[u].get('z')
            if not long_enough(u) or z is None:
                continue
            pool, excluders, _excluded = pool_of(u)
            if len(pool) < 2 or any(z[index_of[k]] is None for k in pool):
                continue
            ranked = sorted(pool, key=lambda k: (-float(z[index_of[k]]), k))
            top, second = float(z[index_of[ranked[0]]]), float(z[index_of[ranked[1]]])
            if top > 0 and top - second >= float(residual) - 1e-9:
                rec = base_record(u, ranked[0], 'residual', 3)
                rec.update(anchors=excluders, m=len(pool), pool=pool, z_top=top, z_second=second, z_margin=top - second)
                cands.append((u, ranked[0], rec))
        return apply(cands)

    while True:
        state['iteration'] += 1
        new = 0
        if params.get('exclusion'):
            new += rule2()
        new += rule1()
        if residual is not None:
            new += rule3()
        if not new:
            break
    return claims, records


def run_identity(frames, selections, P, grid, detail=None, stitch_log=None, reclaim=None, reclaim_log=None):
    """detail 给了 dict 时，额外填入链级结果（链表、最终分配、Z、裕度、补桥邻居），供重放与分析；不改任何输出。
    stitch_log 给了 dict 时（交叉判定导出开关，默认关闭），填入每次交叉判定的原始量、短轨迹划分与链的组成；不改任何输出。"""
    started = time.perf_counter()
    tracks, track_of = build_tracklets(frames, P)
    calibration, cal_counts = calibrate(frames, tracks, P)
    app = Appearance(calibration, grid['mode'], P['alpha'], P['topq'], P['min_samples'])
    seeds, missing = map_seeds(frames, track_of, selections)
    chains, links, cands = stitch(frames, tracks, seeds, app, P, grid['link_margin'], stitch_log)
    if stitch_log is not None:
        stitch_log['tracklet_of_row'] = [int(track_of[(pos, n)]) for pos, frame in enumerate(frames) for n in range(len(frame['dets']))]
        stitch_log['seeds'] = {str(t): int(d) for t, d in seeds.items()}
    recs = chain_records(frames, tracks, chains, seeds, P)
    dancers = sorted(int(s['dancer_id']) for s in selections)
    seed_refs = defaultdict(list)
    for rec in recs:
        if rec['seed'] is not None:
            seed_refs[rec['seed']].append(rec['refs'])
    galleries = {d: (merge_samples(frames, seed_refs[d], P) if seed_refs[d] else None) for d in dancers}
    meta_iter = []
    assignment, Z = {}, None
    for iteration in range(P['iterations']):
        assignment, Z, meta = solve(recs, dancers, galleries, app, P, grid)
        meta_iter.append(meta)
        if iteration + 1 == P['iterations']:
            break
        extra = defaultdict(list)
        for c, d in assignment.items():
            rec = recs[c]
            if rec['seed'] is not None or rec['samples'].count(grid['mode'] if grid['mode'] != 'fused' else 'colour') < P['self_train_min_samples']:
                continue
            k = dancers.index(d)
            others = [Z[c, o] for o in range(len(dancers)) if o != k and not np.isnan(Z[c, o])]
            if not others or Z[c, k] - max(others) >= P['self_train_margin']:
                extra[d].append(rec['refs'])
        galleries = {d: (merge_samples(frames, seed_refs[d] + extra[d], P) if seed_refs[d] else None) for d in dancers}
    neighbours = {} if detail is not None else None
    bridged = bridge(frames, recs, assignment, P, neighbours)
    signals, margins = [], {}
    for c, d in assignment.items():
        rec = recs[c]
        if rec['seed'] is not None:
            continue
        k = dancers.index(d)
        if c in bridged:
            reason, margin = 'identity-bridged', None
        else:
            others = [Z[c, o] for o in range(len(dancers)) if o != k and not np.isnan(Z[c, o])]
            margin = float(Z[c, k] - max(others)) if others else math.inf
            if margin >= P['flag_margin']:
                margins[c] = margin
                continue
            reason = 'identity-low-margin'
        margins[c] = margin
        signals.append({'pts_start': rec['start'], 'pts_end': rec['end'], 'dancers': [d], 'track_ids': [f'c{c}'], 'reason': reason})
    labels, reclaimed = assignment, {}
    if reclaim is not None:  # 二次认领开关（默认关闭；关闭时这里什么都不做）
        heights = [float(d['bbox'][3] - d['bbox'][1]) for f in frames for d in f['dets']]
        median_h = float(np.median(heights)) if heights else 1.0
        bbox_of = lambda ref: [float(v) for v in frames[ref[0]]['dets'][ref[1]]['bbox']]  # noqa: E731
        z_of = lambda c: None if Z is None else [None if np.isnan(v) else float(v) for v in Z[c]]  # noqa: E731  全局分配已算的 z
        claim_in = [dict(id=c, start=rec['start'], end=rec['end'], dancer=assignment.get(c), first_box=bbox_of(rec['refs'][0]),
                         last_box=bbox_of(rec['refs'][-1]), z=z_of(c)) for c, rec in enumerate(recs)]
        claims, claim_records = second_claim(claim_in, dancers, reclaim, median_h)
        labels = dict(assignment)
        labels.update(claims)
        reclaimed = {r['chain']: r for r in claim_records}
        if reclaim_log is not None:
            reclaim_log.update(params=dict(reclaim), median_height_px=median_h, records=claim_records)
    rows = []
    chain_of = {}
    for c, rec in enumerate(recs):
        for ref in rec['refs']:
            chain_of[ref] = c
    for pos, frame in enumerate(frames):
        for n, det in enumerate(frame['dets']):
            c = chain_of[(pos, n)]
            rows.append(dict(frame_index=frame['frame_index'], pts=frame['pts'], track_id=f'c{c}', bbox=[float(v) for v in det['bbox']],
                             score=det['score'], detection_index=det['index'], provenance='observed', dancer_id=labels.get(c)))
    stats = {'tracklets': len(tracks), 'chains': len(recs), 'stitch_candidates': len(cands),
             'links_appearance': sum(1 for l in links if l['kind'] == 'appearance'), 'links_motion': sum(1 for l in links if l['kind'] == 'motion'),
             'assigned_chains': len(assignment), 'bridged_chains': len(bridged), 'seeds_missing': missing,
             'seeded_dancers': sorted(seed_refs), 'calibration': {m: [round(v, 4) for v in calibration[m]] for m in calibration},
             'calibration_counts': cal_counts, 'ilp': meta_iter, 'signals': len(signals),
             'assigned_detections': sum(1 for r in rows if r['dancer_id'] is not None), 'detections': len(rows),
             'seconds': round(time.perf_counter() - started, 2)}
    if reclaim is not None:
        stats['reclaimed_chains'] = len(reclaimed)
    if detail is not None:
        detail['dancers'] = dancers
        detail['chains'] = [{'id': c, 'start': rec['start'], 'end': rec['end'], 'length': rec['length'],
                             'positions': rec['positions'], 'seed': rec['seed'], 'dancer': labels.get(c),
                             'bridged': c in bridged, 'neighbours': list(neighbours[c]) if c in neighbours else None,
                             'z': [None if np.isnan(v) else round(float(v), 6) for v in Z[c]] if Z is not None else None,
                             'margin': (None if c not in margins else (None if margins[c] is None else
                                        ('inf' if math.isinf(margins[c]) else round(float(margins[c]), 6))))}
                            for c, rec in enumerate(recs)]
        for entry in detail['chains']:
            if entry['id'] in reclaimed:
                r = reclaimed[entry['id']]
                entry['reclaimed'] = {k: r[k] for k in ('rule', 'rule_no', 'order', 'iteration', 'anchors', 'gap_s', 'distance_over_median_height',
                                                        'break_candidates', 'min_overlap_of_other_numbers_s', 'm', 'pool', 'z_top',
                                                        'z_second', 'z_margin')}
    return rows, signals, stats


# ---------- 评分与汇总 ----------

def score_rows(truth, asset_row, rows, signals, duration):
    prediction = sm.convert_row_predictions(rows, asset_row['image_size'], signals)
    with_signals = sm.score(truth, prediction, asset_row['image_size'], duration_pts=duration)
    prediction['review_signals'] = []
    without = sm.score(truth, prediction, asset_row['image_size'], duration_pts=duration)
    return with_signals, without


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', nargs='?', default='run')
    parser.add_argument('--assets', default=None)
    parser.add_argument('--sizes', default='1280,960,640')
    parser.add_argument('--grid', default=None)
    parser.add_argument('--dump', action='store_true')
    args = parser.parse_args()
    if args.mode == 'selftest':
        return selftest()
    plan = base.read(RUN / 'PLAN.json')
    if base.digest(plan['scorer']) != plan['scorer_sha256']:
        raise ValueError('sparse_metrics.py changed since PLAN was frozen')
    grid = [g for g in GRID if not args.grid or g['name'] in args.grid.split(',')]
    assets = [a for a in plan['assets'] if not args.assets or a['asset_id'] in args.assets.split(',')]
    out_dir = RUN / 'scores-identity'
    out_dir.mkdir(exist_ok=True)
    P = dict(DEFAULTS)
    for asset in assets:
        truth = base.load_truth(asset)
        selections = base.read(asset['setup_path'])['selections']
        schedule = base.read(asset['schedule_path'])['frames']
        duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
        for size in [int(s) for s in args.sizes.split(',')]:
            frames, inputs = load_t1_cache(asset, size, P)
            for g in grid:
                rows, signals, stats = run_identity(frames, selections, P, g)
                scored, bare = score_rows(truth, asset, rows, signals, duration)
                record = {'asset_id': asset['asset_id'], 'partition': asset['partition'], 'size': size, 'grid': g['name'], 'params': {**P, **g},
                          'inputs': inputs, 'stats': stats, 'metrics': scored['metrics'], 'metrics_without_signals': bare['metrics'],
                          'failure_cases': scored['failure_cases'], 'checkpoints': scored['checkpoints'],
                          'budget_ok': base.budget_ok(scored, plan['review_budget']), 'truth_sha256': asset['truth_sha256']}
                base.write(out_dir / f"{asset['asset_id']}-{size}.{g['name']}.json", record)
                if args.dump:
                    base.write(RUN / 'identity' / f"{asset['asset_id']}-{size}.{g['name']}.rows.json", {'rows': rows, 'signals': signals})
                m = scored['metrics']
                print(json.dumps({'asset': asset['asset_id'], 'size': size, 'grid': g['name'], 'correct': m['correct_checkpoints'],
                                  'idErr': m['identity_error_checkpoints'], 'unflagged': m['unflagged_identity_errors'],
                                  'missing': m['missing_checkpoints'], 'items_per_min': m['review_items_per_minute'],
                                  'chains': stats['chains'], 'assigned': stats['assigned_chains'], 'seconds': stats['seconds']}, ensure_ascii=False), flush=True)
    build_matrix(plan)


def build_matrix(plan):
    records = [base.read(p) for p in sorted((RUN / 'scores-identity').glob('*.json'))]
    dev = [a['asset_id'] for a in plan['assets'] if a['partition'] == 'development']
    report_only = [a['asset_id'] for a in plan['assets'] if a['partition'] != 'development']
    combos = sorted({(r['size'], r['grid']) for r in records})
    index = {(r['asset_id'], r['size'], r['grid']): r for r in records}
    table = []
    for size, grid in combos:
        rows = {a: index.get((a, size, grid)) for a in dev + report_only}
        entry = {'size': size, 'grid': grid, 'complete': all(rows[a] is not None for a in dev), 'videos': {}}
        for a, r in rows.items():
            if r is None:
                entry['videos'][a] = None
                continue
            m, b = r['metrics'], r['metrics_without_signals']
            entry['videos'][a] = {'correct': m['correct_checkpoints'], 'identity_errors': m['identity_error_checkpoints'],
                                  'missing': m['missing_checkpoints'], 'unflagged': m['unflagged_identity_errors'],
                                  'unflagged_without_signals': b['unflagged_identity_errors'], 'items_per_minute': m['review_items_per_minute'],
                                  'max_items_in_60s': m['max_review_items_in_60s'], 'budget_ok': r['budget_ok'],
                                  'chains': r['stats']['chains'], 'assigned_chains': r['stats']['assigned_chains'],
                                  'seeds_missing': r['stats']['seeds_missing']}
        if entry['complete']:
            worst = max(dev, key=lambda a: (entry['videos'][a]['unflagged'], entry['videos'][a]['identity_errors'], -entry['videos'][a]['correct']))
            entry['worst_video'] = worst
            entry['worst_unflagged'] = entry['videos'][worst]['unflagged']
            entry['worst_identity_errors'] = entry['videos'][worst]['identity_errors']
            entry['dev_correct'] = sum(entry['videos'][a]['correct'] for a in dev)
            entry['dev_scored'] = sum(entry['videos'][a]['correct'] + entry['videos'][a]['identity_errors'] + entry['videos'][a]['missing'] for a in dev)
            entry['dev_identity_errors'] = sum(entry['videos'][a]['identity_errors'] for a in dev)
            entry['dev_unflagged'] = sum(entry['videos'][a]['unflagged'] for a in dev)
            entry['dev_max_items_per_minute'] = max(entry['videos'][a]['items_per_minute'] for a in dev)
            entry['failure_cases'] = [{'source_id': a, **c} for a in dev for c in index[(a, size, grid)]['failure_cases']]
        table.append(entry)
    ranked = sorted([e for e in table if e['complete']],
                    key=lambda e: (e['worst_unflagged'], e['worst_identity_errors'], e['dev_unflagged'], -e['dev_correct'], e['dev_max_items_per_minute']))
    matrix = {'schema': 'choreostage-t1-identity-matrix-v1', 'scored_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'defaults': DEFAULTS,
              'grid': GRID, 'development_split': dev, 'report_only': report_only, 'combos': len(table), 'complete': len(ranked),
              'ranking': [(e['size'], e['grid']) for e in ranked], 'table': table}
    base.write(RUN / 'MATRIX_IDENTITY.json', matrix)
    lines = ['# T1 身份阶段：离线短轨迹 + 交叉判定 + 全局分配（2026-11-07）', '',
             f"评分时间 {matrix['scored_at']}；完整开发集上评分的组合 {len(ranked)} / {len(table)}（检测输入尺寸 × 参数）。检测器：YOLO26s-pose（T1 缓存），身份层与检测器无关。",
             '排名：最差视频的未提示错认 → 其错认检查点 → 开发集未提示错认合计 → 开发集正确合计（高者优先）→ 最高复核项/分钟。复核信号只有本阶段自己发的（低裕度链 / 补桥链）。', '',
             '| 排名 | 尺寸 | 参数 | 最差视频 | 最差未提示错认 | 最差错认 | 开发集正确/计分 | 开发集错认 | 最高复核项/分钟 | ' + ' | '.join(dev + report_only) + ' |',
             '| ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ' + ' | '.join('---' for _ in dev + report_only) + ' |']
    for i, e in enumerate(ranked[:40], 1):
        cells = []
        for a in dev + report_only:
            v = e['videos'][a]
            cells.append('—' if v is None else f"{v['correct']}✓ {v['identity_errors']}✗ {v['missing']}∅ · 未提示 {v['unflagged']}（无信号 {v['unflagged_without_signals']}）· {v['items_per_minute']:.1f}/min")
        lines.append(f"| {i} | {e['size']} | {e['grid']} | {e['worst_video']} | {e['worst_unflagged']} | {e['worst_identity_errors']} | {e['dev_correct']}/{e['dev_scored']} | {e['dev_identity_errors']} | {e['dev_max_items_per_minute']:.2f} | " + ' | '.join(cells) + ' |')
    lines += ['', '每格：正确✓ 错认✗ 漏检∅ 检查点 · 未提示错认（括号内为不算任何复核信号时）· 复核项每分钟。studio-08 只报告。', '',
              '参数名：{外观模式}-t{分配阈值 tau×100}-a{分配裕度×100，x = 不要求}-l{拼接裕度×100}。外观 z 由每段视频自动标定（同轨迹 = 本人，同帧共存 = 他人）。']
    (RUN / 'REPORT_IDENTITY.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')
    return matrix


# ---------- 合成自测 ----------

def selftest():
    rng = np.random.default_rng(0)
    P = dict(DEFAULTS)
    P['iterations'] = 2
    people = {1: dict(emb=rng.normal(size=512), hue=10), 2: dict(emb=rng.normal(size=512), hue=60), 3: dict(emb=rng.normal(size=512), hue=120)}
    for p in people.values():
        p['emb'] /= np.linalg.norm(p['emb'])

    def hist(hue):
        h = np.zeros((3, tcol.DIM), dtype=np.float32)
        h[:, 8 + (hue * 8 // 180) * 16 + 3 * 4 + 3] = 1.0
        return h

    failures = []
    # speed 6：交叉时两框并成一个、一条轨迹穿过交叉；speed 25：交叉处两条都断，只能靠外观「换没换」
    for speed in (6, 25):
        cross = 600 // (2 * speed)

        def pos(person, t, speed=speed):
            if person == 1:
                return 200 + speed * t
            if person == 2:
                return 800 - speed * t
            return 3000

        raw, colour = [], {}
        for t in range(100):
            dets = []
            for j, person in enumerate((1, 2, 3)):
                x = pos(person, t)
                noise = rng.normal(scale=0.03, size=512)  # 同人余弦约 0.85，接近真实 OSNet
                emb = people[person]['emb'] + noise
                dets.append(dict(bbox=[x - 40, 300, x + 40, 600], score=0.9, embedding=list(emb / np.linalg.norm(emb))))
                colour[(t, j)] = (hist(people[person]['hue']), np.ones(3, dtype=bool))
            raw.append(dict(frame_index=t, pts=round(t * 0.1, 3), detections=dets))
        frames = prepare_frames(raw, colour, P)
        selections = [dict(dancer_id=d, frame_index=0, pts=0.0, bbox=raw[0]['detections'][d - 1]['bbox']) for d in (1, 2, 3)]
        tracks, _ = build_tracklets(frames, P)
        if len(tracks) <= 3:
            failures.append(f'speed{speed}:no-cut')
        for mode in ('colour', 'osnet', 'fused'):
            grid = dict(name=mode, mode=mode, tau=0.6, assign_margin=None, link_margin=0.3)
            rows, signals, stats = run_identity(frames, selections, P, grid)
            wrong, per_frame = 0, defaultdict(list)
            for row in rows:
                x = (row['bbox'][0] + row['bbox'][2]) / 2
                truth_person = min((1, 2, 3), key=lambda p: abs(pos(p, row['frame_index']) - x))
                if row['dancer_id'] is not None:
                    per_frame[(row['frame_index'], row['dancer_id'])].append(row)
                    if row['dancer_id'] != truth_person and abs(pos(1, row['frame_index']) - pos(2, row['frame_index'])) > 100:
                        wrong += 1
            duplicates = sum(1 for v in per_frame.values() if len(v) > 1)
            after = [r for r in rows if r['frame_index'] >= cross + 20 and r['dancer_id'] is not None]
            expected = 3 * (100 - cross - 20)
            print(json.dumps({'speed': speed, 'mode': mode, 'tracklets': stats['tracklets'], 'chains': stats['chains'],
                              'links': stats['links_appearance'], 'wrong_outside_crossing': wrong, 'duplicate_ids_in_frame': duplicates,
                              'after_crossing_assigned': len(after), 'expected': expected}, ensure_ascii=False))
            if wrong or duplicates or len(after) < expected:
                failures.append(f'speed{speed}:{mode}')
    print('SELFTEST', 'FAIL ' + ','.join(failures) if failures else 'PASS')
    return 1 if failures else 0


if __name__ == '__main__':
    raise SystemExit(main())
