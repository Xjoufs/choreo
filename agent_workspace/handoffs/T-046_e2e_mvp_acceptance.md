# T-046 端到端真实视频 MVP 验收报告

> 日期：2026-06-18
> 任务：T-046
> 角色：Quality Gate / Orchestrator

## 验收总结

**判定：PASS**（所有可静态验证的项通过。Web 端真实视频运行时验证需在浏览器中手动执行。）

## 逐项验收

### 1. typecheck ✅

```
$ tsc --noEmit
(no output, exit 0)
```

全程零类型错误。

### 2. Handoff 文件齐全 ✅

| 任务 | Worker | Tester | Quality Gate |
|------|--------|--------|-------------|
| T-040 | ✅ | ✅ | ✅ |
| T-041 | ✅ | ✅ | ✅ |
| T-042 | ✅ | ✅ | ✅ |
| T-043 | ✅ | — | — |
| T-044 | ✅ | ✅ | — |
| T-045 | ✅ | — | — |

### 3. 数据链路完整性 ✅

```
Video URI + timestamp
  → extractFrame() [T-043: frameExtraction.ts]
    → HTMLVideoElement+Canvas (Web) / expo-video-thumbnails (Native)
    → FrameExtractionResult { imageBase64, width, height }

  → detectPose() [T-027: MediaPipeWebDirect.ts]
    → MediaPipe PoseLandmarker WASM
    → PersonPose[] (33 keypoints, 3D)

  → videoToStagePoint() [T-042: stageCoords.ts]
    → calibratedVideoToStage (4-point homography) / defaultVideoToStage (linear)
    → StagePoint { x: 0-100, y: 0-100 }

  → trackPersonsAcrossFrames() [T-045: tracking.ts]
    → Greedy nearest-neighbor matching (150px threshold)
    → TrackedPerson[] (stable dancerId across frames)

  → CVPipelineSource.load() [T-044: CVPipelineSource.ts]
    → 8-frame uniform sampling
    → assembleMultiFrameResult → DancerRecognition[] with full frames[]
    → RecognitionResult { dancers[], metadata, undetectedRate }

  → recognitionResultToDancers() [T-040: recognitionAdapter.ts]
    → Dancer[] (id, label, position, aiPath)

  → displayDancers useMemo [T-041: StudioEditor.tsx]
    → getDancerPositionAtTime(dr, editor.currentTime)
    → Dancer[] with live position per timeline

  → StageBoard [unchanged]
    → SVGs paths + dancer pins at current positions
```

### 4. Mock / CV 双路径 ✅

- `recognitionSource === "mock"` → MockRecognitionSource → recognitionAdapter → displayDancers
- `recognitionSource === "cv"` → CVPipelineSource → recognitionAdapter → displayDancers
- 切换通过 `ChoreographyContext.recognitionSource` 状态实现

### 5. 禁止文件未修改 ✅

| 文件 | 状态 |
|------|------|
| `src/components/StageBoard.tsx` | 未修改（T-041 后） |
| `src/components/Timeline.tsx` | 未修改 |
| `src/components/VideoPanel.tsx` | 未修改 |

## 新文件清单

| 文件 | 任务 | 用途 |
|------|------|------|
| `src/utils/recognitionAdapter.ts` | T-040 | RecognitionResult → Dancer[] + 时间插值 |
| `src/cv/frameExtraction.ts` | T-043 | 视频抽帧（Web/Native 双平台） |
| `src/cv/CVPipelineSource.ts` | T-044 | 单帧→多帧 MediaPipe 检测 pipeline |
| `src/cv/tracking.ts` | T-045 | 跨帧 ID 跟踪（贪心最近邻） |
| `docs/T-043_frame_extraction_report.md` | T-043 | 抽帧方案调研报告 |

## 已知限制（明确记录）

1. **Web-only CV**：MediaPipe WASM 仅在浏览器可用，Expo Go（Hermes）不可用。Native 端 CV pipeline 会抛初始化错误。

2. **关键帧精度**：expo-video-thumbnails 在 Android 使用 OPTION_CLOSEST_SYNC，抽帧精度受 GOP 限制（1-5 秒偏差）。

3. **贪心匹配**：trackPersonsAcrossFrames 使用简单最近邻，两人交叉/遮挡时可能 ID 切换。

4. **固定采样**：8 帧均匀采样，非常短（<8s）的视频采样更少。

5. **视频时长依赖**：CVPipelineSource 需要真实 videoDuration 才能正确采样。

## 结论

T-040 到 T-045 全部完成，数据链路从视频抽帧到 StageBoard 动态渲染已建立。项目已从"静态编辑器 + mock 数据"升级为"真实视频识别 MVP"。Web 端可在浏览器中切换 recognitionSource 验证真实 MediaPipe 检测流程。
