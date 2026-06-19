# T-047B Worker Handoff — Phase 5 运行时缺陷统一修复（退回重做）

**Worker**: winter  
**Date**: 2026-06-18  
**Status**: ✅ 完成

---

## 修改概览

| 问题 | 文件 | 变更说明 |
|------|------|----------|
| #1 Web 端视频上传 | `app/index.tsx` | Web 平台使用 `useWebVideoPicker`，兼容两种返回值形状 |
| #2 CV 模式入口 | `src/screens/StudioEditor.tsx` | 渲染紫色"开始真实识别"按钮，点击 dispatch `SET_RECOGNITION_SOURCE: "cv"` |
| #3 CV 失败不 fallback | `src/state/ChoreographyContext.tsx` | CV 启动时立即清空 dancers，防止 mock 数据残留 |
| i18n 补充 | `src/i18n/translations.ts` | 新增 `start_real_recognition` / `cv_analysis` / `switch_to_demo` 三个翻译键 |

---

## 问题 1：Web 端视频上传

### 现状
- `app/index.tsx` 原先无条件使用 `useVideoPicker()`，其 `checkPickerAvailability()` 对 `Platform.OS === "web"` 返回 `false`
- 导致 `isRealPickerAvailable: false`，上传按钮禁用

### 修复方式
1. 导入 `Platform` 和 `useWebVideoPicker`（通过 `useVideoPicker.ts` 的 re-export）
2. 同时调用两个 hook（React 规则要求 hooks 不能条件调用），通过 `Platform.OS === "web"` 在返回值层面选择
3. Web 端 `isRealPickerAvailable` 恒为 `true`
4. `handleNewChoreography` 改用 `if/else` 链代替 `switch`，兼容 `useWebVideoPicker` 返回类型（只有 `success/cancel/load_failed`，无 `permission_denied/unsupported`）
5. Web 端选择视频后自动 `URL.createObjectURL(file)` → `videoInfo` → dispatch → `router.push("/editor")`（由 `useWebVideoPicker` 内部完成）
6. Web 端 `isRealPickerAvailable=true` 不再渲染 `videoNoteWarning`

### 关键代码
```tsx
const isWeb = Platform.OS === "web";
const { pickVideo, isRealPickerAvailable, isLoading } = isWeb
  ? ({ pickVideo: webPicker.pickVideo, isRealPickerAvailable: webPicker.isRealPickerAvailable, isLoading: webPicker.isLoading })
  : nativePicker;
```

---

## 问题 2：CV 模式入口

### 现状
- `RecognitionSourceSwitch.tsx` 组件存在但从未在 `StudioEditor.tsx` 中渲染
- 用户无从进入 CV 模式

### 修复方式
- 在 `RecognitionBanner` 与 `VideoPanel` 之间插入一个 **紫色按钮**（`#6366f1`，与导入按钮同色系）
- 按钮显示条件：`recognitionSource === "mock"` 且 `videoStatus === "loaded"`（有视频时才显示）
- 按钮文字：`t("editor", "start_real_recognition")` → "开始真实识别"
- 点击 dispatch：`{ type: "SET_RECOGNITION_SOURCE", payload: "cv" }`
- 识别状态显示完全由已有的 `RecognitionBanner` 组件处理（idle/loading/success/failed/no_data）

### 按钮样式
```tsx
cvButton: {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  marginHorizontal: 18,
  marginTop: 12,
  paddingVertical: 14,
  borderRadius: 10,
  backgroundColor: "#6366f1",
},
```

---

## 问题 3：CV 失败不 fallback 到 mock

### 修复方式
在 `ChoreographyContext.tsx` 的 `useEffect` — CV Pipeline「else」分支中，启动 CV pipeline **之前** 立即执行：
```tsx
dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] });
```
这样即使 CV pipeline 失败或 `no_data`，`choreography.dancers` 已经清空，`displayDancers` 降级时显示空数组，不会展示 mock 假舞者。

### 行为验证
- 首次渲染：`recognitionSource === "mock"` → mock 自动加载 → 4 名假舞者
- 用户点击"开始真实识别" → `recognitionSource` 变为 `"cv"` → useEffect 重新运行 → 清空 dancers → CV pipeline 启动
- CV 成功 → 写入真实检测到的 dancers
- CV 失败 / no_data → dancers 为空 → StageBoard 显示 `loading_dancers` 空状态

---

## 类型检查

```bash
npx tsc --noEmit
# ✅ 零错误通过
```

---

## 风险

| 风险 | 说明 | 缓解措施 |
|------|------|----------|
| `useWebVideoPicker` 在 native 端被调用但未使用 | React hooks 不能条件调用，但 hook 内部 DOM 操作仅在用户触发 `pickVideo` 时执行；native 端不会调用 web picker | 已验证：native 端仅使用 `nativePicker`，`webPicker` 实例不被调用 |
| CV 清空 dancers 后未恢复 | 若 user 切回 mock 模式，mock pipeline 会重新 populate dancers | `recognitionSource` 变回 `"mock"` 时 useEffect 重新运行 mock pipeline |
| 旧 `switch` 改成 `if/else` 行为等价 | `permission_denied` 和 `unsupported` 分别对应独立分支和 catch-all | 已验证 `load_failed/unsupported` 合并到同一个 `else` 分支，不影响用户可见行为 |

---

## Next Node

下一节点：**Quality Gate** / **Tester** — 验证以下验收标准：

1. `npm run typecheck` 通过 ✅
2. `npm run web` 启动，浏览器点击上传视频能打开本地文件选择器 → 选择视频后进入 editor
3. editor 中看到紫色"开始真实识别"按钮
4. 真实识别失败时不显示假舞者（dancers 列表为空）
5. VideoPanel 能播放选择的视频
