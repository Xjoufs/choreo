"""在 macOS 上把 RTMO（App 接口包装）转成 Core ML，并做数值检查。由 .github/workflows/export-rtmo-coreml.yml 调用。

产物（--out 目录）：
- pose-960.mlpackage：给 App 用，接口和现役 pose-960 一样（输入 image 960×960 RGB、scale 1/255；输出 var_1570 (1,300,57)）；
- debug-raw.mlpackage：只用于数值检查（去重前的候选分数、框、关键点），不进 App；
- report.json / report.md：转换信息、数值检查、包内三个文件的字节数和 SHA-256（填清单用）。

数值检查只用合成图（噪声、渐变、色块），不用任何舞蹈视频帧：仓库是公开的，私有画面不能进 Actions。
真实画面上的对拍在真机上做（H5）。
Windows 上没有 Core ML 写出库，只能用 --mil-only 检查算子能不能转。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

import app_wrapper as aw  # noqa: E402

SIZE = 960


class RawWrapper(nn.Module):
    """数值检查用：同样的预处理和网络，输出去重前分数最高的 300 个候选（归一化框）和前 50 个的关键点。"""

    def __init__(self, app: aw.AppWrapper):
        super().__init__()
        self.app = app

    def forward(self, x: torch.Tensor):
        a = self.app
        bgr = x[:, [2, 1, 0]] * 255.0
        bgr = F.interpolate(bgr, size=(a.model_size, a.model_size), mode="bilinear", align_corners=False, antialias=False)
        raw = a.model(bgr)
        s, i = torch.topk(raw["cls"][0].sigmoid(), a.k1)
        b = raw["bbox"][0][i] / float(a.model_size)
        i2 = i[: a.k2]
        kxy = a.model.dcc_decode(raw["pose_vec"][0][i2], raw["bbox"][0][i2], raw["priors"][i2]) / float(a.model_size)
        kv = raw["kpt_vis"][0][i2].sigmoid()
        return s[None], b[None], kxy[None], kv[None]


def synthetic_images(n: int, seed: int = 0) -> np.ndarray:
    """(n,3,960,960) RGB 0–1：噪声、渐变、随机色块，外加 App 的灰边 114 区域。"""
    g = np.random.default_rng(seed)
    out = np.zeros((n, 3, SIZE, SIZE), np.float32)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE] / SIZE
    for k in range(n):
        img = np.stack([xx * g.uniform(), yy * g.uniform(), (xx + yy) / 2 * g.uniform()]) * 0.6
        img += g.normal(0, 0.08, img.shape)
        for _ in range(12):
            x0, y0 = g.integers(0, SIZE - 120, 2)
            w, h = g.integers(40, 240), g.integers(120, 480)
            img[:, y0:y0 + h, x0:x0 + w] = g.uniform(0, 1, (3, 1, 1))
        top = int(g.integers(0, 240))
        img[:, :top] = 114 / 255.0
        img[:, SIZE - top:] = 114 / 255.0
        out[k] = np.clip(img, 0, 1)
    return np.round(out * 255) / 255.0  # 和送进 Core ML 的 8 位图一致


def file_entries(pkg: Path) -> list[dict]:
    rows = []
    for p in sorted(x for x in pkg.rglob("*") if x.is_file()):
        rows.append({"path": p.relative_to(pkg).as_posix(), "bytes": p.stat().st_size,
                     "sha256": hashlib.sha256(p.read_bytes()).hexdigest()})
    return rows


def convert(module: nn.Module, name: str, outputs: list[str], mil_only: bool):
    import coremltools as ct

    with torch.no_grad():
        traced = torch.jit.trace(module, torch.zeros(1, 3, SIZE, SIZE), check_trace=False)
    inputs = [ct.ImageType(name="image", shape=(1, 3, SIZE, SIZE), scale=1 / 255.0, bias=[0.0, 0.0, 0.0],
                           color_layout=ct.colorlayout.RGB)]
    kw = dict(source="pytorch", inputs=inputs, outputs=[ct.TensorType(name=o, dtype=np.float32) for o in outputs],
              minimum_deployment_target=ct.target.iOS16)
    if mil_only:
        return ct.convert(traced, convert_to="milinternal", **kw)
    return ct.convert(traced, convert_to="mlprogram", compute_precision=ct.precision.FLOAT16, **kw)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pth", required=True)
    ap.add_argument("--size", default="l", choices=["l", "m"])
    ap.add_argument("--post", required=True, help="后处理参数 JSON（kpbox、nms2 等）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--check-n", type=int, default=8)
    ap.add_argument("--weights-name", default=None, help="报告里记录的权重原文件名（runner 上的临时文件名没有意义）")
    ap.add_argument("--mil-only", action="store_true", help="只建 MIL 图检查算子（Windows）")
    a = ap.parse_args()
    import coremltools as ct
    from PIL import Image

    post = json.loads(Path(a.post).read_text(encoding="utf-8"))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    app = aw.build_app_wrapper(a.size, a.pth, kpbox=bool(post["kpbox"]), nms2=post["nms2"],
                               kp_min_score=post.get("kp_min_score", 0.3), kp_min_points=post.get("kp_min_points", 5)).eval()
    raw = RawWrapper(app).eval()
    report: dict = {"platform": platform.platform(), "torch": torch.__version__, "coremltools": ct.__version__,
                    "numpy": np.__version__, "size": a.size, "pth": a.weights_name or Path(a.pth).name,
                    "pth_sha256": hashlib.sha256(Path(a.pth).read_bytes()).hexdigest(), "post": post}
    t0 = time.time()
    m_app = convert(app, "app", ["var_1570"], a.mil_only)
    m_raw = convert(raw, "raw", ["scores", "boxes", "kxy", "kv"], a.mil_only)
    report["convert_seconds"] = round(time.time() - t0, 1)
    if a.mil_only:
        ops = sorted({op.op_type for f in m_app.functions.values() for op in f.operations})
        report["mil_ops"] = ops
        (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False))
        return 0

    m_app.short_description = "RTMO（MMPose，Apache-2.0）App 接口包装：960 letterbox RGB 进，(1,300,57) 出"
    m_app.input_description["image"] = "letterboxed RGB pixel buffer, 960x960, pad 114; scale 1/255 folded into the interface"
    m_app.output_description["var_1570"] = ("(1, 300, 57): x1, y1, x2, y2, score, cls=0, then 17 x (x, y, visibility), "
                                            "960-canvas pixels; suppressed and padding rows have score 0")
    pkg = out / "pose-960.mlpackage"
    m_app.save(str(pkg))
    m_raw.save(str(out / "debug-raw.mlpackage"))
    report["package_files"] = file_entries(pkg)

    # 数值检查：Core ML（FP16）对 PyTorch（FP32），合成图
    imgs = synthetic_images(a.check_n)
    errs = {"score_max_abs": 0.0, "box_max_abs_norm": 0.0, "kxy_p99_abs_norm": 0.0, "kv_max_abs": 0.0}
    app_ok = True
    for x in imgs:
        pil = Image.fromarray((x.transpose(1, 2, 0) * 255).round().astype(np.uint8))
        with torch.no_grad():
            ts, tb, tk, tv = [t.numpy()[0] for t in raw(torch.from_numpy(x[None]))]
        r = m_raw.predict({"image": pil})
        cs, cb, ck, cv = (np.asarray(r[k], np.float32).reshape(t.shape) for k, t in
                          (("scores", ts), ("boxes", tb), ("kxy", tk), ("kv", tv)))
        # 候选排序在并列分数处可能不同：按 Core ML 的下标重新取 PyTorch 对应的锚点比较太复杂，
        # 这里只比排序后的分数，以及分数差距明显（> 1e-2）的前 50 行的框和关键点
        errs["score_max_abs"] = max(errs["score_max_abs"], float(np.abs(np.sort(cs)[::-1] - np.sort(ts)[::-1]).max()))
        # 只比和上下两名分数都拉得开（> 1e-2）的行，避免并列分数换位造成的假误差
        d = np.abs(np.diff(ts[:52]))
        gap_ok = np.concatenate([[True], d[:-1] > 1e-2]) & (d > 1e-2)
        idx = np.nonzero(gap_ok[:50])[0]
        errs["rows_compared"] = errs.get("rows_compared", 0) + int(len(idx))
        if len(idx):
            errs["box_max_abs_norm"] = max(errs["box_max_abs_norm"], float(np.abs(cb[idx] - tb[idx]).max()))
            errs["kxy_p99_abs_norm"] = max(errs["kxy_p99_abs_norm"], float(np.percentile(np.abs(ck[idx] - tk[idx]), 99)))
            errs["kv_max_abs"] = max(errs["kv_max_abs"], float(np.abs(cv[idx] - tv[idx]).max()))
        y = np.asarray(m_app.predict({"image": pil})["var_1570"], np.float32)
        app_ok &= y.shape == (1, 300, 57) and bool(np.isfinite(y).all())
        with torch.no_grad():
            ty = app(torch.from_numpy(x[None])).numpy()
        # App 输出：两边分数 ≥ 0.3 的行数要相同（合成图上多半都是 0 行，真实画面的对拍在真机 H5 做）
        n_c, n_t = int((y[0, :, 4] >= 0.3).sum()), int((ty[0, :, 4] >= 0.3).sum())
        errs["app_count_mismatch_frames"] = errs.get("app_count_mismatch_frames", 0) + int(n_c != n_t)
    report["numeric_check"] = {"frames": int(a.check_n), "kind": "synthetic", **{k: (round(v, 5) if isinstance(v, float) else v) for k, v in errs.items()},
                               "app_output_shape_and_finite": bool(app_ok)}
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    lines = ["### RTMO Core ML 导出", "", f"- 权重：`{report['pth']}`（sha256 {report['pth_sha256'][:12]}…）",
             f"- 环境：torch {report['torch']}，coremltools {report['coremltools']}，numpy {report['numpy']}",
             f"- 转换用时：{report['convert_seconds']} 秒", f"- 数值检查（合成图 {a.check_n} 张，FP16 对 FP32）：`{json.dumps(report['numeric_check'], ensure_ascii=False)}`",
             "", "清单用的文件列表：", "", "```json", json.dumps(report["package_files"], indent=1), "```"]
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    if not app_ok:
        print("::error::App 模型输出形状不对或含非有限值")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
