# T-028 Handoff — 删除 CorrectionPanel 无效修正按钮并重排布局

## 任务状态

**状态：已完成**
**日期：2026-06-18**
**执行人：Worker**

## 修改的文件

| 文件 | 变更说明 |
|---|---|
| `src/components/CorrectionPanel.tsx` | 移除 `correctToolGroup` 区块、`TOOL_T_KEY` 常量、`correctionTool`/`onToolChange` props；重排为垂直列布局（visibility → strength → confirm） |
| `src/types/editor.ts` | 删除 `CorrectionTool` 类型；从 `EditorState` 中删除 `correctionTool` 字段 |
| `src/types/project.ts` | 删除 `CorrectionTool` 导入引用；从 `EditorMeta` 中删除 `correctionTool` 字段 |
| `src/types/index.ts` | 删除 `CorrectionTool` 重导出 |
| `src/state/EditorContext.tsx` | 删除 `CorrectionTool` 导入、`correctionTool` 状态字段、`SET_TOOL` action 类型和 reducer case、初始值 |
| `src/screens/StudioEditor.tsx` | 删除 `CorrectionTool` 导入；从 `CorrectionPanel` props 中移除 `correctionTool` 和 `onToolChange`；删除 `SET_TOOL` dispatch |
| `src/services/projectStorage.ts` | 从 editor 序列化中删除 `correctionTool` 字段 |
| `app/index.tsx` | 从 `RESTORE_EDITOR` payload 中删除 `correctionTool` 行 |

## 证据

- `npx tsc --noEmit` 通过，无任何类型错误
- `grep` 确认 `CorrectionTool`、`correctionTool`、`SET_TOOL` 在 `src/` 和 `app/` 中无残留引用
- 删除的翻译键 `tool_correct`、`tool_erase`、`tool_smooth` 仍留在 `i18n/translations.ts` 中（无害的死代码，未纳入本轮清理范围）

## 风险

- **低**：`EditorMeta` schema 变更意味着旧保存文件中的 `correctionTool` 字段在加载时会被忽略（通过 `Partial<EditorState>` 的解包），不影响功能
- **低**：翻译键未删除，始终为死字符串常量，无运行时影响

## 下一个节点

`Orchestrator` → 根据全局任务计划进行下一任务分配。
