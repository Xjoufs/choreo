# 第 5 步 · 出结果

代码：`src/cv/autoFormationAnalysis.ts`、`neighbourMerge.ts`（合并相邻几乎相同的段）、`reviewReasons.ts`（待确认原因的合并和计数）、`stageProjector.ts`（画面点换算舞台坐标的唯一入口：手动校准，否则估地面，否则画面比例）、`overlapRepair.ts`（被挡住一截的人怎么补帧）、`formationShape.ts`（分排、认形状）、`formationTemplates.ts`（模板库和配准）、`groundPlane.ts`、总入口 `identityAnalysis.ts` 的 `buildAnchoredAnalysisRun`。把每个 hold 变成一个队形，产出预览 `AutoFormationAnalysisRun`。App、对调重建（`rebuildWithSwap`）和回放共用 `assembleFormationRunFromFrames`，不会各算各的。

## 装配顺序（`assembleFormationRunStages`）

1. 用**脚点**那份结果切段、合并相邻段。
2. 合并后每段的左右换成**髋中点**（`stagePositionX`：两髋可信取中点，否则两踝中点，都不行用脚点；`withBodyLateralPositions`）。脚点是支撑脚那只踝，宽步律动时偏离身体中线，而且有人偏左有人偏右，会把两人算成同一列。切段不换，换了会丢掉认可的卡；前后仍用脚点。
3. 吸附标准队形。
4. 之后才截断到 `MAX_FORMATIONS`、生成过渡。

合并时挑代表段认形状用严格口径（`withRegularShapes(..., { strict: true })`）。

## 站位和代表时刻

- **代表时刻**：优先从站定、离段首尾 ≥ `REP_EDGE_MARGIN_SECONDS`、框高变化率 ≤ `REP_HEIGHT_CHANGE_RATE_LIMIT` 的干净帧里取 `calmness` 最小的。整段 core 帧都在变姿态、但段内有干净的稳态帧时，退到整段干净帧里挑。
- **站位**：取代表时刻前后 `POSITION_WINDOW_SECONDS` 内每人坐标的中位数（帧太少就按稳度取几帧），用到的帧记入 `positionFrameTimestamps`。只看代表那一帧会吃到单帧抖动。
- **被挡、蹲下按人剔除**（`occludedIds`：交叠超过 `OCCLUDED_OVERLAP` 且前面那人框底更低；`crouchedIds`：框高 ÷ 参考身高低于 `CROUCH_RATIO`），只补这个人，不丢整帧，并记原因。
- **中度交叠**（`OVERLAP_FOOT_THRESHOLD` 以上、没到强遮挡）的人：用同段内部至少 3 帧低交叠帧，相对没被挡的人对齐，修补舞台 `y` 和前后深度，分排时降权。
- `cleanDepthFramesForSegment` 先把段里全部编号放进来再走同段补帧，免得干净帧里没出现的人漏掉。
- 段里有「每个人都由识别给出编号」的帧时，沿用旧位置或补号的帧不参与平均，也不当代表画面。

## 前后深度和分排

- `analyzeSegmentDepths` 统一算每段的相对深度、地面深度、稳态框高和站定脚点误差（`estimateFootDepthError`、`segmentDancerDepthErrors`）。
- **分排门槛随测量误差放大**（`ROW_ERROR_K`），交叠的人再乘 `OVERLAP_THRESHOLD_MULT`：测不准时不硬分两排。
- **稳态框高只作辅助**（`stableBoxHeightDepths`，低分位，剔除被挡、交叠、蹲下、框高偏大、过宽和框高突变的帧）：只在同时有框高和脚点深度的人上取中位数；两者方向确实矛盾时，提高分排倍率（`HEIGHT_DISAGREE_MULT`）并标 `depthUncertain`，**绝不单独把人推进另一排**。
- **三人排中间突出**（`MIDDLE_FORWARD`、`MIDDLE_FORWARD_ROW_GAP_RATIO`）：门槛按这三人外侧两人到相邻主排的真实排距缩放，不因中间人自己靠前就把参考排距压低。
- **模糊带和迟滞**（`rowCandidatesOf`、`ROW_HYSTERESIS`）：离分排或中间突出门槛很近的边界，以及过了基础门槛、只因测量误差没分开的边界，都标为「排位模糊」。只有原主分排判为 `free`，或备选模板明显更像（`HYSTERESIS_SWITCH_RMS_MARGIN`）且它的排结构在候选里，才换过去，免得把原本对的两排换坏。
- **蹲地时改用站立身高**（`crouchedStandingHeight`，全员框高明显低于前后几秒的站立身高时）做归一分母，`relativeDepths` 和段内补位共用。比框高不比髋到踝：趴地时腿伸着，髋到踝几乎不变。

## 标准队形模板

**两套站位**：`Formation.rawDancers` 存识别的原始站位，`dancers` 存吸附后的标准站位（大小照识别到的，见下）和 `templateId`。对调、补点名、改名改色两套同步；手动改站位只重认形状、改自动名，不再吸附。读档清洗这些字段，旧项目没有也照常打开。

**模板库**（`formationTemplates.ts`，`MIN_TEMPLATE_PEOPLE`–`MAX_TEMPLATE_PEOPLE` 人，按人数生成）：

- 一排、一列、斜线、V / 倒 V、三角与金字塔、多排（居中交错 / 铺满 / 等排错开）、对齐方阵、菱形、弧 / 倒弧、圆。左右、前后都以舞台中心对称；所有排共用横向步距（`STEP_BY_COUNT`、`FULL_WIDTH`），排距随排数（`ROW_GAP_BY_ROWS`）。
- **两种 V 照图上看到的叫**（主人 2026-12-25 定）：舞台图下边是观众，尖朝观众的画出来就是一个 V，叫「V 字形」（编号 `inverted-v`）；尖朝后台的叫「倒 V 字形」（编号 `v`）。编号是早先按相反的叫法起的，存在作品里，不改；旧作品里的自动名读档时按形状换成现在的叫法（`withPicturedWedgeName`），用户自己起的名字不动。
- 小组也出相邻排人数差较大的三排（上限 `MAX_ROW_JUMP`），每多差 1 人加 `ROW_JUMP_PENALTY`；人数超过 `MAX_PEOPLE_ROW_JUMP` 不出：加减人后的排法对不上，只多出散点误吸。
- 小组的「一宽排 + 两窄排」另出两窄排错开版（`-stagger-l/r`）；前 2 后 2 的梯形出 `rows-2-2-outer` / `-inner`；前 3 后 4 默认就是后排站在前排空当里，不另加。
- **2-1-2 只有前后错开**：没有对齐版，只有 `rows-2-1-2-outer`（前宽后窄）和 `-inner`（前窄后宽），都叫 `TWO_ONE_TWO_LABEL`（主人要求的名字）。旧编号照常解析、按 outer 画；旧自动名 `LEGACY_TWO_ONE_TWO_LABEL` 存着的不改写，显示时换成新名（`displayFormationName` 只换自动名和副本后缀，用户自己起的名字不动），手动改站位时仍认作自动名（`withShapeOfDancers`）。不带分排先验时，中间那人明显离开前排的前 3 后 2 改判 2-1-2，是有意的（`tests/formationTemplates.test.ts`）。

**配准**（`regularizeFormation` → `matchTemplate`）：

- 分排器给出的主排结构和模糊候选作先验；每个候选模板做匈牙利一一配对（允许平移、缩放、有限纵横比 `ASPECT_RANGE_*`、多排梯形 `TAPER_GRID*`；排结构已确认的多排少扣纵横比分，`CONFIRMED_ROW_ASPECT_PENALTY_SCALE`），按偏差 + 复杂度 + 先验打分。门槛 `TAU_RMS`、`TAU_MAX` 偏积极，用合成数据标定（`tools/replay/templateCalibration.ts`）。
- **左右、前后顺序不能翻转**（`ORDER_DX`、`ORDER_DY`）。
- **同一排里的人前后不能差太多**：硬拒门槛是 `SAME_ROW_DEPTH_LIMIT` 和「`SAME_ROW_DEPTH_GAP_SHARE` × 本段实测排距」取大，对所有有把握（≥ `SURE_WEIGHT`）的非丢失舞者生效。一排的模板也看扣掉整排倾斜后的差，两者取小；多排不扣。
- **位置不可靠只降权，不整段放弃**：丢失 / 整段兜底最低（`UNCERTAIN_WEIGHT`），被挡、蹲下、中度交叠、框高矛盾居中（`SHAKY_WEIGHT`）。
- **每排倾斜和半排距死区**（`lenientDepthJudgment`）：前后来自按人高归一的深度时，**判像不像**另做一次配准，每排可整体倾斜（`ROW_TILT_LIMIT`），两排以上同排偏差先扣 `ROW_DEPTH_DEADBAND_SHARE` 个排距；**挑哪个模板**仍按不倾斜、不扣的配准（只有一排的模板例外）。放宽且排结构已确认时，单人最大偏差也用扣过的残差（`judgedMax`）。
- **不能凭空造排**（`minRowGap`）：前后来自深度时，模板的排结构不是主结构的，相邻两排有把握的人前后均值至少差 `ROW_GAP_MIN`（备选结构按 `VARIANT_ROW_GAP_SHARE` 打折）。
- **太扁的不认 V 字、倒 V、斜线、弧线**（`flatDepthOf`、`FLAT_REJECT_SHAPES`、`FLAT_*`）：有把握的人前后 ÷ 左右太小、实际纵深也不够时这几种不要。
- 迟滞配准（`confirmVariants`）时备选里的多排也算排结构已确认，纵横比放宽；主配准不放，免得备选抢走主结构。
- **前后被拉长时 V 字、倒 V、弧形照认**（`APEX_SHAPES`、`ASPECT_STRETCH_CONFIRMED_APEX`）：没校准时前后距离是按人高归一的前后差乘固定倍数换算的，机位越高换出来越长。每一排的人数和主排结构一致的 V 字 / 弧形模板，前后拉长这一侧的纵横比上限放到多排上限的 2 倍，和同样排结构的方阵、多排按左右对得上的程度比；压扁那一侧不放（上一条）。圆形同理：每一排人数和排结构一致时拉长一侧用同一个上限，压扁一侧仍是 `ASPECT_RANGE_RING` 的下限。守着它的是 `tests/shapeDepthStretch.test.ts`。
- **缺人不参与配对**（`excludeFromMatch`）：代表时刻前 `LOST_EXCLUDE_SECONDS` 以上没露面的 `lost` 舞者不配，其余人配好后把他放进离旧位置最近的空槽位，队形标待确认；有把握的人不到 `B4_MIN_SURE_KEPT` 个时不排除。
- 命中就 `snapToTemplate` 换成标准槽位；都不像就按原样显示、`shape = "free"`，原因 `shape`。

**大小照识别到的画**（`recognisedSize.ts` 的 `withRecognisedSize`，主人 2026-12-25 定）：槽位是固定大小的，最后一步把每个标准队形的宽和深换成识别到的（左右、前后各一个倍数，按配好的人做最小二乘；丢失和整段没看清的人不参与）。排法不变：对齐、左右对称、居中到舞台正中。认形状、起名、合并、待确认都在这之前做完，不受影响。守着它的是 `tests/recognisedSize.test.ts`。

- 为什么：每个队形都画成固定大小时，三角形画窄、圆画大，视频里往里收的人在图上往外走；标了舞台地面，默认图的前后排距离也不变。12 段真实素材加盲审样例的 224 次走位里，默认图和识别到的方向相反的从 6 次降到 1 次。
- 宽度照识别到的；深度让图上的样子单看站位也认得回这个模板（不然拖一下人名字就变），认不回时分几步往模板的比例靠。
- 离得最近的两个人至少隔 `MIN_SPACING` 格（播放页圆点的直径），更挤的整体放大一点。所以很挤的队形比「原始站位」略大。
- 不管：认不出形状的（本来就照识别到的画）；一路纵队（后面的人被挡住，量不出多长，用标准长度）。整个队形站在舞台哪里也不管，仍居中（11-30 定的）。
- 编辑页「整理成标准」用同一套（`tidiedAtOwnSize`）：只排整齐，不改大小。
- 旧作品存着的站位不改写。对调编号后重建的队形，站位没变的也照原来的画（见 `6-review-and-editing.md`）；补点名是重新认人，整个作品按新大小画。

**有舞台标定时分两阶段**：先用按人高归一深度换算的坐标。只有至少 2 个可靠的人贴在同一条前 / 后边、而且确实还原到了舞台外（`squashedAgainstStageEdge`），或第一阶段判为 `free`，才改用不夹边的单应坐标（`unclampedStagePositionsForSegment`，限制在 `UNCLAMPED_STAGE_RANGE`）。

- 只有 1 人碰边、或碰边的人没被检测到，照常按深度配准。
- 脚点在标定地面消失线上或另一侧的帧不用（`calibratedStageProjection` 返回 null）；还原值没落在所贴那条边外侧时保留原值。
- `rawDancers` 仍夹在舞台内，界面不变。`withRegularShapes` 的 `calibration` 必须和生成站位时是同一份，「存此刻」也传。

## 一列（纵队）里谁在前（`columnFeetDetail`、`columnOrderOf`）

- 按框底从低到高排，很接近时（`COLUMN_TIE_HEIGHT_SHARE`）纵队期间可见帧多的在前。借来的框、`lost`、没有框的人不算露面。
- 看不见的人用纵队前后几秒第一次在这条线附近露面的框底推；不收借来的框和与别人重叠很大的框（`COLUMN_EMERGE_MAX_IOU`）。一直看得见、框底最低的领头人前面不排推出来的人。
- 纵队窗口按半个采样间隔对齐帧（`sampleFps`，`withRegularShapes` 传 `run.sampleFps`）。段起止是取整过的，每秒 1 帧的旧文件只差一点就一帧都取不到。露面窗口也从这半个间隔外算起。
- 一列的待确认：有人是推出来的或推不出来，或段上有一列以外的原因。不和段原来的 `needsReview` 取或：纵队段本来就因为看不见人恒为待确认，取或就成了恒真。

## 合并相邻同站位的段（`mergeSimilarNeighbours`）

紧接 `buildAutoFormationAnalysisRun`，在截断和生成过渡之前。连续合并 3 段以上时，同时和首段、紧邻上一段过锁，免得一步步漂走。

**五道锁**（`MERGE_NEIGHBOUR_*`）：间隔；`stage`（舞台站位）和 `image`（画面脚点）两道先各自减去共同舞者的位移中位数（整体平移本身有上限）再比残差；没有左右、前后互换；排结构相同，同为多排且每人深度差在测量误差内的微差放行，**一排 ↔ 多排绝不合并**。

**排法不变就放宽**（`sameArrangementThrough`）：两段代表时刻左右顺序相同，从前段结尾到后段开头每一步的中位左右顺序也一样时，放宽间隔锁、`stage` 锁去平移后的残差、和多排之间排数差 ≤ `ARRANGEMENT_MAX_ROW_COUNT_DIFF` 的 rows 锁。

- 只放宽左右：去平移后每人画面前后残差仍要小（`ARRANGEMENT_MAX_IMAGE_DEPTH_RESIDUAL`），看不到的人用舞台 `y` 兜底。有人进出一排不合并。全组宽度差有上限；`order`、`stack`、`image` 锁不放宽。
- 中间只少了**同一个**认不出来的人、其余人顺序不变、时间很短（`ARRANGEMENT_IDENTITY_GAP_MAX_WINDOWS`），也算不变：只是不因短的认人空档拆段，不补号。
- 每人样本不够（每秒 1 帧）时不放宽。

**紧挨着的两段更宽松**（`mayMerge`，`ADJACENT_MERGE_*`）：几乎没有间隔、中间左右顺序一路不变、每人相对深度差很小时，rows 锁（含一排 ↔ 多排）和 stage 锁不拦；整体平移过大和 `image` / `order` / `stack` 照旧拦。

**谁当代表**（`prefersMergedCandidate`）：代表帧框高稳 → 认得出确定形状 → core → 离段边远、待确认档低等，只看候选自己的原因；形状对合并前的结果只认一次再查表（`segmentShapeOf`），免得合并后从菱形变回自由；代表时刻离合并后首尾太近的让位。起止取并集，站位、名字、代表时刻都取胜者本身，**不平均**。胜者是 core 时，并进来的 loose 段只延长起止、不进 `sourceFrameTimestamps`；测量误差只用来源帧算，免得来回摆的帧放大分排门槛。

## 待确认原因

待确认的队形都要有原因（`reviewReasons`），用户确认后清空、存读盘保留。复核页一行只显示最靠前的一种：

| 顺序 | `kind` | 说什么 |
| --- | --- | --- |
| 1 | `renumbered` | 编号改过 |
| 2 | `occluded` | 当时被挡（推不出来时 `whole`：一直被挡） |
| 3 | `posture` | 当时蹲下 |
| 4 | `shape` | 不像任何标准队形，按原样显示 |
| 5 | `identity` | 当时没认准，编号或站位是推断的（旧位置顶上的、排除法补的、推断号过半的；纵队里看不见的人另记 `occluded`） |
| 6 | `nearby` | 合并进来的相邻几段里被挡或蹲下过，显示的是看得清的那一刻 |

- `identity` 排在 `shape` 后面：否则自由队形上「按原样显示」会被换掉。它只用来显示和合并原因，不降配准权重、不参与挑胜者。
- **合并后**（`mergedSegmentReasons`）：待确认取或；胜者自己的原因原样留着，各段的 `identity` / `shape` / `renumbered` 按种类合并编号；败者的被挡 / 蹲下，胜者那一刻没问题的人改记 `nearby`，不说「当时」。配准降权只看胜者自己的 occluded / posture。

## 评测

`tools/pose-eval/basic_fixes_eval.mjs` 每段报 `snap`（自由队形占比、各模板张数、吸附后单人最大位移），`--save-dance` 存整段结果；`tools/pose-eval/shape_dump.ts` 逐张导出吸附输入和候选排名；`tools/replay/formationTemplateReport.ts` + `formation_template_visual.py` 出对照图。
