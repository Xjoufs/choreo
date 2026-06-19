# T-027 拍号按钮替换为只读信息标签

## 状态：✅ 完成

## 修改文件
- `src/screens/StudioEditor.tsx`

## 变更内容

1. **beatPill 从 Pressable 改为 View** — 不再是可按压的按钮，没有交互反馈
2. **移除 onPress 中的 SET_BEAT dispatch** — 不再在 32↔36 之间硬编码切换
3. **显示真实拍号信息** — 从 `choreo.choreography.bpm` 和 `choreo.choreography.timeSignature` 读取，格式为 `{bpm} BPM · {timeSignature}`（例如 "120 BPM · 4/4"）
4. **保留原有视觉元素** — Feather "bookmark" 图标、beatDot（琥珀色圆点）、外框样式、尺寸（132×48）、颜色均未改变

## 验证
- `npx tsc --noEmit` — 类型检查通过，无错误
- `Pressable` 导入未移除（仍在 calibration toggle 和 save/export 按钮中使用）
- 未删除任何翻译条目（`t("editor", "beat")` key 仍在其他组件中使用）

## 风险
- 无风险。这是一次纯展示层的只读替换，不改变任何数据流或状态逻辑。
- `choreo.choreography.bpm` 和 `choreo.choreography.timeSignature` 在 T-015 中已定义在 `Choreography` 接口中。

## next_node
Tester — 验证拍号区域不再可点击，显示真实 BPM 和拍号格式。
