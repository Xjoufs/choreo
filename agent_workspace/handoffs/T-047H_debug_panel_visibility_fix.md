# T-047H Handoff — Debug Panel 入口可见

## Summary

使 `RecognitionDebugPanel` 的入口从隐藏在 VideoPanel 内部变为在 RecognitionBanner 旁边可见，并改为父组件控制的受控组件。

## Problem

`RecognitionDebugPanel` 原本只渲染在 `VideoPanel` 内部的视频画面上，且 toggle 按钮也嵌入在 video overlay 中（`position: absolute`），用户找不到"显示识别调试"的入口。

## Changes

### 1. `src/components/RecognitionDebugPanel.tsx`

- 接口新增 `visible: boolean` prop
- 移除内部 `useState(false)` 的 toggle 状态
- 移除内部 toggle 按钮（`TouchableOpacity`）及其相关样式（`toggleContainer`, `toggleButton`, `toggleButtonActive`, `toggleText`）
- 移除 `useState` 和 `TouchableOpacity` 的 import
- 组件渲染逻辑简化：`!visible` 时直接 `return null`

### 2. `src/components/VideoPanel.tsx`

- 新增 `VideoPanelProps` 接口，接受 `debugVisible?: boolean` 可选 prop
- 将 `debugVisible` 传递给 `RecognitionDebugPanel` 的 `visible` prop
- 注释更新为 `T-047H`

### 3. `src/screens/StudioEditor.tsx`

- 新增 state：`const [debugVisible, setDebugVisible] = useState(false)`
- 在 RecognitionBanner 下方、VideoPanel 上方新增 debug toggle 按钮行
  - 按钮文字根据 `recognitionStatus` 动态变化：
    - `idle` → "识别调试：请先开始识别"
    - `loading` → "识别调试：识别中…"
    - `!debugSnapshots?.length` → "识别调试：暂无输入帧"
    - 有数据时 → "显示识别调试" / "隐藏识别调试"
  - `idle` / `loading` 时按钮 `disabled`
  - 激活状态下背景/文字变为 TEAL 配色
- `<VideoPanel>` 传入 `debugVisible={debugVisible}` prop
- 新增样式：`debugToggleRow`, `debugToggleBtn`, `debugToggleBtnActive`, `debugToggleText`, `debugToggleActive`

## Files Changed

| File | Change |
|---|---|
| `src/components/RecognitionDebugPanel.tsx` | 受控化：新增 `visible` prop，移除内部 state 和 toggle |
| `src/components/VideoPanel.tsx` | 接收 `debugVisible` prop，透传给 RecognitionDebugPanel |
| `src/screens/StudioEditor.tsx` | 新增 debugVisible state + toggle button + 样式 |

## Evidence

- `npx tsc --noEmit` — 零错误通过

## Risks

| Risk | Mitigation |
|---|---|
| VideoPanel 增加了 props 接口，但它是可选 prop（默认 `false`），现有调用方不受影响 | `debugVisible?: boolean` + default `false` |
| RecognitionDebugPanel 移除了内部 toggle，失去独立关闭能力 | 父组件 toggle 按钮始终可见且可关闭 |
| video overlay 的 keypoint/badge/bbox 渲染逻辑未变 | 仅在 `visible && Platform.OS === "web"` 时渲染 |

## Next Node

Tester. Verification checklist：

1. typecheck 通过 ✓
2. 识别状态旁 `recognitionStatus === "idle"` 时显示"请先开始识别"且 disabled
3. 加载中显示"识别中…"且 disabled
4. 识别成功且有 debugSnapshots 时显示"显示识别调试"，点击后变为"隐藏识别调试"
5. 识别成功但无 debugSnapshots 时显示"暂无输入帧"
6. 点击后 RecogntionDebugPanel overlay + thumbnail strip 可见
