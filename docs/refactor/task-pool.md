# 架构整理：任务池

2026-12-23 的 8 份审计和 4 条用户路径走查共约 130 条发现，逐条核实后的去向。每条的完整说明（涉及的文件、建议做法、核实意见）不放进仓库，在项目文件夹的 `architecture-refactor/audit-findings-full.json` 和 `user-journey-findings-full.json` 里，按下面括号里的编号查。

状态：**已完成**的见 [progress.md](progress.md) 和提交记录，这里只列还没做的。

## 一、等主人决定（不要自己动手）

| 事 | 现状 | 建议 |
| --- | --- | --- |
| 项目进 iPhone 备份（KW-1） | 项目存在 AsyncStorage 里，默认不进 iCloud / 电脑备份，换手机后全部作品没有了 | 进备份 |
| 自动识别保留真实站位还是吸附到标准队形 | V 字和围成一圈这两种 12-25 已定、已改（照真实形状显示，见 progress.md）。其余形状仍排整齐、左右对称，但宽和深 12-25 起照识别到的画；12-22 的「保留真实站位、轻微整理」方案还在等批准 | 随队形质量主线定 |
| 重新关联的视频长度不一样时要不要提醒（KW-6） | 不提醒，队形时间会对不上 | 提醒 |
| 默认项目名怎么区分（KW-7） | 都叫同一个名字 | 带上日期或视频名 |
| 编辑器「从此起对调编号」要不要连逐帧结果一起改（correct-5） | 只改卡片 | 一起改 |
| 「整支舞都加」要不要重排别的队形（盲审第二轮 3.1） | 会把别的队形也重排成标准队形，这是写明的设计（`docs/algorithms/6-review-and-editing.md`，`tests/formationRefit.test.ts` 守着）；提示已改成说清有几个队形里原来的人被挪了 | 换队员这种情况主人 12-25 已定、已改：去掉人之后再加人，新来的人顶上空位、其他人回到原位（`src/cv/vacatedSpots.ts`）。没有人离队的纯加人仍旧重排，草稿版先保留；要改成只加人，得先定新人站哪、站不下怎么办 |
| 亲手改过的队形算不算已确认（盲审第二轮 4.19、1.17） | 不算：只有在检查页对着视频点「正确」才清掉待确认（`tests/reviewConfirmation.test.mjs` 的 F13：没有视频时不许确认；只改一个队形里的对调，待确认原因跟着人走）。「位置没把握」的圈主人 12-25 已定、已改：人亲手摆过、队形也确认了，这个人的圈就去掉；只摆没确认、只确认没摆的还在 | 「改过算不算确认」仍等主人定。要改的话，哪几种修改算数、没有视频时算不算要一起定 |
| 不用确认的队形和以前确认过的旧作品里，「位置没把握」的圈要不要也去掉（12-25） | 主人定的是「点过正确的队形圈全部去掉」，已照做。两种管不到：识别时就不用确认的队形也可能带圈，检查页上没有「正确」可点；这次改动以前确认过的旧作品圈还留着，存档里分不出「点过正确」和「本来就不用确认」。两种都是到改队形页挪一下那个人圈才去掉 | 先不动：圈说的是「这个人前后站哪儿没量准」，没人看过就去掉等于瞒着。要去掉的话最省事的是「不待确认的队形一律不画圈」，一处改完，旧作品也一起好 |
| 问「放弃这次识别？」时要不要先暂停识别（盲审第二轮 2.9） | 不暂停，识别照跑；这一问答的时候那次识别已经结束就什么都不做 | 要暂停得改原生检测 |
| 进编辑页时清不清「重做」（盲审第二轮 3.3） | 不清；重做删掉或加回队形时会说出是哪个 | 保持 |
| 有认不出的人的卡片叫什么（unidentified-card-name） | 只有形状名，英文界面显示中文 | 也叫「队形 N」 |
| 采用之后队形存两份（applied-run-second-copy） | 只有一份在用 | 去掉第二份，要迁移旧文件 |
| 预览里的修改能不能撤销（preview-edit-action） | 不能 | 能 |
| 「动没动」的门槛（moved-threshold-disagreement） | 舞台上用 4，卡片文字用 5 | 统一成一个 |
| 「是不是蹲着」的量法（posture-ratio-two-measures） | 同一个 0.75 用在两种高度上 | 统一 |
| 采样间隔的两种算法（sampling-step-two-definitions） | 切队形仍按帧间隔中位数估 | 用存下的采样率 |
| 打开 `.dance` 落在哪一页（dance-open-landing-page） | 三个入口落在不同页面 | 统一 |
| 按钮和分段控件的统一样式、视频区的旧配色 | 归界面那条线提方案 | — |
| 网页版「未能保存」对话框另有一份（web-save-dialog-twin） | 两份 | 合成一份 |
| 点几次名由谁定（anchor-plan-policy） | 在 hook 里，回放工具另抄了一份 | 收进算法层 |
| 只在电脑上用的 OSNet 外观特征代码（feature-path-out-of-app） | 约 700 行打进了 App | 搬到 `tools/` |
| 没人用的评测工具和三个 tsconfig（dead-eval-tools-and-tsconfigs） | 文档提到的文件不在仓库里 | 删 |
| 历史文档（docs/superpowers、迁移流水、design-qa.md） | 约 420 KB，上一轮整理曾删掉，已恢复 | 主人说删再删 |
| 流程规则从 HTML 改成了 Markdown | `tools/research/funnel.ts` 还记着旧 HTML 的指纹 | 确认可以，或改回去 |
| 认人内核的逐位对照测试在干净的克隆上全部跳过（identity-parity-skips-on-clean-clone） | 素材 77 MB，只在主人电脑上 | 放一小段进仓库，或接受 |
| 记录 T-104 真机结果会让一条测试失败（t104-results-test-blocks-recording） | 测试要求结果文件为空 | 改测试 |
| `ENGLISH_READY` 永远为真（english-ready-flag） | 分支和注释描述的是不存在的状态 | 删掉开关 |
| `docs/product-status.md` | 写的仍是 T-104；12-20 起实际主线是队形质量 | 主人更新 |
| 有视频时「添加」的新队形站位从哪来（盲审第六轮 3.15） | 复制改队形页当时开着的那个队形，提示里写了「站位复制自…」 | 这一刻有识别结果就用这一刻的站位（和检查页「存此刻」一样）；没有时复制时间上最近的队形 |
| 整支舞去掉的人这一刻没认出来时，「存此刻」还报「不是每个人都认出来了」 | `formationFromMoment` 要求 1…N 号这一刻都认出来，去掉的人也算在内 | 去掉的人不算。要改借用的那段生成流程（按 N−1 个人生成），等队形质量主线定了再动 |
| 只从一个队形里去掉的人，「存此刻 → 替换」加不加回这个队形（盲审第六轮 3.2 引出） | 12-25 起不加回来，弹窗里写「你去掉的 x 号不会加回来」；整支舞去掉的人同样不带回来（这一半是报上来的问题本身） | 保持。要他回来用「加人」 |
| 标准队形前后放在哪（盲审第十轮 1.1） | 主人 11-30 定的：标准队形居中。前后也居中，所以视频里大家都站在台前、下一段都站到台后，图上一直在正中，看不出整体前移后移 | 前后照视频，左右仍居中（12-26 发了选择卡，等主人选；`recognisedSize.ts` 的 `placed`） |

## 二、可以直接做（按用户感受到的程度排）

用户直接感觉到的：

1. **重开项目后重新识别，不用再等逐帧找人（analyse-3）。** 逐帧结果已经存在缓存目录里，但开始识别时不读。直接读有风险：模型更新后旧结果会被悄悄沿用，而原生返回的模型名不带版本。先让原生返回模型指纹（`pose-960.manifest.json` 的权重 SHA），缓存里记下它，对得上才用。要改 Swift。
2. **识别过别的视频以后，点到一半的那个要重新逐帧找人。** 本机只留最近一段视频的逐帧结果；点过的编号在作品里，不会丢，但要再等一遍找人。要多留几段得先定占多少空间。
3. **相册权限被拒之后（analyse-6）。** 提示怎么去设置里打开，回来后能继续。测试替身已经在 `tests/videoPickerAsyncCopy.test.mjs` 的思路里试过，正式修改没写。
4. **分享进来的 `.dance` 只有一个入口（KW-4）；存下的逐帧数据有几种坏法会让打开崩溃（stored-frames-normaliser）。**
5. **地面四角和识别用的画面尺寸可能不一致（盲审，只从代码看到）。** 四角按 `videoInfo` 的尺寸存，识别按解码后的尺寸算，`sourceSize` 存了没用。要先在真机上确认会不会出现。
6. 小的：短视频提示会问两次；「换一个时刻」有时在没有可换的时候也能点（change-anchor-check-mismatch）；第一次点名时画镜子线会借到别的帧（mirror-line-own-frame-first-run）；补点名的第三种失败（correct-3）；保存失败后选「不保存继续」首页红条还在；「在视频此刻添加」复制的队形直接算已确认。

7. **「手动改过」一个标记说了三件事（12-25，界面线第九轮引出）。** 改名字、改起止、挪人都把 `isManuallyEdited` 记成真，后面分不出是哪一种：
   - 只改过名字或起止的队形，补点名、对调以后也按「站位是人摆的」留着不动，编号不跟着更新，只标「编号改过」（`runCorrections.ts` 的 `mergeRebuiltKeepingEdits`）。
   - 「存此刻」存下的队形只改了名字，跟视频看时写「这一段你改过，照你改的画」。识别出来的队形没有这个问题：界面线拿识别结果比站位（`viewOptions.ts` 的 `handPlacedFormations`），存下的这种没有可比的。
   - 加队形时前一个让出过时间，删掉以后时间还了，「改过」还留着。

   做法：标记只说站位；名字和起止各自认得出来（起止看 `ownRangeOf`，名字看是不是自动取的），重建时带过去。不为其中一条单独多存一份站位。会改「手动改过的原样保留」这条规矩管到哪，做之前先说清。

结构上的（都不改行为，做之前先跑 `tests/pipelineSnapshot.test.ts`）：

- **拆 `useAutoFormationAnalysis.ts`（1,800 行上下）。** 四步：认人输入的准备链收成一个对象（identity-session-ssot、identity-inputs-module）；一次识别的流程从 React 状态里分出来（run-controller-split）；点名页的编辑规则独立（naming-prompt-module、naming-readiness-rule）；「现在看的是新结果还是现有作品」只判断一处（review-target-and-corrections）。
- **保存只留一条路。** 自动保存和手动保存是两份完整实现（one-draft-saver、save-transaction-single）；脏标记留一套（dirty-tracking-one-rule）；`projectStorage.ts`（1,013 行）拆成文件格式、规整、存取三块（project-file-codec、video-reference-codec）；示例项目第一次保存会换编号，三处界面当成换了项目（demo-fork-treated-as-project-switch）。
- **「手工建一个队形」还有几处各写各的（new-formation-factory、formation-name-grammar、auto-formation-name-ssot）。** 今天已有 `src/utils/addFormation.ts`，其余几处迁过去，名字的写法和识别规则放在一起。
- **「是不是真视频」。** `hasWatchableVideo` 已在 `src/utils/addFormation.ts`，另有 6 个文件自己判断 `mock://`（video-uri-and-frame-grab）；重新关联视频有两份（relink-video-single-flow）；进向导要设两个全局槽（wizard-entry-and-routes、wizard-entry-slot）；首页自己实现了一遍「安全地换项目」（project-open-flow）。
- **问用户问题的五种写法收成一种（one-dialog-entry、web-confirm-branches、one-confirm-path）；** 错误能不能给用户看靠猜中文字符（user-facing-error-type）。
- **翻译检查的漏洞（i18n-gate-hole-nested-args）和 116 条已经没有原文的英文（en-stale-keys）。**
- **状态层：** 没人发的 action（reducer-dead-actions）、预览 / 已采用记了两遍（run-status-by-slot）、reducer 和算法各有一份队形修改（formation-edit-primitives）、类型整理（types-cleanup、native-pose-types-split）、镜像开关并进通用的视图开关（mirror-view-into-view-flags、project-view-flag-one-store）、存下的过渡没有校验（stored-transitions-two-rules）。
- **原生边界：** 四个手写的模块加载器（single-native-loader、native-config-one-place）；Swift 行格式和 JS 解码没有契约测试（swift-js-contract-test）；模型版本写在两处（model-release-tag-ssot）。
- **认人内核外围（不动冻结的数值）：** 产品合并层从内核入口文件里搬出来（extract-product-merge-layer）；同步和异步两份编排（one-identity-driver）；兼容用的重载（anchor-picker-compat-layer）；没人设的实验开关（identity-dead-knobs）。
- **测试：** 手写的假 React 抄了约 11 份（one-fake-react-and-loader）；约 120 条断言匹配源码文字（source-regex-tests）；只有测试在用的正式代码（test-only-production-code，分层检查每次会列出清单）；中位数和分位数抄了好几份（numeric-helpers、quantile-median-copies、small-helpers-one-home）。

## 三、等队形质量主线定了再做

这些都在主线要改的文件里，现在动只会制造冲突：

- 已经做完、放在另一个 PR 里的识别算法文件重排（分支 `claude/project-thread-er3hhr-cv-reorg`）：主线做完后决定合不合。主线如果大改了这些文件，那个 PR 要照着重做，不要硬合。
- `holdSegmentation.ts` 按通道拆开（hold-channels-split）。
- 时间线和路线里重复的规则（timeline-move-duplication、timeline-trajectory-shared-rules）。
- 舞台坐标的取整、限幅、单应矩阵准备（stage-coordinate-primitives）。
- 盲审第六轮 1.10：一览里同一段换位的说明跟着「原始站位」开关变（关着写「3、4 号往前，1、6 号往后」，开着写「1、6 号换到后排」）。说明是按当时显示的那一套站位算的，整理成标准队形前后站位不同，话就不同。哪一套算数取决于主线对「整理到什么程度」的结论（任务池一里那条），现在不动。
- 盲审第八轮 3.13：站在后排的人被说成「这一刻在画面里明显变矮」。这句来自待确认原因 `posture`，是切队形时算的（`holdSegmentation.ts`、`autoFormationAnalysis.ts`），离镜头远和蹲下在画面里都是变矮；要分开得先按前后位置折算身高，会改变哪些队形要确认。
- 盲审第八轮 3.8：五个人的圆形，尖角朝后台。换摆法用的圆和识别用的是同一个模板；只在编辑时画成尖角朝前的话，画出来的站位识别不认（认成 1-2-2 或自由队形），名字就不叫「圆形」了。要改得给识别加一个模板，由主线定。
- `runCorrections` 内部重复的规则（run-corrections-internal-rules）；`mergeSimilarNeighbours` 里没人读的选项（merge-options-dead）；为测试留着的旧代码（dead-legacy-removal 剩下的部分）。

## 四、归界面那条线

- 编辑器里走不到的旧布局和只有它在用的代码（delete-classic-editor-layout、dead-legacy-editor-mode、editor-unreachable-empty-state、`useFormationEditor.ts` 里 8 个没人调的函数），以及只测旧布局的约 20 条手势测试（gesture-tests-cover-dead-mode）。
- 舞台的触摸处理从 1,594 行的 `FormationEditor.tsx` 里分出来（stage-gesture-engine-hook）；队形运算搬出 JSX（formation-edit-operations-to-domain）；`VideoPanel` 不该认识校准和复核（video-panel-overlay-slot）。
- 颜色和字号不许写死的检查（token-enforcement），等页面迁完再加。
- 播放 / 暂停的规则写了三遍（one-transport-rule）；走不到的过渡卡片（remove-transition-cards）；真视频加载时显示「示例视频」（demo-chip-on-real-video）；「此刻画面上是哪一帧」（frame-at-time-rule）；改名弹层（rename-sheet-uses-sheet-actions）；首页删除确认里的项目名没走显示函数（home-raw-project-title）。
- 盲审：重开后点「去检查」视频和卡片对不上；检查页点了「原始站位」后切换条消失（界面线已在自己的分支上修）。
- 盲审第三轮 1.20：提示点到「1、6 号」，舞台上只有 1 号有橙色虚线圈。两样东西各有来源：句子来自待确认原因里的 `posture`（这个人这一刻在画面里明显变矮），虚线圈来自舞者自己的 `depthUncertain`（前后位置没把握），一个人可以只占一样。算法文件在等主线，不在那边改；要对上的话，检查页给句子点到的人也画上标记，图例的说法跟着改。
- 盲审第三轮 4.15：同一个队形三个页面三个时间。一览写的是这个队形从哪一刻开始站定（列多的时候只写开头，列少的时候写「开头–结尾」），检查页和编辑页写的是队形自己的那一刻（`videoTime`），检查页只到整秒，编辑页因为能手改写到小数。数据没有不一致，是三处各写了一种；写哪一种、要不要都写成时间段，界面线提方案，主人定。
- 盲审第六轮（12-25）交给界面线的：没定过结束时间的手工队形，写出来的结束是按下一个队形推算的（「0:04–0:17」，`TimelineBlock.estimated` 为真），看着像人定的，要不要另一种写法；改队形页添加后的提示用了带小数的时间（「已在 0:46.98 添加队形」），名字已改成整秒；「只改这个队形」选了不在这个队形里的人时，那句「这个队形里没有这两个人」说不清是谁不在（`IdentityCorrectionBar`）。
- 检查页的 `repairing` 属性就是 `busyText !== null`，可以只留 `busyText` 一个（review-step-repairing-prop）；等界面线的检查页改完再并，免得两边改同一行。

## 五、核实后决定不做

| 事 | 为什么 |
| --- | --- |
| 测试里的造帧函数合成一个（ts-test-frame-builders） | 名字一样、含义不同（框宽、候选框有无、时间取整各不相同），合起来是一串开关，反而看不出每条测试喂了什么 |
| 放置舞者时自动重算前后层（depth-layer-placement-rule） | 前 / 中 / 后按钮只在走不到的旧布局里，这个值现在没有人读；随旧布局一起处理，存盘字段保留 |
| 把排序后的帧、参考身高、地面做成一个 `PoseTimeline` 对象（pose-timeline） | 要改 9 个文件的函数签名而输出不变，还会把三种不同的查找和两套帧混在一起 |
