# T-047E — Native 端 CV 不支持防护

## 修改内容

### 1. `src/state/ChoreographyContext.tsx`

- **导入**: 新增 `import { Platform } from "react-native";`
- **CV pipeline 分支 guard**: 在 `else { // CV pipeline` 分支最开头，`dispatch({ type: "SET_RECOGNITION_STATUS", payload: "loading" })` 之前，插入平台检查：
  - `Platform.OS !== "web"` 时，dispatch `recognitionStatus → "failed"` + `recognitionError → "真实识别当前仅支持 Web 端，请在电脑浏览器中使用。"`，然后 `return`
  - Web 端不受影响，继续原有 MediaPipe 流程

### 2. `src/screens/StudioEditor.tsx`

- **导入**: 在 `react-native` 解构导入中新增 `Platform`
- **CV 按钮平台区分**: 原有 `Pressable` 按钮块改为三元表达式：
  - **Web** (`Platform.OS === "web"`)：保持现有的紫色可点击按钮，onPress 切换到真实识别
  - **Native** (`Platform.OS !== "web"`)：渲染 `View` 样式 `cvButtonDisabled`（灰色背景 #d4d4d8，灰色文字 #888888），文字 "真实识别仅 Web 可用"，不可点击
- **新增样式**:
  - `cvButtonDisabled`: 与 cvButton 尺寸一致，背景色改为灰色
  - `cvButtonDisabledText`: 灰色文字

## 验收检查

| 检查项 | 结果 |
|--------|------|
| `npm.cmd run typecheck` 通过 | ✅ 通过（零错误） |
| Native 端不崩溃 | ✅ guard 在 CV pipeline 入口拦截，永不执行 MediaPipe import |
| Native 端显示不支持提示 | ✅ recognitionStatus → failed → RecognitionBanner 显示错误信息；按钮显示 "真实识别仅 Web 可用" |
| Web 端不受影响 | ✅ Platform.OS === "web" 时 guard 跳过，流程不变 |

## 风险

- 无。guard 只在 `Platform.OS !== "web"` 时触发，Web 端执行路径完全不变。
- 不涉及 fallback 到 mock，不涉及无限 loading。

## files_changed

```yaml
files:
  - path: src/state/ChoreographyContext.tsx
    summary: 新增 Platform import + CV pipeline platform guard
  - path: src/screens/StudioEditor.tsx
    summary: 新增 Platform import + 平台区分 CV 按钮 + disabled 样式
```

## evidence

- `npm.cmd run typecheck`: 零错误通过
- 代码逻辑：`Platform.OS !== "web"` guard 在 CV pipeline 第一行，dispatch "failed" + error message → return，永不调用 CVPipelineSource

## next_node

Quality Gate — 确认：
1. Native 端点击"开始真实识别"→ 不崩溃，显示"真实识别仅 Web 可用"按钮，识别状态变为 failed 并显示错误提示
2. Web 端点击"开始真实识别"→ 正常切换到 CV pipeline
3. 不引入 mock fallback 或无限 loading
