# 第 3 步 · 编号

代码：`src/cv/identity/`（入口 `index.ts` 的 `runIdentityAsync`、`mergeColourFallback`）、`src/cv/identityFrames.ts`。把点名传播到每一帧的每个框，产出逐帧编号 `IdentityLabel[]`。

`identity/` 里分两层：**冻结内核**（`prepare`、`appearance`、`anchors`、`stitch`、`combo`、`ilp`、`pipeline`）和 Python 研究代码逐位一致，由 `tests/identityPort.test.ts` 守护，改了浮点运算顺序也算改结果；**产品层**（主模型跟踪 `tracker.ts`、主模型拼接里的运动方向和身高代价、颜色合并 `mergeColourFallback`、排除法）可以改，由 `tools/replay/identity/` 离线评测和指标测试守护。

点名是硬约束，任何一步都不改用户点过的框；一帧里一个号只给一个人。

CI 的 `tests/identityCrossing.test.ts` 用同一组三人合成检测，只改遮挡后的第二次点名，核对穿过和折返两种情况下每个框的编号、遮挡期间的缺号以及前后队形。它不需要本机素材。真实视频上的逐步指纹仍由 [ADR 0003](../adr/0003-pipeline-snapshot.md) 所述的本机测试核对。

## 跟踪和拼接（主模型）

- **交叉处按各自原来的方向接人**（`MAIN_MODEL_MOTION`、`TRACKER_DEFAULTS`，参照 OC-SORT / Hybrid-SORT）：关联代价加观测中心动量，反向折返直接拒绝；遮挡后用遮挡前的干净观测和速度外推接回；身高作弱线索（有关键点用髋到踝，否则用低分位框高）。只看框的位置，两人交叉时最容易互换。
- **分不清就都不拿**（`tracker.ts`）：一条轨迹在某一轮被判「分不清」时，它代价在「最好值 + margin」以内的框和它争的框当帧封锁，低分框轮、丢失找回轮都不许拿，当帧各自另起新轨迹。否则丢失的轨迹会在找回轮捡走这个框，把别人认成它。
  - 活跃轨迹轮里，近期丢失的轨迹（`lostRows`）对同一个框的恢复代价至少一样近（`lostCost` 不高于活跃轨迹自己的代价）也算歧义：防止活跃轨迹悄悄抢走刚重新出现的人。
  - 低分框同时和另一条没匹配上的活跃轨迹在同一交叉区里，也纳入竞争：交叉时双方分数都会降，不拦会互换。
- **并框事件**（`TrackMergeEvent`，`IdentityVideo.mergeEvents`）：当帧刚丢的轨迹，上一帧的框离一条继续存在的轨迹不到 `MERGE_NEAR_HEIGHTS` 个人高，就记一次；同一帧相连的合成一个事件。认人后在 `crowding.ts` 对上编号；`withMergeEvents` 存进项目时只留至少 2 个有号的人的事件，并限制条数。
- **同号矛盾切开重跑**（`pipeline.ts` 的 `runFrozenSteps`）：第一遍有同号重叠（stopped）或前后点名矛盾（conflict）的片段时，只把这些片段所在链经过的并框事件里继续存在的那条轨迹，在事件那一帧切开再跑，最多两遍（`FrozenOptions.splitOnConflict` 可关）。被切的事件是 `IdentityResult.conflictEvents`。没有并框事件的保守 / 颜色模式只跑一遍，和冻结内核逐位相同。
- 窗口里查找片段时不看被排除的轨迹（例如镜子里的人）。

## 颜色纠错（`mergeColourFallback`，参数 `COLOUR_CORRECTION_DEFAULTS`）

- 主模型优先，颜色用来补空和纠错。局部矛盾不再让整段颜色作废。
- 颜色能切开主模型的条件：视频级服装可分度 `S` 不低于门禁（可比对数 ≥ `PRECHECK_MIN_PAIRS` 时才看）、颜色已完成视频级标定、干净样本够、相似度够高、比主模型那一方领先够多（同帧占号方没有干净颜色样本时不比）。
- 先**统一**切开所有通过检验的矛盾子段，再按颜色重新分配：两人互换时必须同时放开，否则一方占着号，另一方永远换不过来。
- 视频级 `S` 太低时禁止颜色切开主模型；`S < 0` 时补空的余量门槛随混淆幅度连续抬高，有上限。衣服一样时颜色不该做主。
- 不是硬锚的来源（`appearance` 和颜色支路 `rule1/2/3`）一律校验相对次像的人的余量，不能绕过。

## 把握度

| 值 | 哪些号 |
| --- | --- |
| 1 | 点名直接传播 |
| `INFERRED_IDENTITY_CONFIDENCE` | 只有单侧点名或规则推断，而且这条链经过的并框事件里刚丢的轨迹后来又被找回，或该事件出过矛盾（`inferredMergeTimes` → `IdentityLabel.mergeTime`） |
| `GUESSED_IDENTITY_CONFIDENCE` | 排除法补的 |

一段里推断的号超过 `IDENTITY_DOUBT_SHARE` 时 `identityDoubts` 报疑问，`identityDoubtEvents` 给原因；所在队形标待确认，原因 `identity`（见 [第 5 步](5-formations.md#待确认原因)）。

## 整段排除法（`fillUnlabelledByElimination`，参数 `ELIMINATION_*`）

一段时间里只缺 1 人、又恰好有 1 个没编号的强框时，把这条框整条补上那个人的号。宁可漏补也不补错，所以条件都很严：

- **逐帧条件**：恰好缺 1 个编号；强框数（≥ `FILL_MIN_SCORE`）正好等于人数；已编号的正好少 1 个，而且把握度全是 1——拿不确定的同伴当排除前提，会把错误传下去。
- 每个已编号的人的框都要一一配上这一帧一个不同的强框（二分图匹配）。配不上的是从邻帧借来的旧框，这时框数只是凑巧对上，他自己的真框会被当成缺的那个人。
- 没编号的框恰好 1 个（和已编号框重叠到 `FILL_SAME_BOX_IOU` 的算同一个框），分数够高、和已编号的框不重叠、框高和同帧别人差不多，而且和上一帧补的框接得上（重叠或步速）。
- 缺 2 人、或多出第二个没编号的框，当场截断；不满足的帧算中断，中断超过「`ELIMINATION_TRACK_MAX_GAP_SECONDS` 和 1.5 个采样间隔取大」就另起一条。
- **最短长度按帧数算、随采样率折算**（`eliminationMinFrames`），不看实际时间戳差。采样间隔用 `sampleFps`（App 传 `ANALYSIS_SAMPLE_FPS`，回放传文件里存的），不取帧间隔中位数：高帧率源抽帧后间隔长短交替，中位数会随帧数奇偶翻转。
- **首尾矛盾检查**：链首和这人此前最后一次**真实**编号比，链尾和此后第一次真实编号比，不论隔多久，脚点差超过「基础 + 速度 × 间隔」个人高（`ELIMINATION_CONTRADICTION_*`）就整条不补。间隔很长时门槛会超过画面宽、基本不起作用：几秒后人确实能走到任何地方，封顶会错拒真补号，所以不封顶，靠「一律待确认」兜底。
- **邻帧占位检查**：链首前 / 链尾后紧挨着的帧里，若有另一位高把握的人正占着这个框、到链边界帧却跳到了别处，说明上游刚串号，整条不补。
- 补出来的号所在队形一律待确认；它不当已知位置，不能再往下推。
- 有伴舞或有人被挡、框数对不上时不补。

回放（`replayDance.ts` 的 `refillEliminationForReplay`）在存着的帧上重跑一遍，采样率用文件里的。`--old-fills` 决定旧版补号怎么办：`strip` 去掉再按现规则补，`keep` 原样留着，`auto`（缺省）在文件里有「一帧补 ≥ 2 人」时 keep——那是更早一版，认人编号也和现在不同，去掉后整段会没了——否则 strip。

## 外观特征（只在电脑端研究用，没有上手机）

原生 `detectVideo` 不出特征，`VideoDetection.embedding` 是可选字段；不带特征时下面都不生效，颜色那条路逐位不变。

- 特征向量在检测过滤后逐框校验，用有效向量里最常见的维度（打平时取先出现的）；维度不同的只算这个框缺特征，不让整段作废。
- 带特征时 `appearance.ts` 改用特征余弦（`appearanceMode = "osnet"`，正负例同一套，备用标定 `FALLBACK_CALIBRATION_OSNET`）；`{ appearance: "fused" }` 按 `DEFAULT_FUSED_ALPHA` 加权两路。主模型（`colourCues: false`）连特征一起丢掉。
- 特征由电脑端脚本 `osnet_features.py`（不在仓库里）写成旁路文件，`app_replay.ts --osnet-dir --appearance` 读入。

**特征路径**（`featurePath.ts`，开关和门槛 `FEATURE_PATH_DEFAULTS`）：`osnet` 模式下不再「主模型一遍 + 外观一遍 + 合并」，改成一遍解完：

1. **统一分段**（`pipeline.unifyVideo`）：外观用主模型跟踪器的跟踪段和并框事件，在上面重新标定；拼接只按动作，链不随取到哪些截图变化。外观拼接只作独立的点名接续证据，用于同号竞争，不替换主分段。
2. **原子段否决**（`atoms.ts`）：跟踪段在并框事件处切成原子段。号是传过来的、自己没被点中、也没被前后两次点名同时证实的原子段，整段外观明显更像别人（≥ `vetoBeta`）就切下来、禁掉原号、只重解一次分配；差得不多的（≥ `vetoWeak`）号保留但标没把握。被否决后没人接手的段，同时段拿着「它更像的那个号」的标签也标没把握，排除法不会把被否决的号补回去。
3. **余量门**：外观 / 规则 3 给的号要比第二像的号领先 `assignMargin`，否则不出标签。
4. **取样计划**（`planAppearanceSamples`，预算 `SAMPLE_PLAN_BUDGETS`）：只看主模型和点名就定出要算特征的截图——每个原子段几张，点名段、要验的段、点名前后更多，有拼接候选的跟踪段头尾补几张。`appearance.ts` 相应先筛后抽（`FEATURE_FIRST_SAMPLING`）。
- 截图质量由检测分、相交覆盖比例、相对框高决定（`SHOT_QUALITY`）；各种预算都按质量分格并补满空格，比较、重新标定和全帧模式用同一条规则。
- 完整点名帧里没点到的干净框，可以否定一条没有正点名的整链。
- 统一路径不允许未来的并框追溯降级独立的外观分配；点名传播和实际并框之后的降级不受此限。
- 正负中位差小于 `MIN_CALIBRATION_GAP` 时不做原子段否决：标定分不开，否决不可信。
- 检测对不上、或外观标定退回备用值时自动走旧路径（`stats.featurePathFallback`）；`unified: false` 也走旧路径。颜色模式、`fused` 模式、不传外观 video 都不进这条路径。

评测：`basic_fixes_eval.mjs --sample-plan A|B|C --fp-*`。真值人数多于这一帧检测框数的格记「被挡格」，不进对 / 错 / 缺（`tools/replay/identity/scoring.ts`，`--legacy-scoring` 照旧计分以便和旧报告比）；报告另列「错认中待确认」。
