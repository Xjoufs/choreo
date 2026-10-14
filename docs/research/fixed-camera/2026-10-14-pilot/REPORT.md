# studio-05 正式真值冻结（2026-10-14）

**结论：10 Hz 真值完整，已登记为 studio-05 后续基线实验的唯一正式版本。** 106 个检测采样帧，每帧 4 人，共 424 条；每人 106 条，待补确认 0、未复核采样帧 0、评分插值 0。本次只核验标注完整性与确认来源，未运行跟踪评分，未重新人工判断画面。

- 2 号第 6、13、18 原始帧使用最新用户草稿中的已确认检测框，原值保留。
- 最新草稿中另外 57 个框的确认标记被清除，但与上一版已确认行整行内容一致。本次只继承这些已有人工确认，逐条记录来源；未改坐标、身份、角色或 provenance，未把插值升级为真值。
- 来源：23 条 `user_detection`、400 条用户确认的 `tracklet_proposal`、1 条 `manual_box`；本片无 `occluded` 记录。采样索引、时间戳、bundle 和视频哈希一致。
- 原草稿、旧导出和 BUNDLE 字节不变。BASELINE：367 条、57 条待确认，退出 1；MODIFIED：424 条、无待确认，退出 0；ROLLBACK：恢复原草稿哈希及相同输出，退出 1。补丁重放恢复正式文件相同 SHA-256。

正式文件：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-05-pilot\user-annotations\formal-10hz-20261014\studio-05.truth-10hz.frozen.json`

SHA-256：`b37e194fed434e7b5c473151c2855128a3a178de2343b2d64661653fd96a3617`

登记：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\research\2026-10-13-fixed-camera-tracking\GROUND_TRUTH_REGISTRY.json`。后续评分必须核对该路径与完整哈希，不得退回旧真值或自动替换。

下一段仍按顺序为 studio-10；其原片按需显示（不落盘帧图）的准备尚未完成，当前不能宣称已可标注。未读取 sealed/excluded 画面。开发素材上限仍为 12 人、约 3.6 分钟，未验证 15 人、5 分钟目标，验收阈值仍待用户最终确认。
