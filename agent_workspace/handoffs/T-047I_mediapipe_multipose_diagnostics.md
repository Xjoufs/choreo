# Handoff: T-047I — MediaPipe 多人识别配置、raw landmarks 可视化与漏人诊断

## Metadata

- **task_id**: T-047I
- **node**: worker
- **role**: Worker
- **status**: success

## Summary

实现了 MediaPipe 多人识别配置提升（numPoses: 5→8, thresholds: 0.3→0.35）、raw landmarks 缩略图 canvas 叠加、raw detection 统计收集、三层分区 Debug Panel，以及 expectedPeople 漏人诊断。

## Files Changed

| File | Change |
|------|--------|
| `src/cv/demo/MediaPipeWebDirect.ts` | numPoses: 5→8, thresholds 0.3→0.35; 导出 `MP_CONFIG` 常量供 debug panel 读取 |
| `src/types/recognition.ts` | `FrameDebugSnapshot` 新增 `rawLandmarks` 字段 |
| `src/utils/recognitionQuality.ts` | `QualityReport` 新增 `maxDetectionsPerFrame`/`avgDetectionsPerFrame`/`framesWithZeroDetections`; `assessQuality()` 新增 `AssessQualityOptions` 参数支持 `expectedPeople` 和 raw stats |
| `src/cv/CVPipelineSource.ts` | 检测循环中收集 `rawLandmarks`; 计算 raw detection 统计传递给 `assessQuality`; 传递 `expectedPeople: 4` |
| `src/components/RecognitionDebugPanel.tsx` | 新增 `CanvasThumbnail` (canvas 绘制帧+landmarks); 新增 `ConfigBar`/`StatsBar`/`SectionHeader`/`ThreeSectionPanel`; 分层 "Raw MediaPipe poses" / "Tracked dancers" / "Stage projection"; expectedPeople vs detected 对比 |

## Evidence

1. **Config**: `MediaPipeWebDirect.ts` 导出 `MP_CONFIG` 常量, `numPoses: 8`, thresholds 全部 `0.35`, `runningMode: "IMAGE"` — debug panel 的 `ConfigBar` 组件等效读取
2. **Landmarks overlay**: `CanvasThumbnail` 组件使用 `window.Image` + HTML canvas 绘制帧图像，叠加 color-coded 关键点圆点、pose index 标签、detection count badge
3. **Raw detection stats**: `CVPipelineSource.load()` 从 `detections` 数组计算 `maxRawDetectionsPerFrame`/`avgDetectionsPerFrame`/`framesWithZeroDetections`，写入 `QualityReport`
4. **Three sections**: Debug Panel 底部面板显示三个 labeled section block
5. **under_detected**: `assessQuality` 在 `expectedPeople=4` 且 `maxDetectionsPerFrame < 4` 时状态设为 `low_confidence` + 添加 `"under_detected: ..."` warning
6. **Typecheck**: `npx tsc --noEmit` 通过，零错误

## Risks

- `window.Image` / `document.createElement('canvas')` 仅 Web 可用, 但组件已有 `Platform.OS !== "web"` guard
- `CanvasThumbnail` 在每次 snap 变化时重新创建 canvas DOM 节点; 如果 snapshot 数组频繁变化可能有性能开销
- `expectedPeople` 硬编码为 4 (CVPipelineSource 中 `EXPECTED_PEOPLE` 常量); 未来应从场景配置读取

## Next Node

`tester` — 验证 numPoses=8, 缩略图 landmarks 可见, raw detection 统计正确, under_detected 检测, typecheck 通过
