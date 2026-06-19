# T-029 Handoff — Timeline 时间轴交互修复

## 任务摘要

为 Timeline 组件补齐交互空白：chevron 箭头导航、waveform 拖动 seek、动态时间显示。

## 修改的文件

### `src/components/Timeline.tsx`

**新增 Props：**
- `currentTime: number` — 当前播放时间（秒）
- `duration: number` — 视频总时长（秒）
- `onSeek: (time: number) => void` — seek 回调

**改动清单：**

| 改动 | 说明 |
|------|------|
| `formatTime()` 函数 | 格式化秒数为 `mm:ss.ms`（如 `00:12.80`），替代硬编码的 `00:12.80` |
| Chevron 左箭头 | `onPress` 调用 `handlePrevBeat` → 跳到上一拍；首拍时 `disabled` + 降低 opacity |
| Chevron 右箭头 | `onPress` 调用 `handleNextBeat` → 跳到下一拍；末拍时 `disabled` + 降低 opacity |
| `onLayout` on waveform | 获取 waveform 实际宽度用于 touch→time 计算 |
| `PanResponder` on waveform | 按下/移动时根据触摸位置线性映射到 `0~duration` 调用 `onSeek`；松手时吸附到最近 beat marker（调用 `onSeek` + `onBeatChange`） |
| `playheadLeft` 计算 | 从固定的 `23 + beatIndex * 18` 改为 `(currentTime / duration) * 100%`，线性映射 |
| 时间显示 | 从硬编码 `00:12.80` 改为 `formatTime(currentTime)` |

### `src/screens/StudioEditor.tsx`

**新增导入：**
- `MOCK_VIDEO_INFO`（fallback duration）
- `beatToTime`, `timeToBeat`（time ↔ beat 映射）

**改动清单：**

| 改动 | 说明 |
|------|------|
| `duration` 计算 | `choreo.videoInfo?.duration ?? MOCK_VIDEO_INFO.duration` |
| `currentTime` prop | 传入 `editor.currentTime` |
| `duration` prop | 传入上面计算的 `duration` |
| `onSeek` handler | 用 `timeToBeat` 从时间算节拍，dispatch `SET_TIME_AND_BEAT` 同时更新 `currentTime` 和 `beat` |
| `onBeatChange` handler | 改为 dispatch `SET_TIME_AND_BEAT`（不再只设 beat），确保 chevron / beat number 点击也同步更新时间 |

## 边界情况处理

- **首拍左箭头**：`disabled={true}` + `opacity: 0.4`，点击无操作
- **末拍右箭头**：同上
- **beatMarkers 为空**：`indexOf` 返回 -1 → `isFirstBeat` / `isLastBeat` 均为 true → 箭头均 disabled（防护）
- **触摸超出 waveform**：`getTimeFromTouch` 通过 `Math.max(0, Math.min(1, ratio))` clamp 到 `0~duration`
- **PanResponder 与 beat marker 冲突**：PanResponder 挂载在 `.waveform` View 上，beat marker 在独立的 `.beatNumbers` View 中，二者互不干扰
- **duration <= 0**：playheadLeft 回退到 23%

## 验证结果

- `npx tsc --noEmit` 通过（exit code 0，无类型错误）
- 两个文件均已写入，导入链完整

## 风险与注意事项

| 风险 | 说明 |
|------|------|
| `useRef(PanResponder.create(...)).current` | PanResponder 在 `useRef` 中创建，仅初始化一次。`getTimeFromTouch` 和 `snapToNearestBeat` 的闭包依赖通过 `useCallback` 固定，但 PanResponder 本身是 static 创建模式。如果 futureTime 回调需要读取最新 props，可改用 `useRef` 存储回调引用并在 `useEffect` 中更新 |
| `onSeek` + `onBeatChange` 先后调用 | chevron 和 release 中同时调用二者，parent 端 `dispatch` 两次但 state 合并为一次 render |
| 播放器耦合 | `currentTime` 现在从 EditorContext 传入，MockVideoPlayer 也会更新它，Timeline 的时间显示会随之实时更新 |

## Next Node

Tester → 对照验收标准逐一验证：
1. 左箭头→上一拍
2. 右箭头→下一拍
3. Waveform 拖动 playhead
4. 松手吸附最近 beat marker
5. 时间显示动态更新
6. 边界情况（首/末拍、空数组）
