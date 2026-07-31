# LOG

## 2026-07-31 T-108 Session 4 A1 final gate

- Confirmed the three prerequisite Codex tasks returned `DONE` and the required
  commit messages are in `git log`.
- Wrote the five-fixture, two-aspect physical-iPhone acceptance table and the
  T-109 privacy, identity, media, performance, heat, persistence, and
  interruption procedure.
- Ran the complete Windows regression set; all eight code/test commands exited
  0.
- Resolved Expo public config and confirmed the Media Library plugin, both iOS
  permission strings, bundle identifier, and EAS project ID.
- Resolved iOS module autolinking and confirmed `choreo-video-focus`,
  `ChoreoVideoFocus`, and `ChoreoVideoFocusModule`.
- Confirmed EAS CLI availability and the non-simulator development profile.
- Recorded only Windows/EAS-input readiness. Did not run a signed build or
  claim Swift compilation, iPhone runtime, privacy, media quality, audio sync,
  memory, heat, Photos, Files, reopen, or interruption acceptance.

## 2026-06-22 T-090 Web marker right-click hotfix
- Registered T-090 in `agent_workspace/tasks/TASKS.yaml`.
- Fixed Web progress-bar marker creation by binding a native `contextmenu` listener to the progress hit area.
- Added clientX-to-track marker time mapping and tests.
- Enlarged the progress hit area without changing the visual track thickness.
- Replaced raw Docker `Failed to fetch` display with a local service startup hint.
- Verification: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, `rtk proxy git diff --check` exit 0.

## 2026-06-22 T-086 ~ T-089 timeline marker batch AI
- Registered T-086 through T-089 in `agent_workspace/tasks/TASKS.yaml`.
- Added persisted formation marker state, project serialization, and helper tests.
- Added Web progress-bar marker rendering and right-click creation.
- Added sequential Docker AI batch generation for markers.
- Added marker draft review status in the formation workflow.
- Verification: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, `rtk proxy git diff --check` exit 0.

## 2026-06-22 T-082 ~ T-085 Web productization
- Registered T-082 through T-085 in `agent_workspace/tasks/TASKS.yaml`.
- Added task cards and worker handoffs for Web operation flow, calibration UX, recognition evaluation scoring, and Native direction evaluation.
- Updated `src/screens/StudioEditor.web.tsx` with workflow status, save status, clearer timeline summary, improved layout balance, and calibration quality handling.
- Updated `src/components/AIAssistPanel.tsx` so confirming AI candidates clears pending state and collapses the AI panel.
- Added `src/utils/calibrationQuality.ts` plus `tests/calibrationQuality.test.ts`.
- Extended `src/cv/recognitionEvaluation.ts` with run-record evaluation and added `tests/recognitionEvaluationRun.test.ts`.
- Added `docs/recognition-evaluation-runs.example.json`, `docs/recognition-evaluation-runbook.md`, and `docs/native-direction-evaluation.md`.

## 2026-06-22 T-081 Docker AI recognition convergence
- Registered T-081 in `agent_workspace/tasks/TASKS.yaml` and added `agent_workspace/tasks/T-081.md`.
- Kept Docker YOLO Pose as the Web AI priority engine and MediaPipe as explicit fallback.
- Fixed calibrated out-of-bounds candidate handling so multiple raw detections are not collapsed into the same stage corner and rejected as duplicates.
- Added AI Inspector copy for Docker-first recognition and calibration-projection instability guidance.
- Added Docker build fallback docs for Docker Hub `python:3.12-slim` pull/auth timeout cases.
- Verification: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, `rtk proxy git diff --check` exit 0.
- Local service checks for `localhost:8082` and `localhost:8787` were unreachable at final pass; restart Expo Web and Docker service before the next manual browser regression.

## 2026-06-20 T-071 ~ T-076 recognition convergence
- Added/accepted task cards and worker handoffs for T-071 through T-076.
- Quality Gate scope: four-point video calibration, AI candidate debug metadata, expectedPeople quality display, candidate guardrails, recognition evaluation scaffold, and current UI-yield performance handling.
- Resolved duplicate evaluation logic by keeping `src/cv/recognitionEvaluation.ts` canonical and making `src/utils/recognitionEvaluation.ts` a deprecated re-export.
- Normalized `docs/recognition-evaluation-config.json` to a 3-video x 5-frame template; real video paths and manual labels still need to be filled during T-079.
- Verification: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, `git diff --check` no whitespace errors, localhost web HTTP check returned 200.
- Manual video regression was not completed in this pass because the repo has no local dance video assets; keep it as T-078/T-079 work with real sample media.

## 2026-06-15 T-010 工程骨架
- 选择根目录 Expo / React Native 作为移动端工程技术基线。

## 2026-06-16 第二批任务 — 全批次闭环

| 任务 | 状态 | 核心产出 |
|------|------|---------|
| T-011 组件架构拆分 | ✅ done | 单体 App.tsx → 8 组件 + theme + screen |
| T-012 类型系统与数据模型 | ✅ done | src/types/ + src/data/ 分离 |
| T-013 状态管理基础 | ✅ done | React Context + useReducer 替代 11 useState |
| T-014 路径编辑引擎 | ✅ done | 五种编辑模式 + PanResponder + 路径插值 |
| T-015 导航与多屏架构 | ✅ done | expo-router 文件路由 + 首页骨架 |

## 变更统计

**新建文件：22 个**
- T-011: src/constants/theme.ts + 8 组件 + 1 screen（10 个）
- T-012: src/types/（3 个）+ src/data/（1 个）= 4 个
- T-013: src/state/（4 个）
- T-014: src/utils/（2 个）
- T-015: app/（3 个）

**修改文件：15 个**
- App.tsx, package.json, app.json, src/choreography.ts
- StudioEditor.tsx, StageBoard.tsx, + 各组件

## 质量
- 所有任务 typecheck EXIT=0 + Expo web EXIT=0 双重确认
- 零新增 npm 依赖（除 T-015 expo-router 为任务必需）
- 全批次 30 AC 全部通过

## 2026-06-16 T-001 ~ T-009 任务卡补回

- 当前项目只保留了 T-010 ~ T-015，缺少 T-001 ~ T-009。
- 按当前代码和任务状态补回 9 张产品基础任务卡，作为非技术用户分发任务的前置说明。
- 新增任务卡：T-001 产品目标与 MVP 边界、T-002 用户流程、T-003 信息架构、T-004 视频导入需求、T-005 自动识别边界、T-006 舞台坐标、T-007 手动修正、T-008 保存导出、T-009 MVP 验收与分发规则。
- T-001 ~ T-009 状态设为 todo，current_node=orchestrator。
- T-010 ~ T-015 保持 done，不回滚 DeepSeek 已完成的代码和 handoff。

## 2026-06-16 T-016 ~ T-020 任务卡补充

- 新增后续产品功能实现任务：T-016 视频导入与播放器、T-017 自动识别结果接入、T-018 舞台校准与二维映射、T-019 保存导入导出、T-020 端到端 MVP 验收。
- T-016 ~ T-020 状态设为 todo，current_node=orchestrator。
- T-016 ~ T-020 依赖 T-001 ~ T-009 的产品规格任务和 T-010 ~ T-015 的工程基础，不应越过依赖直接实现。

## 2026-06-17 T-021 ~ T-026 任务卡补充

- 根据用户 Expo Go 真实测试反馈，新增 P0 产品体验修正批次。
- 新增任务卡：
  - T-021 新建作品与视频导入真实闭环
  - T-022 中文界面与语言设置
  - T-023 队形编排触摸映射与路径编辑修复
  - T-024 无效按钮清理与首页信息架构修正
  - T-025 Expo Go P0 回归验收
  - T-026 GitHub 协作与上云发布说明
- 当前仓库已推送到 GitHub：`https://github.com/Xjoufs/choreo`
- 本批任务要求优先修真实用户主路径，避免继续扩大 demo-only 交互。
