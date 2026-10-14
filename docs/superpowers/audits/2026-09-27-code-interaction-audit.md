# ChoreoStage 用户交互代码复核

日期：2026-09-27（UTC+08:00）。范围：当前 dirty 工作树；不是已安装 iPhone 二进制。
本轮不修业务代码、不提交、不推送、不构建发布；仅新增审计探针、截图、报告和工作流记录。

## 结论

现有工作流验证 7/7 通过，但 17 个定向场景复现了 14 项交互问题。其中 F03/F12/F13 主要影响旧版或导入分析；F14 只影响 Web 键盘。
最优先处理：未保存工作保护、迟到导入隔离；随后处理视频时间同步、缺失媒体保存、复核状态真实性。
所有结论基于本轮代码/执行结果，历史记忆只用于选取检查方向，不作为本轮验收证据。

## 审查方法与边界

- 从首页、路由、Hook、reducer、存储到原生分析/复核逐段阅读，追踪连续动作而非只检查单个按钮。
- 三个并行复核分别覆盖生命周期、编辑/播放、分析/复核；主审复查关键实现与探针，再独立重跑四组探针。
- 核心完整阅读范围涵盖：首页/项目生命周期、引导控制器、队形编辑器与 Hook、视频面板/播放器、分析 Hook/桥接/CV 四模块、复核呈现/序列/标签、Swift 检测/身份跟踪与状态 reducer。也核查了设置、语言状态和路由。
- 不声称仓库所有历史页面、第三方依赖、每一种事件交错或真实 iPhone 分支均已穷尽。没有主线调用的旧组件问题未混入当前产品缺陷。
- 探针执行原生产组件回调、Hook、reducer、数据转换与播放 effect；React/原生组件/文件系统边界沿用已有测试适配器。
- 本轮浏览器未注入识别结果、未保存或覆盖现有项目。只操作新示例的内存草稿。
- 未执行 Swift 编译、Vision、iPhone 选片/权限/解码/性能验收。Windows 探针不能证明原生识别质量。

## 已复现问题

### F01 / P1：返回首页后重新打开，会静默覆盖未保存编辑

**用户操作：** 保存项目，把舞者 X 从 20 改为 99，返回首页，再打开同一项目。

**应有行为：** 离开时明确保存/丢弃，或重进时继续草稿。
**实际行为：** 恢复磁盘中的 X=20，无确认。新建未保存草稿也没有首页恢复入口。

**代码：**
- `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/screens/GuidedProjectEditor.tsx:139-143`：只暂停并导航。
- `C:/Users/zhou_/Documents/Visualizing Dance Choreography/app/index.tsx:183-192`：打开时直接恢复磁盘快照。

**字面输出：** `{"case":"unsaved-reopen","beforePosition":99,"restoredPosition":20,"alerts":[]}`。
浏览器另观察到七人临时草稿返回首页没有提醒，首页仍只有四条原已保存记录。
**建议：** 定义 dirty 状态及离开/打开/新建/导入的统一草稿保护，不只给某一个返回按钮加提示。

### F02 / P1：迟到的 .dance 导入覆盖后来打开的项目

**用户操作：** 导入 A，读取未完成时离开并打开 B，A 随后读完。
**实际行为：** 旧导入仍 RESTORE 并弹成功，即使旧 Hook 已卸载。
**预期：** 旧请求在切换/离开后失效，不能再替换当前项目。

**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/hooks/useProjectFileActions.ts:104-113`。
保存已有 request/project guard，导入未对两次 await 后的项目归属和挂载状态做同等核对。

**字面输出：**
`{"case":"late-import","projectDuringRead":"Newer project","lateRestoredTitle":"Older import","alertCount":1}`
及 `{"case":"unmounted-import","restoreCount":1,"alertCount":1}`。
**建议：** 给导入独立请求身份及项目/生命周期校验，并覆盖并行导入。

### F03 / P1 / 旧版或导入分析：连续纠正两人身份，撤销了前一步却显示全部确认

**用户操作：** 有两条相互关联的问题；先把原标记 1 的人改为 2，再把原标记 2 的人改为 1。
**实际行为：** 第一次映射变为 1→t2、2→t1；第二问仍使用旧 issue 编号，画面甚至同时出现两个 2。第二次交换又变回 1→t1、2→t2，但两条均 resolved、needsReview=false。
**预期：** 两个回答表达同一次身份纠正，后续问题应根据修正后的身份重新绑定或合并。

**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/state/formationReview.ts:69-77`；
标签关联 `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/ReviewStep.tsx:111-124`。
**证据：** analysis 探针 `RECIPROCAL`，期望保留第一次映射的断言失败。
**建议：** 用稳定 source track 表达纠正目标，同时更新受影响的待复核问题；不能对已变化的槽位机械再次交换。
**范围：** 当前显式选人链不生成这类 identity issue；不扩大为所有新分析必现。

### F04 / P2：缺失视频时保存，会把媒体信息一起丢掉

**用户操作：** 导入含 120 秒视频信息的 .dance，暂不关联视频，保存后重开。
**实际行为：** video 从原元数据变成 null；重开由 error/VIDEO_MISSING 变成 none，原时长/格式/引用消失。
**预期：** 媒体不可访问与媒体从未存在应是不同状态，缺失引用仍应可持久化。

**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/hooks/useProjectFileActions.ts:114-120`；
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/services/projectStorage.ts:106-125`。
本地缺媒体重开也在 `C:/Users/zhou_/Documents/Visualizing Dance Choreography/app/index.tsx:180-186` 走同类恢复。
**字面输出：** `"restoredStatus":"error","savedVideo":null,"reopenedVideoStatus":"none","savedFormationTime":50`。
**建议：** 分离持久媒体描述与本次可播放句柄，不用 videoInfo=null 表达并抹除全部媒体信息。

### F05 / P2：切换队形后参考视频不跳到对应时间

**用户操作：** 从 A 切到 videoTime=20 的 B，再展开视频参考。
**实际行为：** B 已选中，但只派发 SET_PLAYING(false)，没有 SET_CURRENT_TIME，视频仍取旧共享时间。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/screens/FormationEditorScreen.tsx:35-39`。
**字面输出：** `"selectedId":"f2","targetVideoTime":20,"timeSeekIssued":false`。
**建议：** 队形导航原子地同步所选队形、暂停状态、参考时间；复核页定位逻辑不能覆盖这条独立入口。

### F06 / P2：小幅主动拖动进度被误当反馈噪声

**用户操作：** 暂停在 10 秒，明确拖到 10.5 秒。
**实际行为：** 目标 props=10.5，播放器时间仍 10；跳到 11 才生效。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/video/VideoPlayer.tsx:139-145`；
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/video/playbackSync.ts:9-14`。
**字面输出：** `EXPLICIT_SEEK_0_5_SECONDS {"requested":10.5,"actualPlayerTime":10,"isPlaying":false}`。
**建议：** 区分主动 seek 与播放反馈，0.8 秒阈值不能吞掉用户命令。
**边界：** 已执行生产 effect + 原生边界适配器，未操作真机 AVPlayer。

### F07 / P2：添加队形沿用旧时间，打乱顺序并让原过渡消失

**用户操作：** A@0、B@20 且有 A→B 过渡，编辑 A 时点添加队形。
**实际行为：** 编辑顺序 [0,20,0]，复核排序 [0,0,20]；原过渡因不再相邻从可见列表消失，但仍留在数据中；旧 reviewIssues 也被复制，待复核数 1→2。
主线未提供新队形调时或删除队形入口来修正这一结果。

**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/screens/FormationEditorScreen.tsx:45-54`；
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/reviewSequenceModel.ts:35-42`。
**字面输出：** `"visibleTransitionsBefore":["t1"],"visibleTransitionsAfter":[],"underlyingTransitionCount":1`。
**建议：** 明确“复制”与“新时间点队形”语义；为新队形分配可编辑时间，并处理受影响过渡/复核元数据。

### F08 / P2：同一舞者跨队形的颜色不一致

**用户操作：** 舞者 1 出现在 A/B，在编辑器里将其改红。
**实际行为：** A 为 #EB5757，B 仍 #2F80ED。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/FormationEditor.tsx:648-654`。
模型颜色定义为全曲身份属性，已有 SET_DANCER_COLOR 全局分支，却被新的 UPDATE_FORMATION_DANCERS 局部更新绕过。
**建议：** UI 接回身份级颜色操作；保留统一的跨队形颜色与撤销语义。

### F09 / P2：已经跟丢的人仍显示正常视频编号

**用户操作：** 选人分析前段可用、后段跟丢，在复核视频上拖到丢失时段。
**实际行为：** trackingState=lost、confidence=0、identityConfidence=0，仍按保留的旧 bbox 生成普通编号。
**预期：** 隐藏或明确标示失联，不能把旧位置画成当前已跟踪位置。

**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/reviewVideoOverlay.ts:42-52`；
原生保留旧 bbox：`C:/Users/zhou_/Documents/Visualizing Dance Choreography/modules/choreo-pose/ios/NativePoseIdentityTracker.swift:359-367`。
**字面输出：** `LOST_TARGET_LABELS [{"dancerId":1,"trackId":"target-1","normalizedX":0.15,"normalizedY":0.1,"highlighted":false}]`。
**建议：** 视频标签与跟踪有效性/置信度一致。此项影响当前选人链，但本轮只验证标签逻辑。

### F10 / P2：选择/重新关联视频失败没有任何说明

**用户操作：** 在视频步骤选择视频，遇到拒绝权限、载入失败或平台不支持。
**实际行为：** 三种错误全部直接 return，alerts=[]，没有 videoError。Web 首页入口禁用，但内部“选择视频”仍可点且毫无反馈。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/screens/GuidedProjectEditor.tsx:75-81`；
按钮 `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/VideoStep.tsx:92-101`。
**证据：** 三条 callback 红灯 + 当前浏览器实际点击。
**建议：** 取消保持安静；权限拒绝/读取失败/不支持分别反馈，并提供恰当的重试或设置路径。

### F11 / P2：无效四点也被标成校准完成

**用户操作：** 校准时重复点同一点四次。
**实际行为：** calibrated=true，corners 四项均 (500,500)，无错误。
实际分析调用的 calibratedVideoToStage 因奇异矩阵退回普通线性映射，但校准标志仍真，未校准提示会被隐藏。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/screens/GuidedProjectEditor.tsx:106-118`；
回退 `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/utils/stageCoords.ts:177-181`。
**证据：** navigation probe 的第四条失败，实际映射中心仍为 (50,50) 的线性回退。
**建议：** 提交前验证非重合、非退化、顺序合理的四边形；失败应让用户重选而非表示成功。
主审已排除旧 calibration.ts 映射函数对本主线的影响，不使用其输出夸大后果。

### F12 / P2 / 旧版或导入分析：界面给出的候选编号无法应用，还会关闭证据

**用户操作：** 同舞者两问题，首条候选 [1,2]，后条 [1,3]，点击合并后提供的“改为舞者 3”。
**实际行为：** 候选取并集，但只向首条传 3；首条不支持 3 因而无变化，第二条收到 undefined 被直接 resolved。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/reviewPresentation.ts:31-38`、`C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/reviewPresentation.ts:84-95`。
**证据：** `MERGED_CANDIDATE` 映射不变而 late issue 已 resolved；断言舞者3应绑定t1失败。
**建议：** 每个可见选项必须有可执行的批量决策语义，不能由第一条 issue 隐式决定整组是否合法。

### F13 / P2 / 旧版或导入分析：同时显示待确认和已经确认，而且没有按钮可处理

**条件：** needsReview=true、reviewIssues=[]；旧分析不稳定回退可产生。
**实际行为：** 顶部需要确认，但问题卡显示“这个队形已经确认”，没有“队形正确”按钮。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/components/workflow/ReviewStep.tsx:381-386`。
**字面输出：** `EMPTY_ISSUES {"needsReview":true,"saysConfirmed":true,"hasConfirmButton":false}`。
**建议：** needsReview 的无明细状态应有明确的整队形复核出口，或在导入规范化时处理。

### F14 / P2 / Web：名字输入框的 Ctrl+Z 撤销了舞者位置

**用户操作：** 微调舞者 X50→50.5，打开名字输入框输入 Alice，然后 Ctrl+Z。
**实际行为：** 输入文字未撤销，舞者位置回到 50，全局监听 preventDefault。
**代码：** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/hooks/useFormationEditor.ts:312-318`。
**字面输出：** `"beforeX":50.5,"afterX":50,"preventedNativeTextUndo":true,"pendingText":"Alice"`。
**建议：** 排除输入框/contentEditable；编辑文本时由文本控件拥有撤销键。

## 未计入上述 14 项的原生风险

**“取消分析”只取消结果接收，不终止计算。**
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/src/hooks/useAutoFormationAnalysis.ts:135-147` 仅修改 JS 请求/状态；
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/modules/choreo-pose/ios/ChoreoPoseModule.swift:10-12` 的分析及解码循环没有取消协议；
本地 Expo AsyncFunction 默认串行队列在
`C:/Users/zhou_/Documents/Visualizing Dance Choreography/node_modules/expo-modules-core/ios/Core/Functions/AsyncFunctionDefinition.swift:19`。
据完整代码链推断，取消后立即重试会等待旧计算完成。未测真机耗时，不称为已观察到卡死。
应以长视频在 iPhone 上测量“启动→取消→重试”的实际占用和等待，再决定原生取消实现。

## 当前界面走查

平台：Windows Codex 内置浏览器，579×737；本轮 Metro 为 localhost:8097。没有调用 mock 识别。

1. 首页：已保存记录可见；Web 主视频入口诚实禁用。状态：基本可用。
2. 打开新示例：直接进入六人编辑。状态：正常。
3. 添加第七位舞者：实际出现，撤销可用。状态：正常。
4. 返回复核：七人草稿仍在，但手工项目也出现偏重视频/身份复核的引导。状态：可用，措辞不是本轮功能缺陷计数。
5. 视频与分析→选择视频：按钮可点，点击后没有说明。状态：F10 已观察。
6. 返回首页：没有未保存提醒、没有当前草稿入口；原四个已保存项目不变。状态：F01 的 UI 边界已观察。磁盘覆盖完整行为由生产回调探针证明。
7. 原生选片/分析/视频解码：Web 产品边界不支持。状态：本轮未验，不能以这组截图闭环。

截图均为本轮捕获、保存后重新打开确认：
![01 首页](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/01-home.jpg)
![02 示例编辑](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/02-demo-editor.jpg)
![03 七人草稿](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/03-unsaved-seven.jpg)
![04 返回复核](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/04-review-draft.jpg)
![05 选择视频无反馈](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/05-picker-no-feedback.jpg)
![06 首页无草稿入口](C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/06-home-without-draft.jpg)

无障碍边界：本轮 AX 能识别主要按钮/禁用状态；未执行 VoiceOver、键盘完整导航、对比度或无障碍合规验收。F14 是键盘行为问题。
读取控制台未见 error，见 shadow/pointerEvents 两条弃用 warning；不以此证明没有任何运行时错误。

## 执行记录

工作目录：`C:/Users/zhou_/Documents/Visualizing Dance Choreography`。

| 命令 | 观察结果 | 解释 |
|---|---|---|
| npm.cmd run verify:workflow | 7/7，exit 0，sourceChanged=false | 现有回归通过，不覆盖本轮发现 |
| node .tmp-tests/audit-20260927/lifecycle/probe.mjs | 4 场景，exit 0 | 断言缺陷确实出现，非验收通过 |
| node .tmp-tests/audit-20260927/editor/interaction-probes.mjs | 5 场景，exit 0 | 断言缺陷确实出现，非验收通过 |
| node --test .tmp-tests/audit-20260927/analysis/analysis-audit.test.mjs | 0/4，exit 1 | 4 个用户预期断言失败 |
| node --test .tmp-tests/audit-20260927/navigation-probe.mjs | 0/4，exit 1 | 3 种选片错误 + 1 种校准错误 |
| node .tmp-tests/audit-20260927/recheck.mjs | exit 0 | 独立重跑上述四组，实际子退出码 [0,0,1,1]，且源码与 workflow 一致 |

既有生命周期专项 20/20、编辑/播放器专项 46/46 也分别通过。未弱化原测试或把失败改为成功。

- workflow 原始报告：`C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/verification/2026-09-27T09-15-19-892Z-workflow-ea21a3aa/report.json`
- 本轮四组命令数组、时刻、退出码、stdout/stderr 路径及 SHA-256：
  `C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/recheck/command-executions.json`
- 四组字面日志：
  `C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/recheck/lifecycle.stdout.log`
  `C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/recheck/editor.stdout.log`
  `C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/recheck/analysis.stdout.log`
  `C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/recheck/navigation.stdout.log`
  各组对应 stderr 文件为空；失败断言由 Node test runner 写入 stdout。
- DOM：`C:/Users/zhou_/Documents/Visualizing Dance Choreography/.tmp-tests/audit-20260927/ui/final-dom.txt`

## 源码与交付状态

- HEAD：051c49cbcc9e9f289bdc782b2f6d7f21d6fccf8d，原 dirty 工作树保持。
- 重跑前后 tracked diff SHA-256：
  ac3d5276e6d5d456cd6a4178f2dd339cee92ba4635593ce4c2ec79e8abb86d1d。
- 重跑前后 untracked source SHA-256：
  fa9e94835fe62acc7860e5683a314ba3de7a5a019cdfaa7087a77cf448144d37。
- 与 workflow 快照一致，sourceUnchanged=true、matchesWorkflow=true；之后只新增本报告、工作流记录及忽略目录里的证据。
- 所有问题均未修复；未编译 iOS、未上传 TestFlight、未完成真机验收。建议下一轮先修 P1 与数据保护，再处理时间/身份一致性，避免先做视觉调整。

