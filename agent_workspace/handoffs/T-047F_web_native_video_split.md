# Handoff: T-047F — Web/Native 视频播放器拆分

## Summary

将 `VideoPlayer.tsx` 中的 expo-av `RealVideoView` 拆分为 Web 端（HTMLVideoElement）和 Native 端（expo-av）两个独立实现，通过 `Platform.OS` 分发。修复 Web 端视频因 expo-av resizeMode 不生效而被裁切的问题。

## Files Changed

| File | Action | Description |
|------|--------|-------------|
| `src/components/video/WebVideoPlayer.tsx` | **Created** | Web 原生 HTMLVideoElement 播放器，objectFit: contain |
| `src/components/video/NativeVideoPlayer.tsx` | **Created** | 从原 VideoPlayer 提取的 expo-av 播放器，含 mock fallback |
| `src/components/video/VideoPlayer.tsx` | **Modified** | 简化为平台分发器，按 Platform.OS 路由 |

### WebVideoPlayer.tsx

- 通过 `document.createElement("video")` 创建原生 `<video>` 元素
- 样式：`width: 100%`, `height: 100%`, `objectFit: "contain"`，无裁切
- 容器 `overflow: "hidden"`，背景色 `#000`
- 支持 play/pause（ref 驱动）、seek（0.8s 阈值）、playbackRate、timeupdate、ended
- 组件卸载时正确释放 video 元素
- 静音播放（muted: true），符合浏览器的 autoplay policy

### NativeVideoPlayer.tsx

- 提取自原 `VideoPlayer.tsx` 的 `RealVideoView` 逻辑
- 保留 expo-av `Video` 的动态 import 和 availability check
- 保留 `resizeMode: "contain"`、ref 驱动 `playAsync/pauseAsync`、`internalTimeRef`、seek 阈值（0.8s）、`didEndRef`
- 空 URI / mock URI → fallback 到 `MockVideoPlayer`
- expo-av 不可用时 → fallback 到 `MockVideoPlayer`

### VideoPlayer.tsx

- `Platform.OS === "web"` + 真实 URI → `WebVideoPlayer`
- 其他情况（native、mock、无 URI）→ `NativeVideoPlayer`
- `VideoPlayerProps` 接口保持不变

## Evidence

- `tsc --noEmit` 通过（exit code 0）
- 所有已有 import 路径和 prop 接口保持兼容
- Native 端 `MockVideoPlayer` fallback 行为与原代码一致
- Web 端 `objectFit: "contain"` 确保视频不被裁切

## Risks

| Risk | Mitigation |
|------|------------|
| Web 端浏览器 autoplay 策略可能阻止首次播放 | 使用 `muted: true` + `v.play().catch(() => {})` 静默处理 |
| Web 端 `onSeek` callback 未在组件内使用 | 保留 prop 接口兼容；调用方（VideoPanel）仍可传 `onSeek`，仅 Web 端暂未映射该回调 |
| Native 端 expo-av 动态 import 的时机 | 与原代码一致：组件 mount 后异步检查，expo-av 可用前显示 MockVideoPlayer |
| 视频尺寸计算（videoRect）依赖于容器 layout | VideoPanel 中 `onLayout` 仍会触发，不受播放器实现影响 |

## Next Node

Tester — 验证以下场景：
1. **Web 视频显示**：确认视频完整显示（objectFit: contain），无裁切
2. **播放/暂停**：点击播放/暂停按钮，视频响应正常
3. **Seek**：拖动进度条，视频跳转到对应位置
4. **速率**：切换 playbackSpeed，视频按预期速率播放
5. **Mock fallback**：无 URI / mock:// URI 时显示 MockVideoPlayer
6. **Native 不受影响**：iOS/Android 上 expo-av 播放器行为与原版一致

## 关键 diff

```diff
- // 原 VideoPlayer.tsx: 单文件处理 expo-av + mock fallback
+ // VideoPlayer.tsx: 平台分发器
+ if (Platform.OS === "web" && uri && !uri.startsWith("mock://")) {
+   return <WebVideoPlayer {...props} />;
+ }
+ return <NativeVideoPlayer {...props} />;
```

```diff
+ // WebVideoPlayer: HTMLVideoElement, objectFit: contain
+ video.style.objectFit = "contain";  // 修复 Web 裁切问题
```

```diff
+ // NativeVideoPlayer: 提取自原 RealVideoView，逻辑完全一致
```
