"""把 RTMO 包装成 App 现役模型的接口：输入 960 图像，输出 (1, 300, 57)。

设计见 .workflow/rtmo-finetune/20-design.md 第 4 节、12-plan-merged.md 第一节第 4、5 条。

接口（和 pose-960 一样，App 的 Swift 代码不用改）：
- 输入 x：(1, 3, 960, 960)，RGB，0–1（Core ML 那边用 ImageType RGB、scale 1/255；电脑评估走
  tools/pose-eval/run_model.py 的 OnnxBackend，它送的就是 RGB/255）。
- 输出：(1, 300, 57)，每行 x1, y1, x2, y2, score, 0, 17 × (x, y, 关键点分数)，坐标在 960 画布像素；
  被去掉的行和补齐的空行分数为 0（Swift 只读分数 ≥ 0.001 的行）。

图里的流程（全部形状固定，不用 torchvision 的 nms、masked_select、布尔取子集）：
1. RGB 0–1 → BGR 0–255，双线性、不带抗锯齿缩到 640；
2. RTMO 前向，取分数最高的 K1=300 个候选；
3. 第一道去重：原始宽框，IoU 0.65，分数门槛 0.15（和官方 mmdeploy 图同参数），留前 K2=50 个；
4. 只对这 50 个跑 DCC 解关键点；
5. 按关键点重新围框（可关）；
6. 第二道去重：在（围）框上，IoU 0.6（第 0 步在挑检查点组上定的）；
7. 坐标 ×1.5 回到 960 画布，补齐到 300 行。

两道去重都用“迭代矩阵去重”（Cluster-NMS）：坐标先归一到 0–1 再算 IoU（防 FP16 溢出），
迭代 iters 次；迭代够多时结果和逐个贪心去重相同，tests 里逐帧核对。
"""
from __future__ import annotations

import sys
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch import Tensor

PKG = Path(__file__).resolve().parents[1]
if str(PKG) not in sys.path:
    sys.path.insert(0, str(PKG))

from rtmo.model import RTMO  # noqa: E402

# 关键点围框的边距（训练组 Qwen4 框相对银标准关键点的中位数，按关键点高度的比例），
# 和 tools/pose-eval/run_model.py 的 KPBOX_MARGINS 一致（tests 里核对）
KPBOX_TOP, KPBOX_BOTTOM, KPBOX_LEFT, KPBOX_RIGHT = 0.0892, 0.0970, 0.0534, 0.0551


def pairwise_iou(boxes: Tensor) -> Tensor:
    """boxes (N,4) xyxy → (N,N) IoU，torchvision 口径（面积不加 1 像素）。"""
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    area = (x2 - x1).clamp(min=0) * (y2 - y1).clamp(min=0)
    ix1 = torch.maximum(x1[:, None], x1[None, :])
    iy1 = torch.maximum(y1[:, None], y1[None, :])
    ix2 = torch.minimum(x2[:, None], x2[None, :])
    iy2 = torch.minimum(y2[:, None], y2[None, :])
    inter = (ix2 - ix1).clamp(min=0) * (iy2 - iy1).clamp(min=0)
    union = area[:, None] + area[None, :] - inter
    # 坐标已归一到 0–1；下限 1e-4 高于 FP16 最小正规格化数（约 6.1e-5），FP16 下不会变成 0/0
    return inter / union.clamp(min=1e-4)


def cluster_nms_keep(boxes_norm: Tensor, valid: Tensor, iou_thr: float, iters: int, upper: Tensor | None = None) -> Tensor:
    """迭代矩阵去重。boxes_norm (N,4) 已按分数降序、坐标归一到 0–1；valid (N,) 0/1 浮点。

    返回 keep (N,) 0/1 浮点：只有“自己有效、且没被任何一个保留下来的更高分框以 IoU > thr 压掉”的才保留。
    迭代 iters 次（固定次数，便于导出）；收敛后等价于逐个贪心去重。
    """
    iou = pairwise_iou(boxes_norm)
    if upper is None:  # 导出时由调用方传入固定的上三角常量，避免由形状算整数（aten::Int）
        n = boxes_norm.shape[0]
        upper = torch.triu(torch.ones(n, n, dtype=iou.dtype, device=iou.device), diagonal=1)
    zero = torch.zeros_like(iou)
    # 用 where 选择而不是乘 0/1：无效行里即使有非有限值，也不会经 inf·0 变成 NaN 扩散出去
    b = torch.where((upper.to(iou.dtype) > 0) & (valid[:, None] > 0), iou, zero)   # 只有有效的高分框能压低分框
    keep = valid
    for _ in range(iters):
        suppressed = torch.where(keep[:, None] > 0, b, zero).amax(dim=0)  # 被“当前保留”的高分框压到的最大 IoU
        keep = valid * (suppressed <= iou_thr).to(b.dtype)
    return keep


def kp_boxes(kxy: Tensor, kv: Tensor, boxes: Tensor, kp_min_score: float = 0.3, min_points: int = 5) -> Tensor:
    """关键点外接框按边距外扩；可用关键点不够或高度为 0 时用原框。kxy (K,17,2)，kv (K,17)，boxes (K,4)。"""
    sel = kv >= kp_min_score
    # 哨兵值 4096：FP16 能精确表示，640 画布坐标远小于它；全无效行的 kh = -8192 也不溢出
    big = torch.full_like(kxy[..., 0], 4096.0)
    xs, ys = kxy[..., 0], kxy[..., 1]
    xmin = torch.where(sel, xs, big).amin(dim=1)
    ymin = torch.where(sel, ys, big).amin(dim=1)
    xmax = torch.where(sel, xs, -big).amax(dim=1)
    ymax = torch.where(sel, ys, -big).amax(dim=1)
    kh = ymax - ymin
    ok = (sel.to(kxy.dtype).sum(dim=1) >= min_points) & (kh > 0)
    kb = torch.stack([xmin - KPBOX_LEFT * kh, ymin - KPBOX_TOP * kh, xmax + KPBOX_RIGHT * kh, ymax + KPBOX_BOTTOM * kh], dim=1)
    return torch.where(ok[:, None], kb, boxes)   # 用 where 选择，FP16 下不会出现 inf·0


class AppWrapper(nn.Module):
    """RTMO → App 现役接口。只支持 batch 1（App 一次一帧）。"""

    def __init__(self, model: RTMO, *, canvas: int = 960, model_size: int = 640, k1: int = 300, k2: int = 50,
                 out_rows: int = 300, nms1: float = 0.65, score_floor: float = 0.15, kpbox: bool = True,
                 nms2: float | None = 0.6, kp_min_score: float = 0.3, kp_min_points: int = 5, iters: int = 12):
        super().__init__()
        self.model = model.eval()
        self.canvas, self.model_size = canvas, model_size
        self.k1, self.k2, self.out_rows = k1, k2, out_rows
        self.nms1, self.score_floor = nms1, score_floor
        self.kpbox, self.nms2 = kpbox, nms2
        self.kp_min_score, self.kp_min_points = kp_min_score, kp_min_points
        self.iters = iters
        self.register_buffer("upper1", torch.triu(torch.ones(k1, k1), diagonal=1), persistent=False)
        self.register_buffer("upper2", torch.triu(torch.ones(k2, k2), diagonal=1), persistent=False)
        self.register_buffer("pad_rows", torch.zeros(out_rows - k2, 57), persistent=False)

    def forward(self, x: Tensor) -> Tensor:
        bgr = x[:, [2, 1, 0]] * 255.0
        if self.canvas != self.model_size:
            bgr = F.interpolate(bgr, size=(self.model_size, self.model_size), mode="bilinear",
                                align_corners=False, antialias=False)
        raw = self.model(bgr)
        scores = raw["cls"][0].sigmoid()                       # (A,)
        s1, i1 = torch.topk(scores, self.k1, dim=0, largest=True, sorted=True)
        b1 = raw["bbox"][0][i1]                                # (K1,4)，640 画布像素
        v1 = (s1 > self.score_floor).to(b1.dtype)
        keep1 = cluster_nms_keep(b1 / float(self.model_size), v1, self.nms1, self.iters, self.upper1)
        s1k = s1 * keep1                                       # 被压掉的分数为 0（有效分数都 > 0.15）
        s2, j2 = torch.topk(s1k, self.k2, dim=0, largest=True, sorted=True)
        i2 = i1[j2]
        b2 = b1[j2]
        valid2 = (s2 > 0).to(b2.dtype)
        kxy = self.model.dcc_decode(raw["pose_vec"][0][i2], b2, raw["priors"][i2])   # (K2,17,2)
        kv = raw["kpt_vis"][0][i2].sigmoid()                                          # (K2,17)
        boxes = kp_boxes(kxy, kv, b2, self.kp_min_score, self.kp_min_points) if self.kpbox else b2
        if self.nms2 is not None:
            keep2 = cluster_nms_keep(boxes / float(self.model_size), valid2, self.nms2, self.iters, self.upper2)
        else:
            keep2 = valid2
        score = s2 * keep2
        scale = float(self.canvas) / float(self.model_size)
        rows = torch.cat([
            boxes * scale,
            score[:, None],
            torch.zeros_like(score)[:, None],
            torch.cat([kxy * scale, kv[..., None]], dim=-1).reshape(self.k2, 51),
        ], dim=1)                                              # (K2,57)
        return torch.cat([rows, self.pad_rows.to(rows.dtype)], dim=0)[None]             # (1,300,57)


def build_app_wrapper(size: str, pth: str | Path, **kw) -> AppWrapper:
    from rtmo.checkpoint import load_mmpose_checkpoint
    from rtmo.model import build_rtmo

    m = build_rtmo(size)
    rep = load_mmpose_checkpoint(m, str(pth))
    missing = list(rep.get("missing_keys", [])) if isinstance(rep, dict) else []
    if missing:  # 防止把没载进权重的随机模型导出去
        raise RuntimeError(f"权重缺键 {len(missing)} 个，例如 {missing[:5]}：{pth}")
    return AppWrapper(m.eval(), **kw).eval()
