# 固定机位跟踪 · 研究现状（T0-B，2026-10-23）

只抄已有结果，未运行任何新实验；数字取自 `docs/research/fixed-camera/2026-10-18-roi-round2/` 与 `tools/research/fixed-camera/`。
口径提醒：真值是 mixed-authority（human / agent_reviewed / machine），`agent_reviewed` 未经逐条人工复核；数据集上限约 12 人 / 3.6 分钟，**15 人 / 5 分钟未验证**。

## 每段开发视频

| 视频 | 真值状态 | 已跑配置数 | 最好配置（IDSW / IDF1 / 未提示交换 / 复核项每分钟） | 备注 |
| --- | --- | ---: | --- | --- |
| studio-05 | v1 冻结（`b37e194f…`，106 帧 × 4 人，`ACCEPTED_FOR_BASELINE`） | 24（ROI on/off 配对） | 22 个配置 IDSW 0 / IDF1 1.000 / 0 / 0.0；1280/10 的 ocsort 与 deepocsort 为 0 / 0.980 / 0 / 17.12 | 10.52 s；唯一有逐帧框真值的素材；`bundle_sha256 094d2b4b…` |
| studio-10 | v1 冻结（`845faf66…`，1789 帧 × 5 人）——**本机注册表路径，未入库**（5.32 MB 超单文件 1 MB 上限），SHA-256 见 `GROUND_TRUTH_REGISTRY.json`；**v2 未冻结**（570 条审阅，5 条 `needs_human` 待人工） | 24（ROI on/off 配对） | 1280/10 deepocsort：5 / 0.1169 / 0 / 17.79 | 178.8 s；v1 只作历史参照，新评分未跑（`NOT_RUN_PENDING_HUMAN`）；复核项 17.79 项/分钟 ≈ 新预算（3 项/分钟）的 6 倍 |
| studio-06 | 无（检测与特征已备：1990 采样帧、43,837 检测、512 维向量，104 个非法几何已隔离；选人 0、真值 0 行） | 0 | 未跑 | 199 s、12 人，最接近 15 人目标；按用户要求暂不分配编号 |
| studio-08 | 无 | 0 | 未跑 | `developmentLowResolution`，只报告不参与选配置 |
| studio-01 | 无 | 0 | 未跑 | `validation`，配置锁定前不得读画面或真值 |
| studio-03 | 无 | 0 | 未跑 | `validation` |
| studio-11 | 无 | 0 | 未跑 | `validation` |
| case1 | 无 | 0 | 未跑 | development（4 人，远景固定机位） |
| case3 | 无 | 0 | 未跑 | development（5 人，中景小目标） |
| case6 | 无 | 0 | 未跑 | `fixedCameraScope.excludedRecordingIds` 明确排除（虽 `studioCases` 行写 development，scope 为准） |

`sealed`（studio-02/04/07/09/13、case2/4/5/7/8）一段未开；`studio-12` camera-check、`studio-14` excluded 不变。

## studio-10 的 69 次交换

- 那是**旧离线候选**（1280 数值检测 + 冻结 OSNet，offline 全局分配 1..5），不是 24 个 ROI 配置中的一个：`IDSW=69`、`Frag=105`、`IDF1=0.9628494359980383`，见 `2026-10-18-roi-round2/diagnosis69/REPORT.md`。
- 69 是「每人物 IDSW 事件」，分布在 **49 个采样时间点**，不是 69 次物理交叉；恢复正确编号也计数，同一交换双方可各计一次。
- **ROI-on 后变成多少：本批文件里没有该候选的 ROI-on 直接对照**（24 组 ROI 配对全是 botsort/bytetrack/ocsort/deepocsort）。同族可比的只有 repaired-candidate-v2_1 的 1280/10 offline 配对：off `IDSW 71 / Frag 106 / IDF1 0.9589` → on `63 / 101 / 0.9689`。

## 相机运动补偿（CMC）

- `SUITE_POLICY.json` 记录 `cameraCompensation: "DISABLED"`、`nonFixedCameraBehavior: "DETECT_AND_WARN_ONLY"`；设计文件要求「不仅记录参数，还要测得运行时未执行补偿」。
- **三个跟踪器（BoT-SORT / ByteTrack / OC-SORT；另有 Deep OC-SORT）的运行时实测关闭证据未找到**——本批文件里只有参数级记录，没有「补偿未被执行」的运行断言。此项记为**未实测**，不当作已关闭。

## 其他已记录边界

- ROI round-2 共 48 次 ROI-on 打分（每视频 24 对），`ROOT_ROI_RESULT_CHECK.json` 复核 264 个记录文件、0 哈希不符、48 次全部 exit 0。
- `candidate_quality_goal_met=false`、`existing_alarm_replaced=false`：新前缀 margin 与旧的全局 min-marginal 不可直接比较，未宣称「480 → 50 以下」。
- 单元测试（round-2 记录）：context_metrics 36、assembly 10、roi_score_wrapper 7、legacy replay `EXACT_69_IDSW_105_FRAG`。
- v2 真值仍需 5 条人工判定（review_index 124/139/496/497/500）才能冻结。
