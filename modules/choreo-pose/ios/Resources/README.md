# ChoreoPose 资源

这里放打包进 `ChoreoPose.bundle` 的模型。仓库里不跟踪模型本身（`.gitignore` 忽略权重文件）：

- `pose-960.mlpackage`：正式引擎 `coreml` 用的姿态模型（RTMO-l 微调，`tools/rtmo-train/export/` 导出）。构建前由 `scripts/check-coreml-model.mjs`（`eas-build-pre-install`）按 `modules/choreo-pose/ios/pose-960.manifest.json` 登记的字节数和 SHA-256 核对。
- 后备引擎 `vision-2d` 用系统自带的 Apple Vision，不需要文件。

2026-11 起不再打包 MediaPipe 的 `pose_landmarker_lite.task`。
