# ChoreoStage 架构说明（一页）

新接手的人先读这一页。它只讲**现在**的代码怎么组织；历史和验证记录在别处（见文末）。
改动下面「主线六步」中任何一步的做法时，请在同一个提交里改这一页。

## 产品一句话

用户导入一段固定机位的舞蹈视频，App 认出每个人在每个时刻站在哪，切成一个个**队形**，
用户复核、修改后得到一份可以回看、镜像、分享的队形谱。用户只给**编号**（1 号、2 号……），不需要真名。

## 主线六步

| 步 | 做什么 | 代码在哪 | 产出 |
| --- | --- | --- | --- |
| 1 检测 | 整段视频按 10 帧/秒找出所有人框，不分谁是谁 | `modules/choreo-pose/ios/VideoDetectionExporter.swift`，JS 侧 `src/native/videoDetection.ts` | `VideoDetectionResult` |
| 2 点名 | 挑几个画面清楚的时刻，用户给每个人点上编号（最多 6 次） | 挑时刻 `src/cv/anchorChoice.ts`，界面 `src/components/workflow/AnchorNamingPanel.tsx` | 每个时刻的点击 `AnchorClicks` |
| 3 编号 | 把点名传播到每一帧的每个框 | `src/cv/identity/`（入口 `index.ts` 的 `runIdentityAsync`） | 逐帧编号 `IdentityLabel[]` |
| 4 切队形 | 找出大家都站定不动的时段（hold） | `src/cv/identityFrames.ts` → `src/cv/holdSegmentation.ts`（`frameMotionOf`） | 每帧属于哪个站定段 |
| 5 出结果 | 画面坐标换算成俯视舞台坐标，归整成一排、V 字等形状 | `src/cv/autoFormationAnalysis.ts`、`groundPlane.ts`、`formationShape.ts`；总入口 `src/cv/identityAnalysis.ts` 的 `buildAnchoredAnalysisRun` | 一份**预览** `AutoFormationAnalysisRun` |
| 6 复核与编辑 | 用户在预览上对调编号、删队形、存此刻；点「应用」后写进项目，再手动编辑 | 改动的纯函数 `src/cv/runCorrections.ts`；界面 `ReviewStep.tsx`、`FormationEditor.tsx` | 项目里的 `formations` |

整条流程由 `src/hooks/useAutoFormationAnalysis.ts` 的 `runAnchored` 串起来。它在第 2 步会停下来等用户点完。

## 目录

| 目录 | 管什么 | 备注 |
| --- | --- | --- |
| `app/` | 路由（expo-router），每个文件只是把对应的 screen 挂上去 | `/` 作品库，`/editor` 三步向导，`/formation/[id]` 队形编辑，`/formation-sync` 同步播放与一览，`/settings` |
| `src/screens/` | 整页 | `GuidedProjectEditor` 是「导入 → 分析 → 复核」三步向导，不是编辑器；编辑器是 `FormationEditorScreen` |
| `src/components/` | 页面里的部件 | `workflow/` 是三步向导专用，`video/` 是播放器 |
| `src/cv/` | 识别相关的纯函数，不依赖 React | `identity/` 是研究代码的逐位移植，当黑盒用，见下 |
| `src/state/` | 两个全局状态 | `ChoreographyContext`（项目内容，会存盘）、`EditorContext`（播放位置，不存盘） |
| `src/services/` | 存盘、读盘、`.dance` 导入导出、视频文件引用 | |
| `src/native/` | 调原生模块的薄封装 | |
| `src/i18n/` | 界面文字 | 源码里写中文，`tx("中文")` 在英文界面下查 `en.ts` |
| `modules/choreo-pose/` | 本地 Expo 原生模块（Swift） | Core ML 模型文件不进 git，构建前要放好 |
| `tests/` | `.test.ts` 测纯函数；`.test.mjs` 用手写的假 React 执行真实组件 | |
| `tools/research/`、`.tmp-tests/research/` | 研究阶段的工具和封存的 T1 实验记录 | App 不引用，可以不读。`.tmp-tests/research/` 里的文件被冻结的真值和锁文件按路径和哈希引用，所以没有搬家 |

## 词汇

代码里同一个概念有过几种叫法，读的时候按下表对应。新代码请用「统一叫法」一列。

| 概念 | 统一叫法 | 代码里还会见到 |
| --- | --- | --- |
| 检测出来的一个人框，还不知道是谁 | detection | candidate、box |
| 编了号的一个人 | dancer（编号从 1 起） | person、slot、target |
| 用户在画面上给人点编号这个动作 | naming（`placeNaming`、`undoNaming`、`skipNaming`） | target（存档字段 `targetPoints`，为兼容旧文件不改名）、click |
| 用来点名的那个时刻 | anchor（`changeAnchor` 换一个时刻） | moment。注意「存此刻」（`planMomentSave`）和播放头所在的 `StageMoment` 是别的意思 |
| 大家都站定的一段时间 | hold | segment、stable segment、block（`TimelineBlock`） |
| hold 变成的结果 | formation | |
| 两个 formation 之间的走位 | transition | move |
| 还没被用户接受的分析结果 | preview（`state.analysisPreview`） | `applicationStatus: "preview"` |
| 已经写进项目的分析结果 | applied（`state.autoAnalysis`） | `reviewSource: "current"` |

三种坐标，不要混：

- **画面归一化坐标** 0–1，原点在左上：点击位置、`targetPoints`。
- **画面像素坐标**：人框 `bbox`、脚点 `footPoint`，配合 `imageSize`。
- **舞台坐标** 0–100，俯视，y 越大越靠近观众：`FormationDancer.x / y`。

## 状态存在哪

- 项目内容在 `ChoreographyContext` 的 reducer 里。每次变动后自动存到本机（`projectStorage.saveProject`）；
  `.dance` 文件只是分享用的副本。视频文件不进 `.dance`，只存一个引用，换设备后要重新关联。
- 分析结果有两份：`analysisPreview`（预览，用户还在复核）和 `autoAnalysis`（已应用）。
  `reviewSource` 说明复核页此刻看的是哪一份。
- 队形的撤销/重做是 `formationEditHistoryPast / Future` 两个快照栈。
- 镜像、界面语言这类「怎么看」的偏好按设备存，不进项目。

## 读代码时容易被绊住的地方

1. **数据结构还带着已删除的跟踪器的形状。** `NativePosePerson` 里的 `trackId`、`trackingState`、
   `identityConfidence` 现在由 `identityFrames.ts` 的 `personOf` 填固定值（点名认出的人 1，排除法补的 0.6），
   `stableDancerSlots.ts` 的 0.55 门槛只是让这两种都通过。旧存档里的 `identityBreaks`、`formationMarkers`
   读入时丢掉，代码里已经没有这两个概念。
2. **轨迹时代的字段还在。** `Choreography` 的 `bpm`、`beatMarkers`、`waveform`、`dancers`，
   `EditorState` 的 `segment`、`beat`、`editMode` 等只是为了旧 `.dance` 格式留着的常量，没有功能。
3. **`src/cv/identity/` 不要顺手整理。** 它要和 Python 研究代码逐位一致（连浮点求和顺序都一样），
   `tests/identityPort.test.ts` 用基准数据对照。只看 `index.ts` 的入口即可。
4. **取消分析有三个标记。** `runToken`（hook 内）、`requestId`（reducer 内）、`sourceRevision`（换视频时加一）。
   任何一个对不上，这次运行的结果都会被丢弃。
5. **界面测试对 hook 的调用顺序敏感。** `tests/*.test.mjs` 里的假 React 按调用顺序给 `useState` 分配槽位，
   在组件里增删 hook 可能让不相干的测试失败。
6. **浏览器预览不跑原生代码。** 设 `EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE=1` 时检测结果是假造的，
   只能验证界面和状态流。

## 其他文档

- 开发步骤、验收标准、验证命令和历次验证记录：`docs/development-workflow.html`
- 当前里程碑（真机验收 T-104）：`docs/product-status.md`
- 点名与预检规则的设计：`docs/video-identity-import.md`
- 研究阶段的记录：tag `research-archive-2026-11-19`
