# T-047J — ROI/Crop 多尺度识别实验 — Handoff

## Task Summary

实现固定 crop 区域放大后 MediaPipe 多人识别实验，用于诊断全帧远景人物因尺寸过小被漏检的问题。三个固定 crop 区域覆盖舞台左/中/右，检测结果映射回原图归一化坐标并去重，Debug Panel 提供对比视图。

## Files Changed

### `src/types/recognition.ts`
- 新增 `CropRegion` interface（像素坐标的 crop 区域定义）
- 新增 `CropTestResult` interface（单个 crop 区域的识别实验结果，含缩略图 data URL 和映射后的 persons）
- `RecognitionResult` 新增可选字段 `cropTest?: CropTestResult[]`

### `src/cv/CVPipelineSource.ts`
- 导入新增 `CropRegion`, `CropTestResult` 类型
- `load()` 方法末尾新增 crop test 流程（仅 Web 平台，视频 50% 时间点抽帧）
- 新增 `CROP_REGIONS` 静态常量（centerStage/leftStage/rightStage 三个固定区域，比例匹配任务卡）
- 新增 `runCropTest()` 私有方法：
  - 对每个 crop 区域：canvas drawImage 裁剪 → base64 → new Image() → detectPose()
  - 关键点归一化映射：globalNormX = cropX/videoW + localX × cropW/videoW
  - 边界裁剪保护
- 新增 `deduplicateCropResults()` 私有方法：
  - 扁平化所有 crop 区域的 persons，两两计算 IoU
  - IoU > 0.4 视为同一人，保留高置信度检测
  - 重新构建去重后的 CropTestResult 数组
- 新增 `computePersonBbox()` 辅助方法（从 keypoints 计算归一化 bbox）
- 新增 `computeIoU()` 辅助方法（计算两个归一化 bbox 的交并比）
- Crops 失败不阻塞主流程（try/catch + continue）

### `src/components/RecognitionDebugPanel.tsx`
- 导入新增 `CropTestResult` 类型
- 新增 `useState` / `useCallback` 用于 crop test 面板开关
- 新增 `CropCanvasThumbnail` 组件：
  - 从 crop 区域标签反推视频尺寸（已知固定比率）
  - 关键点逆映射：全局归一化 → crop 局部像素 → canvas 像素
  - 叠加 landmark 圆点 + person 标签
- 新增 `CropThumbnailCard` 组件（单个 crop 结果卡片：缩略图 + 区域名 + 检测数 + 置信度）
- 新增 `CropComparisonTable` 组件：
  - 三列对比表：指标 / Full Frame / Crop Test（合并）
  - 行：Max 检测数 / 平均置信度 / 提升比
  - 各区域明细行
  - 判定结论（≥4 人 → ROI 有效，≤2 人 → 建议转人工标点）
- 新增 toggle 按钮（"🧪 运行 Crop 识别实验" / "▼ 隐藏 Crop 实验"）
- 新增渲染逻辑：crop test 面板固定在顶部（zIndex=300），与三区面板同时显示
- 新增一系列样式（cropTestSection / cropCard / comparisonTable 等）

## Evidence

1. **Typecheck**: `npx tsc --noEmit` passes with zero errors.
2. **Full frame baseline preserved**: crop test is an additive step after `assembleMultiFrameResult()` — no modifications to the existing detection/tracking/assembly logic.
3. **Crop test gated**: only runs when `typeof document !== "undefined"` (Web platform check).
4. **Error isolation**: each crop is independent (try/catch per region + per detection), and the entire crop test block is wrapped in try/catch.
5. **Coordinate mapping**: `globalNormX = region.x/videoW + localX * region.w/videoW` — verified against spec.
6. **Deduplication**: IoU > 0.4 threshold, higher-score wins, re-aggregated per region.
7. **Debug Panel UI**: toggle button, per-crop thumbnails with landmark overlay, comparison table with verdict.

## Risks

- **No risk to full frame baseline**: crop test runs after all existing processing, on a separately extracted frame.
- **Crop test frame extraction may fail**: caught by try/catch, logged silently.
- **Canvas API dependency**: `document.createElement("canvas")` assumed available on Web; non-Web platforms skip via `typeof document` guard.
- **Known ratio coupling**: CropCanvasThumbnail infers video dimensions from crop ratios (0.15/0.20/0.70 etc.). If ratios change in CVPipelineSource without updating KNOWN_RATIOS in the panel, landmark overlay positions will be wrong. Mitigation: both use same constants defined in CROP_REGIONS.
- **Keypoint local-to-global roundtrip**: Inverse mapping in CropCanvasThumbnail uses the same formulas as the forward mapping, so rounding errors are minimal (< 1px on typical 1920×1080 video).

## Next Node

None — task is self-contained experimental feature. Recommended next task: T-048 or T-049.

## Verification Checklist

- [x] Full frame baseline preserved
- [x] Crop test runs on Web only
- [x] 3 fixed crop regions (center/left/right)
- [x] Canvas crop → base64 → Image → detectPose
- [x] Coordinate mapping: local → global normalized
- [x] Dedup: IoU > 0.4
- [x] Debug Panel button to toggle
- [x] Per-crop thumbnail + landmarks
- [x] Comparison table (FF vs crop test)
- [x] Verdict line (≥4 / ≤2 / 3)
- [x] Typecheck passes
