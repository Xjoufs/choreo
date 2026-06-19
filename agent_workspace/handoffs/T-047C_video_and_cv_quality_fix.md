# T-047C Handoff — 真实视频播放与识别质量修复

## 修改概况

三大修复域共修改 **5 个文件**，typecheck 通过。

---

## 一、视频播放控制（ref 驱动播放器）

### src/components/video/VideoPlayer.tsx

- **添加 ref-driven useEffect**：在 `RealVideoView` 中新增 `useEffect`，监听 `isPlaying` prop 变化，直接通过 `videoRef.current.playAsync?.() ?? videoRef.current.play?.()` / `pauseAsync?.() ?? videoRef.current.pause?.()` 驱动底层视频。作为 `shouldPlay` 的补充保证，避免 React state 变化未触发播放的问题。

### src/components/VideoPanel.tsx

- **`handleTogglePlay`**：弃用 `TOGGLE_PLAYING`，改为显式逻辑：
  - 如果 `currentTime >= duration - 0.2`（接近末尾）：先 `SET_CURRENT_TIME(0)` 回零，再 `SET_PLAYING(true)` 播放
  - 如果正在播放：`SET_PLAYING(false)` 暂停
  - 否则：`SET_PLAYING(true)` 播放
- **`handleEnd`**：先 `SET_CURRENT_TIME(duration)` 钳位时间到时长，再 `SET_PLAYING(false)` 停止

---

## 二、视频画面显示

**无需修改** — R4 已覆盖：
- `resizeMode: "contain"` ✅ 在 `RealVideoView` 的 `videoProps` 中
- `videoInfo.width/height` 计算 aspectRatio，fallback 16:9 ✅ 在 `VideoPanel.tsx`
- videoArea 最大高度 300px ✅ `Math.min(Math.round(360 / videoAspectRatio), 300)`
- MockVideoPlayer 不渲染真实视频元素，无需 contain 设置

---

## 三、CV no_data 调试增强

### 3a. src/cv/frameExtraction.ts — frameExtraction debug 日志

- **`onLoadedMetadata`**：添加 `console.log` 输出 URI（短文件名）、timestamp、`videoWidth`/`videoHeight`
- **`onSeeked`**：添加 `console.log` 输出 `canvas.width`/`canvas.height`、timestamp
- **Canvas 尺寸检查**：`drawImage` 前验证 `canvas.width > 0 && canvas.height > 0`，否则 `reject` 并给出明确错误

### 3b. src/cv/CVPipelineSource.ts — 逐帧检测日志

- 逐帧循环中添加 `console.log`：
  ```
  [CVPipelineSource] frame t=...s personsDetected=... avgConf=... landmarks=...
  ```
- **no_data 原因覆盖四种场景**：
  - `no_frame` — `extractFrame` 抛出异常
  - `empty_canvas` — `base64ToImage` 后 `naturalWidth`/`naturalHeight` 为 0
  - `mediapipe_zero_landmarks` — `detectPose` 返回空 `persons` 数组
  - `filtered_by_confidence` — 所有 `person.score` 低于 0.3
  - `coordinate_out_of_bounds` — 关键点坐标在 `[0,1]` 范围外
- 异常保护：`extractFrame` 用 try/catch 包裹，失败时 `continue` 而非崩溃

### 3c. src/cv/demo/MediaPipeWebDirect.ts — 降低阈值

- `minPoseDetectionConfidence: 0.3`（原 0.5）
- `minPosePresenceConfidence: 0.3`（原 0.5）
- `minTrackingConfidence: 0.3`（原 0.5）

---

## 验证

| 检查项 | 结果 |
|--------|------|
| `npm run typecheck` | ✅ 通过，零错误 |
| Web 端上传视频 → 播放按钮直接播放 | 🟡 需运行时验证 |
| 暂停 → 结束自动暂停 → 画面完整 | 🟡 需运行时验证 |
| 点击识别 → 控制台 debug 日志 | 🟡 需运行时验证 |
| no_data 有明确原因 | 🟡 需运行时验证 |

---

## 文件变更清单

| 文件 | 变更类型 | 说明 |
|------|----------|------|
| `src/components/video/VideoPlayer.tsx` | 修改 | 添加 ref-driven playback useEffect |
| `src/components/VideoPanel.tsx` | 修改 | handleTogglePlay/handleEnd 重写 |
| `src/cv/frameExtraction.ts` | 修改 | 添加 debug 日志 + canvas 有效性检查 |
| `src/cv/CVPipelineSource.ts` | 修改 | 逐帧检测日志 + no_data 原因分类 |
| `src/cv/demo/MediaPipeWebDirect.ts` | 修改 | 阈值 0.5→0.3 |

---

## 风险

- **无** — 所有修改均向下兼容。VideoPanel 不再使用 `TOGGLE_PLAYING`，但 reducer 中保留该 action 以供其他组件使用
- MockVideoPlayer 内部的 `TOGGLE_PLAYING` 未被修改，不影响 mock 模式

## 下一节点

Tester 进行运行时验收：
1. 上传视频 → 播放/暂停/结束自动暂停/重新播放
2. 打开浏览器控制台 → 启动识别 → 观察 debug 日志和 no_data 原因
3. 确认画面完整显示（contain 不裁切）
