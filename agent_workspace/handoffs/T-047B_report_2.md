# T-047B 最终报告 — 第 2 次退回（MediaPipe 动态 import + 播放状态修复）

**Task ID**: T-047B  
**Title**: Phase 5 运行时缺陷统一修复（退回重做）  
**Status**: ✅ done  
**Date**: 2026-06-18  
**Assigned To**: Committer  
**Retry**: 2

---

## 1. 提交摘要

```
fix: 修复 MediaPipe webpackIgnore 导致模块解析失败及识别时视频播放问题

- 删除 MediaPipeWebDirect.ts 的 webpackIgnore，改为普通动态 import
  使 Expo/Metro 可正确打包 @mediapipe/tasks-vision
- 新增 EditorContext.SET_PLAYING action，精确控制播放状态
- VideoPanel.handleEnd 改用 SET_PLAYING(false) 防反向切换
- VideoPanel.handleTimeUpdate 加入 Math.min(time, duration) clamp
- CV 按钮 onPress 先暂停视频再触发识别

Tester: 8/8 ✅ · Quality Gate: 14/14 ✅
```

---

## 2. 修改文件列表

### 本轮（第 2 次退回）修改

| # | 文件 | 变更说明 |
|---|------|---------|
| 1 | `src/cv/demo/MediaPipeWebDirect.ts` | 删除 `/* webpackIgnore: true */` → 普通动态 `import("@mediapipe/tasks-vision")` |
| 2 | `src/state/EditorContext.tsx` | 新增 `SET_PLAYING` action type + reducer case（精确播放状态控制） |
| 3 | `src/components/VideoPanel.tsx` | handleEnd 改 `SET_PLAYING(false)` 替代 `TOGGLE_PLAYING`；handleTimeUpdate 加入 `Math.min(time, duration)` clamp |
| 4 | `src/screens/StudioEditor.tsx` | CV 按钮 onPress 先 `SET_PLAYING(false)` 再触发 CV pipeline |

### 继承（第 1 次退回）修改

| # | 文件 | 变更说明 |
|---|------|---------|
| 5 | `app/index.tsx` | Web 平台使用 `useWebVideoPicker`（浏览器原生 file input） |
| 6 | `src/screens/StudioEditor.tsx` | 新增紫色"开始真实识别"按钮，条件渲染 |
| 7 | `src/state/ChoreographyContext.tsx` | CV pipeline 启动前清空 `dancers`，catch 块不恢复 mock |
| 8 | `src/i18n/translations.ts` | 新增 `start_real_recognition` / `cv_analysis` / `switch_to_demo` 三个翻译键 |

---

## 3. 验收结果汇总

### Tester（第 2 次） — 8/8 PASS ✅

| # | 验收项 | 结果 |
|---|--------|------|
| 1 | `MediaPipeWebDirect.ts` 无 `webpackIgnore` 残留 | ✅ |
| 2 | 动态 import 改为 `await import("@mediapipe/tasks-vision")` | ✅ |
| 3 | `EditorContext.tsx` 有 `SET_PLAYING` action type | ✅ |
| 4 | `EditorContext.tsx` 有 `SET_PLAYING` reducer case | ✅ |
| 5 | `VideoPanel.tsx` handleEnd 用 `SET_PLAYING(false)` | ✅ |
| 6 | `VideoPanel.tsx` handleTimeUpdate 有 clamp | ✅ |
| 7 | `StudioEditor.tsx` CV 按钮先暂停再触发 CV | ✅ |
| 8 | `npm typecheck` 通过 | ✅ |

### Quality Gate（第 2 次） — 14/14 APPROVED ✅

**新增验收（7 项）+ 继承第 1 次（7 项）= 全部通过**

---

## 4. 状态流转记录

| 轮次 | 节点 | 状态 |
|------|------|------|
| R1 | Worker | ✅ |
| R1 | Tester | ✅ 9/9 |
| R1 | Quality Gate | ⚠️ 退回 |
| **R2** | **Worker** | **✅** |
| **R2** | **Tester** | **✅ 8/8** |
| **R2** | **Quality Gate** | **✅ 14/14** |
| **R2** | **Committer** | **✅ done** |

---

## 5. 文件完整性

- ✅ `T-047B_worker_handoff.md`
- ✅ `T-047B_mediapipe_import_and_playback_fix.md`
- ✅ `T-047B_tester_handoff.md`
- ✅ `T-047B_tester_2_handoff.md`
- ✅ `T-047B_quality_gate_handoff.md`
- ✅ `T-047B_quality_gate_2_handoff.md`
- ✅ `T-047B_report.md`
- ✅ `T-047B_report_2.md`（本文件）
- ✅ TASKS.yaml: `status=done`, `current_node=done`
