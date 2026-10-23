# studio-10 旧离线候选：69 个 IDSW 数值诊断

## 范围与结论边界

仅重读已冻结 studio-10 真值、1280 数值检测/OSNet 缓存、旧预测和旧信号；未读任何视频/帧/裁剪；未变更原预测、ID、阈值或真值。
原 evaluator 完整 overall 逐字段重放一致：IDSW=69，Frag=105，IDF1=0.9628494359980383。
69 是每人物 IDSW 事件，发生在 49 个采样时间点；不是 69 次独立物理交叉。恢复到正确编号也计入 IDSW；同一交换的双方可各计一次。
全部物理场景仍为 unknown_not_viewed。下表是互斥的数值证据优先归类，不是目视因果结论。嵌入错排仅表明固定 OSNet 参考分数不足，不能证明衣服相似；框重叠不是遮挡或交叉的目视证据。
真值是 mixed-authority，保留 human / agent_reviewed / machine；未将机器规则补全提升为人工。

## 分布

| 数值证据（优先：遮挡状态→长缺失→几何代理→嵌入错排→未知） | 事件数 |
|---|---:|
| 框重叠/横向次序翻转代理（非交叉确认） | 37 |
| unknown | 4 |
| 错误ID嵌入偏好（非服装相似确认） | 9 |
| 真值遮挡后再现（非本轮目视） | 18 |
| 命名输出长缺失后返回信号（>1s） | 1 |

独立多标签计数（可重叠，不可相加为总量）：

- 真值遮挡后再现（非本轮目视）：18
- 命名输出长缺失后返回信号（>1s）：4
- 框重叠/横向次序翻转代理（非交叉确认）：46
- 错误ID嵌入偏好（非服装相似确认）：53

## 每人最长正确连续段及两端断点

连续段按官方指标计算：全局每一检测采样点只要该人不正确就切断，包含真值遮挡/整帧 uncertain 排除；这不是单纯跟踪器断轨时长。时长是首尾 PTS 差，不给每段额外加 0.1 秒。

| 人物 | 开始–结束(s) | 样本数 | 首尾跨度(s) | 进入前一采样状态 | 结束后一采样状态 |
|---:|---|---:|---:|---|---|
| 1 | 85.1–109.0 | 240 | 23.9 | truth_occluded | detector_no_iou_0_5_candidate |
| 2 | 9.4–32.5 | 232 | 23.1 | truth_occluded | truth_interpolated_exclusion |
| 3 | 98.8–125.1 | 264 | 26.3 | truth_occluded | truth_occluded |
| 4 | 98.8–124.7 | 260 | 25.9 | wrong_identity_output_masked_by_truth_state | wrong_identity_output_masked_by_truth_state |
| 5 | 10.4–42.0 | 317 | 31.6 | wrong_identity_output_masked_by_truth_state | wrong_identity_output_masked_by_truth_state |

最长段结束断点分布：`{"detector_no_iou_0_5_candidate": 1, "truth_interpolated_exclusion": 1, "truth_occluded": 1, "wrong_identity_output_masked_by_truth_state": 2}`。
所有正确段结束断点分布（包含片尾自然结束）：`{"truth_occluded": 82, "truth_interpolated_exclusion": 25, "candidate_topK_pruned": 20, "tracker_output_missing_despite_retained_candidate": 3, "detector_no_iou_0_5_candidate": 23, "identity_assignment_error": 15, "wrong_identity_output_masked_by_truth_state": 13, "sequence_boundary": 5, "unmatched_despite_retained_candidate": 4}`。

断点解释：truth_occluded=既有真值遮挡；truth_interpolated_exclusion=真值为机器插值，按原规则不评分；uncertain_frame_exclusion=该采样点整体排除；detector_no_iou_0_5_candidate=可见真值处无 IoU≥0.5 缓存检测（不等于目视上完全漏人）；candidate_topK_pruned=缓存有匹配框但候选 top-K 后无匹配框；wrong_identity_output_masked_by_truth_state=匹配框已输出成别的编号，且该编号的真值状态导致输出被评分掩码移除，不是检测漏框；tracker_output_missing_despite_retained_candidate=候选保留但身份槽缺输出；identity_assignment_error=可匹配框被分配成其他编号；evaluation_geometric_ambiguity=官方保留前一关联造成几何匹配歧义，不能仅凭此认定外观模型故障。

旧离线算法是固定 offline:1..5 的全局分配路径，没有 ByteTrack 式 raw track termination；不能把排除点/身份槽缺输出一概叫跟踪器切断。

## 全部 69 个事件

| # | PTS(s) / 源帧 | 真值人物 | 命名ID变化 | 转换 | 真值来源 | 主数值证据 |
|---:|---|---:|---|---|---|---|
| 1 | 2.1 / 63 | 4 | 3→4 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 2 | 2.1 / 63 | 3 | 4→3 | recover_to_correct | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 3 | 2.2 / 66 | 3 | 3→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 4 | 2.2 / 66 | 4 | 4→3 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 5 | 3.0 / 90 | 3 | 4→2 | wrong_to_wrong_identity | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 6 | 3.1 / 93 | 3 | 2→3 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 7 | 3.1 / 93 | 4 | 3→4 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 8 | 3.7 / 111 | 3 | 3→2 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 9 | 3.8 / 114 | 3 | 2→3 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 10 | 4.2 / 126 | 2 | 2→3 | enter_wrong_identity | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 11 | 4.5 / 135 | 2 | 3→2 | recover_to_correct | human | unknown |
| 12 | 9.1 / 273 | 4 | 4→2 | enter_wrong_identity | human | unknown |
| 13 | 9.4 / 282 | 4 | 2→1 | wrong_to_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 14 | 9.5 / 285 | 4 | 1→3 | wrong_to_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 15 | 9.5 / 285 | 1 | 1→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 16 | 9.6 / 288 | 4 | 3→4 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 17 | 9.7 / 291 | 1 | 4→1 | recover_to_correct | human | 错误ID嵌入偏好（非服装相似确认） |
| 18 | 40.5 / 1215 | 2 | 2→1 | enter_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 19 | 40.5 / 1215 | 1 | 1→2 | enter_wrong_identity | human | 错误ID嵌入偏好（非服装相似确认） |
| 20 | 41.4 / 1242 | 3 | 3→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 21 | 41.5 / 1245 | 2 | 1→2 | recover_to_correct | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 22 | 41.5 / 1245 | 1 | 2→1 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 23 | 41.5 / 1245 | 3 | 4→3 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 24 | 44.8 / 1344 | 2 | 2→1 | enter_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 25 | 47.0 / 1410 | 2 | 1→2 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 26 | 60.6 / 1818 | 1 | 1→2 | enter_wrong_identity | human | 错误ID嵌入偏好（非服装相似确认） |
| 27 | 60.9 / 1827 | 1 | 2→1 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 28 | 67.5 / 2025 | 4 | 4→2 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 29 | 67.7 / 2031 | 4 | 2→4 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 30 | 82.7 / 2481 | 3 | 3→4 | enter_wrong_identity | human | 错误ID嵌入偏好（非服装相似确认） |
| 31 | 84.2 / 2526 | 2 | 2→1 | enter_wrong_identity | human | 错误ID嵌入偏好（非服装相似确认） |
| 32 | 84.6 / 2538 | 1 | 1→2 | enter_wrong_identity | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 33 | 84.9 / 2547 | 2 | 1→5 | wrong_to_wrong_identity | human | 命名输出长缺失后返回信号（>1s） |
| 34 | 85.1 / 2553 | 4 | 4→2 | enter_wrong_identity | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 35 | 85.1 / 2553 | 1 | 2→1 | recover_to_correct | human | 真值遮挡后再现（非本轮目视） |
| 36 | 85.2 / 2556 | 4 | 2→4 | recover_to_correct | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 37 | 85.3 / 2559 | 2 | 5→2 | recover_to_correct | agent_reviewed | 框重叠/横向次序翻转代理（非交叉确认） |
| 38 | 85.3 / 2559 | 3 | 4→3 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 39 | 97.0 / 2910 | 3 | 3→4 | enter_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 40 | 97.0 / 2910 | 4 | 4→3 | enter_wrong_identity | human | unknown |
| 41 | 98.8 / 2964 | 3 | 4→3 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 42 | 98.8 / 2964 | 4 | 3→4 | recover_to_correct | human | 错误ID嵌入偏好（非服装相似确认） |
| 43 | 124.9 / 3747 | 5 | 5→2 | enter_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 44 | 125.1 / 3753 | 5 | 2→1 | wrong_to_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 45 | 125.2 / 3756 | 5 | 1→5 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 46 | 130.7 / 3921 | 3 | 3→4 | enter_wrong_identity | human | unknown |
| 47 | 130.9 / 3927 | 4 | 4→3 | enter_wrong_identity | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 48 | 131.0 / 3930 | 3 | 4→3 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 49 | 131.8 / 3954 | 4 | 3→4 | recover_to_correct | human | 真值遮挡后再现（非本轮目视） |
| 50 | 142.0 / 4260 | 1 | 1→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 51 | 142.0 / 4260 | 4 | 4→1 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 52 | 142.7 / 4281 | 1 | 4→1 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 53 | 142.7 / 4281 | 4 | 1→4 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 54 | 142.8 / 4284 | 1 | 1→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 55 | 142.8 / 4284 | 4 | 4→1 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 56 | 143.2 / 4296 | 4 | 1→3 | wrong_to_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 57 | 143.2 / 4296 | 1 | 4→1 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 58 | 143.2 / 4296 | 3 | 3→4 | enter_wrong_identity | human | 真值遮挡后再现（非本轮目视） |
| 59 | 143.3 / 4299 | 1 | 1→4 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 60 | 143.3 / 4299 | 4 | 3→1 | wrong_to_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 61 | 143.5 / 4305 | 3 | 4→3 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |
| 62 | 143.5 / 4305 | 1 | 4→1 | recover_to_correct | human | 错误ID嵌入偏好（非服装相似确认） |
| 63 | 143.8 / 4314 | 4 | 1→4 | recover_to_correct | agent_reviewed | 错误ID嵌入偏好（非服装相似确认） |
| 64 | 154.5 / 4635 | 5 | 5→2 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 65 | 154.5 / 4635 | 2 | 2→5 | enter_wrong_identity | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 66 | 155.0 / 4650 | 5 | 2→5 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 67 | 155.0 / 4650 | 2 | 5→2 | recover_to_correct | human | 框重叠/横向次序翻转代理（非交叉确认） |
| 68 | 165.4 / 4962 | 2 | 2→4 | enter_wrong_identity | human | 错误ID嵌入偏好（非服装相似确认） |
| 69 | 166.6 / 4998 | 2 | 4→2 | recover_to_correct | agent_reviewed | 真值遮挡后再现（非本轮目视） |

## 复核与复现

SWITCH_EVENTS_69.json 包含每次的原 issue_ids、直接触发信号、前后命名与检测ID、正确参考/被分配参考余弦值、逐人真值框 IoU、采样点间横向相对次序变化、缺口状态与 confidence。
MANUAL_REVIEW_FRAMES.csv 是逐事件前一/当前/后一采样源帧清单，不是图片副本。需更宽时间窗才能判定的场景应继续保留 unknown，不从三帧几何推断动作。
LONGEST_SEGMENT_BREAKPOINTS.json 含每位最长段的前/后采样点和检测/保留/命名框 IoU；ALL_CORRECT_SEGMENTS.json 记录所有正确段；OFFICIAL_FRAGMENT_EVENTS_105.json 记录官方碎片事件及间隔状态分布。
EVIDENCE.json 记录精确命令、全部输入哈希、只读审计；每个输入前后 SHA-256 相同。execution-attempt-*.json 与 attempt-*.stdout.txt / attempt-*.stderr.txt 由外层命令记录每次实际进程结果；首轮事件序断言失败已保留，未删除失败。

```
C:\Users\zhou_\.codex\worktrees\51e2\Visualizing Dance Choreography\.tmp-tests\mainline-20261007\reid-runtime\.venv\Scripts\python.exe -B C:\Users\zhou_\.codex\visualizations\2026\10\12\01a13127-bf86-73d3-bbe8-e1f3e44c61db\switch69-diagnosis-20261018\diagnose_switches.py --root C:\Users\zhou_\Documents\Visualizing Dance Choreography --run C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\offline-identity-20261017-v1 --truth C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-10-pilot\user-annotations\formal-10hz-20261017\studio-10.truth-10hz.frozen.json --output C:\Users\zhou_\.codex\visualizations\2026\10\12\01a13127-bf86-73d3-bbe8-e1f3e44c61db\switch69-diagnosis-20261018
```
