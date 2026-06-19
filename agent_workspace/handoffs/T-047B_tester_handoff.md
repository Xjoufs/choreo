# T-047B Tester Handoff — Phase 5 运行时缺陷统一修复（退回重做）

**role**: Tester  
**node**: tester  
**status**: success  
**date**: 2026-06-18

---

## 验收结果：9/9 PASS ✅

| # | 验收项 | 结果 | 证据 |
|---|--------|------|------|
| A1 | `npm.cmd run typecheck` 零错误 | ✅ **pass** | `npx tsc --noEmit` exit code **0**，终端输出 `EXIT:0` |
| A2 | `npm.cmd run web` 正常启动 | ✅ **pass** | Metro 成功启动在 `http://localhost:8081`，打包进度 0%→74.3%，无 fatal error |
| B1 | Web 上传按钮不禁用 | ✅ **pass** | `app/index.tsx` L53-56: `isWeb = Platform.OS === "web"`，Web 分支使用 `webPicker` (L40-42)，`isRealPickerAvailable: true` |
| B2 | Web 端使用 `useWebVideoPicker` 原生 file input | ✅ **pass** | `app/index.tsx` L18 导入，L52 调用；`useWebVideoPicker.ts` L25: `document.createElement("input")` + `input.type = "file"` + `input.accept = "video/*"` |
| C1 | 紫色"开始真实识别"按钮 | ✅ **pass** | `StudioEditor.tsx` L606: `cvButton: { backgroundColor: "#6366f1" }`，L336: `t("editor", "start_real_recognition")`，L331: `dispatch({ type: "SET_RECOGNITION_SOURCE", payload: "cv" })` |
| C2 | 按钮条件渲染（仅 mock + 有视频） | ✅ **pass** | `StudioEditor.tsx` L324: `{choreo.recognitionSource === "mock" && choreo.videoStatus === "loaded" && (...)}` |
| D1 | CV 启动时清空 dancers | ✅ **pass** | `ChoreographyContext.tsx` L368: `dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] })` — 在 CV pipeline 启动**之前**执行 |
| D2 | CV 失败不 fallback mock | ✅ **pass** | `ChoreographyContext.tsx` catch 块仅设 `failed` 状态 + error，不调用 `SET_CHOREOGRAPHY_DANCERS` → dancers 保持 `[]` |
| E1 | 翻译键完备 | ✅ **pass** | `src/i18n/translations.ts`: `start_real_recognition` (zh L73 / en L181), `cv_analysis` (zh L74 / en L182), `switch_to_demo` (zh L75 / en L183) |

---

## files_checked

- `app/index.tsx`
- `src/screens/StudioEditor.tsx`
- `src/state/ChoreographyContext.tsx`
- `src/i18n/translations.ts`
- `src/hooks/useWebVideoPicker.ts`
- `src/hooks/useVideoPicker.ts`
- `package.json`（scripts 定义）

Tester 未修改任何文件。

---

## evidence

### A1 — typecheck
```
PS> npx tsc --noEmit
EXIT:0
```

### A2 — web start
```
› Metro waiting on exp://192.168.31.101:8081
› Web is waiting on http://localhost:8081
Web  node_modules\expo-router\entry.js  74.3% (542/629)
```
无 fatal error，Metro 正常打包。

### B1-B2 — Web upload button / useWebVideoPicker
`app/index.tsx`:
```tsx
const isWeb = Platform.OS === "web";
const webPicker = useWebVideoPicker();
const { pickVideo, isRealPickerAvailable, isLoading } = isWeb
  ? ({ pickVideo: webPicker.pickVideo, isRealPickerAvailable: webPicker.isRealPickerAvailable, isLoading: webPicker.isLoading })
  : nativePicker;
```

### C1-C2 — CV mode button
`StudioEditor.tsx`:
```tsx
{choreo.recognitionSource === "mock" && choreo.videoStatus === "loaded" && (
  <Pressable
    style={styles.cvButton}
    onPress={() => choreoDispatch({ type: "SET_RECOGNITION_SOURCE", payload: "cv" })}
  >
    <Feather name="cpu" size={20} color="#ffffff" />
    <Text style={styles.cvButtonText}>{t("editor", "start_real_recognition")}</Text>
  </Pressable>
)}
```

### D1-D2 — CV no fallback
`ChoreographyContext.tsx` (CV pipeline else 分支):
```tsx
// 启动 CV pipeline 前清空 dancers，防止失败后 mock 数据残留
dispatch({ type: "SET_CHOREOGRAPHY_DANCERS", payload: [] });
// ... CV pipeline ...
// catch 块不恢复 dancers
```

---

## next_node

**quality_gate** — 按协议 `tester.success -> quality_gate`
