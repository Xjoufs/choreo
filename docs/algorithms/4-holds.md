# 第 4 步 · 切队形

代码：`src/cv/identityFrames.ts` → `src/cv/holdSegmentation.ts`、`src/cv/unidentifiedHolds.ts`。找出大家都站定不动的时段（hold），每帧给出所属时段、来源 `standing / loose / stack` 和稳度 `calmness`。

所有门限按「人高 + 秒」归一，换视频、换远近都一样。切段只用脚点；左右站位第 5 步再换成髋中点。

## 站定（core）

- **左右两个半窗分别算**（`CALM_WINDOW_SECONDS`）：净位移速度 `netLayoutSpeed`（`NET_SPEED_LIMIT`）和平滑后的脚速 `rawFootSpeed`（`RAW_SPEED_LIMIT`），任一侧半窗同时达标就算站定；片头片尾某一侧太短（`MIN_HALF_WINDOW_SECONDS`）时只用另一侧。都不达标的帧标 `hold = null`，隔开前后段。
- **全员蹲着时脚速门限更严**（`CROUCH_RATIO`、`CROUCH_RAW_SPEED_LIMIT`）：静止的蹲姿仍出队形，但蹲着挪动不能算站定。
- 采样稀（间隔不小于半窗）时退化为前后各 1 帧，不检脚速。
- **稳度 `calmness`**（选代表帧用）由两侧窗口未平滑的脚速、框形变化率、净速、框高变化率和姿态惩罚相加。
- `core-merge` 固定用 `SAME_FORMATION_DISTANCE`；密采样下只用 `loose` 桥接很短的晃动（`CORE_BRIDGE_MAX_SECONDS`），不把过渡帧并进站位帧。
- 两个各自站满 `MERGE_MIN_SECONDS` 的站定段隔得近、两两站位差小时并成一段。
- 生成队形前，`autoFormationAnalysis.ts` 的 `missedSamplesBetween` 按实际相邻抽样时间戳判断是否漏采。即使断层后的首帧看不清，断层两侧也要各自满足站定时长。连续采样中单纯看不清的帧跳过即可。过渡和覆盖统计沿用相同的漏采判定。

## 宽松段（loose）

整组轻微晃动、不到站定标准但排法没变的时段。防止把慢慢走动当成站定：

- 整组左右 / 前后平均平移有上限（`LOOSE_MEAN_SHIFT_LIMIT`），前后按 `LOOSE_DEPTH_SPREAD` 加权限制离散度。
- 独立宽松段用宽窗净速，比较前后两半窗的中位脚点并和弦长取小；两端 1/3 的中位站位差和净速都达标才保留。这样保住非整周期的原地律动，又拦住单向漂移。单帧空缺不会把速度算成无穷大。
- 连续 3 段以上的小步漂移由 `collapseDrift` 只留首尾。

## 排法站定（sway，`addSwayHolds`，只在密采样下）

整组一起来回摆、排法不变的时段补成站定段（`loose` + `sway`），只填还没进任何合格段的帧。

1. **逐帧**比前后各 `SWAY_HALF_WINDOW_SECONDS` 的每人中位脚点，减去全组位移中位数后，残差均值和单人残差都要小（`SWAY_FRAME_RESIDUAL_*`），而且没有人明确换了左右。
2. 合格帧允许短空档连成段，至少 `SWAY_MIN_SECONDS`；首尾 1/3 去平移后是同一站位，全组净平移有上限。
3. **只放来回摆，不放单向走**：净平移稍大时还要求它在全组走过的路程里占比不高（`SWAY_MAX_DRIFT_SHARE`），左右、前后两个方向各自也这样查。单向慢慢挪、整组朝镜头推进或横移都不算站定。段首段尾之间有两人左右反过来也不收。
4. **先按样子切开再校验**：全组宽度明显变了，或全员在站 / 蹲之间换了并保持住，就在那里切开；渐变的那一截两边都不要。
5. **剔掉慢换位**：左右相邻两人的间距单向变大或变小、占路程大半，并且这两人在段外几秒内真的换了左右，就剔掉间距变化的过程再试两边。换位时一人先让半步，会让候选段只剩很短一截，所以不到 3 秒的短段用更细的步长取点、只看首尾净变化。不过时再按中位左右顺序的变化切开，剔掉变化点前后的换位过程再试两边（最多 `SWAY_MAX_SPLIT_DEPTH` 层）。
6. **放在 `collapseDrift` 之后**，补完再跑一次只收新段的 `collapseDrift`：否则新段会和原有两段凑成漂移串，把原有中间段吃掉。
7. **半窗补检**：第一轮后，只在离已有段 ≥ `SWAY_SHORT_KEEP_OFF_SECONDS` 的帧上改比更短的前后窗（片头片尾改比往里的两个相邻半窗），救回两头被长窗口吃掉的短站定。半窗看不出慢慢收拢，所以整段首尾残差收得更严（`SWAY_SHORT_SEGMENT_RESIDUAL_*`）。

代表帧离段首尾留边（`SWAY_REP_EDGE_*`），先挑全员站直的帧再比稳度。

**换左右的判断**（`pairSwappedLeftRight`）：两人左右差用两人**平均身高**去除，不各除各的；两边都超过 `ORDER_MARGIN` 且符号相反才算；身高和不是正数时不算。量细小变化时，两踝一样低（`SWAY_FEET_LEVEL_RATIO`）取两踝中点（`swayLateralX`），免得支撑脚换边看起来像换位。

## 纵队（stack）

- 密采样下至少持续一小段时间，1 帧 / 秒的素材允许 1 帧。至少 2 个框时看前后上下文谁可见；只有 1 个框时，前后 `STACK_SINGLE_BOX_EMERGE_SECONDS` 内至少要有 `STACK_SINGLE_BOX_MIN_EMERGED` 个藏着的人沿中线露面才算。
- **不是排队下场或走位穿插**（`stackRunLeavingOrSweeping`）：可见框的合并范围贴着画面左右边（`STACK_EDGE_GAP_HEIGHTS`），或密采样下每人横移、整簇横移过大（`STACK_MAX_*_SWEEP`）时，不算纵队。

## 人多时

- **个别人局部小动作**（`robustWorstOf`）：在场 ≥ `LARGE_GROUP_MIN_PEOPLE` 时，每 6 人可有 1 人超过单人上限，个别人的小动作不否掉整段；但走远了照样切开（6 人时上限 1 个人高，7 人起收到 `LARGE_GROUP_OUTLIER_DISTANCE`）。实测只有排法站定用得上，宽松段试过同样放宽没有用。
- **短时缺人**（`maxFreshHeldDancersFor`）：6 人以上、缺的人都在 `FRESH_HELD_SECONDS` 内露过面时，比 `maxHeldDancersFor` 多容 1 人用待确认的旧位置；排法站定也按这个人数比。有人缺得更久就仍按 `maxHeldDancersFor`。

## 缺号卡（`unidentifiedHolds.ts`）

在已有卡之间补「有人没编号」的卡：把已编号框和匿名框一起匹配到首帧的几何位置。窗口前三分之一、中间、后三分之一都要有观测，每个位置三段的中位站位要稳定，并限制两人反向横移。代表帧从前后都有观测的缺号帧里选，取「全员相邻位移速度的最大值」最低的一帧。

## 试过、不采用

站定速度的左右改用两踝中点（和脚点任一达标就算）：总覆盖变多，但各段来回变，多出真值里没有的卡，也丢了真站定。
