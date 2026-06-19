# Handoff: T-047D — Web 布局 + overlay 坐标 + 编辑面板 UX

## Summary

实现了 Web 播放器布局限制、检测编号 overlay 坐标修复、舞者编辑面板文案更新、坐标校准入口四项修改。

## Files Changed

### `src/components/VideoPanel.tsx`
- **布局限制**：外层 container 添加 `maxWidth: 960, alignSelf: "center"`，保证播放器居中且不超过 960px 宽度
- **高度计算**：`maxVideoHeight` 从 `Math.min(420, windowHeight * 0.4)` 改为 `Math.min(480, windowHeight * 0.45)`
- **overlay 坐标**：
  - 新增 `videoRect` 计算（基于 `getContainVideoRect` 逻辑），通过 `onLayout` 回调获取容器实际尺寸，计算 contain 模式下视频真实渲染区域（`renderedW/renderedH/offsetX/offsetY`）
  - dancerBadge 坐标改为 `left: offsetX + (dancer.position.x / 100) * renderedW - 12`、`top: offsetY + (dancer.position.y / 100) * renderedH - 12`
  - 无 `videoInfo.width/height` 时（videoRect 为 null）不渲染 overlay
  - 未校准时显示 "坐标未校准 — 位置仅为近似值" 提示条
- 新增 import：`useMemo`、`useState`、`LayoutChangeEvent`

### `src/i18n/translations.ts`
| 键 | 旧值 | 新值 |
|---|---|---|
| `confirmed` | "已确认" | "已确认修改" |
| `corrected_svg` | "已修正" | "已修正路径" |
| `visibility` | "可见" | "显示此舞者" |
| `solo` | "独奏" | "只看此舞者" |
| `path_strength` | "路径强度" | "路线平滑强度" |
| `confirm_action` | "确认" | "确认当前修改" |
| `dancer_prefix` | (新增) | "当前舞者：" |

### `src/components/CorrectionPanel.tsx`
- 面板顶部新增 `panelHint`：`"点击舞台上的舞者编号，选择要编辑的人"`（复用 `edit_mode_guide_Select` 翻译键）
- 新增 `modeHint`：Select 模式显示 "当前为选择模式：点击舞者编号进行选择"，其他模式显示 `"当前模式：${editMode}"`
- `dancer.label` 替换为 `t("editor", "dancer_prefix") + ${dancer.id}号`（即 "当前舞者：4号"）
- 新增样式：`panelHint`、`modeHint`

### `src/screens/StudioEditor.tsx`
- `calibrationBanner` 包裹在 `calibrationRow`（`flexDirection: "row"`）中，右侧新增"开始坐标校准"按钮（仅未校准状态下显示）
- 校准模式下新增步骤提示文字："请依次点击视频中的舞台四角：左上 → 右上 → 右下 → 左下 ({calibrationPoints.length}/4)"
- 新增样式：`calibrationRow`、`calibButton`、`calibButtonText`、`calibSteps`

## Evidence

- **typecheck**：`tsc --noEmit` 通过，退出码 0，无错误
- **布局**：container `maxWidth: 960, alignSelf: "center"` 约束播放器宽度，`containerWidth = Math.min(windowWidth - 36, 960)` 确保高度计算与约束一致
- **overlay 坐标**：dancerBadge 基于 contain 模式真实视频渲染区域计算，无 `videoInfo.width/height` 时不渲染，数据流清晰：`onLayout → containerSize → useMemo videoRect → render`
- **文案**：所有编辑面板中文文案已按任务卡逐项更新
- **校准入口**：校准 banner 旁按钮 + 步骤提示文字均在 `calibrationMode` 条件下渲染

## Risks & Mitigations

| 风险 | 缓解措施 |
|---|---|
| `containerSize` 可能为 `0,0`（初始值），导致 overlay 短暂不可见 | `useMemo` 中已判断 `width=0 || height=0` 时返回 null，不渲染 overlay；用户看到布局后 onLayout 会立即触发 |
| `dancer.position.x / 100` 假设位置值为 0-100 范围 | 与 `StageBoard` 中 `left: ${dancer.position.x}%` 语义一致；`StagePoint.x` 定义为 0-100 |
| 控制条宽度：PlayerControls 是 container 的子节点，自然继承 `maxWidth: 960` | 已验证结构——PlayerControls 与 videoArea 同属 container 的 flex 子节点，宽度一致 |

## Next Node

`Tester → Quality Gate`

### Allowed follow-up tasks
- T-048（显式禁止在当前任务启动）
