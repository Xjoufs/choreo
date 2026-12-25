# 第 6 步 · 编排谱、检查与编辑

代码：改动的纯函数 `src/cv/runCorrections.ts`、`formationRefit.ts`；轨迹和时间线 `realTrajectories.ts`、`formationTimeline.ts`、`mirrorView.ts`；换位摘要 `transitionSummary.ts`（文字在 `src/text/transitionText.ts`）。界面在 `FormationSyncScreen.tsx`（编排谱）、`ReviewStep.tsx`（检查）、`FormationEditor.tsx`（编辑）。

## 结果写到哪

- **第一次识别**（作品里还没有队形）直接写进项目并打开编排谱；**重新识别**先看「新识别的」，决定「换成新的」才替换，不会悄悄盖掉用户改过的东西。
- 检查编号页可以对调编号、删队形、存此刻；重建后，对调之前已确认的队形保持已确认，删掉的（`identity.removedSpans`）不再回来。
- 「存此刻」停在一个已有队形的时刻上时是「替换」：站位换成此刻识别到的位置，手动摆过的也换掉（把摆坏的队形恢复成识别结果就靠这一下），舞者的名字和颜色不变。问的那一句写明这一点；换完当场给一条撤销（和删队形一样：之后又有别的改动就不再动手）。
- **用户去掉的人，「存此刻」不替他加回来**（`dancersTakenOut`）：整支舞都去掉的人（识别把他放进过现在的某个队形，可现在哪个队形里都没有他），替换和新存的一刻都不带他；只从被替换的那个队形里去掉的人，替换不把他加回这个队形。判断用队形里存着的原始站位（老作品没存的，按识别结果里的同一个队形比）；手工建的队形没有名单可比，谁也不算被去掉。被留在外面的人在弹窗里写明。
- 检查页「几号是谁」的小图只列这支舞里还有的人（`dancersInDance`，同一条判断）；人离开一个队形时，这个队形的待确认原因里不再点他的名（`reviewReasonsAmong`），没把握的提示也只对还在这个队形里的人说（`doubtsAmong`）。

## 编排谱

- 页签「一览 / 跟视频看」。一览每张卡片下面是换位摘要：结构化结果 `summarizeTransition` / `summarizeDancerMove`，写成文字在 `transitionText.ts`。镜像时按翻过来的站位算，左右和小图一致。
- 页头一排编号是「只看一个人」，两个页签共用同一个选择。
- 自动名「队形 N」「队形 N · 形状」里的 N 只在显示的那一刻定：按队形现在按时间排第几（`displayFormationName(name, position)`，和时间条上方的数字、编辑页的「队形 5 / 8」是同一个数），存着的名字不改写。中间插入、删除、改时间以后，卡片、标签、标题和提示里的编号都和时间条一致；用户起的名字和「新队形 0:27」原样显示。界面里每一处调用都要给位置（`tests/formationNameCallers.test.mjs` 检查）。
- 手机竖屏的总览卡片上名字单独截断，待确认的「?」另起一段、不缩，名字再长也看得见。
- 「更多」里有改队形、检查编号（栈里下面那页向导）、重新识别。

- 「前后位置没把握」的橙色虚线圈（`depthUncertain`）什么时候去掉（主人 2026-12-25，两次定的合在一起）：
  - 点过「正确」的队形，圈全部去掉，不管人有没有被手动摆过。一个队形确认以后是什么样只有一处写：`cv/runCorrections.ts` 的 `confirmedFormation`（不再待确认、不留原因、标准队形和原始站位两份站位都去圈）。点「正确」（`CONFIRM_FORMATION_REVIEW`，作品里的和识别结果里的两份都处理，还没采用时页面看的是后一份）和「重新识别后位置没变、照旧算确认」（`mergeRebuiltKeepingEdits`）都用它，所以重算不会把圈带回来。
  - 不用确认的队形（识别时就没标待确认）里，人去挪了谁，谁的圈去掉（`withPlacedDancers` → `utils/depthUncertainty.ts` 的 `withoutSettledDepthDoubts`）。没挪的人圈还在：这种队形检查页上没有「正确」可点。
  - 还待确认的队形只摆不确认，圈不动；「亲手改过不算确认」这条规矩没有变。
  - 这次改动以前就确认过的旧作品，圈还留着：存下来的数据里「点过正确」和「本来就不用确认」是同一个样子，分不出来，所以打开时不补。挪一下那个人圈就去掉。

## 对调编号（`runCorrections.ts`）

- `swapDancersFrom(…, endTime?)` 只换 `[time, endTime)`；`corrections[].endTime` 可选，同一对人可以有多条首尾相接。
- 对调到哪为止：`nextConfirmationTime` 返回下一次点名，或两人中任一人的下一次并框事件；都没有就是到结尾。号只可能在这些时刻换人。
- 再识别时对调变成点名（`correctionsAsClicks`）：有终点的只在终点前找两人已经分开的帧。
- 读档清洗在 `storedAnalysisNormalization.ts`（`normalizeStoredCorrections`、`normalizeStoredMergeEvents`）。
- 「只在这个队形里对调」（`swapInFormation`）：换这个队形的站位，和它站定时段里的逐帧编号。三处要一致：这一段里视频上的编号跟着队形图换，段外不变；「几号是谁」的小图是整支舞的，不跟着换。做法：逐帧编号换过时队形里的 `trackId` 留在编号上（`swapDancerPlacement` 的第四个参数；用户自己加的队形没有站定段，逐帧编号不动，`trackId` 才跟着站位走）；这次对调记在 `identity.scopedSwaps`，`buildDancerReference` 读点名时刻的逐帧编号时先还原它。它不进 `corrections`：不带进再识别，不计入改错次数。之后整支舞的对调盖到这一段时，记录里的编号跟着换（`withCorrection`）。守着它的是 `tests/identityCorrection.test.ts`。

## 增减人和换摆法

- `formationRefit.ts` 给候选摆法（`refitAfterAdd`、`refitAfterRemove`、`rearrangeOptions`）和按范围批量重排（`refitAcrossFormations`）；`useFormationRefit.ts` 管一次重排的会话，`RefitBar.tsx` 是舞台下方的条。
- 当前是 2-1-2 或每排人数相同的错开时，另一种错开方式（`siblingTemplateId`）固定占最后一个名额：每人换到同一排、同一名次的槽位，只守前后顺序和同排左右顺序。前后两排左右交错本来就是这种换法要的，全局左右约束会把它整个拒掉。
- 同名摆法用 `templateVariantLabel`（前宽后窄 / 前窄后宽、前排偏左 / 偏右）区分，不靠序号。
- 换队员（`vacatedSpots.ts`，主人 2026-12-25）：新来的人直接站到走的人的位置，其他人不动。去掉人时队形把去掉之前谁站在哪记在 `vacated` 里（剩下的人照旧收拢或留空位）；之后加人，只要剩下的人还站在去掉之后的位置上，第一个候选就是「顶上空位」（`fill-gap`）：新来的人站走的人的位置，其他人回到去掉之前的站位。中间有人被手动挪过、又增减过别的人，记录作废，照常按摆法加人，不拿旧站位盖掉手改。新来的人用的还是走的人的编号时 `trackId` 跟着，检查页视频上那个位置的人仍是这个编号。当前队形能顶上、用户却改选别的摆法时，别的队形也不顶上。候选怎么摆、按范围批量增减仍归 `formationRefit.ts`（没动），`useFormationRefit` 改成经 `addOptions` / `refitWithVacancies` 调它。守着它的是 `tests/vacatedSpots.test.ts` 和 `tests/formationEditorWorkbench.test.mjs` 的「换队员」。
- 写回用 `REFIT_FORMATIONS`：`replaceLast` 为真时先退回上一步再写。所以从加人到点「完成」，不管换了几次摆法、改了几次范围，撤销都是一步。

## 真实走位轨迹（`realTrajectories.ts`）

不存盘，从逐帧编号和脚点现算。一段过渡 = 上一队形站定段结束 → 下一队形站定段开始。

- 丢失、低分、被挡多、蹲跳的帧先去掉。画面里和舞台上各按步速切段，挑最长的一串：很短的落选段是尖刺、按短洞补，更长的是中途串号，标 `suspect` 直线连（`SPIKE_MAX_FRAMES`）。
- 短洞用 Hermite 补，长洞缓入缓出补（`filled`），不整段退直线；看到的或可信的比例太低（`MIN_SEEN_SHARE`、`MIN_TRUSTED_SHARE`）才整段 `fallback: "linear"`。
- 脚点 `routeGroundPointOf`：两踝都可信且差不多高时取中点，支撑脚换边不会被切成串号。
- **接到显示的站位上**：每个队形用站定段的实测站位拟合一个「实测 → 显示」变换（横纵缩放夹在 `FIT_SCALE_RANGE`，加平移；站定时没看到的人用原始站位），过渡里按时间插值，个人残差线性摊开；残差超过 `MAX_RESIDUAL_SHIFT` 退直线。端点和轨迹不一致时按差值摊一次，超过 `MAX_ENDPOINT_SHIFT` 退直线。
- **走动段**（`moveSegments`）：净速够快的帧连成段（`MOVE_*`），原地小步去掉。
- **短过渡取他自己离开和到达的那一段**（`displacementMove`，`SHORT_TRANSITION_*`）：过渡很短、算不出走动段，但实测和显示都确实挪了、方向一致时，把平滑路线投到起点 → 终点方向上，按投影进度取离开和到达。不用「离起点 / 终点多远」的圈：起止很近时圈会截掉大半条路线。另外，离开前在起点附近站住过的，从站完那一刻算起；到达前已经在终点附近站住的，取站住的那一刻——先挪一小步又站住的人不会被算成早早出发。
- `activePoints` 只在走动段里动，停顿是平的；退直线时也按走动钟在每段走动的起止各放一个点（`clockLine`）。
- **全组走动时段**（`transitionActiveSpans`）= 各人走动段的并集，前后留 `ACTIVE_PADDING_SECONDS`。自己走动不足 `MIN_OWN_MOVE_SECONDS` 的人扩成这么久，扩出来的也包进去（`ownMoveWindow`）；短于 `MIN_PAUSE_SECONDS` 的「原地」并掉，时间条和缓动用同一套时段。
- **没有路线的人不许冲**：按位移最大的那个人和 `NO_ROUTE_MAX_SPEED` 算出需要多久，不够就以全组时段中点为中心往两边扩（夹在过渡里），他只在走动时段里挪。过渡本身比需要的还短时没法再扩，仍可能偏快。

## 时间线（`formationTimeline.ts`）

- **一个队形是一段时间**（主人 2026-12-25：「一个队形应该是多少秒到多少秒，这不是摆 pose，是在队形里跳舞」）。每个队形从几秒到几秒只有一个出处：`buildFormationTimeline` 算出来的 `start` / `end`，各页显示都取它，不拿 `Formation.videoTime`（代表画面时刻）当「这个队形的时间」。先后顺序：人亲手定的（`Formation.startTime` / `endTime`，`SET_FORMATION_RANGE` 写）> 识别出来的站定段 > 推算（手工队形）。
- **改起止时间的规矩**（`formationRangeProblem`）：相邻队形的起止不动，所以不能伸进前后两个队形（前一个的结束只是推算的时候它会跟着让）、不能超出视频、不能短于 0.1 秒。起止和这一段现在的一样就是没改，不报错（最后一个队形推算的结束也不超过视频长度）。代表时刻总留在这一段里，被甩到外面时贴到最近的一头，前后两段过渡标成待确认。
- **「添加队形」不落进别的队形的时间段里**（`planAddedFormation`，要传时间线）：有视频时，视频停在某个队形站着的那段时间里（识别出来的站定段或人定的起止）算这一刻已经有队形，不加，并说清那一段从几秒到几秒；只是推算出来的那一段不拦。没有视频时接在末尾队形结束之后，留 2 秒走位。新队形叫「新队形 0:47」（整秒，`addedFormationName`，和「存此刻」同一个取名）。
- **人定的结束就是开始走的时刻**（`moveStartTime`，`TimelineBlock.ownRange`）：前一个队形的结束是人亲手定的，没有真实轨迹时从那一刻起直线换位，一直走到下一个队形开始。识别出来的站定段后面照旧是「空档 + 最后一小段直线」。所以手工项目里不会出现「空档：没有识别到站定的队形」。

- **一段过渡分三段**（主人拍板：走位线只画真正走动的那几秒，另给一个看整段的开关）：「未换位」停在上一个队形，「换位中」是第一段走动开始到最后一段结束（中间的停顿仍是换位中，时间条画「原地」），「已到位」已经是下一个队形。
- 换位中每人沿自己的 `activePoints` 走；没有路线的人只在走动的几段里直线挪，停顿时不动，每段各自缓入缓出（`easedSpanProgress`）。时间条标「原地」的地方谁都不动。
- 点时间条落在换位线上、或同一段过渡里两段走动之间的「原地」上，不吸到队形块；还没换位、已经到位的「原地」照旧吸。
- 图例的「原地」「空档」和时间条用同一套时段（`legendTrackKinds`），不用真实轨迹时「空档」也看时间条上实际有没有。全组都没有走动段的过渡是「空档 + 最后一小段直线」（`MAX_MOVE_SECONDS`）。
- 「完整路线」（`TimelineViewOptions.fullPaths`）和「直线走位」互斥，按项目记住；两个都记成开时，页面把完整路线改成关。开着时，有轨迹的过渡整段都是换位，没有轨迹（或全退直线）的照样列空档。
- 同步页等「原始站位」「直线走位」都从本机读回来才算轨迹，打开页面只算一次。开「原始站位」时按 `formationsForView` 之后的队形重算，和时间线同一套端点。镜像用 `mirrorTrajectories` 翻 x。
