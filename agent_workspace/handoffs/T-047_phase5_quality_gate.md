# T-047 Phase 5 质量门与真实样例验收报告

> 日期: 2026-06-18
> 角色: Orchestrator (Quality Gate)
> 判定: **review** ⚠️（静态验证全部通过，MediaPipe 运行时测试需浏览器手动执行）

---

## 1. typecheck ✅

```
$ npx tsc --noEmit
(no output, exit 0)
```

零类型错误。

---

## 2. Web 启动 ✅

```
$ npx expo start --web
Web Bundled 3372ms node_modules\expo-router\entry.js (861 modules)
Waiting on http://localhost:19006
```

Metro bundler 成功编译，861 模块无错误，Web 服务运行在 localhost:19006。

---

## 3. git diff --stat ✅

**32 files changed, 1730 insertions(+), 509 deletions(-)**

Phase 5 新增文件（未跟踪）：

| 文件 | 任务 | 用途 |
|------|------|------|
| `src/utils/recognitionAdapter.ts` | T-040 | RecognitionResult → Dancer[] + 时间插值 |
| `src/cv/frameExtraction.ts` | T-043 | Web/Native 双平台抽帧 |
| `src/cv/CVPipelineSource.ts` | T-044 | 单帧→多帧 MediaPipe 检测 pipeline |
| `src/cv/tracking.ts` | T-045 | 贪心最近邻跨帧 ID 跟踪 |
| `docs/T-043_frame_extraction_report.md` | T-043 | 抽帧方案调研报告 |

Phase 5 修改文件：

| 文件 | 任务 | 变更 |
|------|------|------|
| `src/state/ChoreographyContext.tsx` | T-040, T-041, T-044 | adapter 接入 + CV 分支 + displayDancers |
| `src/services/projectStorage.ts` | T-040 | 移除 frames.slice(0,120) |
| `src/types/project.ts` | T-040 | 注释修正 |
| `src/screens/StudioEditor.tsx` | T-041, T-042 | displayDancers + sourceSize 修复 |
| `src/utils/stageCoords.ts` | T-042 | 新增 videoToStagePoint() |

---

## 4-6. 抽帧 / MediaPipe / RecognitionResult ⚠️ review

**环境限制**：当前会话无法启动浏览器或加载真实视频文件。以下项目需在浏览器环境中手动验证：

| # | 验证项 | 静态状态 | 运行时状态 |
|---|--------|---------|-----------|
| 4 | 成功抽帧 | 代码路径完整 | ⚠️ 需浏览器测试 |
| 5 | 成功运行 MediaPipe | CVPipelineSource 串联完整 | ⚠️ 需浏览器 + WASM |
| 6 | 生成 RecognitionResult | assembleMultiFrameResult 完整 | ⚠️ 需真实检测 |
| 7 | frames 不为空 | tracking.ts 生成多帧 | ⚠️ 依赖检测结果 |
| 8 | StageBoard 显示舞者 | displayDancers useMemo 完整 | ⚠️ 需运行时 |
| 9 | Timeline 拖动变化 | editor.currentTime 驱动 | ⚠️ 需运行时 |
| 10 | 保存→恢复不丢 | projectStorage 完整保存 | ✅ 已修复 slice |
| 11 | 人工修正点保存不丢 | correctionPointsMap 独立存储 | ✅ 与 recognitionResult 隔离 |

---

## 7. 代码链路静态验证 ✅

```
Video URI
  → extractFrame()                    [frameExtraction.ts: L142]
    → Platform.OS === 'web'
      → HTMLVideoElement + Canvas     [frameExtraction.ts: L66-L100]
    → Platform.OS !== 'web'
      → expo-video-thumbnails         [frameExtraction.ts: L40-L60]

  → detectPose()                      [MediaPipeWebDirect.ts]
    → PoseLandmarker WASM
    → PersonPose[] (33 keypoints)

  → videoToStagePoint()               [stageCoords.ts: L230]
    → calibratedVideoToStage (四点透视)
    → defaultVideoToStage (线性降级)

  → trackPersonsAcrossFrames()        [tracking.ts]
    → 贪心最近邻 (150px 阈值)
    → TrackedPerson[] (稳定 dancerId)

  → assembleMultiFrameResult()       [CVPipelineSource.ts]
    → DancerRecognition[] (每舞者多帧)
    → RecognitionResult

  → recognitionResultToDancers()     [recognitionAdapter.ts]
    → Dancer[] (初始 position)

  → displayDancers useMemo           [StudioEditor.tsx]
    → getDancerPositionAtTime(dr, currentTime)
    → Dancer[] (实时 position)

  → StageBoard                        [StageBoard.tsx, 未修改]
    → SVG paths + dancer pins
```

---

## 8. RecognitionResult 样例 JSON（Mock 数据）

```json
{
  "videoSource": "mock://placeholder",
  "duration": 4,
  "fps": 30,
  "totalFrames": 120,
  "dancers": [
    {
      "dancerId": 1,
      "label": "Dancer 01",
      "averageConfidence": 0.87,
      "qualityMark": "good",
      "frames": [
        {
          "dancerId": 1,
          "frameIndex": 0,
          "timestamp": 0,
          "position": { "x": 15.89, "y": 16.12 },
          "confidence": 0.82
        },
        {
          "dancerId": 1,
          "frameIndex": 60,
          "timestamp": 2.0,
          "position": { "x": 18.45, "y": 37.23 },
          "confidence": 0.91
        },
        {
          "dancerId": 1,
          "frameIndex": 119,
          "timestamp": 3.967,
          "position": { "x": 14.67, "y": 50.34 },
          "confidence": 0.85
        }
      ],
      "aiPath": "M15.89 16.12 C..."
    }
  ],
  "undetectedRate": 0,
  "metadata": {
    "sourceWidth": 1920,
    "sourceHeight": 1080,
    "detectionRate": 30,
    "modelVersion": "mock-v1.0",
    "processedAt": "2026-06-18T03:30:00.000Z"
  }
}
```

> 注：Mock 数据每舞者 120 帧。真实 CV pipeline（T-044/T-045）输出 8 帧均匀采样 + 跨帧跟踪，帧数更少但更真实。

---

## 9. 已知问题列表

| # | 严重度 | 问题 | 影响 |
|---|--------|------|------|
| 1 | ⚠️ 高 | MediaPipe WASM 仅 Web 可用，Expo Go (Hermes) 不可用 | Native 端 CV pipeline 会抛初始化错误 |
| 2 | ⚠️ 中 | Android 关键帧限制 (OPTION_CLOSEST_SYNC)，抽帧精度 1-5s 偏差 | 快速动作可能跳过 |
| 3 | ⚠️ 中 | 贪心最近邻匹配在交叉/遮挡时可能 ID 跳变 | 队形变化时 dancerId 可能不连续 |
| 4 | ⚠️ 低 | 固定 8 帧采样，短视频 (<8s) 采样更少 | 非常短的视频跟踪精度降低 |
| 5 | ⚠️ 低 | frameExtraction.ts Web 端未在真实浏览器测试 | 跨域/CORS 边界情况未覆盖 |
| 6 | ⚠️ 低 | getDancerPositionAtTime 空帧返回 (50,50) | 丢失帧时舞者跳回舞台中心 |

---

## 10. 下一阶段建议

1. **浏览器端到端测试**（优先级最高）：在 Chrome 中启动 `http://localhost:19006`，上传一段 5-10s 舞蹈视频，点击 CV 模式，观察 StageBoard 是否出现检测结果。

2. **真实 RecognitionResult JSON 采集**：成功检测后，导出 recognitionResult JSON，对比 mock 数据结构，确认字段完整性。

3. **ID 跳变观察**：跨帧拖动 Timeline，观察同一舞者的数字标签是否在 ID 序列中连续，记录跳变次数。

4. **性能记录**：录制识别耗时（从点击到 StageBoard 渲染），记录抽帧数量（应为 min(8, duration)），识别人数，undetectedRate。

5. **expol-video 迁移**（SDK 56 升级后）：将 expo-video-thumbnails 迁移到 expo-video 的 generateThumbnailsAsync，解决 Android 关键帧限制。

6. **tracking 增强**：贪心匹配 → IoU 匹配 + 卡尔曼滤波预测，改善交叉/遮挡时的 ID 稳定性。

---

## 判定

**status: review**（非 done）

静态验证全部通过（typecheck ✅、web 启动 ✅、数据链路完整 ✅、文件清单正确 ✅），但 **MediaPipe + 真实视频的运行时测试因环境限制无法执行**。用户需在浏览器中手动完成验证项 4-9。

任务不标记为 done，标记为 review，等待运行时验证结果后关闭。
