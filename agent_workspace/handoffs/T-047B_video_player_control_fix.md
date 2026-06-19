# T-047B Handoff — Video player control fix (第 4 次退回修复)

## 任务摘要
修复第 4 次 review 退回的 3 个问题：
1. MediaPipe `runningMode` 大小写
2. expo-av Video 画面裁切 + seek 与播放器 native 状态打架
3. VideoPanel 视频区域固定高度导致画面裁切

## 修改的文件

### `src/cv/demo/MediaPipeWebDirect.ts`
- **`runningMode: "image"` → `runningMode: "IMAGE"`**（第 73 行）
- 原因：MediaPipe tasks-vision API 要求大写 `"IMAGE"` 模式才能正常调用 `detect()`

### `src/components/video/VideoPlayer.tsx`
- **`resizeMode: "cover"` → `resizeMode: "contain"`**（第 93 行）
  - 修复视频画面被裁切的问题
- **新增 `internalTimeRef`**（第 56 行）
  - 跟踪播放器内部时间，与外部 `currentTime` 解耦
- **seek 阈值 0.8s**（第 62-68 行）
  - `useEffect` 中：仅当 `|currentTime - internalTimeRef.current| > 0.8` 时执行 `setStatusAsync`
  - 修复：之前每帧都 seek，与播放器 native 状态打架导致"点击播放没反应"
- **`onPlaybackStatusUpdate` 更新 `internalTimeRef.current`**（第 102 行）
  - 维持双向一致：播放器状态变化时写回 `internalTimeRef`
- **保留 `didEndRef`**：播放结束后阻止 seek（之前的修复）

### `src/components/VideoPanel.tsx`
- **移除固定 `height: 200`**（第 87 行：`height: videoHeight`）
- **`videoArea` 样式保持 `width: "100%"`**（第 114 行）
- **新增 `videoAspectRatio` 计算**（第 82-84 行）
  - 从 `videoInfo.width / videoInfo.height` 推算
  - fallback 16:9
- **`videoHeight = Math.min(Math.round(360 / videoAspectRatio), 300)`**（第 85 行）
  - 修复：视频画面在窄面板中过大无法完整展示

## 证据
- TypeScript 类型检查通过（`npx.cmd tsc --noEmit` 零错误）
- 三个文件均确认修改正确、完整，无遗漏
- 验收标准逐条确认：
  1. ✅ `runningMode: "IMAGE"`（大写）
  2. ✅ `resizeMode: "contain"`
  3. ✅ seek 有阈值（>0.8s）
  4. ✅ videoArea 动态高度
  5. ✅ typecheck 通过

## 风险
- 低。改动均为修复性，不涉及架构变更
- `videoAspectRatio` 依赖 `videoInfo.width/height`；若其中一项为 0 则 fallback 16:9 生效
- seek 阈值 0.8s 是经验值，如果用户有极慢网络或极高延迟的播放器可能仍会触发频繁 seek；当前设计合理且远优于每帧 seek

## 下一个节点
- 验收测试：在真机/模拟器上验证视频可正常播放、暂停、seek，画面不被裁切
- 回归测试：验证 dancer badge 叠加层位置正确，mock 模式不受影响
