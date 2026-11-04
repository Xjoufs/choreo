# 固定机位跟踪 · 研究现状（T0-B，2026-10-23）

只抄已有结果，未运行任何新实验；数字取自 `docs/research/fixed-camera/2026-10-18-roi-round2/` 与 `tools/research/fixed-camera/`。
口径提醒：真值是 mixed-authority（human / agent_reviewed / machine），`agent_reviewed` 未经逐条人工复核；数据集上限约 12 人 / 3.6 分钟，**15 人 / 5 分钟未验证**。

## 每段开发视频

| 视频 | 真值状态 | 已跑配置数 | 最好配置（IDSW / IDF1 / 未提示交换 / 复核项每分钟） | 备注 |
| --- | --- | ---: | --- | --- |
| studio-05 | v1 冻结（`b37e194f…`，106 帧 × 4 人，`ACCEPTED_FOR_BASELINE`） | 24（ROI on/off 配对） | 22 个配置 IDSW 0 / IDF1 1.000 / 0 / 0.0；1280/10 的 ocsort 与 deepocsort 为 0 / 0.980 / 0 / 17.12 | 10.52 s；唯一有逐帧框真值的素材；`bundle_sha256 094d2b4b…` |
| studio-10 | v1 冻结（`845faf66…`，1789 帧 × 5 人）——**本机注册表路径，未入库**（5.32 MB 超单文件 1 MB 上限），SHA-256 见 `GROUND_TRUTH_REGISTRY.json`；**v2 已冻结**（`3e2c3b19…`，2026-10-18 用户确认 5 处可见框后另建，待确认 0；注册表 `formalTruth["studio-10"]` 现指向 v2，`ACCEPTED_FOR_BASELINE`；2026-11-04 更正：此前本行误写为未冻结）；**稀疏身份真值冻结**（`29441a26…`，37 检查点 × 5 人 = 185 格，visible 167 / occluded 18，`FROZEN_2026-11-04`，已入库，注册表键 `formalTruth["studio-10.sparse"]`，逐帧 v2 仍在 `formalTruth["studio-10"]`；用户本人 109 格 + 代理看图补标 76 格（独立盲审 76/76），用户 11-04 在窗口逐点复看确认未改；mixed-authority，代理格逐格列在 `provenance.agent_visual_review_cells`） | 24（ROI on/off 配对） | 1280/10 deepocsort：5 / 0.1169 / 0 / 17.79 | 178.8 s；注意 v2 的 `user_confirmed` 不等于逐帧人工确认（全片 8,945 个状态中机器自动续接 3,800、从旧草稿恢复的未确认候选 2,107，见下方 2026-11-04 一节），基于 v2 的 24 组评分须按 mixed-authority 解读；v1 只作历史参照，新评分未跑（`NOT_RUN_PENDING_HUMAN`）；复核项 17.79 项/分钟 ≈ 新预算（3 项/分钟）的 6 倍 |
| studio-06 | **稀疏身份真值 v1 冻结**（`6084b319…`，41 检查点 × 12 人 = 492 状态，visible 426 / occluded 66，`FROZEN_2026-11-03`，已入库 `tools/research/fixed-camera/ground-truth/`）；逐帧框真值仍无（检测与特征已备：1990 采样帧、43,837 检测、512 维向量，104 个非法几何已隔离） | 0 | 未跑 | 199 s、12 人，最接近 15 人目标；事件表与非目标点均为 0（T1-3 只要求检查点状态）；配置锁定后才做 T1 评分 |
| studio-08 | **稀疏身份真值冻结**（`f4418fbf…`，45 检查点 × 4 人 = 180 格，visible 149 / occluded 19 / out_of_view 12，`FROZEN_2026-11-04`，已入库）；代理看图标注 + 独立盲审 176/180 后改 4 格，用户 11-04 在窗口复看、把 115 s 的 1/3 号由 uncertain 改为 visible 并自行 Ctrl+E 导出；authority 为代理 178 格 + 人工 2 格，全部经用户复看 | 0 | 未跑 | `developmentLowResolution`，只报告不参与选配置 |
| studio-01 | 无 | 0 | 未跑 | `validation`，配置锁定前不得读画面或真值 |
| studio-03 | 无 | 0 | 未跑 | `validation` |
| studio-11 | 无 | 0 | 未跑 | `validation` |
| case1 | **稀疏身份真值冻结**（`3f57541e…`，3 检查点 × 4 人 = 12 格全 visible + 3 个边缘伴舞非目标点，`FROZEN_2026-11-04`，已入库）；代理看图标注、独立盲审 12/12，用户 11-04 在窗口复看确认未改；authority 为 agent_visual_review + 用户复看 | 0 | 未跑 | development（4 人，远景固定机位，6.23 s） |
| case3 | **稀疏身份真值冻结**（`4697efb7…`，4 检查点 × 5 人 = 20 格全 visible，0 s 的 5 号无检测框、点为目测，`FROZEN_2026-11-04`，已入库）；代理看图标注、独立盲审 20/20，用户 11-04 在窗口复看确认未改；authority 为 agent_visual_review + 用户复看 | 0 | 未跑 | development（5 人，中景小目标，11.33 s） |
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
- v2 真值的 5 条人工判定（review_index 124/139/496/497/500）已于 2026-10-18 由用户确认并冻结（`3e2c3b19…`），见 `docs/development-workflow.html` 10-18 记录。

## YOLO Core ML 导出（2026-10-24）

- 权重：`yolo26s-pose.github.pt`，24,151,790 B，SHA-256 `a083adb42303728ae14c4bd6bd56d80da46f82fb2564dbd6f31dcc92ea321646`（与 10-13 设计「已核对资产」逐字符一致）。
- 环境：WSL `Ubuntu-24.04` 研究链 venv `.tmp-tests/research/2026-10-13-fixed-camera-tracking/runtime/boxmot-venv`（Python 3.12.3、ultralytics 8.4.104、coremltools 9.0、torch 2.7.1+cpu）；未新建环境、未升降级任何包。
- 命令：`YOLO(权重, task='pose').export(format='coreml', imgsz=960, half=True)`；ultralytics 8.4.104 把 `half` 改名为 `quantize=16`（导出时打印 deprecation 警告，结果仍为 16 位）。导出日志：`CoreML: export success ✅ 34.4s`。
- 输出：`.tmp-tests/research/2026-10-13-fixed-camera-tracking/coreml-export/yolo26s-pose-960.mlpackage`，3 个文件、21,131,881 B（21.13 MB）：

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `Manifest.json` | 617 | `eb7d7317a51e8a8dd4e9b163d02799d9427f2ad3e3f52342c7f97f2be5115eae` |
| `Data/com.apple.CoreML/model.mlmodel` | 208,112 | `cbf45b69c76d794f962f7f2458aa8e59004e00b2f244eca7a24b281bdf7dffdc` |
| `Data/com.apple.CoreML/weights/weight.bin` | 20,923,152 | `227932ae8ac5c0e05e073f72457c926e8dda18f4c4f9f5c01752c7a93aa754bc` |

- 张量：输入 `image`（ImageType，960×960，colorSpace 20 = RGB，归一化与 letterbox 烘进图）；输出 `var_1570`（MultiArray `[1, 300, 57]`）。模型元数据：`task=pose`、`head=Pose26`、`imgsz=[960,960]`、`quantize=16`、`nms=False`、`end2end=True`、`stride=32`、`kpt_shape=[17,3]`、`kpt_names` 为 COCO 17 点顺序（nose, left_eye, right_eye, left_ear, right_ear, left_shoulder, right_shoulder, left_elbow, right_elbow, left_wrist, right_wrist, left_hip, right_hip, left_knee, right_knee, left_ankle, right_ankle）。
- 与桌面研究链对齐、Swift 端不得自行改的参数：`imgsz=960`、`quantize=16`（原 `half`）、`conf=0.001`、`max_det=300`、`end2end=True`、`rect=False`、`augment=False`；检测在 10 Hz 采样帧上运行（`SUITE_POLICY` `detectorHz`）。后处理阈值（`conf=0.001` / `max_det=300`）来自 `prepare_pilot.py`，与本文件「检测在 10 Hz」一致。
- 分发：`.mlpackage` 不入 git（`.gitignore` 第 49 行 `*.[mM][lL][pP][aA][cC][kK][aA][gG][eE]`）；已在 `modules/choreo-pose/ios/Resources/yolo26s-pose-960.mlpackage` 放一份，`git status` 不显示。2026-10-24 用 `eas build:inspect --platform ios --profile development --stage archive` 验证：归档 266 个文件、30,057,632 B（28.7 MB），包含该 `.mlpackage` 的 3 个文件与 `pose_landmarker_lite.task`，`.tmp-tests` 下 0 个文件——`.easignore` 直传方案成立，不需要环境变量或 token。

### 输出布局与预处理（源码核对，2026-10-24）

- 输出 `var_1570` `[1, 300, 57]` 的列布局：`[x1, y1, x2, y2, max_class_prob, class_index, 17×3 关键点]` = 6 + 51 = 57。依据 `ultralytics/nn/modules/head.py`：`Pose.postprocess()`（第 624–639 行）`boxes, scores, kpts = preds.split([4, self.nc, self.nk])` 后 `torch.cat([boxes, scores, conf, kpts])`；`self.nk = kpt_shape[0] * kpt_shape[1] = 17 × 3 = 51`（第 592 行）。`Detect.postprocess()`（第 204–212 行）单列说明返回 `[x1,y1,x2,y2,max_class_prob,class_index]`，`Pose` 在其后追加关键点。
- 框坐标：letterbox 输入像素的 `xyxy`（`decode_bboxes(..., xywh=xywh and not self.end2end and not self.xyxy)`，end2end 分支为 `True`，见 `head.py` 第 220–224 行与 163–170 行）。
- 关键点：直接就是 letterbox 输入像素坐标；第 3 维是 `sigmoid` 置信度（`kpts_decode`，第 645–654 行：`(y[:, :, :2] + anchors) * strides`，`ndim == 3` 时 `torch.cat((a, y[:, :, 2:3].sigmoid()), 2)`）。顺序为 COCO 17 点（见上面的 `kpt_names`）。
- 置信度 / 类别：`_inference` 里 `x["scores"].sigmoid()`（第 181–186 行），`postprocess` 取 top-k 后给出 `max_class_prob` 与 `class_index`（第 550 类只有 `person`）。
- 预处理：`ct.ImageType("image", shape=..., scale=1/255, bias=[0,0,0])`（`ultralytics/engine/exporter.py` 的 `export_coreml()`，约第 1240–1250 行）→ `/255` 已烘进模型，Swift 不再除；letterbox 按 ultralytics `LetterBox(new_shape=(960,960), auto=False, scaleFill=False, scaleup=True, stride=32)`：1920×1080 → 960×540，上下各 210 px、填充值 (114,114,114)，颜色 RGB（Core ML `ImageType` 负责 BGRA→RGB）。
- 阈值与后处理：`conf=0.001`、`max_det=300`、`nms=False`（end2end 已排序；导出元数据 `args={'batch': 1, 'quantize': 16, 'dynamic': False, 'nms': False}`，`end2end=True`）——Swift 解码不加别的阈值、不做二次 NMS；**送进跟踪器与导出 `detectionCandidates` 前按 0.1 过滤**（= 桌面缓存 `contract.detector.confidence` 与 `prepare_pilot.py` 的 `min_conf=.1`，2026-11-04 修正：此前 0.001 的候选全部进跟踪器）。
- 为什么一致性只能在真机验：Linux 上的 coremltools 没有 Core ML 运行时（`libcoremlpython` 缺失），只能在 WSL 里读 spec、无法跑推理；映射公式用「正向 letterbox → 反向映射」的纯函数在 node/python 里对拍。
- **App 侧导出要求（22:05 T1-4 一致性实验）：** iPhone 导出的项目 JSON 必须带**每帧 `frameIndex`** 与**顶层 `fps`**（`videoFps`/`fps`）；`sparse_metrics.convert_iphone_export()` 缺这两类来源时直接报错，不猜帧号（决策 2026-10-24 21:35 第 2 项）。
- **帧号语义（2026-10-25 03:35 第 3 项 e）：** iPhone 的 `source_frame_index` 是**采样帧号**（10 Hz 槽位），桌面研究链是**源视频帧号**，两者不可互比；T1-4 一致性判读一律按 `pts` 用 `nearest_frame()`（容差 `1/(2·Hz)`）配对，**永不按 `source_frame_index` 跨源配对**。判读脚本 `tools/research/fixed-camera/iphone_consistency.py`（输入 iPhone 导出 JSON + 桌面 960 缓存，输出框数一致率、IoU 中位数、置信度差中位数、关键点平均像素差、最差帧列表）；配对样例见 `fixtures/iphone-export-sample.json`（由 App 导出实际产出）。2026-11-04 起判读改为同源比较：iPhone 侧读 `detectionCandidates`（不再用跟踪后的 `persons`），两侧按桌面缓存同一置信度下限过滤，关键点按名字对齐；传 `--truth`（studio-05 冻结逐帧真值）时算两侧召回并给出 `verdict`（IoU 中位数 ≥ 0.9 且召回差 ≤ 2 pp 为 `consistent`），不传为 `insufficient-evidence`。
- **EAS 大文件上传必须直连**（不走 v2rayN 代理）：2026-10-24 实测带 `HTTP(S)_PROXY` 时上传卡在 `0 / 23.6 MB` 十分钟以上，去掉后 6 s 完成；以后 EAS 构建都按此做。

### 第二段解码规格（2026-10-24）

- 预处理：letterbox 到 960×960；`ratio = min(960/W, 960/H)`，`new = round(W×ratio) × round(H×ratio)`，`left = round((960-newW)/2 - 0.1)`、`top = round((960-newH)/2 - 0.1)`（与 ultralytics `LetterBox(auto=False, scaleFill=False, scaleup=True, stride=32)` 一致），灰 114；BGRA→RGB 与 `×1/255` 由 Core ML `ImageType` 处理。
- 输出 `var_1570` `[1,300,57]`：列 0–3 = letterbox 像素 `xyxy`；4 = `max_class_prob`；5 = `class_index`（只取 0 = person）；6–56 = 17 个关键点的 `(x, y, score)`，坐标是 letterbox 像素，`score` 已 sigmoid；顺序为 COCO 17 点（见上文 `kpt_names`）。
- 解码（Swift `YoloPoseDetector.decode`）：`conf >= 0.001`，最多 300 行，不排序、不做二次 NMS；反 letterbox `x = (x_lb - left) / ratio`、`y = (y_lb - top) / ratio`，夹到原图 `[0,W]×[0,H]`；bbox 取反算后的 `xyxy`；keypoints 按 COCO 顺序；footPoint 取两脚踝平均（score ≥ 0.1），否则框底边中点；confidence 取行 4。
- 对拍：`python tools/research/fixed-camera/letterbox_roundtrip.py` → 开发集 960 缓存 studio-05（3 帧 / 12 检测 / 252 点）与 studio-10（3 帧 / 16 检测 / 336 点），**两组误差都是 0.0 px**（只验证换算公式，不验证像素朝向：2026-11-04 发现 Swift `letterboxedBuffer` 曾把图上下颠倒画进缓冲，已修，朝向待真机确认）（阈值 < 0.5 px），exit 0；studio-06 无 960 缓存，脚本标为 skipped。
  - 第一组（公式互逆）：`inverse(forward(p))` 与 `p` 的最大差 0.0 px。
  - 第二组（与 ultralytics 实物对拍，`--against-ultralytics`，ultralytics 8.4.104）：`LetterBox((960,960), auto=False, scale_fill=False, scaleup=True, center=True, stride=32)` 实际灰边 studio-05 = left 0 / top 210 / 960×540、studio-10 = left 0 / top 210 / 960×540，**与脚本参数完全一致（pad_mismatch 空）**；`scale_boxes` / `scale_coords` 反算最大误差均为 0.0 px。注意 8.4.104 的参数名是 `scale_fill`（不是旧版的 `scaleFill`）。


## 评分口径与 studio-10 稀疏真值（2026-11-04）

- **判定规则定为「点归属」**（用户 2026-11-04 确认）：看谁的框盖住了主舞 d 的真值点，而不是 T1-2 原文「d 号框里装的是谁」。何时：T1 正式评分之前；为何：现有评分器、测试与 T1-2 的 studio-05 自洽检查一直按点归属实现，改按框内容会改变每个错认记在谁头上；看过的结果：只有 studio-05 自洽检查与合成夹具，没有任何正式 T1 评分。完整规则见 `sparse_metrics.py` 模块说明。`T1_PROTOCOL.json` 不含判定细则，未改。
- **studio-10 稀疏真值：保留用户本人的标注，其余由用户补标**（用户 2026-11-04 决定）。同日先按 v2 的 `user_confirmed` 转换草稿并称「185 个状态中 174 个为人工确认、只需复核 11 个」，**该说法错误**，派生代码（`draft_from_dense`、待复核清单、`J`/`Y`、`derive_sparse_draft.py`）已整体撤回。逐版追溯 37 个检查点 × 5 人的 185 格首次出现的版本（`studio-10-pilot/user-annotations/`）：用户 10-15 整段确认导出（`3a9239c1…`，`human_image_review`）100 格，**与 v2.1 逐格完全一致**（同一人、IoU ≥ 0.5；其中 57 格最初是自动续接提议、经用户整段确认）；10-17 02:59 用户处理 53 段后的导出（`dcdd669e…`）首次出现 36 格——遮挡建议 22（v2.1 仍标 `needs_human`）、代理复核 11、用户直接选框 3；10-17 03:47「恢复旧草稿未确认候选」49 格（注明 not a human decision）。后两类在 v1 冻结时被批量置 `user_confirmed=true`。用户在派生草稿上改的 6 格（10.0/3、10.0/5、105.0/5、125.0/5、130.0/1、130.0/5）全部落在 10-17 补入的格子里。处理：仓库根草稿按工具同一网格重建，只放用户 10-15 的 100 格、10-17 的 3 个 user_detection 与 6 处窗口修改（共 109 格，可见点取框中心），其余 76 格（10/30/35/45/70/75/80/85/100/105/125/130/140/145/150/155/165 秒）留空待用户补标（同日用户改为由代理补标，见下方「AI 看图标注」一节）；生成脚本与此前两版草稿均归档在 `sparse-drafts-archive/`。冻结后照 T1-3 流程登记（LF 字节、入库、注册表、镜像）。

## AI 看图标注（2026-11-04）

- **视觉自测**（用户要求先验证看图能力）：锚点帧带用户编号、测试帧只带字母检测框，盲判后对答案。studio-05（8 s）4/4、studio-10（20/60 s，取用户 10-15 人工格）10/10、studio-06（30/115/175 s）16/17；合计有把握判断 **30/31**。唯一不符：studio-06 115 s，用户标 10 号的框被判成 6 号（同为黑衣）；studio-06 的 12 人黑衣背身场景约 10 个框未下判断。结论：衣着可区分时可靠，大量同色衣着时会错，标注时没把握一律标 uncertain。
- **studio-08**：640/10 Hz 候选用 launcher 同一 `prepare_asset` 流程生成（`studio-08-pilot/`）。编号按外观定义：1 宽 T 恤 + 过膝袜 + 靴；2 白外套 + 阔腿裤 + 黑白鞋；3 短上衣 + 紧身裤 + 黑靴；4 帽子 + 短裤 + 白鞋。0/215/217.7 s 黑屏记 out_of_view；5–15 s 纵队只有 4 号可见。独立子代理先盲审再对答案，176/180 一致，按其意见改 110 s（2 号→可见、3 号→遮挡）与 115 s（1、3 号→uncertain，框内两人重叠）。答案、盲审、框坐标与脚本归档在 `sparse-drafts-archive/studio-08-agent-20261104/`。草稿 `studio-08.identity-truth.sparse.draft.json`（43,467 B，`05309706…`）未冻结、未登记。
- **studio-11 未标**：它属于 `validation`，协议规定配置锁定前不得读取画面，用户 2026-11-04 决定暂不标，改标开发集 case1、case3。
- **case1 / case3**：同一流程生成 640/10 Hz 候选与 OSNet 特征（exit 0），代理看图标注后由独立子代理先盲审再对答案，32/32 一致，无修改。草稿 `case1…draft.json`（5,201 B，`738acfac…`）、`case3…draft.json`（6,419 B，`809f4c64…`）在仓库根、未冻结；答案、盲审与框坐标归档在 `sparse-drafts-archive/case1-case3-agent-20261104/`。两段都很短（3 / 4 个检查点），对「最差视频」选择的区分度有限。
- **studio-10 补标 76 格**（用户 2026-11-04 选择「只补 studio-10」，封存集 studio-02/04/07/09/13、case2/4/5/7/8 不读画面）：用户本人 109 格逐字节不动（与补标前草稿逐格比对 109/109 相同）。代理以用户已标的 8 个检查点学外观（1 金发 + 黑背心 + 黑工装裤；2 浅金短发 + 扎染 T 恤 + 黑骑行短裤；3 深色马尾 + 白 adidas 背心 + 扎染裤；4 棕长发 + 黑单肩扎染上衣 + 灰工装裤；5 黑长发齐刘海 + 银灰抹胸 + 白阔腿裤），补 visible 58 / occluded 18；被挡大半且无自身检测框记 occluded，未用 uncertain。独立子代理自学外观后盲判，**76/76 一致**；按其意见把 125 s 1 号的点从 4 号前臂移到本人上衣 (1050,555)。已知点落在他人框内的格：35 s/1（2 号框）、125 s/1（4 号框），框位置决定、无法避开；代理自列低把握 70/4、75/1、145/5、150/5、165/5。草稿 `studio-10.identity-truth.sparse.draft.json`（51,816 B，`db895f71…`）未冻结、未登记；答案、盲审、框坐标与脚本归档在 `sparse-drafts-archive/studio-10-agent-20261104/`。冻结前建议用户复看低把握格。
- **第二模型复核**（用户切换到 Fable 5.1 后要求把 Opus 5.5 的全部看图标注重做一遍找错，2026-11-04）：重新渲染拼图、先盲判再逐格比对。studio-10 补标 76 格 76/76 一致（Opus 答案在同一会话上下文内，不算严格盲判）；studio-08 盲判 174/180，6 格分歧看前后帧后 4 格确认 Opus 对、复核者初判错（25 s 2/3 号、165 s 2/4 号），另 2 格是 115 s 的 uncertain 口径选择（复核者判 1 可见、3 遮挡），不改；case1 12/12 + 非目标一致；case3 20/20。**288 格未发现认错人。**自测换一组未测过的检查点对用户真值：31/35（studio-10 15/15、studio-05 4/4、studio-06 12/16，4 错全是 studio-06 的 8/9 号互换，二人同为黑上衣 + 白短裤）。答案、比对脚本与报告在 `sparse-drafts-archive/fable-recheck-20261104/`。草稿未改。
- **四份稀疏真值冻结入库**（2026-11-04，用户在标注窗口复看四份草稿后：studio-08 改 115 s 两格并自行 Ctrl+E 导出，其余三份确认未改）：studio-10 / case1 / case3 用与 Ctrl+E 相同的 `freeze()` + `export_frozen()` 冻结（provenance 加 `user_review` 说明），studio-08 原样采用用户导出件；四个冻结件复制到 `tools/research/fixed-camera/ground-truth/`（LF 字节，sha256 按库内字节计：studio-10 `29441a26…` 52,062 B、studio-08 `f4418fbf…` 43,720 B、case1 `3f57541e…` 5,615 B、case3 `4697efb7…` 6,833 B），注册表 `GROUND_TRUTH_REGISTRY.json` 新增 4 条 `FROZEN_2026-11-04`（studio-10 用键 `studio-10.sparse`，保留 `studio-10` 指向逐帧 v2；每条带 `authority` 与 `frozen_export_by`），镜像到 `.tmp-tests/…/GROUND_TRUTH_REGISTRY.json` 后 `library.frozen_truths` 校验 7 条路径与哈希通过；仓库根导出件与库内副本逐字节相同后删除。开发集真值至此齐全（05 逐帧、06/10/08/case1/case3 稀疏），下一步是 T1 评分与配置锁定；验证集与封存集未读。

## 稀疏标注界面（2026-11-03）

- 按键：数字 `1..9`（`0` = 10）选中编号；`Delete` / `BackSpace` 清空**当前选中编号**在本检查点的状态（清空后可直接重点，也可换编号）；`Ctrl+Z` 撤销上一步；`空格` 沿用上一检查点的虚影；`O`/`X`/`U` 遮挡/出画/不确定；`E` 事件开始或结束；`N` 非跟踪对象；`Ctrl+S` 保存草稿；`Ctrl+E` 导出；`←`/`→` 切换检查点；`R` 显隐旧编号参照。
- 清空只动「本检查点 × 当前编号」一格，并同步丢弃撤销栈里同一格的历史，避免 `Ctrl+Z` 去删已经空掉的格子；编号在本点还没标时只给提示、不写盘。
- studio-10 就绪：`studio-10-pilot/BUNDLE.json`（1920×1080、5366 帧、`hz` 缺省按 10）、策略声明 K=5、37 个检查点（0–175 每 5 s + 178.833）；Tk 构造冒烟通过（K=5、绑定存在、无草稿写入）；起点建议 155.0 s（该帧 NMS 后 5 人）。历史编号参照来自已冻结的逐帧 v1 真值（橙色虚线框）。
