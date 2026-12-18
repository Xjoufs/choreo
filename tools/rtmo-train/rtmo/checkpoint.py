# Copyright (c) OpenMMLab. All rights reserved.
# Licensed under the Apache License, Version 2.0 (see LICENSES/APACHE-2.0-MMPose.txt).
"""Checkpoint loading utilities for official OpenMMLab RTMO `.pth` files."""

from __future__ import annotations

import codecs
from pathlib import Path
from typing import Any, Dict, List, Tuple, Union

import numpy as np
import torch
import torch.nn as nn
from torch import Tensor

# Official OpenMMLab MMPose checkpoints store COCO metainfo numpy arrays inside
# `ckpt["meta"]["dataset_meta"]`. Static `pickletools` inspection confirms the
# checkpoint pickle streams only reference standard torch storage rebuilders,
# `collections.OrderedDict`, `_codecs.encode`, and `numpy` array/dtype classes.
# We allowlist only these pure-data globals while keeping `weights_only=True`.
_SAFE_GLOBALS: List[Any] = [
    (np._core.multiarray._reconstruct, "numpy.core.multiarray._reconstruct"),
    (np.ndarray, "numpy.ndarray"),
    (np.dtype, "numpy.dtype"),
    (codecs.encode, "_codecs.encode"),
    np.dtypes.Float64DType,
    np.dtypes.Float32DType,
    np.dtypes.Int64DType,
    np.dtypes.Int32DType,
    np.dtypes.UInt8DType,
]

# Known checkpoint keys that intentionally do not exist in the standalone network.
KNOWN_UNUSED_KEYS: Dict[str, str] = {
    "head.loss_oks.sigmas": (
        "OKSLoss 仅用于训练损失计算的 17 维 COCO sigma 缓冲，不属于网络结构。"
    ),
}


def _remap_mmpose_state_dict(
    raw_sd: Dict[str, Tensor],
) -> Tuple[Dict[str, Tensor], List[Tuple[str, List[str]]]]:
    """Convert MMPose state_dict keys to standalone RTMO keys.

    The only structural renaming is replacing ``nn.MultiheadAttention``'s packed
    ``self_attn.attn.in_proj_{weight,bias}`` and ``self_attn.attn.out_proj.*``
    with explicit ``self_attn.{q_proj,k_proj,v_proj,out_proj}.*`` linear layers
    for Core ML compatibility.
    """
    mapped: Dict[str, Tensor] = {}
    remapped_notes: List[Tuple[str, List[str]]] = []

    for key, val in raw_sd.items():
        if key.endswith(".self_attn.attn.in_proj_weight"):
            prefix = key[: -len(".attn.in_proj_weight")]
            wq, wk, wv = val.chunk(3, dim=0)
            dst = [
                f"{prefix}.q_proj.weight",
                f"{prefix}.k_proj.weight",
                f"{prefix}.v_proj.weight",
            ]
            mapped[dst[0]] = wq.clone()
            mapped[dst[1]] = wk.clone()
            mapped[dst[2]] = wv.clone()
            remapped_notes.append((key, dst))
        elif key.endswith(".self_attn.attn.in_proj_bias"):
            prefix = key[: -len(".attn.in_proj_bias")]
            bq, bk, bv = val.chunk(3, dim=0)
            dst = [
                f"{prefix}.q_proj.bias",
                f"{prefix}.k_proj.bias",
                f"{prefix}.v_proj.bias",
            ]
            mapped[dst[0]] = bq.clone()
            mapped[dst[1]] = bk.clone()
            mapped[dst[2]] = bv.clone()
            remapped_notes.append((key, dst))
        elif ".self_attn.attn.out_proj." in key:
            new_key = key.replace(".self_attn.attn.out_proj.", ".self_attn.out_proj.")
            mapped[new_key] = val
            remapped_notes.append((key, [new_key]))
        else:
            mapped[key] = val

    return mapped, remapped_notes


def load_mmpose_checkpoint(
    model: nn.Module,
    path: Union[str, Path],
) -> Dict[str, Any]:
    """Load an official MMPose RTMO ``.pth`` checkpoint using ``weights_only=True``.

    Never falls back to ``weights_only=False``. Returns a structured report of
    loaded, missing, unexpected, and remapped keys.
    """
    ckpt_path = Path(path)
    with torch.serialization.safe_globals(_SAFE_GLOBALS):
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=True)

    if isinstance(ckpt, dict) and "state_dict" in ckpt:
        raw_sd = ckpt["state_dict"]
        meta = ckpt.get("meta", {})
    elif isinstance(ckpt, dict):
        raw_sd = ckpt
        meta = {}
    else:
        raise ValueError(f"Unexpected checkpoint object type: {type(ckpt)}")

    # Strip optional 'module.' prefix if saved under DDP.
    cleaned_sd: Dict[str, Tensor] = {}
    for k, v in raw_sd.items():
        if k.startswith("module."):
            k = k[len("module.") :]
        cleaned_sd[k] = v

    mapped_sd, remapped = _remap_mmpose_state_dict(cleaned_sd)
    incompatible = model.load_state_dict(mapped_sd, strict=False)

    missing_keys = list(incompatible.missing_keys)
    unexpected_keys = list(incompatible.unexpected_keys)
    unexpected_reasons = {
        k: KNOWN_UNUSED_KEYS.get(k, "未知多余键（需人工核查）")
        for k in unexpected_keys
    }

    return {
        "checkpoint": str(ckpt_path),
        "raw_key_count": len(cleaned_sd),
        "mapped_key_count": len(mapped_sd),
        "model_key_count": len(model.state_dict()),
        "loaded_key_count": len(model.state_dict()) - len(missing_keys),
        "missing_keys": missing_keys,
        "unexpected_keys": unexpected_keys,
        "unexpected_reasons": unexpected_reasons,
        "remapped_keys": remapped,
        "meta_epoch": meta.get("epoch") if isinstance(meta, dict) else None,
        "meta_iter": meta.get("iter") if isinstance(meta, dict) else None,
    }
