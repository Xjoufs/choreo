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
| 2 点名 | 挑画面清楚且最需要确认的时刻，用户给每个人点上编号（初始 3–5 次，上限 8 次） | 挑时刻 `src/cv/anchorChoice.ts`（`pickNextAnchorChoice`、`nearestClickableTime`、`initialAnchorCount`、`MAX_ANCHORS`），界面 `src/components/workflow/AnchorNamingPanel.tsx` | 每个时刻的点击 `AnchorClicks` 与选点原因 `AnchorReason` |
| 3 编号 | 把点名传播到每一帧的每个框；颜色可切开主模型矛盾段纠错；排除法仅补缺 1 人且前后 1 秒步速合理者 | `src/cv/identity/`（入口 `index.ts` 的 `runIdentityAsync`、`mergeColourFallback`）、`src/cv/identityFrames.ts`（`fillUnlabelledByElimination`） | 逐帧编号 `IdentityLabel[]` |
| 4 切队形 | 找出大家都站定不动的时段（hold）与每帧稳度分 | `src/cv/identityFrames.ts` → `src/cv/holdSegmentation.ts`（`frameMotionOf`） | 每帧所属站定段、`standing / loose / stack` 与 `calmness` |
| 5 出结果 | 换算俯视舞台坐标、取稳态中位站位、合并相邻几乎相同的段、吸附标准队形模板（保留原始站位） | `src/cv/autoFormationAnalysis.ts`（`buildAutoFormationAnalysisRun`、`mergeSimilarNeighbours`）、`groundPlane.ts`、`formationShape.ts`、`formationTemplates.ts`；总入口 `src/cv/identityAnalysis.ts` 的 `buildAnchoredAnalysisRun`（经 `assembleFormationRunFromFrames` 与 `rebuildWithSwap` 共用） | 一份**预览** `AutoFormationAnalysisRun` |
| 6 看编排谱、检查与编辑 | 第一次识别的结果直接写进项目并打开编排谱；重新识别时先看「新识别的」再决定「换成新的」。检查编号页上对调编号、删队形、存此刻；编辑器里手动改、增减人自动重排 | 改动的纯函数 `src/cv/runCorrections.ts`；界面 `ReviewStep.tsx`、`FormationEditor.tsx` | 项目里的 `formations` |

整条流程由 `src/hooks/useAutoFormationAnalysis.ts` 的 `runAnchored` 串起来。它在第 2 步会停下来等用户点完。

**少点几下的流程（2026-12-04）**：
- 首页选好视频后不用再点「开始识别」：首页留一个 `start-recognition` 的交代（`src/state/pendingFormationOpen.ts` 的 `setPendingWizardAction`），向导页回到前台时取走并开始。同一个办法还用于「打开已有队形的项目直接进编排谱」（`open-score`）和「编排谱里点重新识别」（`prepare-video`）。
- 人数在逐帧找人**之后**问（检测与人数无关），默认填画面里最常见的人数（`computeTypicalDetectedCount`）。模拟检测要按人数造数据，仍然先问。
- 标地面不再弹卡：视频页一行可选入口，人数卡片里也有一个（标的时候卡片先收起）。
- 点完名不再出预检卡拦一下。预检分档仍存在结果里（`identity.precheck.tier`）；「一般 / 差」时编排谱顶部提示去检查编号。只剩「视频太短」这一张要用户决定的卡。
- 第一次识别做完，hook 给出 `completion`（`applied: true`），向导页据此打开编排谱，不弹「识别完成」。

**编排谱**（`src/screens/FormationSyncScreen.tsx`，路由 `/formation-sync`）：页签「一览 / 跟视频看」。一览的每张卡片下面一行是换位摘要：结构化结果来自 `src/cv/transitionSummary.ts`（`summarizeTransition`、`summarizeDancerMove`），写成中文在 `src/utils/transitionText.ts`。页头一排编号是「只看一个人」，两个页签共用同一个选择。「更多」里有改队形、检查编号（就是栈里下面那页向导）、重新识别。镜像时摘要按翻过来的站位算，左右和小图一致。

**增减人自动重排**（编辑器）：`src/cv/formationRefit.ts` 给出候选摆法（`refitAfterAdd`、`refitAfterRemove`、`rearrangeOptions`）和按范围批量重排（`refitAcrossFormations`）；`src/hooks/useFormationRefit.ts` 管一次重排的会话，`src/components/RefitBar.tsx` 是舞台下方的「换摆法」条。写回用 `REFIT_FORMATIONS`：`replaceLast` 为真时先退回上一步再写，所以从加人到点「完成」不管换了几次摆法、改了几次范围，撤销都是一步。

### 第 2、3 步细则（点名与编号）

- **点名挑时刻**（`anchorChoice.ts`）：`initialAnchorCount(durationS) = clamp(ceil(durationS / 45), 3, 5)`，总上限 `MAX_ANCHORS = 8`，相邻点名最小间隔 `ANCHOR_CHOICE_MIN_GAP_S = 10` 秒。第 1 次按画面可点门槛（框数 = 人数、最大 IoU ≤ 0.25、无中心落入他框的纵队）选最清楚时刻（`first`）；第 2 次起用已有点名跑出的编号按帧算可疑度（缺号、排除法猜号、框重叠 > 0.25、左右交叉），找离已有锚点远且可疑最密且尚未被后续锚点覆盖的一段，挑段结束后最近的可点时刻（`after-crossing` / `after-missing`），无可疑段时挑离已有点名最远的可点时刻（`gap`）。复核页补点名通过 `nearestClickableTime(video, expectedPeople, time, windowS = 3)` 在 ±3 秒内自动吸附到最近可点帧。
- **交叉处按运动方向接人**（2026-11-30，`identity/tracker.ts`、`stitch.ts`，参数在 `prepare.ts` 的 `MAIN_MODEL_MOTION` 与 `TRACKER_DEFAULTS`）：参照 OC-SORT / Hybrid-SORT，关联代价加观测中心动量（交叉时按各自原方向接续，反向折返直接拒绝）、遮挡后恢复（用遮挡前干净观测和速度外推接回）、身高弱线索（有关键点用髋到踝长度，否则 25% 低分位框高）。test2 真值上同口径：真机那份 80.2%→88.5%、认错 117→20。
- **修编号串号**（2026-11-30，设计见 `.workflow/id-swap/20-design.md` 第一节）：
  - 跟踪器封锁（`identity/tracker.ts`）：一条轨迹在某一轮被判「分不清」时，它代价在「最好值 + margin」以内的框和它争的框当帧封锁，之后的低分框轮、丢失找回轮都不许拿，当帧各自另起新轨迹（以前丢失轨迹会在找回轮捡走这个框，test2-b 72–84 秒 2 号被认成 4 号就是这样来的）。
  - 并框事件（`tracker.ts` 的 `TrackMergeEvent`，存进 `IdentityVideo.mergeEvents`）：当帧刚丢的轨迹上一帧的框离一条继续存在的轨迹上一帧的框 < 0.5 个人高（人高优先髋到踝 × 2.1）记一次，同一帧相连的合成一个事件。认人后在 `identity/crowding.ts` 对上编号，`IdentityResult.mergeEvents`；存进项目用 `runCorrections.ts` 的 `withMergeEvents`（只存 ≥ 2 个有号的人、最多 200 条，`IdentityRunMeta.mergeEvents`）。
  - 同号矛盾切开重跑（`identity/pipeline.ts` 的 `runFrozenSteps`）：第一遍有同号重叠被停掉（stopped）或前后点名矛盾（conflict）的片段时，只把这些片段所在链经过的并框事件里继续存在的那条轨迹在事件那一帧切开，再跑一遍（最多两遍，`FrozenOptions.splitOnConflict = false` 可关）。被切的事件是 `IdentityResult.conflictEvents`。没有并框事件的保守 / 颜色模式只跑一遍，与以前逐位相同。
  - 把握度（`identity/crowding.ts` 的 `inferredMergeTimes` → `IdentityLabel.mergeTime` → `identityFrames.ts` 写 `identityConfidence`）：点名直接传播 1；只有单侧点名或规则推断、且这条链经过的并框事件里刚丢的轨迹之后又被找回（或该事件出过矛盾）的号 0.8（`INFERRED_IDENTITY_CONFIDENCE`）；排除法 0.6。`identityDoubts` 另加「0.8 的帧超过站定时段一半」；`identityDoubtEvents` 给原因。
  - 补点名（`anchorChoice.ts`）：三人及以上并框、或第一遍出过矛盾的事件，在大家分开（事件附近框互不重叠 / 整帧可点）之后约 0.5 秒的可点帧要一次点名，原因 `after-crowding`（带 `dancers`、`conflict`），和可疑段一起按「人多、离已有点名远」排；矛盾事件由调用方经 `options.conflictEvents` 传入。
  - 对调终点（`runCorrections.ts`）：`swapDancersFrom(…, endTime?)` 只换 `[time, endTime)`；`nextConfirmationTime(run, time, a, b)` 返回下一次点名或两人中任一人下一次并框事件 `{ time, kind }`（都没有为 null = 到结尾）；`corrections[].endTime` 可选，同一对人可以多条首尾相接；`correctionsAsClicks` 对有终点的对调取之后两人已分开的帧、只在终点前找。读档清洗在 `storedAnalysisNormalization.ts` 的 `normalizeStoredCorrections` / `normalizeStoredMergeEvents`。
  - 评测口径（`tools/replay/identity/scoring.ts`）：真值人数多于这一帧检测框数的格记「被挡格」，不进对 / 错 / 缺；`--legacy-scoring` 照旧计分以便和旧报告比较。报告另列「错认中待确认」（错认格里把握度 < 1 的）。
- **关键点定地面点和身高**（`src/cv/bodyPoints.ts`）：原生检测附带髋、膝、踝 6 点后，`groundPointOf` 取更靠下的可信踝点作支撑脚，`bodyLengthOf` 取髋到踝长度（×2.1 折成身高）；没有关键点时与以前的框底 / 框高规则完全一样。
- **颜色纠错**（`identity/index.ts` 的 `mergeColourFallback`）：不再因局部矛盾把整段颜色丢弃。对与主模型直接矛盾或同帧占号矛盾的子段，在颜色已完成视频级标定、干净样本 ≥ 3 且颜色相似度 `zColour ≥ 0.45`、相对主模型方余量 `≥ 0.50`（或同帧占号方无干净颜色样本）时，先统一切开通过检验的主模型矛盾子段（支持双方互换同时释放、不死锁），再按颜色重新分配并补齐无冲突未标部分；始终遵守点名硬约束与“一帧一号”。外观补空片段若次优余量 `< -0.10`（外观显著更像别人）则过滤。
- **排除法收紧**（`identityFrames.ts` 的 `fillUnlabelledByElimination`）：仅在缺 1 人且清楚框数 = 人数时触发，要求空框脚点与该舞者前后 1.0 秒内**真实已知位置**（不含排除法补出的帧）的距离均不超过 `(0.20 + 1.20 × dt) × 人高`；缺 2 人及以上不补，补出结果不回写为后续帧的参考位置。

### 第 4、5 步细则（切队形与出结果）

- **窗口门限与半窗进段**（`holdSegmentation.ts`）：所有门限按「人高 + 秒」归一。高采样率（采样间隔 < 0.5 秒）按左半窗 `[t − 0.5, t]` 与右半窗 `[t, t + 0.5]`（跨度 < 0.2 秒侧无效）分别计算净位移速度 `netLayoutSpeed`（≤ 0.15 人高/秒）与 0.2 秒中位数平滑后的脚速 `rawFootSpeed`（≤ 0.10；全员中位 `postureRatio < 0.75` 时改用 0.08，静止蹲姿仍出队形），任一有效半窗同时达标才进 `core`，否则标 `hold = null` 隔开前后段；采样 ≥ 0.5 秒时自动退化为 ±1 帧且不检脚速。代表时刻选帧用的稳度分 `calmness` 取双侧 ±0.5 秒窗口的未平滑脚速、框形变化率、0.5×净速、±0.5 秒框高变化率 `heightChangeRate` 与姿态惩罚 `2 × max(0, 0.85 − postureRatio)` 之和。
- **宽松段收紧与漂移处理**（`holdSegmentation.ts`）：`core-merge` 固定用 `SAME_FORMATION_DISTANCE`，高采样率下仅用 `loose` 桥接 ≤ 0.5 秒瞬时晃动、不把过渡帧并进站位帧；`sameArrangement` 限制整组左右/前后平均平移（≤ 0.35）与前后加权离散度（`LOOSE_DEPTH_SPREAD = 0.25`），独立 `loose` 段宽窗净速比较 `[lo, mid]` 与 `[mid, hi]` 两半窗有效帧中位脚点差（单帧空检不爆 `Infinity`）并与 2 秒弦长取小，且终验须前/后 1/3 中位站位差和净速达标才保留（保住 0.75 Hz 等非整周期原地律动）；连续 ≥ 3 段小步漂移由 `collapseDrift` 只留首尾。
- **排法站定通道**（`holdSegmentation.ts` 的 `addSwayHolds`，2026-12-01，只在高采样率下）：整组一起来回摆、排法不变的时段补成站定段（`loose` + `sway`），只填还没进任何够格段（core / loose ≥ 1.5 秒、纵队）的帧。逐帧比较 `[t − 1, t]` 与 `[t, t + 1]` 每人中位脚点，减去全组位移中位数后残差（左右 + 5×前后，按人高）均值 ≤ 0.25、单人 ≤ 0.55 且无人明确互换左右；合格帧允许 ≤ 0.8 秒空档连成段，段长 ≥ 2 秒，首 / 末 1/3 去平移后同一站位、全组净平移 ≤ 0.5 人高，净平移 > 0.2 时还要求它在全组平移走过的路程里占比 ≤ 0.8，左右（净挪 > 0.15）、前后（×5 后净挪 > 0.3）两个方向也各自这样查（只放来回摆，单向慢慢挪或整组朝镜头推进 / 横移都不算站定，2026-11-14 的教训）；段首 1 秒与段尾 1 秒之间有两人左右反过来（> 0.08 人高）也不收。整段先按样子切开（全组宽度相对这一截开头变化 > 1.3 倍、或全员中位姿态在站 / 蹲之间换了，且保持 ≥ 1 秒；宽度渐变的那一截两边都不要），每截再校验；左右相邻两人的间距（按全组宽度缩放后）单向变了 > 0.2 人高、占路程 > 0.8，且这两人在段外 4 秒内真的换了左右（慢换位），就剔掉间距变化的过程再试两边（返工 2，审查 N1）；不到 3 秒的短段改用 0.5 秒步长取点、只看首尾净变化（返工 3，审查 R1：换位时一人让半步后候选段只剩 2–3 秒）；不过时按 1 秒中位左右顺序变化切开、剔掉变化点前 2 秒到后 1 秒的换位过程再试两边（返工 1，审查 M2）。放在 `collapseDrift` 之后（免得新段和原有两段凑成漂移串把原有中间段吃掉），补完再跑一次只收新段的 `collapseDrift`。这种段的代表帧离段首尾 ≥ max(0.5 秒, 段长 × 15%)，先挑全员中位姿态比 ≥ 0.85 的站直帧，再按稳度挑（`groupToSegment`）。
- **纵队判定**（`holdSegmentation.ts`）：高采样率下至少持续 0.5 秒（1 Hz 允许 1 帧）；≥ 2 个框沿用前后上下文可见性规则，只有 1 个框时须在整段前/后 2 秒内有至少 2 名隐藏舞者沿中线（≤ 0.6×人高）露面才算纵队。
- **代表帧稳定筛选、站位窗口中位数、遮挡/交叠/姿态与待确认原因**（`identityFrames.ts`、`autoFormationAnalysis.ts`）：`groupToSegment` 透传 `holdSource`（`core / loose / stack`），代表时刻优先从满足站定门槛、距段首尾 ≥ 0.3 秒且 ±0.5 秒框高变化率 `heightChangeRate ≤ 0.20` 的干净帧中取 `calmness` 最小者（若整段 `core` 帧均在姿态变化但段内有干净稳态附着帧，退到整段干净帧内筛选）；站位取代表时刻 ±0.5 秒（不足 3 帧按稳度取至多 5 帧）内每位舞者坐标的中位数并记入 `positionFrameTimestamps`。逐帧计算的 `occludedIds`（交叠 > 0.6 且前景框底更低 > 0.01×人高）与 `crouchedIds`（框高 ÷ 参考身高 < 0.75）按单个舞者剔除并补位或兜底，汇总写入 `reviewReasons`（`occluded` / `posture`）与 `needsReview = true`，用户确认后清空、存读盘保留；对中度前景交叠（0.25 < 交叠 ≤ 0.60）但未达强遮挡的舞者，优先用同段内部（距段首尾 ≥ 0.3 秒）至少 3 帧低交叠帧相对无交叠锚点舞者对齐修补舞台 `y` 与前后深度，并在分排时降权。`cleanDepthFramesForSegment` 初始化编号时先放入 `segment.dancers` 全部编号再走同段补帧。
- **误差自适应分排、稳态框高辅助深度与相邻队形合并**（`holdSegmentation.ts`、`autoFormationAnalysis.ts`、`formationShape.ts`、`identityAnalysis.ts`）：`analyzeSegmentDepths` 统一计算各段相对深度、地面深度、稳态低分位（25%）框高（`stableBoxHeightDepths`，剔除被挡/交叠 > 0.25/蹲下/框高 > 1.08×参考高/宽高比 > 0.65/相邻帧框高变化 ≥ 5% 的帧）与站定脚点测量误差（`estimateFootDepthError`、`segmentDancerDepthErrors`）。分排门槛按 `max(现有门槛, 3.5 × σ_pair)` 随测量误差缩放，交叠舞者再乘 1.25；稳态框高仅作辅助——只在同时具备稳态框高与脚点深度的公共子集上取中位数、且两者方向确实矛盾（`df × dh ≤ 0`）时提高分排倍率（1.5×）并标为 `depthUncertain = true`，绝不单独推人进另一排。三人排中间突出门槛按 `max(0.02, 0.45 × 外侧主排间距, errMult × middleErr)` 随本段三人排外侧两人到相邻主排的真实排距缩放（不因中间人自身靠前而压低参考排距）；离分排或中间突出门槛 ±40% 以内（及被误差门限压制但超过基础门槛的边界）标为「排位模糊」（`rowCandidatesOf`），保守迟滞只在原主分排判为 `free` 或备选候选的 `rms` 明显优于主分排至少 `0.04` 且获胜模板排结构属于候选集时才替换（2026-12-02，合成方案第 3 步及返工 1）。独立纯函数 `mergeSimilarNeighbours` 在统一装配函数 `assembleFormationRunFromFrames` 中紧接 `buildAutoFormationAnalysisRun` 之后调用，位于 `maxFormations` 截断和生成过渡之前；连续合并 3 段以上时同步与首段 `firstSegment` 和紧邻上一原始段 `lastSegment` 过五道锁（间隔 ≤ 3 秒；`stage` 与 `image` 两道锁比较前先各自减去共同舞者位移中位数作为整体平移，且整体平移受上限约束：舞台中位平移 ≤ 15 单位、画面加权中位平移 ≤ 0.50 人高，去平移后的残差沿用舞台均距 ≤ 6.5 / 单人最大 ≤ 10 与画面 `layout ≤ 0.25` / `worst ≤ 0.5`；无左右或前后顺序互换；排结构相同，排结构锁仅放宽同为多排且每位舞者相对深度差在测量误差内的微差，一排 ↔ 多排绝不合并；合并后起止时间取并集，代表帧与站位按胜者规则取单段不平均）。**排法不变就合并**（2026-12-01，`sameArrangementThrough`）：两段代表时刻 ±0.5 秒的左右顺序相同、从前段结尾到后段开头每 0.5 秒取的 1 秒中位左右顺序都一样时，放宽 `gap` 锁、`stage` 锁里去平移残差的部分（整体平移仍 ≤ 15）和多排之间排数差 ≤ 1 的 `rows` 锁，但只放宽左右方向：两段代表时刻 ±0.5 秒中位脚点去整体平移后每人画面前后残差（按人高 ×5）仍要 ≤ 0.3，看不到的人用舞台 y 残差 ≤ 6.5 兜底（有人进出一排不合并，返工 1 审查 M1、返工 2 建议 3），两段代表时刻全组宽度相差不超过 1.4 倍；`order` / `stack` / `image` 锁与一排 ↔ 多排不放宽；每秒 1 帧的样本凑不够每人 3 个样本，不放宽。胜者是 core 时，并进来的 loose 段只延长起止、不进 `sourceFrameTimestamps`；`estimateFootDepthError` / `segmentDancerDepthErrors` 只用来源帧算测量误差（来回摆的帧不放大分排门槛）。同来源选胜者时，代表时刻离合并后段首尾 < 0.3 秒的让位，再比待确认档，待确认档相同时单独认得出确定形状（模板不是 free）的段优先（`segmentShapeOf`：对合并前的结果只跑一次 `withRegularShapes` 后查表；返工 1：studio-08 22.2 秒并进 33.0 秒后不再从菱形变自由）；合并后的站位、名字、代表时刻都取胜者段本身。
- **标准队形模板与两套站位**（`formationTemplates.ts`、`formationShape.ts`、`identityAnalysis.ts`，2026-11-30 起取代旧的「半吸附 / 分级跳过 / 位移上限」）：模板库按人数 2–15 参数化生成（一排、一列、斜线、V / 倒 V、三角与金字塔、多排（居中交错 / 铺满 / 等排错开）、对齐方阵、菱形、弧 / 倒弧、圆），左右以 x = 50 对称、前后以 y = 50 居中，横向步距所有排共用（2→28、3→24、4→20、5→17、≥6 铺满 [8, 92]），排距 2 排 22、3 排 18、4 排 15。`regularizeFormation` 先用含 ±40% 迟滞带的分排器（按人高归一的深度、站定误差、遮挡、地面纵深、`MIDDLE_FORWARD` 按 0.45×外侧主排间距缩放）给出主排结构与模糊候选作为先验，并采用保守迟滞（原主分排已有把握时仅在候选模板 `rms` 优出 ≥ 0.04 时替换，判为 `free` 时放开所有候选）；有手动舞台校准时采用两阶段配准：默认先用按人高归一深度换算的坐标（0.035 ≈ 6.5 格，保留 D1.3 中度交叠修补与同排前后差硬拒），仅当至少 2 个位置可靠（权重 ≥ 0.5）的人贴在同一条前 / 后边且确实还原到了舞台外（`squashedAgainstStageEdge`；只有 1 人碰边或碰边的是没检测到的人，照常按深度配准），或深度配准判为 `free` 时才改用不夹边单应舞台坐标（`unclampedStagePositionsForSegment`，只对贴边轴还原真实投影，限制在 `UNCLAMPED_STAGE_RANGE = [-50, 150]`，脚点在标定地面消失线上或另一侧的帧不用（`calibratedStageProjection` 返回 null），还原值没落在所贴边外侧时保留原值；存储和显示的 `rawDancers` 仍夹在 0–100，不改界面）。`withRegularShapes` 的 `calibration` 必填，必须和生成站位时是同一份（「存此刻」也传）。再由 `matchTemplate` 对每个候选模板做匈牙利一一配对（允许平移、缩放、有限纵横比与多排梯形；确认多排模板的纵横比扣分降至 0.25×），按偏差 + 复杂度 + 先验打分，左右 / 前后顺序不能翻转，前后差 ≥ 12 格的同排硬拒对所有 `w ≥ 0.5` 的非丢失舞者（含中度交叠 `0.6`）生效；位置不可靠的人只降权（丢失 / 整段兜底 0.25，被挡 / 蹲下 / 中度前景交叠 / 框高矛盾 0.6），不再因为有把握的人少整段放弃。门槛（偏积极，RMS ≤ 0.10、单人 ≤ 0.20 主跨度）用合成数据标定（`tools/replay/templateCalibration.ts`）。命中则 `snapToTemplate` 换成标准槽位；不像则保持原样、`shape = "free"`、加 `reviewReasons` 的 `shape`（形状待确认，优先级最低）。`withRegularShapes` 先存 `Formation.rawDancers`（原始站位）再写 `dancers`（标准队形）与 `templateId`；对调 / 补点名 / 改名改色（`runCorrections.ts`）两套站位同步；手动改站位（`withShapeOfDancers`）只重认形状、改自动名，不吸附。存档读写清洗 `rawDancers` / `templateId` / `shape` 原因，旧项目没有这些字段照常打开。
- **真实走位轨迹**（`realTrajectories.ts`、`formationTimeline.ts`、`mirrorView.ts`）：不存盘，从逐帧编号和脚点（`bodyPoints.groundPointOf`）现算。每段过渡 = 上一队形站定段结束 → 下一队形站定段开始（整段）；去丢失 / 低分 / 被挡 > 60% / 蹲跳帧，画面里和舞台上各按步速切段挑最长的一串（≤ 3 帧的落选段是尖刺按短洞补，更长的是中途串号，标 `suspect` 直线连），对称平滑，≤ 1 秒 Hermite 补、1–3 秒缓入缓出直线补（`filled`），> 3 秒 / 看到的 < 35% / 可信的 < 50% 整段 `fallback: "linear"`；端点偏差沿整段线性分摊（零跳变），偏差 > 35 格退回直线。`stageAtTime` / `timelineSegments` / `phaseTotals` 增加可选轨迹参数：有轨迹的过渡整段都是换位（不出空档），人按轨迹走（按时间线上的实际端点再分摊，标准 / 原始站位、手动改过都对得上），`moves[].path` 给画线用；退回直线的人和不给轨迹时与原来完全一样。镜像用 `mirrorTrajectories` 翻 x。离线对照：`tools/replay/formationTemplateReport.ts` + `formation_template_visual.py`。

## 目录

| 目录 | 管什么 | 备注 |
| --- | --- | --- |
| `app/` | 路由（expo-router），每个文件只是把对应的 screen 挂上去 | `/` 作品库，`/editor` 三步向导（也是「检查编号」页），`/formation/[id]` 队形编辑，`/formation-sync` 编排谱（一览 / 跟视频看），`/settings` |
| `src/screens/` | 整页 | `GuidedProjectEditor` 是「视频 → 识别 → 检查」三步向导，不是编辑器；编辑器是 `FormationEditorScreen` |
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
