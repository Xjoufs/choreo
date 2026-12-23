# ChoreoStage 架构说明（一页）

新接手的人先读这一页。它只讲**现在**的代码怎么组织；历史和验证记录在别处（见文末）。
改动下面「主线六步」中任何一步的做法时，请在同一个提交里改这一页。

## 产品一句话

用户导入一段固定机位的舞蹈视频，App 认出每个人在每个时刻站在哪，切成一个个**队形**，
用户复核、修改后得到一份可以回看、镜像、分享的队形谱。用户只给**编号**（1 号、2 号……），不需要真名。

## 主线六步

| 步 | 做什么 | 代码在哪 | 产出 |
| --- | --- | --- | --- |
| 1 检测 | 整段视频按 10 帧/秒找出所有人框，不分谁是谁 | `modules/choreo-pose/ios/VideoDetectionExporter.swift`，JS 侧 `src/native/videoDetection.ts` | `VideoDetectionResult`（`src/types/videoDetection.ts`） |
| 2 点名 | 挑画面清楚且最需要确认的时刻，用户给每个人点上编号（初始 3–5 次，上限 8 次） | 挑时刻 `src/cv/anchorChoice.ts`（`pickNextAnchorChoice`、`nearestClickableTime`、`initialAnchorCount`、`MAX_ANCHORS`），界面 `src/components/workflow/AnchorNamingPanel.tsx` | 每个时刻的点击 `AnchorClicks` 与选点原因 `AnchorReason` |
| 3 编号 | 把点名传播到每一帧的每个框；颜色可切开主模型矛盾段纠错；整段排除法：一段时间里只缺 1 人、恰好 1 个没编号的强框时整条补上（细则见下） | `src/cv/identity/`（入口 `index.ts` 的 `runIdentityAsync`、`mergeColourFallback`）、`src/cv/identityFrames.ts`（`fillUnlabelledByElimination`） | 逐帧编号 `IdentityLabel[]` |
| 4 切队形 | 找出大家都站定不动的时段（hold）与每帧稳度分；切段只用脚点，判两人换左右用两人平均身高去除 | `src/cv/identityFrames.ts` → `src/cv/holdSegmentation.ts`（`frameMotionOf`、`pairSwappedLeftRight`） | 每帧所属站定段、`standing / loose / stack` 与 `calmness` |
| 5 出结果 | 换算俯视舞台坐标、取稳态中位站位（前后用脚点、左右用髋中点）、合并相邻几乎相同的段（包括相邻同站位段）、吸附标准队形模板（保留原始站位） | `src/cv/autoFormationAnalysis.ts`（`buildAutoFormationAnalysisRun`、`mergeSimilarNeighbours`）、`groundPlane.ts`、`formationShape.ts`、`formationTemplates.ts`；总入口 `src/cv/identityAnalysis.ts` 的 `buildAnchoredAnalysisRun`（经 `assembleFormationRunFromFrames` 与 `rebuildWithSwap` 共用） | 一份**预览** `AutoFormationAnalysisRun` |
| 6 看编排谱、检查与编辑 | 第一次识别的结果直接写进项目并打开编排谱；重新识别时先看「新识别的」再决定「换成新的」。检查编号页上对调编号、删队形、存此刻；编辑器里手动改、增减人自动重排 | 改动的纯函数 `src/cv/runCorrections.ts`；界面 `ReviewStep.tsx`、`FormationEditor.tsx` | 项目里的 `formations` |

整条流程由 `src/hooks/useAutoFormationAnalysis.ts` 的 `runAnchored` 串起来。它在第 2 步会停下来等用户点完。

第 4、5 步在已有卡之间补缺号卡时，`unidentifiedHolds.ts` 将已编号框与匿名框一起匹配到首帧的几何位置。窗口前三分之一、中间和后三分之一必须都有观测，每个位置的三段中位站位要稳定，并限制两人反向横移。代表帧从前后都有观测的缺号帧中，选全员相邻位移速度最大值最低的一帧。

编号时，排除的轨迹不参与窗口片段查找。外观向量在检测过滤后逐框校验，采用有效向量中最常见的维度，按首次出现打破平局；异维向量仅在本框缺失。

**少点几下的流程（2026-12-04）**：
- 首页选好视频后不用再点「开始识别」：首页留一个 `start-recognition` 的交代（`src/state/pendingFormationOpen.ts` 的 `setPendingWizardAction`），向导页回到前台时取走并开始。同一个办法还用于「打开已有队形的项目直接进编排谱」（`open-score`）和「编排谱里点重新识别」（`prepare-video`）。
- 人数在逐帧找人**之后**问（检测与人数无关），默认填画面里最常见的人数（`computeTypicalDetectedCount`）。模拟检测要按人数造数据，仍然先问。
- 标地面不再弹卡：视频页一行可选入口，人数卡片里也有一个（标的时候卡片先收起）。
- 点完名不再出预检卡拦一下。预检分档仍存在结果里（`identity.precheck.tier`）；「一般 / 差」时编排谱顶部提示去检查编号。只剩「视频太短」这一张要用户决定的卡。
- 第一次识别做完，hook 给出 `completion`（`applied: true`），向导页据此打开编排谱，不弹「识别完成」。

**编排谱**（`src/screens/FormationSyncScreen.tsx`，路由 `/formation-sync`）：页签「一览 / 跟视频看」。一览的每张卡片下面一行是换位摘要：结构化结果来自 `src/cv/transitionSummary.ts`（`summarizeTransition`、`summarizeDancerMove`），写成中文在 `src/text/transitionText.ts`。页头一排编号是「只看一个人」，两个页签共用同一个选择。「更多」里有改队形、检查编号（就是栈里下面那页向导）、重新识别。镜像时摘要按翻过来的站位算，左右和小图一致。

**增减人自动重排**（编辑器）：`src/cv/formationRefit.ts` 给出候选摆法（`refitAfterAdd`、`refitAfterRemove`、`rearrangeOptions`）和按范围批量重排（`refitAcrossFormations`）。换一种摆法时，当前是 2-1-2 或每排人数相同的错开，另一种错开方式（姊妹变体 `siblingTemplateId`：outer ↔ inner、stagger-l ↔ -r）固定占最后一个名额：每人换到姊妹模板里同一排、同一名次的槽位，只守前后顺序和同排左右顺序（前后两排左右交错换位是这种换法本身要的，全局左右顺序约束会把它整个拒掉）。候选的 `variant`（`templateVariantLabel`：前宽后窄 / 前窄后宽、前排偏左 / 前排偏右）在候选条和提示里写在名字后面，同名摆法不再靠序号区分（审查第 2 轮 C2）。`src/hooks/useFormationRefit.ts` 管一次重排的会话，`src/components/RefitBar.tsx` 是舞台下方的「换摆法」条。写回用 `REFIT_FORMATIONS`：`replaceLast` 为真时先退回上一步再写，所以从加人到点「完成」不管换了几次摆法、改了几次范围，撤销都是一步。

### 第 2、3 步细则（点名与编号）

- **点名挑时刻**（`anchorChoice.ts`）：`initialAnchorCount(durationS) = clamp(ceil(durationS / 45), 3, 5)`，总上限 `MAX_ANCHORS = 8`，相邻点名最小间隔 `ANCHOR_CHOICE_MIN_GAP_S = 10` 秒。第 1 次按画面可点门槛（框数 = 人数、最大 IoU ≤ 0.25、无中心落入他框的纵队）选最清楚时刻（`first`）；第 2 次起用已有点名跑出的编号按帧算可疑度（缺号、排除法猜号、框重叠 > 0.25、左右交叉），找离已有锚点远且可疑最密且尚未被后续锚点覆盖的一段，挑段结束后最近的可点时刻（`after-crossing` / `after-missing`），无可疑段时挑离已有点名最远的可点时刻（`gap`）。复核页补点名通过 `nearestClickableTime(video, expectedPeople, time, windowS = 3)` 在 ±3 秒内自动吸附到最近可点帧。
- **交叉处按运动方向接人**（2026-11-30，`identity/tracker.ts`、`stitch.ts`，参数在 `prepare.ts` 的 `MAIN_MODEL_MOTION` 与 `TRACKER_DEFAULTS`）：参照 OC-SORT / Hybrid-SORT，关联代价加观测中心动量（交叉时按各自原方向接续，反向折返直接拒绝）、遮挡后恢复（用遮挡前干净观测和速度外推接回）、身高弱线索（有关键点用髋到踝长度，否则 25% 低分位框高）。test2 真值上同口径：真机那份 80.2%→88.5%、认错 117→20。
- **修编号串号**（2026-11-30，设计见 `.workflow/id-swap/20-design.md` 第一节）：
  - 跟踪器封锁（`identity/tracker.ts`）：一条轨迹在某一轮被判「分不清」时，它代价在「最好值 + margin」以内的框和它争的框当帧封锁，之后的低分框轮、丢失找回轮都不许拿，当帧各自另起新轨迹（以前丢失轨迹会在找回轮捡走这个框，test2-b 72–84 秒 2 号被认成 4 号就是这样来的）。2026-12-15 派活单 A 追加两项跨轮歧义护栏：活跃轨迹轮里，若有近期丢失的轨迹（`lostRows`）对同一个框的恢复代价至少一样近（`lostCost <= activeCost`）则判歧义并封锁，防活跃轨迹静默抢走刚重现的框；若低分框（`< highScore`）同时与另一条未匹配活跃轨迹处于同一交叉重叠区，也纳入竞争框，拦住交叉降分导致的双方互换。
  - 并框事件（`tracker.ts` 的 `TrackMergeEvent`，存进 `IdentityVideo.mergeEvents`）：当帧刚丢的轨迹上一帧的框离一条继续存在的轨迹上一帧的框 < 0.5 个人高（人高优先髋到踝 × 2.1）记一次，同一帧相连的合成一个事件。认人后在 `identity/crowding.ts` 对上编号，`IdentityResult.mergeEvents`；存进项目用 `runCorrections.ts` 的 `withMergeEvents`（只存 ≥ 2 个有号的人、最多 200 条，`IdentityRunMeta.mergeEvents`）。
  - 同号矛盾切开重跑（`identity/pipeline.ts` 的 `runFrozenSteps`）：第一遍有同号重叠被停掉（stopped）或前后点名矛盾（conflict）的片段时，只把这些片段所在链经过的并框事件里继续存在的那条轨迹在事件那一帧切开，再跑一遍（最多两遍，`FrozenOptions.splitOnConflict = false` 可关）。被切的事件是 `IdentityResult.conflictEvents`。没有并框事件的保守 / 颜色模式只跑一遍，与以前逐位相同。
  - 把握度（`identity/crowding.ts` 的 `inferredMergeTimes` → `IdentityLabel.mergeTime` → `identityFrames.ts` 写 `identityConfidence`）：点名直接传播 1；只有单侧点名或规则推断、且这条链经过的并框事件里刚丢的轨迹之后又被找回（或该事件出过矛盾）的号 0.8（`INFERRED_IDENTITY_CONFIDENCE`）；排除法 0.6。`identityDoubts` 另加「0.8 的帧超过站定时段一半」；`identityDoubtEvents` 给原因。队形里这几种「认人没把握」的待确认记成原因 `identity`（见下面「待确认原因」）。
  - 补点名（`anchorChoice.ts`、`useAutoFormationAnalysis.ts`）：三人及以上并框、或第一遍出过矛盾的事件，在大家分开（事件附近框互不重叠 / 整帧可点）之后约 0.5 秒的可点帧要一次点名，原因 `after-crowding`（带 `dancers`、`conflict`），和可疑段一起按「人多、离已有点名远」排；矛盾事件由调用方经 `options.conflictEvents` 传入。2026-12-15 派活单 A 新增 `shouldSuggestExtraNaming`：一轮点完后不再只看覆盖率 < 85%，若仍有未被后续 15 秒内锚点覆盖的 `conflictEvents`，或片头 / 片尾连续无锚空窗 > 40 秒（`EXTRA_NAMING_EDGE_GAP_S`）且该空窗内存在可点画面，也建议用户再补点 2 次（不超上限 8 次）。
  - 对调终点（`runCorrections.ts`）：`swapDancersFrom(…, endTime?)` 只换 `[time, endTime)`；`nextConfirmationTime(run, time, a, b)` 返回下一次点名或两人中任一人下一次并框事件 `{ time, kind }`（都没有为 null = 到结尾）；`corrections[].endTime` 可选，同一对人可以多条首尾相接；`correctionsAsClicks` 对有终点的对调取之后两人已分开的帧、只在终点前找。读档清洗在 `storedAnalysisNormalization.ts` 的 `normalizeStoredCorrections` / `normalizeStoredMergeEvents`。
  - 评测口径（`tools/replay/identity/scoring.ts`）：真值人数多于这一帧检测框数的格记「被挡格」，不进对 / 错 / 缺；`--legacy-scoring` 照旧计分以便和旧报告比较。报告另列「错认中待确认」（错认格里把握度 < 1 的）。
- **关键点定地面点和身高**（`src/cv/bodyPoints.ts`、`src/native/videoDetection.ts`）：原生检测附带髋、膝、踝 6 点后，`toIdentityFrames`（`src/cv/identityFrames.ts`）透传 `keypoints` 给身份管线（`prepare.ts` 的 `bodyLength`），`groundPointOf` 取更靠下的可信踝点作支撑脚，`bodyLengthOf` 取髋到踝长度（×2.1 折成身高）；没有关键点时与以前的框底 / 框高规则完全一样。
- **颜色纠错**（`identity/index.ts` 的 `mergeColourFallback`、`precheck.ts` 的 `separabilityFromAnchors`）：不再因局部矛盾把整段颜色丢弃。对与主模型直接矛盾或同帧占号矛盾的子段，在视频级服装可分度 `S` 未低于安全门禁（可比对数 ≥ 4 时 `S ≥ 0.05`）、颜色已完成视频级标定、干净样本 ≥ 3 且颜色相似度 `zColour ≥ 0.45`、相对主模型方余量 `≥ 0.50`（或同帧占号方无干净颜色样本）时，先统一切开通过检验的主模型矛盾子段（支持双方互换同时释放、不死锁），再按颜色重新分配并补齐无冲突未标部分；始终遵守点名硬约束与“一帧一号”。2026-12-15 派活单 A 收紧：当视频级可分度 `S < 0.05` 时禁止颜色切开主模型，且 `S < 0` 时补空余量门槛按同量纲混淆幅度连续抬高为 `min(0.35, -S × 0.5)`（正常可分视频为 `-0.05`）；非 `hard` 来源（含 `appearance` 及颜色支路 `rule1/2/3`）一律校验相对各舞者参考库的次优余量，不再绕过过滤。
- **外观特征向量（电脑端研究，未上手机）**（2026-12-16 派活单 D）：`IdentityRawDetection.embedding` / `VideoDetection.embedding` 是可选字段，原生 `detectVideo` 不出。检测带特征时 `prepareFrames` 记下 L2 归一化的向量，`appearance.ts` 自动改用特征余弦（`appearanceMode = "osnet"`，标定同一套正负例、备用标定 0.89 / 0.78）；`prepareIdentityVideo(..., { appearance: "fused" })` 按 `fusedAlpha`（默认 0.5）加权 OSNet 与颜色两路 z。主模型（`colourCues: false`）连特征一起丢掉。不带特征时不设这些字段，颜色那条路逐位不变。电脑端特征由 `tools/pose-eval/osnet_features.py` 生成旁路文件，`app_replay.ts --osnet-dir --appearance` 读入；对比结果见 `.workflow/basic-fixes/31-backend-result-d.md`。
- **特征路径（电脑端研究，未上手机）**（2026-12-17 派活单 E）：`runIdentity(video, K, clicks, { colourFallback })` 里外观 video 是 `osnet` 模式时不再「主模型一遍 + 外观一遍 + `mergeColourFallback`」，改走 `src/cv/identity/featurePath.ts`：(1) **统一分段**——`pipeline.unifyVideo` 把外观 video 换上主模型跟踪器的跟踪段和并框事件、在这些跟踪段上重新标定，一遍解完；拼接只按动作（`stitch(..., { appearance: false })`，链与主模型相同，不随取到哪些截图而变）。(2) **原子段否决**（`atoms.ts`）——跟踪段在并框事件处切成原子段；号是点名传过来的、自己没被点中、也没被前后两次点名同时证实的原子段，整段外观对「纯净库」（被点中的原子段）更像别人且余量 ≥ `vetoBeta`（0.30）就从链上切下来、禁掉原号（`ComboOptions.banned` → 外观分配的 mask、`secondClaim` 的规则 1 / 2 / 3）、只重解一次分配；余量在 [0.10, 0.30) 的段号保留但标 `IdentityLabel.mergeTime`（把握度 0.8）；被否决后没人接手的段，同时段拿着「它更像的那个号」的标签也标 `mergeTime`，排除法不会把被否决的号补回去。(3) **余量门**——外观 / 规则 3 给的号要比第二像的号领先 `assignMargin`（0.05），否则不出标签。(4) **取样计划**（`samplePlan.ts` 的 `planAppearanceSamples`）——只看主模型 video 和点名定出要算特征的截图（每原子段 5–10 张、点名段 ≥ 12、要验的段 ≥ 8、点名前后 2 秒加密、有拼接候选的跟踪段头尾各 3 张），`appearance.ts` 相应改成先筛后抽（`FEATURE_FIRST_SAMPLING`）。开关和门槛在 `FEATURE_PATH_DEFAULTS` / `RunIdentityOptions.featurePath`（`unified: false` = 派活单 D 的行为）；检测对不上或外观标定退回备用值时自动走旧路径（`stats.featurePathFallback`）。颜色模式、不传外观 video、`fused` 模式不进这条路径，结果逐位不变。评测：`basic_fixes_eval.mjs --sample-plan A|B|C --fp-*`；结果见 `.workflow/basic-fixes/31-backend-result-e-algo.md`。
- **整段排除法**（`identityFrames.ts` 的 `fillUnlabelledByElimination`，2026-12-14 派活单 C1，审查第 1 轮必须改 2、第 2 轮 S3 / S6 / S19 收紧，2026-12-15 派活单 A 加防固化对调护栏）：逐帧要求恰好缺 1 个编号、分数 ≥ 0.5 的框数正好等于人数、已编号的正好少 1 个、已编号的同伴把握度全部为 1（不含并框推断 0.8 或猜号 0.6，防拿不确定同伴当排除前提）且每个已编号的人的框都一一配得上这一帧一个不同的强框（IoU > 0.5，二分图匹配；配不上的是从邻帧借来的旧框，这时框数是凑巧对上的，他自己的真框会被当成缺的人——审查第 2 轮 S6），没编号的框（和已编号的框 IoU ≤ 0.5 算同一个框）恰好 1 个；这个框分数 ≥ 0.8、和所有已编号框 IoU ≤ 0.3、框高在同帧中位框高 0.7–1.4 倍，且和上一帧补的框接得上（IoU ≥ 0.3 或脚点步速 ≤ 2.5 人高 / 秒）。缺 2 人、多出第二个没编号的框当场截断；不满足的帧算中断，中断 > 0.3 秒另起一条。一条至少 5 帧（`ELIMINATION_TRACK_MIN_FRAMES`，约 0.5 秒）才补，整条补上。采样间隔用 `sampleFps`（App 传 `ANALYSIS_SAMPLE_FPS`，回放传 .dance 里存的；不传时按总时长 ÷ (帧数 − 1)，`samplingStepOf`），不再取帧间隔中位数（25 / 15 帧 / 秒的源按 10 Hz 抽出来间隔 0.12 / 0.08 交替，中位数随帧数奇偶翻转，最少帧数在 4、5 之间跳——审查第 2 轮 S3）；中断上限 max(0.3 秒, 1.5 个间隔)；最少帧数按时长折算成帧（`eliminationMinFrames`）：round(0.4 秒 × 采样率) + 1、至少 2 帧、不封顶——10 帧 / 秒 5 帧、5 帧 / 秒 3 帧、每秒 1 帧 2 帧、30 帧 / 秒 13 帧；按帧计数，不看实际时间戳差；链首和此人此前最后一次**真实编号**（不含排除法补的）、链尾和此后第一次真实编号比，不论隔多久，脚点距离超过 `(0.5 + 2.5 × 间隔秒数) × 人高` 就整条不补；此外检查链首前 / 链尾后紧邻帧（`<= maxGap`）是否有另一位高把握度舞者刚占着该空框（IoU > 0.5）而在链边界帧跳到别处（`IoU < 0.2` 且脚点跳距 > 0.5 人高），有则视为上游刚发生串号/对调、整条不补。首尾矛盾检查的门槛随间隔变宽：隔 2 秒以上门槛就超过手机画面宽（3.5–5 个人高），这项检查基本不起作用——几秒以后人确实能走到任何地方，封顶会错拒真补号，所以不封顶，靠补出来的号一律标待确认兜底（审查第 2 轮 S5，不改）。补出的身份置信度 0.6（`GUESSED_IDENTITY_CONFIDENCE`），所在队形标待确认（原因 `identity`），不当已知位置（不级联）。回放（`tools/replay/replayDance.ts` 的 `refillEliminationForReplay`）在存着的帧上再跑一遍，采样率用文件里的 `sampleFps`；文件里旧版 App 的补号（身份置信度正好 0.6 的人，2026-11-18 起只有排除法补号用这个值）按 `--old-fills auto|strip|keep` 处理（审查第 2 轮 S4）：strip 先去掉旧补号再按现在的规则补（近似现在的 App 重新识别，认人编号还是文件里的），keep 原样留着，auto（缺省）在文件里有「一帧补 ≥ 2 人」的帧时 keep（11 月更早一版，认人编号也和现在不同：Contemporary Piece(1)、未命名编舞，去掉后 52–100 秒一串队形整段没了），否则 strip。

### 第 4、5 步细则（切队形与出结果）

**特征路径 E 返工（电脑端）**：主分段仍按动作，不随外观截图改变；完整点名帧的未点干净框可否定没有正点名的整条链。外观拼接只作为独立的点名接续证据，用于同号竞争，不替换主分段。检测分、相交覆盖比例与原子段相对框高决定截图质量，普通、点名、并框与头尾预算都按质量分格并补满空格；比较、重新标定以及全帧模式使用同一质量规则。统一特征路径不允许独立外观分配被未来并框追溯降级；点名传播与实际并框后的降级不受此条影响。外观标定正负中位差低于 0.02 时不做原子段否决；电脑评测另记预检是否使用不同标定。复核清单与证据见 `.workflow/basic-fixes/31-backend-result-e-fix.md`。

- **窗口门限与半窗进段**（`holdSegmentation.ts`）：所有门限按「人高 + 秒」归一。高采样率（采样间隔 < 0.5 秒）按左半窗 `[t − 0.5, t]` 与右半窗 `[t, t + 0.5]`（跨度 < 0.2 秒侧无效）分别计算净位移速度 `netLayoutSpeed`（≤ 0.15 人高/秒）与 0.2 秒中位数平滑后的脚速 `rawFootSpeed`（≤ 0.10；全员中位 `postureRatio < 0.75` 时改用 0.08，静止蹲姿仍出队形），任一有效半窗同时达标才进 `core`，否则标 `hold = null` 隔开前后段；采样 ≥ 0.5 秒时自动退化为 ±1 帧且不检脚速。代表时刻选帧用的稳度分 `calmness` 取双侧 ±0.5 秒窗口的未平滑脚速、框形变化率、0.5×净速、±0.5 秒框高变化率 `heightChangeRate` 与姿态惩罚 `2 × max(0, 0.85 − postureRatio)` 之和。
- **宽松段收紧与漂移处理**（`holdSegmentation.ts`）：`core-merge` 固定用 `SAME_FORMATION_DISTANCE`，高采样率下仅用 `loose` 桥接 ≤ 0.5 秒瞬时晃动、不把过渡帧并进站位帧；`sameArrangement` 限制整组左右/前后平均平移（≤ 0.35）与前后加权离散度（`LOOSE_DEPTH_SPREAD = 0.25`），独立 `loose` 段宽窗净速比较 `[lo, mid]` 与 `[mid, hi]` 两半窗有效帧中位脚点差（单帧空检不爆 `Infinity`）并与 2 秒弦长取小，且终验须前/后 1/3 中位站位差和净速达标才保留（保住 0.75 Hz 等非整周期原地律动）；连续 ≥ 3 段小步漂移由 `collapseDrift` 只留首尾。
- **排法站定通道**（`holdSegmentation.ts` 的 `addSwayHolds`，2026-12-01，只在高采样率下）：整组一起来回摆、排法不变的时段补成站定段（`loose` + `sway`），只填还没进任何够格段（core / loose ≥ 1.5 秒、纵队）的帧。逐帧比较 `[t − 1, t]` 与 `[t, t + 1]` 每人中位脚点，减去全组位移中位数后残差（左右 + 5×前后，按人高）均值 ≤ 0.25、单人 ≤ 0.55 且无人明确互换左右；合格帧允许 ≤ 0.8 秒空档连成段，段长 ≥ 2 秒，首 / 末 1/3 去平移后同一站位、全组净平移 ≤ 0.5 人高，净平移 > 0.2 时还要求它在全组平移走过的路程里占比 ≤ 0.8，左右（净挪 > 0.15）、前后（×5 后净挪 > 0.3）两个方向也各自这样查（只放来回摆，单向慢慢挪或整组朝镜头推进 / 横移都不算站定，2026-11-14 的教训）；段首 1 秒与段尾 1 秒之间有两人左右反过来（> 0.08 人高）也不收。整段先按样子切开（全组宽度相对这一截开头变化 > 1.3 倍、或全员中位姿态在站 / 蹲之间换了，且保持 ≥ 1 秒；宽度渐变的那一截两边都不要），每截再校验；左右相邻两人的间距（按全组宽度缩放后）单向变了 > 0.2 人高、占路程 > 0.8，且这两人在段外 4 秒内真的换了左右（慢换位），就剔掉间距变化的过程再试两边（返工 2，审查 N1）；不到 3 秒的短段改用 0.5 秒步长取点、只看首尾净变化（返工 3，审查 R1：换位时一人让半步后候选段只剩 2–3 秒）；不过时按 1 秒中位左右顺序变化切开、剔掉变化点前 2 秒到后 1 秒的换位过程再试两边（返工 1，审查 M2）。放在 `collapseDrift` 之后（免得新段和原有两段凑成漂移串把原有中间段吃掉），补完再跑一次只收新段的 `collapseDrift`。这种段的代表帧离段首尾 ≥ max(0.5 秒, 段长 × 15%)，先挑全员中位姿态比 ≥ 0.85 的站直帧，再按稳度挑（`groupToSegment`）。
- **队形质量改动（2026-12-14，`.workflow/formation-quality/`）**：
  - 第 4 步 · 换左右统一尺度（A1，`pairSwappedLeftRight`）：排法站定通道判 i、j 两人换了左右，用两人平均身高去除 x 差（不再各除各的身高）；两边都超过 0.15 人高且符号相反才算；身高和不是正数时不算。量细小变化时两踝一样低（高差 ≤ 0.05 参考身高）取两踝中点（`swayLateralX`），其余用脚点。
  - 第 4、5 步 · 双通道装配（B2，`identityAnalysis.assembleFormationRunStages`，App 和回放共用）：先用脚点那份结果切段、合并；再把合并后每段的站位换成左右用髋中点（`stagePositionX`：两髋都可信取中点，否则两踝中点，都不行用脚点）的那一份（`withBodyLateralPositions`）；最后吸附标准队形。合并时挑代表段认形状用严格口径（`withRegularShapes(..., { strict: true })`）。
  - 第 5 步 · 相邻同站位合并（A2+A3，`mergeSimilarNeighbours` 的 `mayMerge`，常量 `ADJACENT_MERGE_*`）：间隔 ≤ 0.3 秒、中间左右顺序一路不变、每人去全员中位后的相对深度差 ≤ min(0.045, 误差合成) 时，rows 锁（含一排 ↔ 多排）和 stage 锁不拦，整组平移 > 15 格和 image / order / stack 锁照旧拦。「中间左右顺序一路不变」（`sameArrangementThrough`，隔得远的 gap 锁放宽也用它）：每 0.5 秒取 1 秒中位左右顺序，都要和两头一样；第 2 轮收尾 F6 起，中间只少了同一个认不出来的人（没编号、排除法也没补上）、其余人顺序不变、连着不超过 3 个窗口（`ARRANGEMENT_IDENTITY_GAP_MAX_WINDOWS`，约 1.5 秒）的也算不变——只是不因短的认人空档拆段，不补号，排除法的防误补门槛不动（Ditto 未命名编舞(1) 72.4–84.8：1 号 76.0–77.2 秒站在 5 号身后只露一半，框分数 0.67–0.85 不到 0.8、76.5–76.7 秒连框都没有，现在的排除法不补，原来拆成两张一样的前 3 后 2）。合并挑代表段（A4，`prefersMergedCandidate`）：代表帧框高变化率 ≤ 0.20 → 认得出形状 → core → 段边、待确认档等；挑的时候只看胜者自己的原因，`identity`、`nearby` 不算异常人数。合并后待确认两段取或，原因也跟着合并（审查第 2 轮 S8：原来只留胜者的，会出现「需确认却没有原因」；收尾 F4 改成 `mergedSegmentReasons`）：胜者（代表时刻、站位取自它）自己的原因原样留着；组里各段的 `identity` / `shape` / `renumbered` 按 kind 合并编号（`mergeReviewReasons`）；败者的被挡 / 蹲下，这个人在胜者里也有问题的不另记，胜者那一刻他没问题的改记 `nearby`（复核页「X 号在前后几秒里被挡住或蹲下过，这里显示的是看得清的那一刻」，不说「当时」，免得配着他站着那一刻的站位）。配准降权只看 occluded / posture，所以只按胜者自己的原因降权（第 2 轮 B 块曾把败者的也并进来降权，手机 8 份、电脑端 15 段实测站位和形状都没变，改回只看胜者后也没变）。
  - 第 5 步 · 2-1-2 前后错开（D2）：模板库没有对齐版 `rows-2-1-2`，换成 `rows-2-1-2-outer`（前宽后窄）和 `rows-2-1-2-inner`（前窄后宽）；旧编号照常解析、按 outer 画。名字（审查第 2 轮 C1，按主人原话「19 号叫"2-1-2（前后错开）"」）：两种错开和旧编号都叫「2-1-2（前后错开）」（`TWO_ONE_TWO_LABEL`，由 `describeRowCounts([2, 1, 2])` 给出；英文 2-1-2 (staggered)），别的形状名字不变。C1 以前存进项目的「队形 N · 2-1-2」存着的名字不改写，显示时换成「2-1-2（前后错开）」（第 2 轮收尾 F5，`displayFormationName` 只换自动名「队形 N · …」「新队形 … · …」及其副本的后缀，用户自己起的名字不动；对齐版 2-1-2 已经按前宽后窄的标准样子画，名字一致）；手动改站位时仍认作自动名、跟着换（`withShapeOfDancers` 认 `LEGACY_TWO_ONE_TWO_LABEL`）。手机竖屏队形总览卡片上名字单独截断，待确认的「?」另起一段字、不缩，名字再长也看得见（F5）。不带分排先验时，前宽后窄、中间那人离前排 ≥ 7 格的站位从前 3 后 2 改判 2-1-2（D2 有意的；离前排 ≤ 6 格仍是前 3 后 2；主人认可的卡没有因此翻成 2-1-2，手机 8 份里这样翻的只有 test2 136.8 秒和 Ditto 1 帧/秒 41–49 秒两处，见 `tests/formationTemplates.test.ts`）。
  - 第 5 步 · 每排倾斜与半排距死区（B1，`matchTemplate` 的 `lenientDepthJudgment`）：只在前后来自按人高归一的深度时，**判像不像**另做一次配准（每排整体倾斜夹在 ±0.15，两排以上同排前后偏差先扣 0.5 × 排距）；**挑模板仍按不倾斜、不扣排距的配准**（只有一排的模板例外）。同排前后差硬拒门槛 `max(12, 0.6 × 本段实测排距)`。
  - 第 5 步 · 缺人排除吸附（B4）：原始站位里是 `lost`、代表时刻前最后一次认出已超过 1 秒（`LOST_EXCLUDE_SECONDS`）的人不参与配对（`excludeFromMatch`），其余人配好后放进离他旧位置最近的空槽位；有把握的人不到 4 个不排除；这种队形标待确认（occluded）。
  - 第 5 步 · 吸附两头出错（基础修复派活单 C，`.workflow/basic-fixes/31-backend-result-c.md`）：
    - 蹲地深度：全员中位「框高 ÷ 前后 5 秒站立身高」< 0.75（蹲 / 坐 / 趴地）时，按人高归一深度的分母改用站立身高（`holdSegmentation.crouchedStandingHeight`，`relativeDepths` 和段内补位 `medH` 共用）；比框高不比髋到踝，趴地时腿伸着髋到踝几乎不短。
    - 一排的同排前后差硬拒也看扣掉整排倾斜后的差（两者取小；多排模板不扣）。
    - V 字 / 倒 V / 斜线 / 弧线的最小纵深（`formationShape.flatDepthOf` → `matchTemplate` 的 `flatDepth`）：有把握的人舞台坐标前后 ÷ 左右 < 0.25（模板自己允许的最扁：V 0.5 × 0.55、弧 0.42 × 0.55）且实际纵深 < 0.6 人高（没有地面远近时像素深度 < 0.07）时这几种形状不要。
    - 分排器没确认的排不能凭空造：前后来自深度时多排模板的排结构不是主结构的，相邻两排有把握的人前后均值至少差 `ROW_GAP_MIN`（6.5 格，备选结构 × 0.6），`matchTemplate` 的 `minRowGap`。
    - 方阵梯形收到 ±0.3；前 2 后 2 的梯形另出 `rows-2-2-outer` / `-inner`（叫「前 2 后 2」，区分说法前宽后窄 / 前窄后宽，和 2-1-2 共用列，梯形 ±0.5）。
    - 模板库：7 人以内三排相邻排人数差 3 的也出（7 人 1-4-2、2-1-4、4-1-2、2-4-1，6 人 1-4-1），每多差 1 人复杂度 +0.03（`ROW_JUMP_PENALTY`）；8 人起不出（加减人后的排法对不上、只多出散点误吸）；7 人以内「一宽排 + 两窄排」（3-2-2、2-2-3）出两窄排错开版 `-stagger-l/r`（另一排不动，区分说法「中排 / 前排偏左 / 偏右」）。前 3 后 4 默认就是后排站在前排空当里，没有另加。
    - 放宽判定（`lenientDepthJudgment` 且排结构被确认）时单人最大偏差也用扣倾斜、扣半排距以后的残差（`judgedMax`）。
    - 迟滞配准（`confirmVariants`）时备选结构里的多排也算排结构已确认（纵横比下限 0.08）；主配准不放，免得备选抢走主结构（ITZY 卡 4、Ditto 94.9 秒）。
    - 评测：`tools/pose-eval/basic_fixes_eval.mjs` 每段多 `snap`（自由队形张数 / 占比、各模板张数、吸附后单人最大位移），`--save-dance` 存整段结果；`tools/pose-eval/shape_dump.ts` 逐张导出吸附输入和候选排名。
  - 第 5 步 · 一列领头人约束（D1，`columnFeetDetail` / `columnOrderOf`）：一列按框底从低到高排（差 < 3% 中位框高算平手，纵队期间可见帧多的在前）；借来的框、`lost` 的人、没有框的人不算露面；纵队里看不见的人用纵队前后几秒第一次露面、就站在这条线附近的框底推（不收借来的框和与别人 IoU > 0.5 的框）；一直看得见、框底最低的领头人前面不排推出来的人。纵队窗口按 ±半个采样间隔对齐帧（`columnFeetDetail` / `columnOrderOf` 的 `sampleFps`，`withRegularShapes` 传 `run.sampleFps`；段起止是 round2 过的，每秒 1 帧的旧文件帧时间 7.007 用 ±1e-6 一帧都取不到——审查第 2 轮 S9），纵队前后露面的窗口也从这半个间隔以外算起（`inColumnEmergeWindow`：每秒 1 帧时纵队那一帧不再同时落进「纵队前露面」窗口，往外数的 3 秒也从纵队窗口的边上算起）。一列的待确认（审查第 2 轮 S7）：有人是推出来的或推不出来，或者段上记着一列以外的原因（排除法补号、挤成一团后推断的编号，`identity`）；不和段原来的 `needsReview` 取或——纵队段因为 `stacked`、纵队里有人看不见（`heldDancers > 0`）原来恒为待确认，取或就成了恒真。推出来 / 推不出来的人记一条 `occluded` 原因（推不出来的记 `whole`），复核页显示「X 号当时被挡住了」/「X 号一直被挡住」。
- **纵队判定**（`holdSegmentation.ts`）：高采样率下至少持续 0.5 秒（1 Hz 允许 1 帧）；≥ 2 个框沿用前后上下文可见性规则，只有 1 个框时须在整段前/后 2 秒内有至少 2 名隐藏舞者沿中线（≤ 0.6×人高）露面才算纵队。另外（基础修复派活单 B-4，2026-12-16，`stackRunLeavingOrSweeping`）：候选段的可见框并起来离画面左右边 < 0.25 个人高（排队下场 / 进场），或高采样率下每人横移中位 > 0.3、整簇横移 > 0.2 人高 / 秒（走位穿插）时不算纵队。
- **漏卡修补**（基础修复派活单 B，2026-12-16，`holdSegmentation.ts` / `autoFormationAnalysis.ts`）：
  - 排法站定通道第二轮半窗补检（B-3）：第一轮之后，只在离已有段（core / loose / 纵队 / 第一轮排法站定）≥ 1 秒的帧上改比前后各 0.5 秒（片头 / 片尾改比往里的两个相邻半窗），连成段后走同一套 `tryRun`，但整段首 / 末 1/3 去平移残差收严到均值 ≤ 0.11、单人 ≤ 0.3（半窗看不出慢慢收拢，只能靠整段首尾拦）。救回 2.5–4 秒两头被 ±1 秒窗口吃掉的真站定。
  - 大组个别人局部小动作（B-2，`robustWorstOf`）：在场 ≥ 6 人时每 6 人可有 1 人超过单人上限，但不超过 1 个人高；用在 core 段聚类 / 并段、独立宽松段首尾校验和排法站定通道的单人残差（实测只有排法站定通道起作用）。
  - 大组短时缺人（B-5，`maxFreshHeldDancersFor`、`FRESH_HELD_SECONDS = 3`）：6 人以上、缺的人都在 3 秒内露过面时比 `maxHeldDancersFor` 多容 1 人用待确认旧位置（`buildTrackedFrames`）；排法站定通道也按这个人数比。缺的人有超过 3 秒没露面的仍按 `maxHeldDancersFor`。
  - 试过没用的：站定速度门限左右改用两踝中点（和脚点任一过就算站着）——总覆盖 +29 秒但各段来回变、ITZY 多 1 张不在真值里的卡、studio-07 / 08 丢真站定，没采用。
- **代表帧稳定筛选、站位窗口中位数、遮挡/交叠/姿态与待确认原因**（`identityFrames.ts`、`autoFormationAnalysis.ts`）：`groupToSegment` 透传 `holdSource`（`core / loose / stack`），代表时刻优先从满足站定门槛、距段首尾 ≥ 0.3 秒且 ±0.5 秒框高变化率 `heightChangeRate ≤ 0.20` 的干净帧中取 `calmness` 最小者（若整段 `core` 帧均在姿态变化但段内有干净稳态附着帧，退到整段干净帧内筛选）；站位取代表时刻 ±0.5 秒（不足 3 帧按稳度取至多 5 帧）内每位舞者坐标的中位数并记入 `positionFrameTimestamps`。逐帧计算的 `occludedIds`（交叠 > 0.6 且前景框底更低 > 0.01×人高）与 `crouchedIds`（框高 ÷ 参考身高 < 0.75）按单个舞者剔除并补位或兜底，汇总写入 `reviewReasons`（`occluded` / `posture`）与 `needsReview = true`，用户确认后清空、存读盘保留。**待确认原因**（审查第 2 轮 S7、S8）：段上其余几种待确认原来不写原因，复核页没有原因行，现在记成 `identity`（`groupToSegment`，`TrackedFrame` 记下 `heldIds` / `guessedIds` / `inferredIds`）——靠旧位置顶上的人（一路纵队里看不见的人除外，一列归整时另记 `occluded`）、排除法补号的人、0.8 的帧超过一半时编号是推断的人；`identity` 只用来显示和合并原因，不降配准权重、不参与合并挑胜者；复核页排在被挡、蹲下、形状之后（「X 号当时没认准，编号或站位是推断的」；第 2 轮收尾 F4：原来排在形状前面，自由队形同时带 shape 和 identity 时「按原样显示」那一行被换掉，phone-1 146.5–153.8、phone-5 144.6–155.53、phone-6 144.02–157.03 三处，现在显示的那一行和第 2 轮以前一样）。复核页一行原因的优先级：编号改过 → 被挡 → 蹲下 → 形状待确认 → 认人没把握（`identity`）→ 合并进来的相邻几段里被挡 / 蹲下过（`nearby`，收尾 F4，见第 5 步「相邻同站位合并」）。手机 8 份里「需确认却没有原因」的队形改前 54 个，改后 0 个；对中度前景交叠（0.25 < 交叠 ≤ 0.60）但未达强遮挡的舞者，优先用同段内部（距段首尾 ≥ 0.3 秒）至少 3 帧低交叠帧相对无交叠锚点舞者对齐修补舞台 `y` 与前后深度，并在分排时降权。`cleanDepthFramesForSegment` 初始化编号时先放入 `segment.dancers` 全部编号再走同段补帧。
- **误差自适应分排、稳态框高辅助深度与相邻队形合并**（`holdSegmentation.ts`、`autoFormationAnalysis.ts`、`formationShape.ts`、`identityAnalysis.ts`）：`analyzeSegmentDepths` 统一计算各段相对深度、地面深度、稳态低分位（25%）框高（`stableBoxHeightDepths`，剔除被挡/交叠 > 0.25/蹲下/框高 > 1.08×参考高/宽高比 > 0.65/相邻帧框高变化 ≥ 5% 的帧）与站定脚点测量误差（`estimateFootDepthError`、`segmentDancerDepthErrors`）。分排门槛按 `max(现有门槛, 3.5 × σ_pair)` 随测量误差缩放，交叠舞者再乘 1.25；稳态框高仅作辅助——只在同时具备稳态框高与脚点深度的公共子集上取中位数、且两者方向确实矛盾（`df × dh ≤ 0`）时提高分排倍率（1.5×）并标为 `depthUncertain = true`，绝不单独推人进另一排。三人排中间突出门槛按 `max(0.02, 0.45 × 外侧主排间距, errMult × middleErr)` 随本段三人排外侧两人到相邻主排的真实排距缩放（不因中间人自身靠前而压低参考排距）；离分排或中间突出门槛 ±40% 以内（及被误差门限压制但超过基础门槛的边界）标为「排位模糊」（`rowCandidatesOf`），保守迟滞只在原主分排判为 `free` 或备选候选的 `rms` 明显优于主分排至少 `0.04` 且获胜模板排结构属于候选集时才替换（2026-12-02，合成方案第 3 步及返工 1）。独立纯函数 `mergeSimilarNeighbours` 在统一装配函数 `assembleFormationRunFromFrames` 中紧接 `buildAutoFormationAnalysisRun` 之后调用，位于 `maxFormations` 截断和生成过渡之前；连续合并 3 段以上时同步与首段 `firstSegment` 和紧邻上一原始段 `lastSegment` 过五道锁（间隔 ≤ 3 秒；`stage` 与 `image` 两道锁比较前先各自减去共同舞者位移中位数作为整体平移，且整体平移受上限约束：舞台中位平移 ≤ 15 单位、画面加权中位平移 ≤ 0.50 人高，去平移后的残差沿用舞台均距 ≤ 6.5 / 单人最大 ≤ 10 与画面 `layout ≤ 0.25` / `worst ≤ 0.5`；无左右或前后顺序互换；排结构相同，排结构锁仅放宽同为多排且每位舞者相对深度差在测量误差内的微差，一排 ↔ 多排绝不合并；合并后起止时间取并集，代表帧与站位按胜者规则取单段不平均）。**排法不变就合并**（2026-12-01，`sameArrangementThrough`）：两段代表时刻 ±0.5 秒的左右顺序相同、从前段结尾到后段开头每 0.5 秒取的 1 秒中位左右顺序都一样时，放宽 `gap` 锁、`stage` 锁里去平移残差的部分（整体平移仍 ≤ 15）和多排之间排数差 ≤ 1 的 `rows` 锁，但只放宽左右方向：两段代表时刻 ±0.5 秒中位脚点去整体平移后每人画面前后残差（按人高 ×5）仍要 ≤ 0.3，看不到的人用舞台 y 残差 ≤ 6.5 兜底（有人进出一排不合并，返工 1 审查 M1、返工 2 建议 3），两段代表时刻全组宽度相差不超过 1.4 倍；`order` / `stack` / `image` 锁与一排 ↔ 多排不放宽；每秒 1 帧的样本凑不够每人 3 个样本，不放宽。胜者是 core 时，并进来的 loose 段只延长起止、不进 `sourceFrameTimestamps`；`estimateFootDepthError` / `segmentDancerDepthErrors` 只用来源帧算测量误差（来回摆的帧不放大分排门槛）。同来源选胜者时，代表时刻离合并后段首尾 < 0.3 秒的让位，再比待确认档，待确认档相同时单独认得出确定形状（模板不是 free）的段优先（`segmentShapeOf`：对合并前的结果只跑一次 `withRegularShapes` 后查表；返工 1：studio-08 22.2 秒并进 33.0 秒后不再从菱形变自由）；合并后的站位、名字、代表时刻都取胜者段本身。
- **标准队形模板与两套站位**（`formationTemplates.ts`、`formationShape.ts`、`identityAnalysis.ts`，2026-11-30 起取代旧的「半吸附 / 分级跳过 / 位移上限」）：模板库按人数 2–15 参数化生成（一排、一列、斜线、V / 倒 V、三角与金字塔、多排（居中交错 / 铺满 / 等排错开）、对齐方阵、菱形、弧 / 倒弧、圆），左右以 x = 50 对称、前后以 y = 50 居中（2-1-2 只有前后错开的 outer / inner 两种，见上），横向步距所有排共用（2→28、3→24、4→20、5→17、≥6 铺满 [8, 92]），排距 2 排 22、3 排 18、4 排 15。`regularizeFormation` 先用含 ±40% 迟滞带的分排器（按人高归一的深度、站定误差、遮挡、地面纵深、`MIDDLE_FORWARD` 按 0.45×外侧主排间距缩放）给出主排结构与模糊候选作为先验，并采用保守迟滞（原主分排已有把握时仅在候选模板 `rms` 优出 ≥ 0.04 时替换，判为 `free` 时放开所有候选）；有手动舞台校准时采用两阶段配准：默认先用按人高归一深度换算的坐标（0.035 ≈ 6.5 格，保留 D1.3 中度交叠修补与同排前后差硬拒），仅当至少 2 个位置可靠（权重 ≥ 0.5）的人贴在同一条前 / 后边且确实还原到了舞台外（`squashedAgainstStageEdge`；只有 1 人碰边或碰边的是没检测到的人，照常按深度配准），或深度配准判为 `free` 时才改用不夹边单应舞台坐标（`unclampedStagePositionsForSegment`，只对贴边轴还原真实投影，限制在 `UNCLAMPED_STAGE_RANGE = [-50, 150]`，脚点在标定地面消失线上或另一侧的帧不用（`calibratedStageProjection` 返回 null），还原值没落在所贴边外侧时保留原值；存储和显示的 `rawDancers` 仍夹在 0–100，不改界面）。`withRegularShapes` 的 `calibration` 必填，必须和生成站位时是同一份（「存此刻」也传）。再由 `matchTemplate` 对每个候选模板做匈牙利一一配对（允许平移、缩放、有限纵横比与多排梯形；确认多排模板的纵横比扣分降至 0.25×），按偏差 + 复杂度 + 先验打分，左右 / 前后顺序不能翻转，前后差 ≥ 12 格的同排硬拒对所有 `w ≥ 0.5` 的非丢失舞者（含中度交叠 `0.6`）生效；位置不可靠的人只降权（丢失 / 整段兜底 0.25，被挡 / 蹲下 / 中度前景交叠 / 框高矛盾 0.6），不再因为有把握的人少整段放弃。门槛（偏积极，RMS ≤ 0.10、单人 ≤ 0.20 主跨度）用合成数据标定（`tools/replay/templateCalibration.ts`）。命中则 `snapToTemplate` 换成标准槽位；不像则保持原样、`shape = "free"`、加 `reviewReasons` 的 `shape`（形状待确认；复核页一行原因的优先级见上面「待确认原因」一条）。`withRegularShapes` 先存 `Formation.rawDancers`（原始站位）再写 `dancers`（标准队形）与 `templateId`；对调 / 补点名 / 改名改色（`runCorrections.ts`）两套站位同步；手动改站位（`withShapeOfDancers`）只重认形状、改自动名，不吸附。存档读写清洗 `rawDancers` / `templateId` / `shape` 原因，旧项目没有这些字段照常打开。
- **真实走位轨迹**（`realTrajectories.ts`、`formationTimeline.ts`、`mirrorView.ts`）：不存盘，从逐帧编号和脚点现算。每段过渡 = 上一队形站定段结束 → 下一队形站定段开始（整段）；去丢失 / 低分 / 被挡 > 60% / 蹲跳帧，画面里和舞台上各按步速切段挑最长的一串（≤ 3 帧的落选段是尖刺按短洞补，更长的是中途串号，标 `suspect` 直线连），对称平滑，≤ 1 秒 Hermite 补、更长的洞缓入缓出补（`filled`，被挡 3 秒以上也不整段退直线），看到的 < 35% / 可信的 < 50% 整段 `fallback: "linear"`。脚点（`routeGroundPointOf`）两踝都可信且高差 < 0.05 框高时取两踝中点（支撑脚换边不再切成串号）。接到队形站位：每个队形用站定段实测站位拟合一个「实测 → 显示」变换（横纵各自缩放夹在 0.67–1.5 + 平移，站定时没看到的人用原始站位），过渡中按时间插值作用在实测路线上，个人残差再线性摊开，残差按实测格数 > 16 退直线。走动段（`moveSegments`）：1 秒中位位置的 1 秒净速 > 0.5 人高 / 秒的帧连成段（间隔 < 0.5 秒连起来，净位移 < 0.4 人高的丢掉）；过渡不到 3 秒、某人算不出走动段、起止实测位移 ≥ 0.5 人高，且两个队形里他的显示站位也动了（> 4 格、和实测首尾位移方向一致，审查第 2 轮 A1）时（审查第 1 轮 S8），取他自己离开和到达的那一段当走动（`shortTransitionMove`，第 2 轮 A2 起不再整段过渡都算；收尾 F1 改按投影进度：平滑后的实测路线投到起点 → 终点方向上，离开 = 最后一次进度 < 10% 的时刻，到达 = 这之后第一次进度 > 90% 的时刻，起止点仍取首尾 0.3 秒的中位位置。原来 A2 用离起点 / 终点 0.3 人高的圈，起止只差 0.5–0.67 人高时只截到路线中间 10%–40%，一半的 S8 只剩 2–3 个点。另加一条：离开前在起点附近（顺着走的方向不到 0.25 人高、也不到起止距离的 0.4 倍）站了 0.5 秒以上、挪动不到 0.05 人高的，离开取站完的那一刻；到达前已经在终点附近这样站住的，到达取站住的那一刻——ITZY 未命名编舞(5) T7 4 号 64.1 秒先往前错了 3 格、站到 65.4 秒才走，只按进度离开是 64.1 秒，加这一条后时间条 65.0–66.2 换位，和主要动作 65.1–66.3 对得上），路线和其他人一样平滑、接到站位上。`activePoints` 只在走动段里动（停顿是平的）；残差太大退直线时也按走动钟在每段走动的起止各放一个点，停顿同样是平的（`clockLine`，第 2 轮 A3）。全组走动时段 `transitionActiveSpans` = 各人走动段的并集（间隔 < 0.5 秒合并，前后各留 0.2 秒）；自己的走动区间不足 1 秒的人，时间线让他用 1 秒走完，扩成的这一秒也包进走动时段（`ownMoveWindow`，第 2 轮 A4）；相邻两段之间不到 0.3 秒的「原地」直接并掉（`MIN_PAUSE_SECONDS`，收尾 F2：时间条不再出现这种极短的「原地」，缓动和时间条用同一套时段）；没有路线（没 activePoints：退直线、没有走动段）的人里显示位移最大的那个，显示位移 ÷ 走动时段总长不超过 `NO_ROUTE_MAX_SPEED` = 20 ÷ 0.4 ÷ 1.5 ≈ 33.3 格 / 秒（缓入缓出最快是平均速度的 1.5 倍，换算成任意 0.4 秒不超过 20 格，比项目口径 25 格留出余量），不够时以全组时段的中点为中心扩出一段够长的（夹在过渡里，碰到一头往另一头挪）也包进走动时段，他只在走动时段里挪、不在「原地」里挪（收尾 F1：原来 S8 把全组时段缩到约 1 秒，Contemporary Piece(1) 9.1–11.5 秒退直线的 5 号 0.4 秒冲 27 格）。过渡本身比需要的还短时（例如 0.4、0.7、1.09 秒的过渡）没法再扩，仍可能超过 25 格。
  - **时间线三段**（2026-12-14 主人拍板「走位线只画真正走动的那几秒、另给一个看整段的开关」）：默认模式下一段过渡分成「未换位」（`pre`，第一段走动之前，停在上一个队形）、「换位中」（`move`，第一段走动开始到最后一段结束；几段走动之间的停顿仍是换位中，时间条画「原地」）、「已到位」（`arrived`，最后一段走动之后，已经是下一个队形）。换位中每人按自己的走动区间沿 `activePoints` 走（不足 1 秒的扩到 1 秒；扩成的这一秒走动时段已经包进去，所以不会扩进「原地」，第 2 轮 A4；收尾 F3 删掉了 activeMoment 里另按所在时段夹一层的 `spansAround`，和这一条重复、撤掉也不变）；没有 activePoints 但起止不同的人只在走动的几段里直线挪：停顿时不动、停的位置按几段总时长的累计进度缓动（和以前一样），每段各自缓入缓出（`easedSpanProgress`，第 2 轮 A5）。不到 0.3 秒的停顿在走动时段里就并掉了（收尾 F2），缓动不再自己把短停顿和前后两段合成一段，时间条上标「原地」的地方谁都不动。点时间条落在换位线上、或同一段过渡里两段走动之间的「原地」上，不吸到队形块；还没换位、已经到位的「原地」照旧吸到队形块。图例的「原地」「空档」按时间条同一套时段列（`legendTrackKinds`），「完整路线」下没有轨迹（或全退直线）的过渡照样列空档（第 2 轮 A6）。同步页在「原始站位」「直线走位」两个开关都从本机读回来以后才算轨迹，打开页面只算一次（第 2 轮 A7）。全组都没有走动段的过渡照旧「空档 + 最后 3 秒直线」。「完整路线」开关（`TimelineViewOptions.fullPaths`，和「直线走位」互斥，按项目记住，两个都记成开时页面把完整路线落盘改成关）：有轨迹的过渡整段都是换位、按完整路线走。
  - 同步播放页开「原始站位」时，轨迹按 `formationsForView` 之后的队形重算，和时间线同一套端点（手动改过的队形两边都用改过的站位）；时间线拿到的端点和轨迹不一致时（`stageAtTime` 的 `positionOnPath` / `anchoredPath` 不带变换）按差值线性摊一次，差 > 35 格退直线。镜像用 `mirrorTrajectories` 翻 x。离线对照：`tools/replay/formationTemplateReport.ts` + `formation_template_visual.py`。

## 目录

| 目录 | 管什么 | 备注 |
| --- | --- | --- |
| `app/` | 路由（expo-router），每个文件只是把对应的 screen 挂上去 | `/` 作品库，`/editor` 三步向导（也是「检查编号」页），`/formation/[id]` 队形编辑，`/formation-sync` 编排谱（一览 / 跟视频看），`/settings` |
| `src/screens/` | 整页 | `GuidedProjectEditor` 是「视频 → 识别 → 检查」三步向导，不是编辑器；编辑器是 `FormationEditorScreen` |
| `src/components/` | 页面里的部件 | `workflow/` 是三步向导专用，`video/` 是播放器 |
| `src/cv/` | 识别相关的纯函数，不依赖 React；只返回结构化结果，不拼给用户看的句子（不引用 `i18n/`、`text/`） | `identity/` 是研究代码的逐位移植，当黑盒用，见下 |
| `src/state/` | 两个全局状态 | `ChoreographyContext`（项目内容，会存盘）、`EditorContext`（播放位置，不存盘） |
| `src/services/` | 存盘、读盘、`.dance` 导入导出、视频文件引用 | |
| `src/native/` | 调原生模块的薄封装 | |
| `src/i18n/` | 翻译入口 | 源码里写中文，`tx("中文")` 在英文界面下查 `en.ts`；不引用别的业务目录 |
| `src/text/` | 把 `src/cv/` 的结构化结果写成给用户看的句子 | 点名和预检 `identityText.ts`、时间线 `stageMomentText.ts`、换位摘要 `transitionText.ts`、识别报错 `analysisErrorText.ts`、存着的名字换语言 `displayNames.ts` |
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
   `identityConfidence` 现在由 `identityFrames.ts` 的 `personOf` 填固定值（点名认出的人 1，并框后推断的 0.8，排除法补的 0.6），
   `stableDancerSlots.ts` 的 0.55 门槛只是让这几种都通过。注意 `autoFormationAnalysis.ts` 把 `identityConfidence < 1` 都算成「猜的」（guessedDancers）。旧存档里的 `identityBreaks`、`formationMarkers`
   读入时丢掉，代码里已经没有这两个概念。
2. **轨迹时代的字段还在。** `Choreography` 的 `bpm`、`beatMarkers`、`waveform`、`dancers`，
   `EditorState` 的 `segment`、`beat`、`editMode` 等只是为了旧 `.dance` 格式留着的常量，没有功能。
3. **`src/cv/identity/` 区分冻结内核与产品合并层。** 冻结颜色内核（`prepare.ts`、`appearance.ts`、`anchors.ts`、`stitch.ts`、`combo.ts`、`ilp.ts`、`pipeline.ts`）仍与 Python 研究代码保持逐位一致，由 `tests/identityPort.test.ts` 基准对拍守护；产品侧的主模型跟踪（`tracker.ts`，以及主模型拼接里的运动方向 / 身高代价）、颜色纠错合并（`index.ts` 的 `mergeColourFallback`）与排除法收紧（`identityFrames.ts`）放开逐位约束，由 `tools/replay/identity/` 离线评测与指标测试守护。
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
