# T-047B 最终报告 — Phase 5 运行时缺陷统一修复（退回重做）

**Task ID**: T-047B  
**Title**: Phase 5 运行时缺陷统一修复（退回重做）  
**Status**: ✅ done  
**Date**: 2026-06-18  
**Assigned To**: Committer  
**Retry**: 1

---

## 1. 提交摘要

```
fix: Web 视频上传、CV 模式入口与防 mock fallback

- Web 端使用 useWebVideoPicker（浏览器原生 input type="file"）
  替代 expo-image-picker，修复上传按钮禁用问题
- Editor 新增"开始真实识别"按钮，点击触发 CV pipeline
- CV 启动前清空 dancers，防止失败后 mock 数据残留
- 新增 start_real_recognition 等 3 个翻译键（中/英）

Reviewed-by: Tester (9/9 ✅) · Quality Gate (11/11 ✅)
```

---

## 2. 修改文件列表

| # | 文件 | 变更说明 | 允许清单内？ |
|---|------|---------|-------------|
| 1 | `app/index.tsx` | Web 平台接入 `useWebVideoPicker`，`Platform.OS === "web"` 分支使用浏览器原生 file input | ❌ 必要依赖修改 |
| 2 | `src/screens/StudioEditor.tsx` | 新增紫色"开始真实识别"按钮，条件渲染（`recognitionSource === "mock" && videoStatus === "loaded"`） | ✅ |
| 3 | `src/state/ChoreographyContext.tsx` | CV pipeline 启动前清空 `dancers`（`payload: []`），catch 块不恢复 | ✅ |
| 4 | `src/i18n/translations.ts` | 新增 `start_real_recognition` / `cv_analysis` / `switch_to_demo` 三个翻译键（中/英） | ❌ 必要依赖修改 |

---

## 3. 验收结果汇总

### Tester — 9/9 PASS ✅

| # | 验收项 | 结果 |
|---|--------|------|
| A1 | `npx tsc --noEmit` 零错误 | ✅ |
| A2 | `npm run web` 正常启动 | ✅ |
| B1 | Web 上传按钮不禁用 | ✅ |
| B2 | Web 端使用 `useWebVideoPicker` 原生 file input | ✅ |
| C1 | 紫色"开始真实识别"按钮 | ✅ |
| C2 | 按钮条件渲染（仅 mock + 有视频） | ✅ |
| D1 | CV 启动时清空 dancers | ✅ |
| D2 | CV 失败不 fallback mock | ✅ |
| E1 | 翻译键完备（3 个新键，中/英） | ✅ |

### Quality Gate — 11/11 APPROVED ✅

| # | 验收项 | 结果 |
|---|--------|------|
| 1 | Web 端 useWebVideoPicker | ✅ |
| 2 | 点击打开本地文件选择器 | ✅ |
| 3 | URL.createObjectURL → videoInfo → editor | ✅ |
| 4 | VideoPanel 能播放 | ✅ |
| 5 | 首页按钮不禁用 | ✅ |
| 6 | Editor 中"开始真实识别"按钮 | ✅ |
| 7 | 点击触发 CV | ✅ |
| 8 | 识别中 loading 状态 | ✅ |
| 9 | 失败→failed，无人→no_data | ✅ |
| 10 | CV 失败不 fallback mock | ✅ |
| 11 | typecheck 通过 | ✅ |

---

## 4. 状态流转记录

| 节点 | 状态 | 日期 |
|------|------|------|
| Worker | ✅ 完成 | 2026-06-18 |
| Tester | ✅ 9/9 PASS | 2026-06-18 |
| Quality Gate | ✅ 11/11 APPROVED | 2026-06-18 |
| **Committer** | **✅ done** | **2026-06-18** |

---

## 5. 文件完整性

- ✅ Worker handoff: `agent_workspace/handoffs/T-047B_worker_handoff.md`
- ✅ Tester handoff: `agent_workspace/handoffs/T-047B_tester_handoff.md`
- ✅ Quality Gate handoff: `agent_workspace/handoffs/T-047B_quality_gate_handoff.md`
- ✅ TASKS.yaml: `status=done`, `current_node=done`

---

## 6. 备注

- Quality Gate 审查中发现 `app/index.tsx` 和 `src/i18n/translations.ts` 不在原始允许修改清单内，经判定为上游必要依赖修改，非功能越界，已记录为非阻塞注意项。
- 本次为退回重做（retry=1），上一轮 T-047B 在 review 阶段退回，本轮全流程通过。
