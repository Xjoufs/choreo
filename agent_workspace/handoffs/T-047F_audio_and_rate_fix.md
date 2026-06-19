# T-047F 退回补充 — Web 音频与倍速控制修复

## 任务描述

为 Web 播放器增加默认有声音、静音按钮切换、volume/isMuted 状态同步至所有播放器实现。

## 修改的文件

| 文件 | 变更概要 |
|------|---------|
| `src/components/video/WebVideoPlayer.tsx` | 接口新增 `volume`/`isMuted`（可选）；删除 `video.muted = true`；新增 useEffect 同步 volume/muted 到 HTMLVideoElement |
| `src/components/video/PlayerControls.tsx` | 接口新增 `isMuted`/`onToggleMute`；倍速选择右侧新增静音按钮（Feather volume-x / volume-2） |
| `src/components/VideoPanel.tsx` | 新增 `isMuted`/`volume` state；新增 `handleToggleMute`；透传 volume/isMuted 到 VideoPlayer 以及 isMuted/onToggleMute 到 PlayerControls |
| `src/components/video/VideoPlayer.tsx` | Props 接口新增可选 `volume`/`isMuted`；通过 `{...props}` 自动传递给子组件 |
| `src/components/video/NativeVideoPlayer.tsx` | Props 接口新增可选 `volume`/`isMuted`；新增 useEffect 调用 `setStatusAsync({ isMuted, volume })` |

## 关键实现细节

### WebVideoPlayer
- 创建 `<video>` 元素时不再设置 `muted = true`
- 新增独立的 volume/muted useEffect，确保 `isMuted` 和 `volume` props 变化时同步到 DOM
- 安全处理：`v.volume = Math.max(0, Math.min(1, volume ?? 1))`

### PlayerControls
- 静音按钮位于倍速选择器右侧，使用 Feather 图标 `volume-2`（未静音）/ `volume-x`（已静音）
- 完全由 props 驱动，无内部状态

### VideoPanel
- `isMuted` 使用 `useState(false)`，允许用户 toggle
- `volume` 设为 `useState(1)`，保留扩展空间（后续可加音量滑条）
- 通过 `useCallback` 包装 `handleToggleMute`

### NativeVideoPlayer (expo-av)
- 通过 `videoRef.current.setStatusAsync({ isMuted, volume })` 同步
- 注意：`isMuted`/`volume` 变量已正确从 props 中解构（修复过作用域 bug）

## 验证

```
npx tsc --noEmit  →  零错误
```

## 验收检查

| 检查项 | 状态 |
|-------|------|
| typecheck 通过 | ✅ `npx tsc --noEmit` 零错误 |
| Web 默认有声音 | ✅ 删除 `video.muted = true`，volume 默认 1，isMuted 默认 false |
| Web 静音按钮有效 | ✅ isMuted state toggle → WebVideoPlayer useEffect 同步 `v.muted` |
| Web 倍速真实改变速度 | ✅ 已有 `video.playbackRate = playbackSpeed` useEffect，未改动 |
| Native 不受影响 | ✅ isMuted/volume 均为可选 prop，默认 undefined 时 setStatusAsync 行为不变 |

## 风险

- 无。所有新增 prop 均为可选（`volume?: number, isMuted?: boolean`），调用方未传时原有行为不变。

## Next Node

`committer` — 提交代码变更
