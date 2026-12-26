# ChoreoStage 架构说明（一页）

新接手的人先读这一页。它只讲**现在**的代码怎么组织。每一步的细则和理由在 [algorithms/](algorithms/)，改哪一步就在同一个提交里改那一篇；数字只写在代码常量里，文档只提名字。

## 产品一句话

用户导入一段固定机位的舞蹈视频，App 认出每个人在每个时刻站在哪，切成一个个**队形**，用户复核、修改后得到一份可以回看、镜像、分享的队形谱。用户只给**编号**（1 号、2 号……），不需要真名。

## 主线六步

由 `src/hooks/useAutoFormationAnalysis.ts` 的 `runAnchored` 串起来，在第 2 步停下来等用户点完。

| 步 | 做什么 | 主要代码 | 产出 | 细则 |
| --- | --- | --- | --- | --- |
| 1 检测 | 整段视频找出所有人框，不分谁是谁 | `VideoDetectionExporter.swift`、`src/native/videoDetection.ts` | `VideoDetectionResult` | [检测](algorithms/1-detection.md) |
| 2 点名 | 挑画面清楚又最需要确认的时刻，用户给每个人点编号 | `src/cv/anchorChoice.ts`、`AnchorNamingPanel.tsx` | `AnchorClicks` | [点名](algorithms/2-naming.md) |
| 3 编号 | 把点名传播到每一帧的每个框；颜色纠错；只缺一人时补号 | `src/cv/identity/`、`src/cv/identityFrames.ts` | `IdentityLabel[]` | [编号](algorithms/3-identity.md) |
| 4 切队形 | 找出大家都站定的时段，给每帧稳度分 | `src/cv/holdSegmentation.ts` | hold 与 `calmness` | [切队形](algorithms/4-holds.md) |
| 5 出结果 | 换算俯视坐标，合并相邻同站位的段，吸附标准队形，标出待确认 | `src/cv/identityAnalysis.ts` 的 `buildAnchoredAnalysisRun` | 预览 `AutoFormationAnalysisRun` | [出结果](algorithms/5-formations.md) |
| 6 检查与编辑 | 看编排谱、对调编号、改站位、增减人；算走位轨迹 | `src/cv/runCorrections.ts`、`FormationEditor.tsx` | 项目里的 `formations` | [编排谱与编辑](algorithms/6-review-and-editing.md) |

## 目录和分层

从底到顶。每层能依赖什么以 `tests/architecture.test.mjs` 的 `LAYERS` 为准，违例会让测试失败（理由见 [ADR 0001](adr/0001-layers-and-enforcement.md)）。

| 目录 | 管什么 |
| --- | --- |
| `src/types/` | 数据形状和随形状走的常量，什么都不依赖 |
| `src/constants/` | 颜色、字号等视觉常量 |
| `src/utils/` | 没有业务状态的小工具 |
| `src/i18n/` | 界面文字：源码里写中文，`tx("中文")` 在英文界面下查 `en.ts` |
| `src/cv/identity/` | 身份管线，内含和 Python 逐位一致的冻结内核 |
| `src/cv/` | 识别和队形的纯算法，不认识 React、Expo、语言和原生模块，Node 里就能重放；只给出原因代码，不写句子 |
| `src/text/` | 把算法的结果写成给用户看的话（队形名、换位摘要、点名原因、出错提示），首页怎么说一支作品（`projectCardText.ts`） |
| `src/native/` | 调原生模块的薄封装 |
| `src/workflow/` | 引导流程走到哪一步，纯函数 |
| `src/services/` | 存盘、读盘、`.dance` 导入导出、视频文件引用、检测缓存 |
| `src/state/` | 全局状态和自动保存 |
| `src/hooks/` | 把状态、算法、原生和存取接起来，不画界面 |
| `src/components/` | 页面里的部件；`workflow/` 是三步向导专用，`video/` 是唯一的播放器 |
| `src/screens/` | 整页。`GuidedProjectEditor` 是「视频 → 识别 → 检查」三步向导，编辑器是 `FormationEditorScreen` |
| `app/` | expo-router 路由：`/` 作品库（内容就写在 `index.tsx`）、`/editor` 向导（也是检查编号页）、`/formation/[id]` 队形编辑、`/formation-sync` 编排谱、`/settings` |
| `modules/choreo-pose/` | 本地 Expo 原生模块（Swift），`src/` 是它的 JS 入口；模型文件不进 git，见 [iOS 原生说明](ios-native-auto-formation.md) |

不进 App 的：`plugins/`（Expo 构建插件）、`scripts/`（验证和构建前检查）、`tests/`（`.test.ts` 测纯函数，`.test.mjs` 用手写的假 React 跑真实组件）、`runs/`（评测输出），以及

| 工具 | 用途 |
| --- | --- |
| `tools/replay/` | 在存下来的 `.dance` 上重跑算法，做前后对比 |
| `tools/pose-eval/` | 身份和队形的电脑端评测 |
| `tools/evaluation/` | T-104 引擎选择规则 |
| `tools/i18n/` | 扫描没翻译的界面文字 |
| `tools/rtmo-train/` | 检测模型的训练和导出 |
| `tools/research/`、`.tmp-tests/research/` | 研究工具和封存的实验记录，被真值和锁文件按路径和哈希引用，不要搬也不要改 |

## 词汇

代码里同一个概念有过几种叫法。新代码请用「统一叫法」。

| 概念 | 统一叫法 | 代码里还会见到 |
| --- | --- | --- |
| 检测出来的一个人框，还不知道是谁 | detection | candidate、box |
| 编了号的一个人 | dancer（编号从 1 起） | person、slot、target |
| 用户给人点编号这个动作 | naming（`placeNaming`、`skipNaming`） | click、存档字段 `targetPoints`（为兼容旧文件不改名） |
| 用来点名的时刻 | anchor（`changeAnchor`） | moment。「存此刻」（`planMomentSave`）和播放头的 `StageMoment` 是别的意思 |
| 大家都站定的一段时间 | hold | segment、stable segment、`TimelineBlock` |
| hold 变成的结果 | formation | |
| 两个 formation 之间的走位 | transition | move |
| 还没被用户接受的分析结果 | preview（`state.analysisPreview`） | `applicationStatus: "preview"` |
| 已经写进项目的分析结果 | applied（`state.autoAnalysis`） | `reviewSource: "current"` |

三种坐标，不要混：**画面归一化** 0–1，原点左上（点击、`targetPoints`）；**画面像素**（`bbox`、`footPoint`，配合 `imageSize`）；**舞台** 0–100，俯视，y 越大越靠近观众（`FormationDancer.x / y`）。

## 状态存在哪

- **项目内容**在 `ChoreographyContext` 的 reducer 里，每次变动后自动存到本机（`projectStorage.saveProject`）。`.dance` 只是分享用的副本；视频不进 `.dance`，只存引用，换设备要重新关联。
- **播放位置**在 `EditorContext`，不存盘。
- **分析结果有两份**：`analysisPreview`（还在复核）和 `autoAnalysis`（已应用）；`reviewSource` 说明复核页看的是哪一份。
- **撤销 / 重做**是 `formationEditHistoryPast / Future` 两个快照栈。编辑页做完一步后停在哪个队形、哪些队形没了或回来了（要在横幅里说出名字），由 `src/state/formationEditHistory.ts` 的 `formationHistoryStep` 定：撤销回到做那一步时所在的队形，重做不看快照里记的选中。改队形页只撤销、只重做在这一页里做过的：进页面时记下两个栈的深度，别的页面留下的不动（从检查页「加队形」进来的，加的那一步算这一页的）。离开后历史上面多出来的如果全是点「正确」（`onlyConfirmedSince`），底线不变：撤到那一步时说出撤的是哪一次确认，人留在眼前的队形。撤掉的那一步挪过视频（加队形、删队形、改时间），视频放回做之前停的地方；人在那之后自己拖过视频，停在这个队形里就不动，不在才带到它的那一刻。改队形页盖在检查页上面时视频归它管：检查页只跟着显示它开着的队形，不拨视频（盲审第十轮 1.3、4.9）。
- 「怎么看」的偏好只存在本机，不进项目内容：界面语言整机一份，镜像、时间线开关、改队形页的「对齐网格」「网格」「上一队形 / 原始站位」按项目记，「选中震动」整机一份（`src/hooks/useProjectViewFlag.ts`）。镜像管一览、跟视频看、检查编号和改队形；视频页、点名和标地面是对着原画面做的，不翻。改队形页的翻转只在 `src/hooks/useMirroredFormationEditor.ts` 这一层：读出来翻过去，写回去翻回来，存着的站位不变。

## 读代码时容易被绊住的地方

1. **数据结构还带着已删除的跟踪器的形状。** `NativePosePerson` 的 `trackId`、`trackingState`、`identityConfidence` 由 `identityFrames.ts` 的 `personOf` 填固定值（点名认出的 1，其余见[把握度](algorithms/3-identity.md#把握度)），`IDENTITY_SLOT_THRESHOLD` 只是让这几种都通过；`identityConfidence < 1` 都算「猜的」。旧存档的 `identityBreaks`、`formationMarkers` 读入时丢掉。
2. **旧 `.dance` 格式的字段还在。** `Choreography` 的 `bpm`、`beatMarkers`、`waveform`、`dancers`，`EditorState` 的 `segment`、`beat`、`editMode` 等是留着兼容的常量，没有功能。
3. **`src/cv/identity/` 里有冻结内核。** 改它要保证逐位一致，哪些文件算内核见[第 3 步](algorithms/3-identity.md)。
4. **取消分析有三个标记**：`runToken`（hook 内）、`requestId`（reducer 内）、`sourceRevision`（换视频时加一）。任何一个对不上，这次运行的结果都会丢弃。
5. **界面测试对 hook 的调用顺序敏感。** 假 React 按调用顺序给 `useState` 分配槽位，在组件里增删 hook 可能让不相干的测试失败。
6. **浏览器预览不跑原生代码。** `EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE=1` 时检测结果是假造的，只能看界面和状态流。

开发步骤和验证见 [development-workflow.md](development-workflow.md)，当前里程碑见 [product-status.md](product-status.md)，其余入口见 [README](../README.md#where-to-read)。
