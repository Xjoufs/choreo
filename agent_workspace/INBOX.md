# INBOX

## 2026-07-27 External AI execution workflow

- Codex is responsible for publishing bounded task packets, maintaining
  governance state, independently rerunning checks, and issuing audit verdicts.
- External AI performs product implementation and writes Worker handoffs.
- Codex does not repair product code during audit; rejected work returns to an
  external Worker through a revision packet.
- T-108 Revision 04 was directly completed by Codex after explicit user
  authorization and is routed to Tester. Native Swift/iPhone evidence remains
  deferred to T-109.

## 2026-07-19 Independent iOS focused-person video feature

- Add a separate iOS tool: import a multi-person video, tap the customer, follow that person, mosaic every other face, and export locally.
- This feature is not part of formation analysis and must not use Formation, FormationMarker, ChoreographyContext, projectStorage, or .dance persistence.
- Use Apple Vision 2D, AVFoundation, and Core Image entirely on-device.
- Input is limited to 10 minutes and 4K; output offers source ratio or 9:16 with a 2560-pixel maximum long edge.
- Target loss holds the last crop without zooming out or guessing another person; unresolved identity/privacy intervals require manual reselection before export.

## 2026-07-18 iPhone visual redesign approval

- The user rejected the first cream/blue pass as unattractive and approved a dark iOS media-studio direction inspired by mature open-source interaction projects.
- Use the Midnight Theatre palette, make the stage canvas the product identity, keep one primary import action, and turn the editor into a compact media/stage/timeline flow.
- Remove marketing-style explainer cards, English eyebrow labels, duplicate examples, stacked warning banners, and any scoring/debug product controls.
- No new visual dependency, no recognition changes, no iPad-specific work, and no App Store/EAS action in this pass.
- The Worker revision is implemented and routed to Tester; T-104 remains the physical-device and paired-engine evidence gate.

## 2026-07-18 iPhone end-user frontend clarification

- The user chose to stop treating Web as a product and prioritize the actual iPhone application; iPad remains a possible later extension.
- Build the customer flow: project home, video import, automatic analysis, formation review/editing, and save/export.
- Do not add an internal engine scoring page to the product UI.
- Windows rendering is only for layout inspection and cannot supply T-104 native evidence.
- T-105 received successful Tester evidence, but that first visual pass has been superseded by the approved visual redesign; native device acceptance remains outside this inbox item.

## 2026-07-17 T-104 partial external assets received

- Received eight external clips and a user description file; raw media remains outside Git.
- Five clips qualify for controlled preliminary evaluation; the edge-bystander, ten-person, and moving-camera/bystander clips are stress-only after contact-sheet review.
- Annotation preparation can proceed, but five additional controlled clips, four required coverage categories, and all detailed human labels remain outstanding.
- Apple Developer enrollment is under review; resume `device:create` only after Apple exposes an active Team ID.
- Do not mark T-104 done or select a default engine from this partial batch.

## 2026-07-17 Native Pose dual-engine integration (local work complete)

- T-099 through T-103 have completed local implementation and verification.
- Remaining evidence request is T-104 only: provide ten external fixed-camera videos plus CVAT-compatible annotations and access to a physical iOS development build/device.
- Do not select a default engine or change production-facing claims until T-104 produces complete paired quality, runtime, memory, and energy evidence.

## 2026-07-17 Native Pose dual-engine integration (registered)

- Request: preserve the existing editor and integrate Apple Vision 2D plus MediaPipe behind one native pose contract.
- Required behavior: native-owned track identity, explicit review states, quality-first ten-video evaluation, and `.dance` compatibility.
- Routing: T-099 through T-104 are now registered; external videos are not committed and physical-device evidence is tracked separately in T-104.

这里用于记录用户的新想法。

所有新想法先进入 INBOX，不要直接打乱 `tasks/TASKS.yaml`。

## 2026-06-19 产品转向（已执行）

用户要求停止 T-047J 之后的 CV 识别优化，将产品方向调整为 AI 团舞扒谱编辑器。
核心变化：
- 从轨迹/路线图 → ArrangeUs 式关键队形序列
- 手动模式必须完整可用，AI 只是加速器
- 学生端不进入 MVP 核心

执行：T-048 产品转向 PRD 已完成。
新任务链 T-049~T-059 已注册。
PRD 见 `agent_workspace/runs/T-048-product-pivot-PRD.md`

## 2026-06-16 下一批任务（已确认并写入 TASKS.yaml）

用户要求设计 T-010 之后的下一个任务批次，并直接编排推行。

拆分方案：
- T-011 组件架构拆分（将单体 App.tsx 拆为独立组件文件）
- T-012 类型系统与数据模型（类型集中、数据与类型分离）
- T-013 状态管理基础（React Context + 自定义 hook）
- T-014 路径编辑引擎（五种编辑模式的实际逻辑实现）
- T-015 导航与多屏架构（expo-router、首页 + 编辑器双屏）

已确认写入 tasks/TASKS.yaml。

## 2026-06-16 补回 T-001 ~ T-009

用户指出 T-001 ~ T-009 任务卡缺失，要求根据当前项目状态补写。

处理原则：
- 不回滚 T-010 ~ T-015。
- T-001 ~ T-009 作为产品基础和分发依据，不冒充已完成代码任务。
- 后续从 T-001 开始补齐产品边界、流程、规格和验收计划。

## 2026-06-16 补充 T-016 ~ T-020

用户要求给出 T-016 ~ T-020 任务卡。

处理原则：
- T-016 ~ T-020 作为产品功能实现和 MVP 验收批次。
- 不回滚 T-010 ~ T-015。
- 不绕过 T-001 ~ T-009 的产品规格依赖。

## 2026-06-17 Expo Go P0 反馈与 GitHub 协作

用户在手机端 Expo Go 测试后反馈：
- 新建作品无法可靠导入新视频。
- 很多按钮没有实际功能。
- 页面英文过多，需要设置里的语言自动切换。
- 队形编排触摸映射错位，手指位置和路线变化位置不一致。
- 项目已推送到 GitHub：`https://github.com/Xjoufs/choreo`

处理原则：
- 新批次任务优先修真实用户主路径，不做大规模重设计。
- mock/demo 入口必须和真实导入入口分开。
- 所有可点击控件要么真实可用，要么隐藏/禁用。
- 队形触摸修复要以 Expo Go 真实设备回归为准。
