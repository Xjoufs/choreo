# Copyright (c) OpenMMLab. All rights reserved.
# Licensed under the Apache License, Version 2.0 (see LICENSES/APACHE-2.0-MMPose.txt).
"""Pure PyTorch RTMO package."""

# 只有网络和权重载入是直接导入的：导出 Core ML（export/app_wrapper.py、to_coreml.py）只需要这两样，
# 不能把训练、评估代码（以及它们依赖的 scipy、tools/pose-eval）带进 Mac 导出环境。其余名字按需懒加载。
from .checkpoint import load_mmpose_checkpoint
from .model import RTMO, build_rtmo

_LAZY = {
    "assigner": ("COCO_SIGMAS", "PoseOKS", "SimOTAAssigner", "bbox_overlaps"),
    "augment": ("COCO_FLIP_INDICES", "COCO_FLIP_PAIRS", "AugConfig", "DanceAugmentor", "YOLOXHSVRandomAug",
                "apply_horizontal_flip", "apply_scale_translate", "clip_and_filter", "draw_aug_overlay", "verify_identity"),
    "data": ("AppLetterbox", "DanceDataset", "Sample", "collate", "load_split", "to_model_input"),
    "guard": ("DEFAULT_SPLIT_FILE", "JudgeLeakError", "assert_no_judge"),
    "losses": ("BCELoss", "IoULoss", "L1Loss", "MLECCLoss", "OKSLoss", "RTMOLoss", "VariFocalLoss",
               "dcc_forward_train", "dcc_generate_target_heatmap"),
    "postprocess": ("predict_like_mmdeploy", "preprocess_top_left_letterbox"),
    "select_eval": ("evaluate_select", "load_checkpoint_for_eval"),
    "train": ("ExpMomentumEMA", "apply_bn_mode", "build_optimizer", "build_scheduler", "is_better_checkpoint",
              "set_backbone_trainable", "single_step_precision_check"),
}
_LAZY_INDEX = {name: mod for mod, names in _LAZY.items() for name in names}


def __getattr__(name: str):
    mod = _LAZY_INDEX.get(name)
    if mod is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    import importlib

    return getattr(importlib.import_module(f".{mod}", __name__), name)


__all__ = [
    "RTMO",
    "build_rtmo",
    "load_mmpose_checkpoint",
    "predict_like_mmdeploy",
    "preprocess_top_left_letterbox",
    "Sample",
    "AppLetterbox",
    "DanceDataset",
    "load_split",
    "collate",
    "to_model_input",
    "AugConfig",
    "YOLOXHSVRandomAug",
    "DanceAugmentor",
    "COCO_FLIP_PAIRS",
    "COCO_FLIP_INDICES",
    "apply_scale_translate",
    "apply_horizontal_flip",
    "clip_and_filter",
    "draw_aug_overlay",
    "verify_identity",
    "DEFAULT_SPLIT_FILE",
    "JudgeLeakError",
    "assert_no_judge",
    "evaluate_select",
    "load_checkpoint_for_eval",
    "COCO_SIGMAS",
    "bbox_overlaps",
    "PoseOKS",
    "SimOTAAssigner",
    "VariFocalLoss",
    "IoULoss",
    "OKSLoss",
    "BCELoss",
    "MLECCLoss",
    "L1Loss",
    "RTMOLoss",
    "dcc_forward_train",
    "dcc_generate_target_heatmap",
    "ExpMomentumEMA",
    "build_optimizer",
    "build_scheduler",
    "apply_bn_mode",
    "set_backbone_trainable",
    "is_better_checkpoint",
    "single_step_precision_check",
]
