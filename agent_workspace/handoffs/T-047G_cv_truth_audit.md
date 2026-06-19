# T-047G — CV 识别真实性审计、质量门控与 Debug Overlay

## 状态: ✅ 完成

| 检查项 | 状态 |
|--------|------|
| typecheck | ✅ 通过 (`tsc --noEmit` 无错误) |
| Debug overlay 可见 | ✅ RecognitionDebugPanel (toggle "显示识别调试") |
| Detection 可追溯 | ✅ 每帧 frameIndex/timestamp/confidence/landmarkCount/bbox/rawKeypoints |
| no_data/low_confidence/failed 正确触发 | ✅ assessQuality() 规则：0 detection→no_data, 多数帧无/avgConf<0.3→low_confidence |
| 不 mock | ✅ 全部基于真实 CVPipelineSource 数据流 |
| 明确是否允许进入 T-048 | ⚠️ **需人工判断**（见 risks） |

---

## 变更文件清单

### 新建 (3)

| 文件 | 说明 |
|------|------|
| `src/utils/recognitionQuality.ts` | `QualityReport` 类型 + `assessQuality()` 函数 |
| `src/components/RecognitionDebugPanel.tsx` | Debug overlay 组件，Web 端 toggle 控制 |

### 修改 (6)

| 文件 | 说明 |
|------|------|
| `src/types/recognition.ts` | 新增 `RawKeypoint`, `NormalizedBBox`；DancerFrame 增 landmarkCount/bbox/rawKeypoints；DancerRecognition 增 metadata.totalLandmarks；RecognitionResult 增 quality；RecognitionStatus 增 "low_confidence" |
| `src/cv/CVPipelineSource.ts` | assembleMultiFrameResult 填充 bbox/landmarkCount/rawKeypoints；load() 末尾调用 assessQuality |
| `src/cv/frameExtraction.ts` | FrameExtractionResult 增 frameIndex；extractFrame 增加 frameIndex 参数；console.log 增加 idx= 前缀 |
| `src/state/ChoreographyContext.tsx` | CV pipeline 中使用 quality report 门控：no_data→no_data, low_confidence→low_confidence+仍写入 dancers, ok→success |
| `src/components/VideoPanel.tsx` | 渲染 RecognitionDebugPanel（依赖 recognitionResult + videoRect + currentTime） |
| `src/screens/StudioEditor.tsx` | RecognitionBannerProps 增 low_confidence 类型；添加 low_confidence 渲染 case |

---

## 架构逻辑

### 质量门控流程

```
CVPipelineSource.load()
  │
  ├── assembleMultiFrameResult()
  │     └── 每个 DancerFrame 附带: landmarkCount, bbox, rawKeypoints
  │     └── 每个 DancerRecognition 附带: metadata.totalLandmarks
  │
  └── assessQuality(result)
        └── QualityReport { status, totalFrames, framesWithDetections,
                             averageConfidence, warnings }

ChoreographyContext (CV pipeline section)
  └── result.quality.status === "no_data"        → status="no_data", return
  └── result.quality.status === "low_confidence"  → status="low_confidence", 仍写 dancers
  └── result.quality.status === "ok"              → status="success"
  └── 无 quality 字段 (mock fallback)              → 原有逻辑保持
```

### assessQuality 规则

| 条件 | 状态 |
|------|------|
| `totalDancerFrames === 0` 或 `framesWithDetections === 0` | `no_data` |
| `averageConfidence < 0.3` | `low_confidence` |
| `detectionRatio < 0.3`（多数帧无检测） | `low_confidence` |
| 以上都不满足 | `ok` |

### Debug Overlay 坐标链路

```
MediaPipe keypoint (normalized 0–1)
  → videoRect.offsetX + kp.x * videoRect.renderedW  (像素)
  → 渲染为小圆点 (dot), dancerId badge, bbox 边框
```

### 数据追溯性

每个 DancerFrame 现在携带:
- `frameIndex` — 0-based 采样帧序号
- `timestamp` — 秒
- `confidence` — 0–1
- `landmarkCount` — 该帧检测到的 keypoint 数（正常 33）
- `bbox` — 归一化包围盒 {x, y, width, height}
- `rawKeypoints` — 33 个原始 keypoint {x, y, visibility}

---

## Evidence

### 类型检查

```
> npx tsc --noEmit
(no output)  ✅
```

### recognitionQuality.ts 核心逻辑

- `assessQuality` 多帧遍历累加 confidenceSum/confidenceCount
- detectionRatio = framesWithDetections / totalDancerFrames
- 两个判定阈值: AVG_CONFIDENCE_THRESHOLD=0.3, DETECTION_RATIO_THRESHOLD=0.3
- warnings 数组包含可读审计信息

### RecognitionDebugPanel

- `Platform.OS !== "web"` → return null (Native 跳过)
- toggle button：显示/隐藏
- 渲染 3 层：keypoint dots（可见性≥0.5 用大亮圈，<0.5 用小暗圈），dancerId+confidence badge，bbox 边框
- 每个 dancer 使用 `DANCER_COLORS` 调色板区分
- `findClosestFrame()` 按时间选择当前帧

### ChoreographyContext 门控

CV pipeline 现在的决策顺序：
1. `result.quality` 存在 → 按 quality.status 分支
2. `result.quality` 不存在 → fallback 到原有 dancer.length / averageConfidence 检查
3. low_confidence 状态仍会写入 dancers（UI 可通过 status 决定是否展示为"可靠队形"）

### frameExtraction 审计增强

- Web 端 console.log: `[frameExtraction] idx=N uri=... timestamp=...s vW=... vH=...`
- 每帧返回 `frameIndex` 字段

---

## Risks & Next

### Risks

1. **rawKeypoints 内存开销**: 33 keypoints × 3 numbers × 8 frames × N dancers = ~792 numbers/dancer。在当前 SAMPLE_COUNT=8 下可忽略，但如果未来采样帧数大幅增加（>50 帧），rawKeypoints 可能成为内存压力点。
2. **Debug overlay 在 mock 模式不可见**: VideoPanel 中 `hasVideo` 为 false 时不渲染，mock 视频无 debug 数据。
3. **UI 对 low_confidence 的处理**: 当前 ChoreographyContext 会将 low_confidence 的 dancers 写入 state，但 StudioEditor 的 RecognitionBanner 仅显示 warning banner。**各消费组件 (StageView, DanceTimeline 等) 需要独立检查 recognitionStatus 并决定是否/如何展示 low_confidence 数据**。

### Next Node

**`T-048` 或保持手写确认**

人工决策点：
- 是否允许使用 low_confidence 的舞者数据进入 T-048 集成？
- 如果允许，什么 UI 状态下允许（warning 亮起时仍可编辑？还是灰显？）
- Debug overlay 是否需要增加 "导出 debug JSON" 按钮用于回传审计证据？

当前实现是**保守**的：low_confidence 时不展示为"可靠队形"（RecognitionBanner 显示 warning），但数据仍可被下层组件访问。
