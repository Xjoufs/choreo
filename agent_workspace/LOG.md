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

## 2026-07-29 T-108 Task 6 Quality Gate approval

- Accepted Tester 04 access-control and decoy evidence.
- Approved only the crop/compositor/preview substage.
- Kept T-108 open and routed to Orchestrator for native 2K export design.

## 2026-07-29 T-108 Revision 07 pre-audit

- Inspected the actual access-level change, checker condition, and destructive
  mutation.
- Fresh domain, mutation, readiness, and typecheck commands all exit 0.
- Routed the narrow correction to an independent Tester.

## 2026-07-29 T-108 Revision 06 Quality Gate rejection

- Independently reran all four commands; all exit 0 and readiness is 22/22.
- Rejected the preview substage because a private manifest-store method is
  called cross-file by the native module.
- Published a four-file Revision 07 limited to access control, checker,
  mutation test, and Worker handoff.

## 2026-07-28 T-108 Tester 03 success

- Accepted the structured Tester `success -> quality_gate` handoff.
- Verified its YAML route and non-empty evidence.
- Recorded the boundary between accepted preview regression evidence and the
  still-unimplemented remainder of T-108.

## 2026-07-28 T-108 Revision 06 pre-audit and Tester 03

- Confirmed the native decoded-time checker now examines one guard window.
- Confirmed the nested unrelated finiteness decoy is executable.
- Fresh mutation and readiness commands pass; published Tester packet 03.

## 2026-07-28 T-108 Tester 02 rejection and Revision 06

- Accepted the Tester 02 actual-time guard scope bypass.
- Recorded the reproduction in `audits/T-108-tester-02-audit.md`.
- Published a narrow Revision 06 restricted to one checker guard extraction,
  one decoy mutation, and the Worker handoff.

## 2026-07-28 T-108 Revision 05 pre-audit and Tester 02

- Inspected the Revision 05 handoff and expanded mutation matrix.
- Independently reran domain tests, native mutation tests, readiness, and
  typecheck; all exit 0 and readiness reports 22/22.
- Published a second independent Tester packet before Quality Gate review.

## 2026-07-28 T-108 Tester rejection and Revision 05

- Accepted the independent Tester `failed -> worker` result.
- Confirmed green commands and 22/22 readiness do not satisfy Revision 04's
  explicit per-requirement mutation requirement.
- Recorded the missing mutation groups in
  `audits/T-108-tester-01-audit.md`.
- Published `dispatches/T-108-revision-05.md`, limited to the two checker files
  and Worker handoff.

## 2026-07-28 T-108 Tester packet 01 published

- Published a read-only independent verification packet for Revision 04.
- Limited Tester writes to `handoffs/T-108-tester.yaml`.
- Required fresh domain tests, mutation tests, readiness checks, typecheck,
  structured handoff validation, and explicit Windows/iPhone evidence bounds.

## 2026-07-28 T-108 Revision 04 direct completion

- Rechecked the external delivery and confirmed Task 6 mutation coverage and
  the Worker handoff were still missing.
- After explicit user authorization, Codex directly added the missing
  destructive fixtures and strengthened the four Task 6 readiness checks.
- All four required Windows commands exit 0; native readiness reports 22/22.
- Created `handoffs/T-108-worker.yaml` and routed T-108 to Tester.
- Swift compilation and iPhone runtime remain unverified.

## 2026-07-28 T-108 Revision 04 blocked

- Confirmed both checker files are unchanged and all four required Task 6 IDs
  are absent.
- Confirmed the Worker handoff is missing for the fifth T-108 attempt.
- Fresh product tests and typecheck pass; native commands remain legacy Task 4
  evidence only.
- Stopped the repetitive revision loop and routed T-108 to Watchdog.
- No product or test implementation was changed by Quality Gate.

## 2026-07-28 T-108 revision 03 Quality Gate rejection

- Accepted the completed preview bridge request/response tests.
- Fresh video-focus tests, old native checks, and typecheck all exit 0.
- Rejected the delivery because the readiness script and mutation suite were
  unchanged and still provide no Task 6 evidence.
- The Worker handoff is missing for the fourth T-108 attempt.
- Published `dispatches/T-108-revision-04.md`, limited to the two checker files
  and handoff. Product and bridge-test files are frozen.

## 2026-07-28 T-108 revision 02 Quality Gate rejection

- Confirmed the remaining product-source corrections for job IDs, actual time,
  privacy distance, and compositor dimensions.
- A fake-module probe now rejects `../bad` before native with call count zero.
- The bridge test file, readiness checker, mutation suite, and Worker handoff
  were not changed.
- Fresh verification reproduces the same `test:video-focus` failure, while the
  native report still ends at Task 4 and provides no Task 6 evidence.
- Published `dispatches/T-108-revision-03.md`, limited to tests, checker,
  mutations, and handoff. Product source is frozen.

## 2026-07-28 T-108 revision 01 Quality Gate rejection

- Confirmed that the external Worker partially implemented Revision 01 despite
  omitting the required handoff.
- Accepted the corrected crop geometry and major compositor/source/atomic
  changes after a fresh pixel-ratio probe.
- `test:video-focus` fails on the obsolete negative-time assertion; native
  checks pass only because they still do not evaluate Task 6 sources.
- An independent fake-module probe confirmed that `../bad` reaches native as a
  job ID.
- Static review found requested-time return, unchecked actual-time conversion,
  unbounded stale nearest masks, and missing compositor output-dimension
  validation.
- Published `dispatches/T-108-revision-02.md`; no product code was modified by
  Quality Gate.

## 2026-07-28 T-108 subtask 01 Quality Gate rejection

- Interpreted the user's `1` as external Worker completion and audited the
  bounded crop/compositor/preview packet.
- The required Worker handoff is absent.
- Independent tests found two passing commands and two failing native
  readiness commands.
- A direct geometry probe proved the source-ratio crop is wrong in pixel space;
  a fake-module probe proved malformed preview requests and responses pass
  through the TypeScript wrapper.
- Static review found exact-time-only face masks, top-left/Core Image coordinate
  mismatch, lost-sample preview failure, non-atomic replacement, and missing
  Task 6 mutation checks.
- Published `dispatches/T-108-revision-01.md`; Quality Gate changed governance
  files only.

## 2026-07-27 T-107 closeout and T-108 subtask 01 dispatch

- No T-107 Committer handoff was supplied, so the user's `1` was treated as
  authorization to continue the previously offered no-Git closeout.
- Wrote the T-107 Committer summary without running Git write commands.
- Marked T-107 done and published `dispatches/T-108-01.md`.
- T-108 subtask 01 covers crop planning and single-frame preview only; export
  and UI remain deferred.

## 2026-07-27 T-107 revision 03 Quality Gate approval

- Validated the corrected Worker handoff and all five required mutation cases.
- Freshly reran native mutation tests, video-focus domain tests, native static
  checks, typecheck, and scoped diff check; all exited 0.
- Approved T-107 and routed it to `committer` without any Git write action.
- T-108 remains queued; iPhone runtime evidence remains unverified.

## 2026-07-27 T-107 revision 02 partial approval and test rejection

- Confirmed that the tracker product source removes unconditional
  multi-candidate loss and reaches the best/second-best margin.
- Freshly reran all required commands; all exited 0.
- Rejected the revision because four explicitly required regression mutations
  are missing and the Worker handoff references the wrong packet.
- Published `dispatches/T-107-revision-03.md`, limited to the mutation suite and
  handoff. Quality Gate did not modify product code.

## 2026-07-27 T-107 revision 01 unchanged-result rejection

- Interpreted the user's `1` as external Worker completion under the new
  conversation convention.
- Found that the target tracker, mutation suite, and Worker handoff were
  unchanged from the previously rejected result.
- Freshly reran the four required commands; all exit 0 but still validate the
  wrong multi-candidate behavior.
- Published `dispatches/T-107-revision-02.md`; no product code was modified by
  Quality Gate.

## 2026-07-27 T-107 packet 01 Quality Gate rejection

- Parsed the Worker handoff and independently reran all required checks; all
  commands exited 0.
- Rejected the result because the Swift tracker returns
  `identityUncertain` whenever plausible candidate count exceeds one, making
  the best-versus-second-best margin dead on multi-person frames.
- Confirmed the mutation suite enforces the same wrong guard.
- Published `dispatches/T-107-revision-01.md`; no product code was modified by
  Quality Gate.

## 2026-07-27 T-106 closeout and T-107 dispatch

- Wrote the T-106 Committer closeout without running commit, push, or any Git
  write command.
- Marked T-106 done after its approved Worker and Quality Gate handoffs.
- Published `dispatches/T-107-01.md` and moved T-107 to `doing` / `worker`.
- The T-107 packet preserves the existing implementation as a baseline but
  requires external verification and correction, including a reachable
  best-versus-second-best identity ambiguity gate.

## 2026-07-27 T-106 revision 03 Quality Gate approval

- Parsed the corrected Worker handoff successfully with `js-yaml`.
- Freshly reran video-focus tests, native mutation tests, native static checks,
  and typecheck; all exited 0.
- Approved T-106 and routed it to `committer` without performing any Git write
  action.
- T-107 remains queued until protocol closeout; iOS runtime evidence remains
  unverified.

## 2026-07-27 T-106 revision 02 handoff rejection

- Confirmed that all five prior technical findings are resolved.
- Independently reran video-focus tests, native mutation tests, native static
  checks, typecheck, and scoped diff check; all exited 0.
- `js-yaml` could not parse `handoffs/T-106-worker.yaml` because Markdown
  content was written outside YAML scalar fields.
- Published `dispatches/T-106-revision-03.md`, limited to correcting the
  handoff file. No product code was modified by Quality Gate.

## 2026-07-27 T-106 revision 01 Quality Gate rejection

- Read the Worker handoff, actual wrapper, tests, checker, mutation suite, and
  Swift module boundary.
- Independently reran all four required commands and scoped diff check; all
  exited 0.
- Rejected the revision because green checks omit required available-module
  paths and the wrapper calls native `cancelJob` with the wrong argument shape.
- Also recorded the missing typed `onProgress` subscription, missing
  per-operation checker mutations, and unsafe review-state coercion.
- Published `dispatches/T-106-revision-02.md`; no product code was modified by
  Quality Gate.

## 2026-07-27 External AI controller migration and T-106 audit

- Added the canonical external-AI workflow, dispatch templates, and audit
  templates while retaining the existing six roles and status vocabulary.
- Codex is now limited to task publication, governance updates, independent
  verification, and audit verdicts for product work.
- Independently ran `test:video-focus`,
  `test:video-focus-native-check`, `check:video-focus-native`, and `typecheck`;
  all exited 0.
- Rejected T-106 because its task card requires
  `src/native/ChoreoVideoFocus.ts`, which is absent from the current worktree.
- Published `dispatches/T-106-revision-01.md`; T-106 stays at
  `doing` / `worker`, while T-107 remains queued behind it.
- No product implementation file was changed during the migration or audit.

## 2026-07-19 T-106 independent focused-video Worker start
- Registered T-106 through T-109 as an independent focused-person video feature chain, separate from formation analysis and T-105 visual redesign.
- T-104 remains the formation-engine device gate at `todo` / `human`; T-109 is the separate focused-video device gate at `todo` / `human`.
- T-106 is the only newly introduced `doing` task; T-107 through T-109 remain queued behind the explicit dependency chain.

## 2026-07-18 T-105 Midnight Theatre Worker handoff
- Added a shared dark visual system and reusable stage artwork, then rebuilt the home around one stage-led video-import action and visual project covers.
- Compact editor navigation now keeps save at the top level, places import/export in one project menu, and presents analysis/review through one status capsule plus contextual surfaces.
- Formation stage, selected dancer treatment, Chinese stage orientation, and timeline cards now share the dark film-strip hierarchy; existing gestures and data handlers remain unchanged.
- Fresh 390 x 844 browser evidence: viewport width 390, document width 390, import visible above the fold, no page errors, no scoring/benchmark text, no English eyebrow labels, and no large Windows notice.
- Verification exited 0: `npm.cmd run typecheck`, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:native-evaluation-config`, `npm.cmd run test:ios-native-check`, and `npm.cmd run check:ios-native`.
- Routed T-105 to `review` / `tester`; T-104 remains `todo` / `human`.

## 2026-07-18 T-105 visual quality rejection and Worker retry
- User rejected the first light cream/blue frontend after Tester success and approved the Midnight Theatre iOS media-studio specification.
- Returned T-105 from `review` / `quality_gate` to `doing` / `worker`; incremented retry count to 1.
- Scope is visual presentation only: preserve video import, native automatic analysis, explicit review, formation editing, project persistence, and `.dance` behavior.
- T-104 remains `todo` / `human`; no Windows result will be recorded as iOS runtime evidence.

## 2026-07-18 T-105 Tester success
- Tester independently reran type, recognition, evaluation-config, and iOS static readiness checks; all exited 0.
- Tester confirmed native video import routes directly to the automatic-analysis editor path and found no internal scoring route or scoring UI.
- The 390 x 844 evidence remains explicitly limited to shared Windows layout; no native iOS execution claim was made.
- Routed T-105 to `review` / `quality_gate`; T-104 remains `todo` / `human`.

## 2026-07-18 T-105 iPhone frontend Worker handoff
- Rebuilt the project home for iPhone users and connected successful native video selection directly to the existing automatic-analysis editor path.
- Reorganized editor navigation and project actions for portrait width, added explicit video/analysis/review/export progress, localized user-visible analysis and review states, and removed iOS debug surfaces.
- Disabled duplicate stack headers on home/editor and verified the shared home layout at 390 x 844 without document-width overflow.
- Verification passed: `npm.cmd run typecheck`, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:native-evaluation-config`, `npm.cmd run test:ios-native-check`, `npm.cmd run check:ios-native`, and `git diff --check`.
- Routed T-105 to `review` / `tester`; T-104 remains `todo` / `human` for physical-device and paired-engine evidence.

## 2026-07-18 T-105 direction correction
- User clarified that the requested frontend is the customer-facing iPhone application, not an internal engine evaluation or scoring screen.
- Removed the mistaken scoring route, fixtures, rating contract, storage, tests, and workflow handoff before continuing.
- Retained the iPhone-only product decision and returned T-105 to `doing` / `worker` for the real project-to-editor journey.
- T-104 remains untouched as the external real-video and physical-device evidence gate.

## 2026-07-17 T-104 preliminary asset intake
- Inventoried eight external MP4 clips at 1920x1080/30fps with durations from 5.02 to 14.42 seconds.
- Completed local contact-sheet review and classified five clips as controlled core candidates and three clips as stress-only evidence.
- Reclassified `case1.mp4` as stress-only after confirming partial non-target people at both frame edges.
- Added a sanitized pre-evaluation manifest, annotation worklist, ignored local path mapping, and focused manifest validation.
- Strict YAML validation removed duplicate historical `retry_count: 0` keys from T-021 and T-024 while preserving their handoff-backed retry count of 1.
- Preserved the official ten-case gate: five additional controlled clips, four required coverage categories, all human labels, paired native runs, and physical-device evidence remain outstanding.
- Apple Developer enrollment is still under review; no device build, engine decision, or production claim was recorded.

## 2026-07-17 T-099~T-103 native dual-engine implementation
- Unified Swift/TypeScript pose output around explicit string track IDs, tracking states, confidence, corner bbox, foot point, keypoint score, identity breaks, and review flags.
- Added Apple Vision 2D and MediaPipe 0.10.14 detector adapters behind one Expo module, with VNTrackObjectRequest tracking and local/global ambiguity rejection.
- Reworked formation analysis to preserve native identity, surface unassigned replacement tracks for manual binding, and keep formation plus transition review states explicit.
- Added preview-before-replace UI, atomic formation undo/redo metadata, real mobile `.dance` import/export/share, and backward-compatible project migration.
- Added a ten-case external-media manifest, strict paired-evidence evaluator, one-to-one timestamp matching, and quality-first selection without a composite score.
- Downgraded Web/Docker recognition to an opt-in regression path and retained its adapters/tests.
- Verification: `npm.cmd run typecheck`, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:native-evaluation-config`, `npm.cmd run test:ios-native-check`, and `npm.cmd run check:ios-native` all exit 0.
- T-104 remains pending external videos, Xcode performance/energy evidence, and physical-device upload/analyze/review/save/reopen acceptance.

## 2026-07-17 T-099~T-104 native dual-engine baseline registration
- Audited the current branch and preserved the existing uncommitted native implementation as the integration baseline.
- Registered T-099 through T-104 in `agent_workspace/tasks/TASKS.yaml` with the canonical six-role vocabulary.
- Separated implementable code and documentation work from the external ten-video and physical-device acceptance evidence.
- Active implementation starts at T-099; T-104 remains a human/evidence gate.

## 2026-06-22 Six-role Reasonix subagent skills configured
- Created 6 project-scope subagent skills at `.reasonix/skills/`: orchestrator, worker, tester, quality-gate, committer, watchdog.
- Each skill is Protocol-compliant: role boundaries, handoff format, route events, blocked rules, evidence requirements.
- Updated `agent_workspace/STATE.md` with the new configuration.
- Verified: `ls .reasonix/skills/` shows all 6 directories (committer, orchestrator, quality-gate, tester, watchdog, worker).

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
