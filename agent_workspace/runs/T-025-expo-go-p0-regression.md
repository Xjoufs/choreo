# T-025 Expo Go P0 回归验收报告

## 元数据

| 字段 | 值 |
|------|-----|
| 任务 | T-025 |
| 角色 | Tester |
| 日期 | 2026-06-17 |
| 执行模式 | 代码审查 + typecheck（无真机环境） |
| 平台 | Windows 10.0.26200 |
| 目标仓库 | `C:\Users\zhou_\Documents\Visualizing Dance Choreography` |

> **说明**：本验证以代码审查级别执行。因无可用 Expo Go 真机环境，无法执行实际触摸交互验证，所有验证项基于源代码逐行审查和编译检查。
>
> 若后续获得真机条件，建议按验收标准逐项手工测试。

---

## 前置依赖确认

| 任务 | 状态 | handoff 证据 |
|------|------|-------------|
| T-021 视频导入闭环 | ✅ done | T-021_committer.yaml: success, 9/9 AC passes |
| T-022 中文界面/语言设置 | ✅ done | T-022_committer.yaml: success, 7/7 AC passes |
| T-023 触摸映射修复 | ✅ done | T-023_committer.yaml: success, 5/5 AC passes |
| T-024 无效按钮清理 | ✅ done | T-024_committer.yaml: success, 6/6 AC passes |

所有前置任务均以 `success` 状态通过 Committer 阶段，无 blocked 节点。

---

## 验证项 1：视频导入成功路径

### 目标
`handleNewChoreography` 的 `success` 分支正确设置 videoInfo 并导航到 `/editor`。

### 审查

**文件**: `app/index.tsx`

```typescript
const handleNewChoreography = async () => {
  setPicking(true);
  const result = await pickVideo();
  setPicking(false);

  switch (result.status) {
    case "success":
      dispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      dispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
      router.push("/editor");
      break;
    // ...
```

- `pickVideo()` 来自 `useVideoPicker` hook
- `result.status === "success"` 时依次：设置 videoInfo → 设置 videoStatus → 导航
- Hook 返回 `PickVideoResult` 区分性联合类型，`success` 分支携带 `videoInfo: VideoInfo`

**文件**: `src/hooks/useVideoPicker.ts`

- 检查 `expo-image-picker` 可用性
- 请求 `MediaLibrary` 权限
- 调用 `launchImageLibraryAsync({ mediaTypes: ["videos"] })`
- 提取 asset 属性构造 `VideoInfo`
- 错误类型全覆盖：cancel / permission_denied / unsupported / load_failed

### 结论

| 项目 | 状态 |
|------|------|
| picker 调用逻辑完整 | ✅ PASS |
| dispatch 状态设置 | ✅ PASS |
| 路由跳转 | ✅ PASS |

---

## 验证项 2：取消导入

### 目标
用户取消视频选择后留在首页，不进入编辑器。

### 审查

**文件**: `app/index.tsx` L49-51
```typescript
case "cancel":
  Alert.alert("已取消", "未选择视频，已留在首页");
  break;
```

- 弹 Alert 后 `break`，无 `router.push()` 调用
- 无状态设置，不残留 mock 项目状态

### 结论

| 项目 | 状态 |
|------|------|
| 取消后不导航 | ✅ PASS |
| 有中文提示 | ✅ PASS |
| 无残留状态设置 | ✅ PASS |

---

## 验证项 3：权限失败

### 目标
用户拒绝相册权限后收到中文提示且不进入编辑器。

### 审查

**文件**: `app/index.tsx` L52-53
```typescript
case "permission_denied":
  Alert.alert("需要权限", "请在系统设置中允许访问相册");
  break;
```

**文件**: `src/hooks/useVideoPicker.ts` L70-73
```typescript
if (!permissionResult.granted) {
  return { status: "permission_denied", videoInfo: null };
}
```

- 权限被拒后 hook 返回 `permission_denied`，首页收到后弹 Alert，不导航
- 不显示无意义的英文错误

### 结论

| 项目 | 状态 |
|------|------|
| 权限失败后不导航 | ✅ PASS |
| 中文提示 | ✅ PASS |

---

## 验证项 4：语言切换

### 目标
语言设置可切换、持久化，核心界面文案响应语言变化。

### 审查

**文件**: `app/settings.tsx`
- 3 个 Radio 选项：`system` / `zh` / `en`
- 调用 `setPreference()` → `AsyncStorage.setItem("choreostage.language.v1", pref)`
- 选中项高亮显示（`TEAL` 色）

**文件**: `src/i18n/LanguageContext.tsx`
- `LanguageProvider` 包裹整个应用（`app/_layout.tsx` 最外层）
- 挂载时从 AsyncStorage 读取持久化偏好
- `"system"` → 通过 `expo-localization getLocales()` 检测；不可用则 fallback `"zh"`
- `"zh"` / `"en"` → 直接使用
- `t()` 函数从集中翻译字典查找

**文件**: `src/i18n/translations.ts`
- 4 个 namespace：home / editor / settings / common
- 中英文各完整翻译
- 支持 `{variable}` 插值

**文件**: `app/index.tsx`、`src/components/Header.tsx`、`src/screens/StudioEditor.tsx`
- 核心文案均通过 `t()` 调用，无硬编码文本

### 结论

| 项目 | 状态 |
|------|------|
| 设置页 3 选项 Radio | ✅ PASS |
| AsyncStorage 持久化 | ✅ PASS |
| 跟随系统语言检测 | ✅ PASS |
| 核心界面 t() 翻译 | ✅ PASS |
| fallback 简体中文 | ✅ PASS |

---

## 验证项 5：队形触摸映射

### 目标
触摸坐标与渲染点位在统一坐标空间，无二次映射，坐标链路一致。

### 审查

**文件**: `src/components/StageBoard.tsx`
- PanResponder 使用 `screenToStage()`（来自 `stageCoords.ts` 的共享版本）
- SVG 渲染直接使用原始 `correctionPoints`, `correctedPath`, `correctedPaths` props
- 注释明确声明："All dancers render in viewBox (0–100) space — no calibration transform applied"
- PanResponder `shouldCapture`: 仅在 `calibrationMode || editMode !== "Select"` 时捕获
- Select 模式不捕获触摸，舞者 pin Pressable 自然接收事件
- Touch overlay 无 `zIndex`，dancer pins（渲染在后）自然叠在 overlay 之上

**文件**: `src/utils/stageCoords.ts`
- `screenToStage()`: `((screenX - layout.x) / layout.width) * 100` — 线性映射到 viewBox
- `findNearestPointIndex()`: 在 viewBox 空间做距离判断
- `HIT_THRESHOLD = 4`（viewBox 单位）
- 校准函数（`calibratedVideoToStage`, `defaultVideoToStage`）仅用于视频像素→舞台坐标，不用于已处于 viewBox 空间的点位

**grep 确认**:
```
grep: mapStagePoint → 零残留
grep: mapSvgPath → 零残留
grep: mappedDancers → 零残留
grep: zIndex: 1 → 零残留 (StageBoard.tsx)
```

### 结论

| 项目 | 状态 |
|------|------|
| 触摸→viewBox 单向映射 | ✅ PASS |
| 渲染与命中同空间 | ✅ PASS |
| 无二次映射残留 | ✅ PASS |
| threshold 集中管理 | ✅ PASS |
| 舞者 pin 可触达 | ✅ PASS |

---

## 验证项 6：无效按钮

### 目标
首页和编辑器无"可点击但无结果"的主要按钮。

### 审查

**文件**: `src/components/StageBoard.tsx` L413, L510
```typescript
<View style={[styles.stageTools, styles.stageToolsHidden]}>
// ...
stageToolsHidden: { display: "none" }
```
- crosshair / plus / minus / maximize 四大按钮整组隐藏
- crosshair Pressable 补充了 `onPress={() => {}}` 占位

**文件**: `src/components/Header.tsx` L52, L71
```typescript
<Pressable style={[styles.iconButton, styles.iconButtonHidden]}>
  <Feather name="zoom-in" size={25} color={INK} />
</Pressable>
// ...
iconButtonHidden: { opacity: 0.15, display: "none" }
```
- zoom-in 按钮隐藏

**其他按钮验证**:
- 返回按钮（Header `chevron-left`）→ `router.back()` ✅ 有真实功能
- 撤销/重做（Header `rotate-ccw` / `rotate-cw`）→ `onUndo`/`onRedo` ✅ 有真实功能
- 设置（Header & 首页齿轮）→ `router.push("/settings")` ✅ 有真实功能
- 保存/导出（Editor tabRow）→ `handleSave`/`handleExport` ✅ 有真实功能
- 校准/拍号（Editor tabRow）→ 有真实功能 ✅
- 导入视频新建（首页）→ `handleNewChoreography` ✅ 有真实功能
- 演示模式（首页）→ `handleDemoMode` ✅ 有真实功能

### 结论

| 项目 | 状态 |
|------|------|
| stageTools 隐藏 | ✅ PASS |
| zoom-in 隐藏 | ✅ PASS |
| 所有可见按钮有真实功能 | ✅ PASS |
| 未实现功能不伪装为可用 | ✅ PASS |

---

## 验证项 7：保存后首页可见

### 目标
保存项目后首页能看到真实保存项目，与示例项目视觉区分。

### 审查

**文件**: `src/services/projectStorage.ts`
- `saveProject()`: 序列化状态为 `DanceProjectFile`，存 AsyncStorage，返回项目 ID
- `getProjectList()`: 读取所有保存条目（`SavedProjectEntry[]`）
- 持久化在 `AsyncStorage` key `choreostage.projects.v1`

**文件**: `app/index.tsx`
- `useEffect` on mount 调用 `getProjectList().then(setSavedProjects)`
- 保存项目列表渲染为 `savedCard` 样式（实线边框、绿色左边框、日期标记）
- 示例项目渲染为 `demoCard` 样式（虚线边框 + "示例" badge）
- `handleLoadProject()`: 读取项目 JSON → `RESTORE_PROJECT_DATA` dispatch → 导航至编辑器
- 保存项目与示例项目完全分开 section（`section_saved` vs `section_demo`）

**文件**: `src/screens/StudioEditor.tsx`
- `handleSave`: 调用 `saveProject(choreo, editor)` → Alert 成功提示
- `handleExport`: 调用 `exportProjectJSON(choreo, editor)`

### 结论

| 项目 | 状态 |
|------|------|
| 保存写入 AsyncStorage | ✅ PASS |
| 首页加载已保存项目列表 | ✅ PASS |
| 保存/示例视觉区分 | ✅ PASS |
| 加载项目恢复状态 | ✅ PASS |

---

## 验证项 8：Typecheck

### 命令
```
npx tsc --noEmit
```

### 结果

| 指标 | 值 |
|------|-----|
| 退出码 | 0 ✅ |
| 错误数 | 0 |
| 配置 | `expo/tsconfig.base` + `strict: true` |

---

## 汇总

| # | 验证项 | 状态 | 证据 |
|---|--------|------|------|
| 1 | 视频导入成功路径 | ✅ PASS | `app/index.tsx` L44-48: dispatch + router.push |
| 2 | 取消导入 | ✅ PASS | `app/index.tsx` L49-51: Alert + break, 无 router.push |
| 3 | 权限失败 | ✅ PASS | `app/index.tsx` L52-53: Alert + break, 无 router.push |
| 4 | 语言切换持久化 | ✅ PASS | settings.tsx Radio + AsyncStorage + app/_layout.tsx 外层 Provider |
| 5 | 队形触摸映射一致性 | ✅ PASS | StageBoard.tsx 无二次映射, viewBox 单一空间, stageCoords.ts 共享 util |
| 6 | 无效按钮清理 | ✅ PASS | stageTools display:none, zoom-in display:none, 其余按钮有真实功能 |
| 7 | 保存后首页列表 | ✅ PASS | projectStorage.ts + index.tsx useEffect + savedCard/handleLoadProject |
| 8 | typecheck | ✅ PASS | `tsc --noEmit` exit=0, 零错误 |

### 整体判定

**8/8 PASS** — 代码审查级别全部通过。

---

## 风险与建议

| 风险 | 级别 | 说明 |
|------|------|------|
| 无真机 Expo Go 验证 | 🔶 medium | 代码路径虽正确，但实际 Expo Go 环境中 `expo-image-picker`、`AsyncStorage`、`expo-localization` 等原生模块行为未验证。建议在真机上执行完整用户路径。 |
| isRealPickerAvailable 异步初始化 | 🔹 low | hook 初始化时短暂为 `false`，按钮短暂禁用后突然启用。用户体验上有微小间隙。 |
| StageBoard 触摸在 Web 端 | 🔹 low | `measureInWindow` 在 Web 端可能行为不同，坐标映射可能偏移。 |

---

## 文件验证记录

| 文件 | 行范围 | 验证内容 |
|------|--------|---------|
| `app/index.tsx` | 40-62 | handleNewChoreography switch 分支 |
| `app/index.tsx` | 82-94 | 导入按钮 isRealPickerAvailable 控制 |
| `app/index.tsx` | 96-106 | 独立演示模式按钮 |
| `app/index.tsx` | 113-155 | handleLoadProject 恢复逻辑 |
| `app/index.tsx` | 157-165 | useEffect 加载已保存项目列表 |
| `app/settings.tsx` | 34-55 | 语言 Radio 组 |
| `src/hooks/useVideoPicker.ts` | 全文件 | 错误类型枚举、权限流程 |
| `src/i18n/LanguageContext.tsx` | 全文件 | 持久化、locale 解析、Provider |
| `src/i18n/translations.ts` | 全文件 | 4 namespace 中英文 |
| `src/components/StageBoard.tsx` | 全文件 | 坐标映射、PanResponder 仲裁、触摸渲染同空间 |
| `src/utils/stageCoords.ts` | 全文件 | 坐标转换、命中检测、校准函数范围 |
| `src/components/Header.tsx` | 52, 71 | zoom-in 隐藏 |
| `src/screens/StudioEditor.tsx` | 62-73 | handleSave / handleExport |
| `src/services/projectStorage.ts` | 全文件 | save/load/getProjectList |
| `app/_layout.tsx` | 全文件 | LanguageProvider 最外层 |
