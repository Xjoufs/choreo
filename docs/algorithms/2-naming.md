# 第 2 步 · 点名

代码：`src/cv/anchorChoice.ts`（挑时刻）、`src/cv/precheckVerdict.ts`（预检分档）、`src/hooks/useAutoFormationAnalysis.ts` 的 `runAnchored`（流程）、`src/components/workflow/AnchorNamingPanel.tsx`（界面）。产出每个时刻的点击 `AnchorClicks` 和选点原因 `AnchorReason`。

## 挑哪些时刻

- **次数**：第一轮 `initialAnchorCount`（按视频时长），总上限 `maxNamingsFor`（大组更多），相邻两次至少隔 `ANCHOR_CHOICE_MIN_GAP_S`。
- **第 1 次选最清楚的时刻**（`first`）。清楚 = 框数等于人数、两两重叠不超过 `CLICKABLE_MAX_OVERLAP`、没有人的中心落进别人框里（纵队）。
- **之后选最需要确认的时刻**：用已有点名跑出的编号逐帧算可疑度——缺号、排除法猜的号、框重叠、左右交叉。找离已有点名远、可疑最密、后面又没有点名盖住的一段，取这段**结束之后**最近的可点时刻（`after-crossing` / `after-missing`）：人散开了才点得准，也正好验证穿插有没有认错。没有可疑段时取离已有点名最远的可点时刻（`gap`）。
- **挤成一团之后要点一次**（`after-crowding`，带 `dancers`、`conflict`）：至少 `CROWDING_MIN_PEOPLE` 人并框、或第一遍出过矛盾的事件，在大家分开后约 `CROWDING_SETTLE_S` 的可点帧要一次点名，和可疑段一起按「人多、离已有点名远」排。矛盾事件由调用方经 `options.conflictEvents` 传入。
- **复核页补点名**用 `nearestClickableTime` 在当前时刻前后一小段里自动吸附到最近的可点帧。
- **页面上说不说「这一刻大家分开了 / 刚分开」**由 `everyoneApart` 看这一页正画着的框：该到的人都有框、框两两不相叠（镜子里的框不算）才说；否则只说「请在这一刻确认谁是谁；挨得近的人看准了再点」。可点不等于分开——两个框交并比不超过 `CLICKABLE_MAX_OVERLAP` 就可点，一前一后叠着的两个人也会被挑中。这条只管文字，不影响挑哪一刻。
- **点完一轮还要不要再点**（`shouldSuggestExtraNaming`）：不只看覆盖率 `EXTRA_NAMING_COVERAGE`。还有没被后续点名盖住的 `conflictEvents`，或片头 / 片尾连续超过 `EXTRA_NAMING_EDGE_GAP_S` 没有点名而那里有可点画面，也建议再点 2 次（不超总上限）。覆盖率高不代表认对了：矛盾处认错的号也算「有号」。
- **点击是否有效**按身份管线 `labelAnchor` 的同一条规则当场判断并提示。

## 点名前后的流程

目标是少点几下。

- 首页选好视频就开始识别：首页用 `setPendingWizardAction` 留一个 `start-recognition`，向导页回到前台时取走。「打开已有队形的项目直接进编排谱」（`open-score`）和「编排谱里点重新识别」（`prepare-video`）用同一个办法。
- **人数在逐帧找人之后问**（检测和人数无关），默认填画面里最常见的人数（`computeTypicalDetectedCount`）。模拟检测要按人数造数据，仍然先问。
- 标地面不弹卡拦人：视频页一行可选入口，人数卡片里也有一个，标的时候卡片先收起。
- 逐帧找人做完后问「几位舞者？」，在这张卡上点「取消」只把卡片收起（主人 2026-12-25）：这次识别还等着（hook 的 `peopleRequest` 没有被取消），「正在识别」页上出「填舞者人数」，点了再打开；真要放弃走「取消识别」，那时逐帧找人的结果仍在内存里，再点「开始识别」不用重新等。模拟检测是先问人数再找人，那时没有东西可留，取消照旧是取消这次识别。
- **点完名不出预检卡**：点了几轮再劝「建议自己摆」很挫败。预检分档仍存在结果里（`identity.precheck.tier`），「一般 / 差」时在编排谱顶部提示去检查编号。要用户决定的卡只剩「视频太短」。
- 第一次识别做完，hook 给出 `completion`（`applied: true`），向导页据此直接打开编排谱，不弹「识别完成」。

预检的定义和文案来自冻结设计，见 [video-identity-import.md](../video-identity-import.md)。
