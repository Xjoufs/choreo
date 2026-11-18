# 固定机位跟踪 · 研究现状（T0-B，2026-10-23）

只抄已有结果，未运行任何新实验；数字取自 `docs/research/fixed-camera/2026-10-18-roi-round2/` 与 `tools/research/fixed-camera/`。
口径提醒：真值是 mixed-authority（human / agent_reviewed / machine），`agent_reviewed` 未经逐条人工复核；数据集上限约 12 人 / 3.6 分钟，**15 人 / 5 分钟未验证**。

## 每段开发视频

| 视频 | 真值状态 | 已跑配置数 | 最好配置（IDSW / IDF1 / 未提示交换 / 复核项每分钟） | 备注 |
| --- | --- | ---: | --- | --- |
| studio-05 | v1 冻结（`b37e194f…`，106 帧 × 4 人，`ACCEPTED_FOR_BASELINE`） | 24（ROI on/off 配对） | 22 个配置 IDSW 0 / IDF1 1.000 / 0 / 0.0；1280/10 的 ocsort 与 deepocsort 为 0 / 0.980 / 0 / 17.12 | 10.52 s；唯一有逐帧框真值的素材；`bundle_sha256 094d2b4b…` |
| studio-10 | v1 冻结（`845faf66…`，1789 帧 × 5 人）——**本机注册表路径，未入库**（5.32 MB 超单文件 1 MB 上限），SHA-256 见 `GROUND_TRUTH_REGISTRY.json`；**v2 已冻结**（`3e2c3b19…`，2026-10-18 用户确认 5 处可见框后另建，待确认 0；注册表 `formalTruth["studio-10"]` 现指向 v2，`ACCEPTED_FOR_BASELINE`；2026-11-04 更正：此前本行误写为未冻结）；**稀疏身份真值冻结**（`29441a26…`，37 检查点 × 5 人 = 185 格，visible 167 / occluded 18，`FROZEN_2026-11-04`，已入库，注册表键 `formalTruth["studio-10.sparse"]`，逐帧 v2 仍在 `formalTruth["studio-10"]`；用户本人 109 格 + 代理看图补标 76 格（独立盲审 76/76），用户 11-04 在窗口逐点复看确认未改；mixed-authority，代理格逐格列在 `provenance.agent_visual_review_cells`） | 24（ROI on/off 配对） | 1280/10 deepocsort：5 / 0.1169 / 0 / 17.79；T1 稀疏评分（2026-11-05，按漏检口径）：正确 24–36 / 185，错认 5–29，续接后最多 53 | 178.8 s；注意 v2 的 `user_confirmed` 不等于逐帧人工确认（全片 8,945 个状态中机器自动续接 3,800、从旧草稿恢复的未确认候选 2,107，见下方 2026-11-04 一节），基于 v2 的 24 组评分须按 mixed-authority 解读；v1 只作历史参照，新评分未跑（`NOT_RUN_PENDING_HUMAN`）；复核项 17.79 项/分钟 ≈ 新预算（3 项/分钟）的 6 倍 |
| studio-06 | **稀疏身份真值 v1 冻结**（`6084b319…`，41 检查点 × 12 人 = 492 状态，visible 426 / occluded 66，`FROZEN_2026-11-03`，已入库 `tools/research/fixed-camera/ground-truth/`）；逐帧框真值仍无（检测与特征已备：1990 采样帧、43,837 检测、512 维向量，104 个非法几何已隔离） | 24（T1 稀疏评分，ROI off，2026-11-05） | T1：正确最多 111 / 492（1280-15-botsort），错认 3–36，每位主舞 10–35 s 内断轨后不再回来；续接后最多 104 | 199 s、12 人，最接近 15 人目标；事件表与非目标点均为 0（T1-3 只要求检查点状态）；配置锁定后才做 T1 评分 |
| studio-08 | **稀疏身份真值冻结**（`f4418fbf…`，45 检查点 × 4 人 = 180 格，visible 149 / occluded 19 / out_of_view 12，`FROZEN_2026-11-04`，已入库）；代理看图标注 + 独立盲审 176/180 后改 4 格，用户 11-04 在窗口复看、把 115 s 的 1/3 号由 uncertain 改为 visible 并自行 Ctrl+E 导出；authority 为代理 178 格 + 人工 2 格，全部经用户复看 | 24（T1，只报告） | T1：正确 34–79 / 180，错认 0–35；续接后最多 78 | `developmentLowResolution`，只报告不参与选配置 |
| studio-01 | 无 | 0 | 未跑 | `validation`，配置锁定前不得读画面或真值 |
| studio-03 | 无 | 0 | 未跑 | `validation` |
| studio-11 | 无 | 0 | 未跑 | `validation` |
| case1 | **稀疏身份真值冻结**（`3f57541e…`，3 检查点 × 4 人 = 12 格全 visible + 3 个边缘伴舞非目标点，`FROZEN_2026-11-04`，已入库）；代理看图标注、独立盲审 12/12，用户 11-04 在窗口复看确认未改；authority 为 agent_visual_review + 用户复看 | 24（T1） | T1：12 格中正确 8–12，错认 0；6 秒短片 1 条复核信号即 9.7 项/分钟 | development（4 人，远景固定机位，6.23 s） |
| case3 | **稀疏身份真值冻结**（`4697efb7…`，4 检查点 × 5 人 = 20 格全 visible，0 s 的 5 号无检测框、点为目测，`FROZEN_2026-11-04`，已入库）；代理看图标注、独立盲审 20/20，用户 11-04 在窗口复看确认未改；authority 为 agent_visual_review + 用户复看 | 24（T1） | T1：20 格中正确 7–19，错认 0–4 | development（5 人，中景小目标，11.33 s） |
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

## Core ML 导出（2026-11-08，替换 10-24 版本）

- 权重来源：本仓库自有引擎 `karpose`（Apache-2.0，`C:\Users\zhou_\Desktop\karpose`）载入 `D:\karpose-data\pretrained\ref-s-staged.pt`——879 个张量按位置从公开 pose 检查点转写（`nc=1`，`transferred 879 of 879 skipped []`）；`fuse()` 后 10,359,750 参数。
- 导出链：Windows torch 2.11.0+cu128 → ONNX opset 17（`tools/to_coreml.py --imgsz 960 --stages onnx`，432 节点；parity PASS：`box 1.22e-03`、`kpt_xy 1.28e-03`、`score 2.03e-07`、`dense max|delta| 5.00e-03` 对 `|x|<=1.03e+03`）→ WSL `~/karpose-coreml`（coremltools 9.0、torch 2.7.0+cpu）转 `mlprogram` FP16、iOS16+（`--stages coreml`，2.0 s，900 个 PyTorch 算子全部转换）。
- 输出：`D:\karpose-data\export\ship-960\pose.mlpackage`，3 个文件、21,135,213 B（20.16 MiB）：

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `Manifest.json` | 617 | `96d46dc95e29d2fcdf921e82844322ee87d530a72441c52479f6c81be562e333` |
| `Data/com.apple.CoreML/model.mlmodel` | 211,444 | `d93c5934a8210df8def99a5feeccb0ff729462386c8d3844ca8a57a0f2172e53` |
| `Data/com.apple.CoreML/weights/weight.bin` | 20,923,152 | `e62d0fb3412c03665536e3ad29e4bbc93c0e8a68ceff21aed2ec6fb12a12fd0d` |

（安装到 `modules/choreo-pose/ios/Resources/pose-960.mlpackage` 的三个文件与上表逐字节相同。）
- 张量：输入 `image`（ImageType 960×960，`colorSpace=20` = RGB，`scale=1/255` 烘进接口——Swift 送 0..255 的 RGB 像素缓冲、pad 114）；输出 `var_1570`（MultiArray `[1, 300, 57]` float32）。列布局与 10-24 版逐字相同（见下节源码核对）。
- 元数据（不再出现上游名称）：`shortDescription = "karpose pose network: letterboxed RGB pixel buffer in, top-300 detections out"`，输入 `"letterboxed RGB pixel buffer, 960x960, pad 114; the interface folds scale 1/255, so the network itself sees 0..1"`，输出 `"(1, 300, 57): x1, y1, x2, y2, score, cls, then 17 x (x, y, visibility), input pixels, sorted by score"`；写入点 `tools/to_coreml.py:447-456`。
- 已安装：`modules/choreo-pose/ios/Resources/pose-960.mlpackage`（覆盖 10-24 版；资源名、类名、engine 标识同期改成不含上游名称的写法）；旧件备份 `D:\karpose-data\export\legacy\yolo26s-pose-960-2026-10-24.mlpackage`（21,131,881 B）。
- 精度（同一权重的 PyTorch 侧，验证集 722 帧）：960 输入 `PCK@0.05 = 0.8505`、`OKS-AP = 0.5987`；320 输入 `0.7692 / 0.4416`。
- **未验证**：Core ML 端数值对齐（本机与 WSL 都没有 Core ML 运行时，需 macOS 或真机）；真机 `MLModel` 加载与推理；Xcode / EAS 归档；提审。

## Core ML 导出（2026-10-24，已由 11-08 版本替换）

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

## T1 配置矩阵与续接阶段（2026-11-04 → 11-05，未提交）

运行目录 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/t1-matrix-20261104/`（`PLAN.json` 冻结全部输入哈希；脚本 `t1_setup.py` / `t1_run.py` / `t1_score.py` / `t1_continuation.py` 在同目录，未入库）。

- **范围**：4 种跟踪器 × 640/960/1280 × 10/15 Hz = 24 组，ROI 关（ROI 开只有 studio-05/10 有用户画的多边形，无法在全部开发集上比较）。studio-05/10 复用 formal-baseline-20261017 的预测与冻结信号；studio-06/08/case1/case3 用同一套运行器（只放宽 `--asset` choices，`RUNNER_PATCH.json`）从头跑：检测 WSL CPU、OSNet 特征 Windows、BoxMOT 25.0.0 跟踪 WSL、`freeze_review_signals` 冻结信号；4 路并行把 16 核压到负载 32 反而慢 5 倍，改串行 23:54–01:23 跑完 216 步无失败。新四段的 setup 选框由冻结稀疏真值 + 候选包检测框推导（`controls/*-setup.derivation.json`），**认领不总完整**：studio-06 有 17/24 组少认领 1–3 人、studio-08 10/24 组少 2 号、case3 5/24 组少人，case1 全认领；少认领的人全程记漏检。
- **评分口径改动（用户 2026-11-05 决定「按漏检算」）**：`sparse_metrics.py` 里「只被无编号框盖住真值点」由 identity_error(wrong=null) 改为 missing，另计 `missing_with_unnumbered_box_checkpoints`；改前看过 studio-05/10 与 case1-640 的旧口径分数，未读验证集；评分器 SHA `65e4e4ba…` → `0e9e8172…`，PLAN 重新钉住并记修订；研究套件 329 tests OK。原因：裸跟踪器在 studio-10 上 setup 认领的轨迹 6–45 s 内全部永久断掉，185 格里 120–150 格是「无号框」，数字丢了不是认错。
- **基线结果（`REPORT.md` / `MATRIX.json`）**：按协议「最差视频未提示错认」排第 1 为 960-10-deepocsort（最差 studio-10：0 / 错认检查点 6），其后 960-15-ocsort、640-10-botsort。但基线冻结信号（overlap / long_missing）在三段长视频上覆盖 96–100% 时长，「未提示」没有区分度，报告加了「复核覆盖时长占比」列只作参考。正确检查点：studio-05 全部 16/16；studio-10 24–36 / 185；**studio-06 82–111 / 492**（每位主舞 10–35 s 内断轨后不再回来）；studio-08 34–79 / 180；case1 8–12 / 12；case3 7–19 / 20。错认检查点：studio-10 5–29、studio-06 3–36。复核预算：24 组全部「超预算」，原因是 case1（6 s）/ case3（11 s）一两条信号折成每分钟 10–47 项——协议「短于 60 s 只看平均率」在这种长度上无意义；只看四段长视频 14/24 组通过（studio-10 每分钟 0.7–3.4，studio-06 0.3，studio-08 0.3–2.5）。
- **续接阶段（`t1_continuation.py`，`REPORT_CONTINUATION.md` / `MATRIX_CONTINUATION.json`）**：因果 re-ID——setup 认领的编号跟原始轨迹，断了进入 lost（零宽 lost 信号）；lost 期间对无编号 observed 轨迹算与各主舞 OSNet 库的余弦，须比对其他所有主舞高出 margin，并满足 continuity（≤ 1 s、中心距 ≤ 0.5 框高、面积比 ≤ 1.6、余弦放宽 0.10）或 appearance（gap 窗口内、余弦 ≥ 阈值）之一才改绑（零宽 reacquired 信号）；不纠正串号。参数 24 组（余弦 0.80/0.85 × 窗口 1/5/∞ s × margin 0.04/0.08 × 单帧/攒 5 帧判定）× 24 跟踪配置 × 6 段 = 3,456 份分数；排名只算续接自己发的信号。结果：收益有限且有代价——开发集正确合计最好 203 / 723（640-10-botsort + cos80-gap1-m04-n5；同跟踪器无续接 183，错认 15 → 24），studio-10 36 → 52–53 / 185，studio-06 101 → 101–104 / 492，studio-08 最多 78 / 180；窗口放到 5 s / ∞ 或 margin 0.04 后 studio-10 错认涨到 45–116（拿回来的号一半是别人的）；攒 5 帧判定略降错认也略降正确。续接自己的 lost/reacquired 信号每分钟 5–15 项（studio-10），超预算；丢失事件每段 17–49 次，不是眨眼（同 ID 回来的间隔中位 0.3–0.4 s，仅 1–3 次超过 1 s），认领轨迹在视频结束前 134–173 s 就死了。
- **根因（真值框做的外观可分性测试）**：OSNet x0_25（行人数据集）对同台舞者分不开——studio-10 1280 下最近邻认对 150/155，但 margin ≥ 0.08 只有 96/155（62%），640 下 67/152（44%）；studio-05 四人黑西装 16/16 认对、5/16 过 margin。即便外观库完美，续接也只能在「漏认」和「认错」之间挪。
- **颜色描述子试验（2026-11-05，`t1_colour.py`，用户选择「试颜色描述子」）**：按检测自带的 17 个关键点分躯干 / 大腿 / 小腿三区算 HSV 直方图（136 维 × 3，饱和度 < 40 的像素单独按明度分格），相似度为加权直方图交集；给 6 段 × 3 分辨率的检测缓存各提取一份（`colour/*.npz`，只存直方图不存画面）。真值框可分性：studio-10 1280 最近邻 154/155、margin ≥ 0.08 达标 147/155（OSNet 96），640 下 130/152（OSNet 67）；studio-08 127/140，与 OSNet 融合 135/140 最好；**studio-06 十二人黑白衣 207/355，不如 OSNet 263**，studio-05 黑西装 12/16。接进续接后（新增 colour、both = OSNet 与颜色两种证据都过，并给所有模式加「与他人框重叠的样本不进轨迹样本」）跑 36 组参数 × 24 配置 × 6 段 = 5,184 份分数：三种模式在错认 ≤ 30 下的开发集正确合计都在 191–200 / 723（基线 183 / 错认 15）；colour-s75-gap1 在 640-10-botsort 上正确 191、错认 14，是精度最好的一档（studio-10 44✓ 3✗，基线 36✓ 5✗）；both 模式与纯 OSNet 几乎相同——颜色门槛只挡回几百个候选，OSNet 的 margin 挡了三万个；不设约束时正确最高 308 但错认 193。逐次审计续接决定：错的几乎都发生在交叉 / 遮挡刚结束、关键点与颜色区域混进旁人的时刻，一次认错就让后面每个检查点都算错认。结论：颜色描述子在衣着可分的视频上是比 OSNet 更强的特征，但续接层的瓶颈在断轨时刻的样本质量和跟踪器永久断轨本身，不在特征。
- **身份阶段（离线，2026-11-07，`t1_identity.py`，用户要求「离线短轨迹 + 交叉判定 + 全局分配」，并说明检测模型以后可能换）**：与检测器无关，只吃评估帧的框 + 可选 COCO-17 关键点 + 可选外观向量（颜色描述子在没有关键点时按框比例分区，`t1_colour.describe_box`），不用 BoxMOT。① 干净短轨迹：相邻 10 Hz 帧按 IoU 互为最优且有 0.15 裕度才连，任一端与他人重叠（IoU > 0.3）时要求 IoU ≥ 0.7，否则断开；② 外观 z 每段视频自动标定（同轨迹前后两半 = 本人，同帧共存的两条轨迹 = 他人）；③ 交叉判定：短轨迹结束后 1.5 s 内、位置够近的新轨迹按外观 z 贪心拼接，须比未用掉的竞争者高出拼接裕度，不同 setup 编号不得拼到一起；④ 全局分配：MILP（scipy HiGHS），每条链至多一个编号、同一帧同一编号至多一条链、setup 链固定，收益 = 链长 × (z − tau)，自训练一轮；⑤ 无外观短链在前后同号且空闲时补桥；⑥ 低裕度链与补桥链发整链复核信号。合成自测（两人交叉：一条穿过 / 两条都断，三种外观模式）PASS。全量 6 段 × 640/960/1280 × 24 组参数 = 432 份分数，exit 0，真值只在评分时读取。**结果**：开发集正确合计最高 561 / 724（1280 fused-t60-ax-l60，错认 39、未提示 5，超预算：studio-10 每分钟 4.7 项；2026-11-07 更正：此前本句误写最高为 525）；960 fused-t60-ax-l60 为 525、错认 37、未提示 2；1280 osnet-t60-ax-l30 为 525、错认 34、未提示最差 6，是复核预算全过的 3 组之一（按协议原文连两段短片的平均率一起算，同样是 3 组），对比裸跟踪器最好 183 / 错认 15、上一轮续接最好 191–203；studio-10 最高 178 / 185（错认 1、未提示 0），studio-06 最高 300 / 492（原先约 101），studio-08 最高 169 / 180。按协议最差视频排名第 1 为 960 fused-t90-a30-l60：未提示最差 2、开发集错认 4，但正确只有 260（保守参数多留漏检）。复核预算：发信号的组合多数超（studio-10 每分钟 3–9 项），长视频预算全过只有 3 / 72。结论：**离线全局分配是有效方向**——同样的外观特征，从「实时续接」改成「切干净 → 交叉二选一 → 全局排他分配」后正确检查点翻 2–3 倍；剩下要权衡的是漏检、错认与复核项三者，这是配置锁定时由用户决定的取舍。
- **分级 + 预算截断 + 复核模拟（2026-11-07，用户任务「在开发集现有结果上做分级分析，不重跑跟踪」）**：只用开发集（studio-05/10/06、case1、case3，按 `T1_PROTOCOL.json`）；studio-08 不进任何统计与排序；未读验证集；`T1_PROTOCOL.json`（`b2ba1304…`）与 `sparse_metrics.py`（`0e9e8172…`）哈希前后不变。**数据来源的偏离**：上一轮身份阶段没有存链级分配（关了 `--dump`），用户选择「确定性重放」——同一份 `t1_identity.py`（只加了不改行为的 `detail` 输出口子，合成自测仍 PASS）、同参数、同输入，不重跑检测、特征与 BoxMOT；`t1_replay.py` 逐字段核对 432 份分数与上一轮一致（`analysis/replay/VERIFY.json` = REPRODUCED，0 处不一致）。新代码：`t1_containment.py`（实验 A 与 525 核查）、`t1_grading.py`（B–D）、`t1_grading_report.py`，测试 `test_t1_grading.py` 14 条（先红：模块不存在；过程中补的一条重叠回答测试也先红后绿）。评分全部走 `sparse_metrics.score`；快路径（只保留检查点附近帧）与上一轮分数、与慢路径抽样核对一致。
  - **实验 A（包含关系）**：格 = 开发集可计分的 visible 格（641 个）。只改 tau、其他参数相同的 36 对，t90 判对的格在 t60 也判对的比例 99.13%–100%，36 / 36 ≥ 95%；用户举的 960 fused-t90-a30-l60 → fused-t60-ax-l60 为 177 / 177 = 100%。全交叉 144 对 77.8%–100%，104 / 144 ≥ 95%，不满足的都是分配裕度从 ax 变 a30（或拼接裕度变化）的对。判定：近似包含成立，进入 B。逐格清单 `analysis/containment_cells.csv`。
  - **额外核查**：960 fused-t60-ax-l60 与 1280 osnet-t60-ax-l30 的 visible 正确各 442（评分器的 525 还含「被挡且没给框」的格），交集 380、并集 504——不是同一批；72 组并集 558，检测覆盖上限 597 / 611 / 621（640 / 960 / 1280），共 641 个 visible 格。全局分配没有卡在上限。
  - **实验 B（单次运行三档）**：置信度 = 全局分配的次优差（链对所分编号的外观 z 减对其他编号的最高 z，即 `run_identity` 原本 < 0.5 就发信号的那个量）；setup 链 +∞，补桥链取前后两链较小者。阈值网格 τhigh ∈ {0, 0.15, 0.3, 0.5, 0.8, 1.2, ∞} × τlow ∈ {−∞, −0.25, 0, 0.15, 0.3, 0.5}（τhigh > τlow，32 点）× 72 组。1280 fused-t60-ax-l60、τhigh 0.8：正确 561、**39 个错认全部进了复核队列（未提示 0）**、漏检 124，复核 468 条（约 69 条/分钟）。
  - **实验 C（预算截断）**：收益 = 影响的检查点数（链覆盖的 5 秒网格点数，不看真值）× (1 − clip(置信度, 0, 1))；按协议原文每段项数 ≤ ⌊3 × 时长/60⌋、≥ 60 秒时任一 60 秒 ≤ 6 项，超出的降级为留空。上限：studio-05 0、studio-10 8、studio-06 9、case1 0、case3 0，开发集合计 17 条。同一组 τhigh 0.8 截断后正确 273、未提示 1（最差 1）、漏检 449。截断后的取舍边界（复核前最差视频未提示错认 → 复核后正确）：0 → 241、1 → 309、2 → 324、5 → 361、16 → 476、37 → 561。不截断时（复核不限量）可以在未提示 0 下达到 566。
  - **实验 D（复核后正确）**：预算内复核平均每条修好 0 格（个别 −0.06）；复核后剩余未提示错认 = 截断后的未提示 + 复核过的链里修不好的格。原因：最激进组合 39 个错认格中 **37 个是重叠框**——显示编号的框也盖住它所标那个人自己的点，只是被挡者的真值点也落在框里，按点归属记为错认；真正整条认错的只有 2 个。置信度对链的对错只有弱区分：次优差 < 0 的链错误率 10%，0–0.15 为 9%，0.15–0.8 为 3–4%，0.8–1.2 为 0%。
  - **前 5 名（截断后最差视频未提示 ≤ 2、预算内、复核后正确最多；只是开发集候选，不算选定）**：1280 colour-t60-ax-l30 τhigh 0.8 τlow 0 — 324；同配置 τlow −∞ — 323、τlow −0.25 — 322、τlow 0.15 — 318；1280 colour-t60-a30-l30 τhigh 0.8 τlow −∞ — 313。每个配置只取一次：324、313（colour-a30-l30）、309（1280 osnet-t60-ax-l30）、300（960 osnet-t60-ax-l30）、299（1280 fused-t60-ax-l30）。
  - **没成立的假设**：① 「复核能把错认修回来」不成立（每条 0 格，错认主要是重叠格）；② 「按置信度分档可以替代配置二选一」只在不限复核量时成立，按协议预算截断后覆盖大幅下降（最好 324 vs 不截断 561–566）；③ **更正上一版**：「候选 C（1280 osnet-t60-ax-l30）复核预算达标」依赖评分器把重叠信号区间合并计数——studio-06 的 171 条链级信号合并成 6 项、studio-10 的 60 条合并成 7 项（D 组 studio-06 331 条合并成 2 项）；按「一条链一个问题」计数并不达标。
  - **对协议的建议（只写建议，未改协议）**：排名加覆盖下限（或把漏检计入主指标），避免奖励「多留空」；写清「一项复核」的数法（每条链一个问题 vs 合并区间）；短片预算（< 20 秒为 0 条）改为全开发集合并或每段至少 1 条；考虑把重叠格单列、不计入未提示错认（会改判定口径，需用户确认并另起协议版本）。
  - 产物：`analysis/containment.json`、`analysis/grading.json`、`analysis/grading_points.csv`、`report-page/grading-data.json`；决策页已发布为私有 Artifact「分级与复核预算分析」。研究套件 329 tests OK；`sparse_metrics.py --self-check studio-05` 分歧 0。未执行：验证集评分；实际界面与真实 iPhone（本次未改应用）。
- **协议修订 v2 + 重算 C、D 与排名（2026-11-07，用户任务「协议修订 v2，不重放、不重跑」）**：只读开发集（studio-05/10/06、case1、case3），studio-08 只报告；**未读验证集，未看验证集分数**，封存集未读。全部计算基于上一轮已导出的链级结果（`analysis/replay/*.json` + `.dets.npz`），不重放、不重跑检测 / 特征 / 跟踪 / 身份阶段，不调参数、不新增配置，复核信号（全局分配次优分差）未换。
  - **修订记录**：`T1_PROTOCOL.json` protocolVersion 3 → 4、scoringRevision v1 → v2，修订时间 2026-11-07，SHA `b2ba1304…` → `566fec0a…`；`revisions` 里保留 v3 / v1 原文。修订前已看过的结果：全部开发集结果（72 组身份阶段配置的 v1 评分、72 × 32 的分级 / 截断 / 复核模拟、基线与续接矩阵、studio-08 的报告数字）；验证集未看。四处改动与原因：(a) 复核按**交叉事件**计数——按链数会把同一交叉拆成多问，按评分器合并区间会把整段不相关的链算成一问（studio-06 171 条链合并成 6 项）；(b) 每段上限 max(1, ⌊3 × 时长/60⌋)，60 秒窗口 ≤ 6 不变，不跨视频合并——原式下 20 秒以下的短片一项都不能问；(c) **重叠遮挡格单列**（`occlusion_overlap`）：d 的真值点在 e 框（e ≠ d）里、每个这样的 e 框都盖住 e 自己的点（e 判对）、本帧没有编号为 d 的框，三条同时满足才单列，否则维持 v1 原判——上一轮最激进组合 39 个错认里约 37 个属于这类，复核也修不好；(d) 先过覆盖下限（复核后正确 ≥ 724 × 60% = 435）再按最差视频未提示错认升序、并列按复核后正确降序——只比未提示错认会奖励多留空。
  - **事件合并规则**（写入协议 `reviewBudget.eventMergeRule`）：复核档两条链时间重叠（含首尾相接），且 ① 互为次优（A 的编号是 B 外观 z 第二高的编号，反之亦然）或 ② 同一帧框 IoU > 0.3 且距某个 5 秒网格点 ≤ 0.5 秒，即属同一事件；事件 = 连通分量，时间取最早起点，超预算的事件整体降级为留空。开发集例子（studio-10，1280 fused-t60-ax-l60，τh 0.8 τl −∞）：链 31（4 号，次优 3）与 32（3 号，次优 4）8.7–9.2 s 互为次优 → 1 个事件；链 37 / 38 / 43 在 9.4–20.9 s 两两互为次优串成 1 个事件；21.0–41.0 s 的 8 条链由两对互为次优的交叉经一次「检查点附近重叠」连成 1 个事件。
  - **实现（先红后绿）**：v1 `sparse_metrics.py` 未改（SHA 仍 `0e9e8172…`），v2 判定在新文件 `sparse_metrics_v2.py`（`ea113b0c…`，调用 v1 再只重判 v1 的 identity_error 格），测试 `test_sparse_metrics_v2.py` 9 条（先红：模块不存在 → 绿）。研究目录新增 `t1_grading_v2.py`（事件合并、三种数法、v2 预算截断）与 `test_t1_grading_v2.py` 11 条（先红后绿），`t1_overlap_cells.py`、`t1_v1v2_compare.py`、`t1_v2_report.py`。产物只写 `analysis/v2/`，v2 的数字没有写回任何 v1 结果文件。
  - **排名**：下限 435，过下限 174 行（21 组配置），不是空集。其中最差视频未提示错认为 0 的有 22 行（4 组配置），前 5 名都在里面，所以前几名之间实际比的是复核后正确。**前 5 名（仅开发集候选，不算选定）**：1280 osnet-t60-ax-l60 τh 0.3，τl −∞ / −0.25 / 0 三行相同——正确 487、未提示错认最差 0 / 合计 0、已提示 0、漏检 208、重叠格 30、复核事件 17（截断前 125）、复核后正确 486；同配置 τl 0.15 为 472 / 472；1280 fused-t60-ax-l30 τh 0.8 τl −∞——正确 451、未提示 0 / 0、已提示 1、漏检 248、重叠格 25、事件 17（截断前 171）、复核后 450。按配置去重后依次还有 1280 osnet-t60-a30-l60 τh 0（441，0 个事件）、1280 osnet-t60-ax-l30 τh 0.5（440）。第 1 名在 studio-08（只报告）上正确 171、错认 0、漏检 7、重叠格 2。
  - **取舍曲线**（截断后，复核前最差视频未提示错认 → 复核后正确的最高值）：0 → 486、1 → 515、2 → 561、6 → 560；不截断（复核档全接受）0 → 566。上一轮 v1 口径同一曲线是 0 → 241、2 → 324、37 → 561，差别主要来自 (c)。
  - **三种数法**：全矩阵 13,824 个点（72 × 32 × 6 段）里有复核项的 6,036 个，合计链 336,238 / 事件 240,012 / 合并区间 59,181；违反「合并区间 ≤ 事件 ≤ 链」的点 0 个，三者严格不等的 4,200 个；单个事件最多 37 条链。
  - **事件口径下的预算状态**（未分档原始输出、原复核信号；链 / 事件 / 合并区间 vs 上限）：**C 组 1280 osnet-t60-ax-l30** studio-10 60 / 29 / 7 vs 8、studio-06 171 / 132 / 6 vs 9，**两段都超**；**D 组 1280 fused-t60-ax-l60** studio-10 59 / 34 / 14 vs 8、studio-06 331 / 204 / 2 vs 9，**两段都超**；短片三段都没有信号。上一轮的 A（960 fused-t90-a30-l60：21 vs 8、24 vs 9）与 B（1280 colour-t90-a30-l60：9 vs 8、10 vs 9）也都超。上一轮按合并区间算出的「C 组未超」在 v2 口径下不成立。
  - **v1 / v2 并排**（`analysis/v2/v1_v2_compare.json`，判定与预算两个口径拆开；「v1 判定 + v1 预算」与上一轮 `grading.json` 逐项一致，「v2 + v2」与 `grading_v2.json` 一致）：1280 osnet-t60-ax-l60 τh 0.3——错认 29 → 0（全部变重叠格），正确 482 → 487（预算口径带来 +5）；1280 fused-t60-ax-l30 τh 0.8——v1 预算下短片不能问，正确 298，换成 v2 预算后 451；上一轮第 1 的 1280 colour-t60-ax-l30 τh 0.8 τl 0——324 → 381、复核后 385。未分档的 1280 fused-t60-ax-l60：错认 39 → 2、未提示 5 → 1、重叠格 37。
  - **D：排除重叠格后结论不变**。全矩阵合计：v1 每个复核项多认回 0.033 格（31,354 项、已提示错认 9,932、净 +1,037）；v2 每个事件 0.055 格（31,734 个事件、已提示错认 2,482、净 +1,736），有事件的 1,942 行里复核后变多的 583 行。已提示错认的下降主要是重叠格被单列；每项收益的上升主要是短片现在至少能问 1 项。复核答案本身有用（不截断时净 +5,268），但要 214,785 个事件；预算内挑出的事件大多原本就分对了。前 5 名本身已没有已提示错认，复核只是确认，第 1 名复核后反而少 1 格（原因未逐格核对）。
  - **重叠格清单**：1280 fused-t60-ax-l60（未分档）37 格，全部在 studio-06，33 格带复核信号；「d 本帧有自己编号的框」0 格（条件 3 逐格成立）。逐格（视频、时间、帧号、d、e、e 框、两个真值点像素坐标）见 `analysis/v2/overlap_cells_1280_fused-t60-ax-l60.json`；均匀抽 5 格画图（25 s d4/e7、70 s d5/e6、115 s d11/e7、165 s d1/e10、195 s d5/e1），图存 `analysis/v2/overlap_samples/`，不入库。提示性核对：8 格的 d 点比 e 点更靠近 e 框竖中线，这类格里框也可能其实落在 d 身上，规则 (c) 分不出来——只记录，未改规则。
  - **建议（本轮只记录，未执行）**：① 下一轮换复核信号（例如交叉判定时两条候选的外观差，或「多人同框重叠」本身）；② 前列组合的主指标都是 0，可考虑把最差视频重叠格或漏检加进并列规则；③ 上面 8 个「d 点更靠框中线」的重叠格值得人工看一遍。
  - **测试**：`test_sparse_metrics_v2` 9 OK；研究目录 `test_t1_grading` + `test_t1_grading_v2` 25 OK；`t1_identity.py selftest` PASS；`sparse_metrics.py --self-check studio-05` 分歧 0；v1 产物（`scores*`、`analysis/replay`、`grading.json`、`containment.json`、CSV、MATRIX，共 6,218 个文件）与修订前哈希逐字节一致。研究套件：第一次全量 338 条只有 `test_on_demand` 因所用解释器缺 cv2 报错，界面测试全过；加上 `runtime/windows-video-reader` 再跑一次时 `test_shortcuts` 有 1 条失败（`self.app.playing` 为 False，界面焦点相关，本轮未改界面代码）；之后因测试弹出 Tk 窗口打扰用户而停跑界面测试，只跑不开窗口的 267 条，全部 OK。**会开窗口的 7 个模块（71 条）本轮最后一次结果不是全过，记为未验证。**
  - **人工复核（用户 2026-11-07 亲自查看）**：上面 8 个「d 点比 e 点更靠 e 框竖中线」的重叠格——studio-06 的 180 s d1/e6、185 s d12/e8、195 s d5/e1、70 s d5/e6、110 s d10/e9、55 s d1/e7、90 s d2/e6、110 s d3/e7——用户确认 8 格的 e 框全部框在 e 本人身上，规则 (c) 没有把贴错编号的框误放成重叠。协议 v2 不改。
  - **第 1 名的 −1 格查清并修复（2026-11-07）**：1280 osnet-t60-ax-l60 · τh 0.3 · τl −∞ 少掉的是 **studio-10 0.0 s 的 2 号**（`t1_minus_one.py` 逐格比较 → `analysis/v2/minus_one.json`）。链 4（0.0–2.3 s，显示 2 号，全局分配分差 0.062，进复核且在预算内）的框同时盖住 2 号（离框躯干点 35.5 px）和 3 号（31.7 px）的真值点；旧的模拟回答取离躯干点最近的人，答成 3 号。但 3 号本帧已有自己的框（标 3、盖住 3 号的点），改号后同一帧出现两个 3 号框，2 号的点落在 3 号框里且没有自己的框 → 从正确变为重叠遮挡；3 号不受影响；487 → 486。判定：**这是模拟回答的缺陷，不是事件降级带走正确链**——「用户答对」必须遵守身份阶段本身的「同一帧一号一框」。修复（新文件 `t1_answers.py`，`t1_grading.simulate_answers` 原样保留不改）：每个检查点上，先去掉已被不在复核中的框认领的人（框上显示的就是他、且盖住他本人的点），再在被复核的框与真值点之间做匹配（一框至多一人、一人至多一框，先让尽量多的框配到人，其次躯干距离之和最小），每条链按配到的人投票取多数，并列且当前编号在并列中时保留当前编号。修复分三轮、每轮先红后绿（`test_t1_answers.py`，最终 10 条）：① 只排除不在复核中的框（7 条）后全矩阵仍有 252 格因复核丢失——228 格是两条都在复核的链抢同一个人、24 格是票数打平按先到改号；② 改成同帧联合分配（新增 1 条，先红）；③ 贪心会把唯一候选的框饿死、打平应保留原编号（新增 2 条，先红）。**v2 全矩阵重跑**（`t1_grading_answerfix.py`，结果另存 `analysis/v2/answerfix/`，原 v2 文件不动）：13,824 个点复核前的数字与 v2 完全相同（脚本内逐点断言），复核后变化的 C 点 405 个、行 399 行（每行 +1 或 +2）；**复核后正确低于复核前的点 266 → 0、行 237 → 0**；过下限 174 → 179 行；**前 5 名与顺序不变**，第 1 名复核前后都是 487。
  - **换复核信号：交叉判定二选一分差（2026-11-07，本轮主任务）**。**交叉判定分差来自补导出重算，链划分与上一轮逐条一致。** 上一轮链级导出里没有拼接步的判定量；用户同意在以下条件下补导出：只加导出不改逻辑、先对齐再使用、存原始量、钉住输入、范围不变。做法：`t1_identity.py` 加一个默认关闭的 `stitch_log` 开关（只记录，不改判定；`test_t1_identity_export.py` 6 条先红后绿：开关打开时行、信号、统计、链级 detail 与关闭时完全相同，判定记录含时间、候选短轨迹 id、各候选外观 z 与分数、是否接上、分差，短轨迹划分嵌套在链里），`t1_identity.py selftest` 仍 PASS，SHA `0994dce6…`（上一轮重放时）→ `429ee58c…`。`t1_stitch_export.py` 把 PLAN 里的 6 段（开发集 5 段 + studio-08）× 3 分辨率 × 24 组各跑两遍：**开关关**——链级导出与 `analysis/replay/` 逐字节相同 432 / 432，432 份评分与 `scores-identity/` 除墙钟耗时字段（`stats.seconds`、`stats.ilp[].seconds`，每次运行都不同，无法逐字节相同）外完全相同 432 / 432，检测表相同 432 / 432；**开关开**——同样三项 432 / 432，另逐条对齐（链数、每条链的行 = 成员短轨迹行之并、起止时间与长度）不一致 0 处；结果 `analysis/xsig/ALIGN.json` = ALIGNED。输入钉：提交 `4edf2ec7`（工作树 dirty，研究目录不入库）、评分器 `0e9e8172…` 与 PLAN 一致、6 段真值 / setup / 评估帧表 SHA 与 PLAN 一致、18 组检测缓存与颜色描述子 SHA 记入 ALIGN.json 且修改时间都早于上一轮重放开始（2026-11-07T03:23:16+0900）；BoxMOT 轨迹不是身份阶段的输入。原始判定量写 `analysis/xsig/stitch/`（432 份）。没碰验证集。
    - 规则（用户补充）：分差有限（至少一个竞争者）才算交叉判定，单候选的 3,536 次不算；**joined** = 接上的外观拼接（问「接对了吗」，模拟用排他的「这是谁」回答），**refused** = 分差不够没敢接、且最终在此断开（问「这两段是同一个人吗」；答「是」时后链并入前链编号并沿「是」的连通分量传播，答「不是」或答不出维持断开）；被拒判定里「后来接到别处、不是断点」的 0 次。链分数 = 身上全部判定的最小分差（原始列表保留）；分档仍按全局分配分差的 τh / τl；复核档里没经过交叉判定的链不进队列、留空并单独统计；事件合并、预算、截断、降级沿用 v2，截断按事件最小分差升序。新代码 `t1_xsig.py`（`test_t1_xsig.py` 15 条，先红后绿，含「接上」传播测试）、`t1_grading_xsig.py`。对照组 = 次优分差信号 + 同一套修好的回答（`analysis/v2/answerfix/`）。结果单独写 `analysis/xsig/grading_v2_xsig.json`、`points_v2_xsig.json`、`xsig_summary.json`；v1、v2 结果文件未改动（v1 6,218 个文件哈希复核一致，v2 文件修改时间均早于本轮）。
    - **判定标准（事先定好）：第 1 名在新信号下预算内复核能否多认回 ≥ 10 格——未达到。** 新信号排名第 1 仍是 1280 osnet-t60-ax-l60 · τh 0.3 · τl −∞：复核前正确 463、复核后 464，**只多认回 1 格**（17 个事件：没敢接 15、两类都有 2、接上 0；答「是同一个人」11 次，只有 1 条链因此改号——全局分配早已给了它们同一个号）。按事先约定：**建议产品中去掉复核提示，把精力放在漏检。**
    - 并排（全矩阵 2,304 行合计）：新信号预算内 31,561 个事件、净多认回 10,278 格、**每事件 0.326**；次优分差 31,734 个、2,141 格、每事件 0.068。新信号修得多的地方都是覆盖低的组合（最多一行 640 fused-t60-a30-l30 τh 1.2：238 → 263，远在下限以下）。按类型：接上的 201 个事件修 4 格（0.020 / 事件）、没敢接的 19,989 个修 2,599 格（0.130）、两类都有的 11,371 个修 8,129 格（0.715）。**覆盖代价**：同一行第 1 名复核前正确 487 → 463（漏检 208 → 233），过下限的行 179 → 123。前 5 名（仅开发集候选，不算选定）：1280 osnet-t60-ax-l60 τh 0.3 τl −∞ / −0.25 / 0 均为 463 → 464，τl 0.15 为 451 → 451，1280 osnet-t60-a30-l60 τh 0（无事件）441 → 441；旧信号同一行分别为 487 / 487 / 487 / 472 / 441。
    - **留空桶**（复核档里没经过交叉判定、因此留空）：全矩阵 25,871 条链覆盖 10,188 格，按真值本来就对 10,114 格（99.3%）；前 5 名前三行各 12 条链、2 格、2 格对，τl 0.15 一行 6 条链、0 格，第 5 名 0 条。超过 95%，下一轮可考虑放回显示档，本轮不动。
    - 新信号下复核后正确反而变少的有 7 行（开发集；含 studio-08 共 47 个视频点，集中在 studio-06 960 colour-t60-ax-l30 / l60、1280 colour-t90-ax-l60 与 studio-08 1280 colour-t60-ax-l30 / l60）。机制：按约定的「接上」规则，答「是同一个人」时后链并入**前链显示的编号**，前链编号本身错时会把本来对的后链改错（例：studio-08 链 15 本来正确显示 4 号，与前链 10 判为同一人后改成前链的 1 号）。这是规则本身的代价，不是传播错误，本轮不改；下一轮可考虑「是」之后再问一次编号或取两链中置信度高的编号。
    - 报告页已发布为私有 Artifact「T1 复核信号对比」（`report-xsig/index.html`）：判定标准结果、两种信号叠在一张图上的取舍曲线、前 5 名、按类型与留空桶、−1 格解释、补导出对齐。
    - **测试**：研究目录 `test_t1_answers` 10、`test_t1_xsig` 15、`test_t1_identity_export` 6、`test_t1_grading` 14、`test_t1_grading_v2` 11，共 56 条 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块本轮未跑（未改界面代码）；`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…` 不变。**未验证**：验证集评分；封存集；界面测试；实际界面与真实 iPhone。
  - 产物：`analysis/v2/grading_v2.json`、`points_v2.json`、`ungraded_v2.json`、`event_examples.json`、`v1_v2_compare.json`、`overlap_cells_1280_fused-t60-ax-l60.json`；报告页 `report-v2/index.html` 已发布为私有 Artifact「T1 协议 v2 重算」。**未验证**：验证集评分；封存集；界面测试（上条）；实际界面与真实 iPhone（本轮未改应用）。
- **协议 v3：去掉复核、硬上限 N = 1 + 两档重排 + 漏检拆解（2026-11-07，用户决定产品去掉复核提示）**：只读开发集，studio-08 只报告，**未读验证集**；不重放、不重跑，全部基于现有链级导出（补导出的交叉判定分差本轮用不到，未删）。v1、v2 判定逻辑与结果文件、复核相关代码与结果文件均未改动（v1 6,218 个文件哈希复核一致；v2、answerfix、xsig 结果文件修改时间都早于本轮）。
  - **修订记录**：`T1_PROTOCOL.json` protocolVersion 4 → 5、scoringRevision v2 → v3，修订时间 2026-11-07，SHA `566fec0a…` → `d1a9db5c…`。原因：两种复核信号（全局分配次优分差、交叉判定二选一分差）在 v2 预算内复核都修不回 ≥ 10 格（第 1 名 +0 / +1）。修订前看过：全部开发集结果，含 72 组配置的 v1 / v2 评分、两种复核信号下 72 × 32 组阈值的实验 C / D、修正后的模拟回答重算；studio-08 只报告；验证集、封存集未看。改动：**(e)** 取消复核档，分级只有两档——次优分差 ≥ τh 显示，否则留空；复核预算、事件合并、截断、降级退出评分（`reviewBudget.status` = `retired-v3`，规则文本保留并标注「v3 起不用」）；重叠格判定 (c) 不变。**(f)** 先过覆盖下限（正确 ≥ 435），再过硬上限（最差视频错认 ≤ 1，`hardCap`），两者都过的按正确降序，并列按错认合计升序，再并列按漏检升序；没有复核后所有错认都是未提示错认，报告合并为一列，保留「最差视频 / 合计」两个数。v4 的规则原文存在 `revisions[-1].previous`。
  - **实现（先红后绿）**：研究目录新增 `t1_v3.py`（两档 `two_tier`、排名 `rank_v3` 与对照用的 `rank_v2_rule`、漏检归类 `classify_missing`），测试 `test_t1_v3.py` 15 条（先因模块不存在报错，后全部通过）；驱动 `t1_grading_v3.py`、报告 `t1_v3_report.py`。评分沿用 `sparse_metrics_v2.score_v2`，不发任何复核信号。结果写 `analysis/v3/`（`grading_v3.json`、`points_v3.json`、`missing_breakdown.json`）。
  - **两档重排**（72 组配置 × τh {0, 0.15, 0.3, 0.5, 0.8, 1.2, ∞} = 504 行）：过下限 42 行，过上限 363 行，**两者都过 12 行（6 组配置），不是空集**。**前 5 名（仅开发集候选，不算选定）**：1280 osnet-t60-a30-l30 τh 0 / 0.15 / 0.3 与 1280 osnet-t60-ax-l30 τh 0.3 四行输出完全相同——正确 448、错认最差视频 1 / 合计 1（studio-06）、漏检 243、重叠格 33，v2 规则名次 5–8，studio-08 正确 103 / 错认 0 / 漏检 76 / 重叠格 1（a30 配置下认领的链分差都不小于 0.3，τh ≤ 0.3 显示内容一样，这四行之间的先后没有意义）；第 5 名 1280 osnet-t60-a30-l60 τh 0——正确 441、错认 0 / 0、漏检 254、重叠格 30，v2 规则名次 1，studio-08 94 / 0 / 85 / 1。按配置去重只有 6 组：上述 osnet-t60-a30-l30、osnet-t60-ax-l30、osnet-t60-a30-l60、osnet-t60-ax-l60（441）、fused-t60-a30-l30 与 fused-t60-ax-l30（440，错认 1 / 1，studio-08 121 / 0 / 57 / 2），全部是 1280。
  - **(f) 改变了什么**：同一批两档数字按 v2 规则（先比最差视频错认）排第 1 的是 1280 osnet-t60-a30-l60 τh 0（正确 441、错认 0）；(f) 允许最差视频 1 个错认后，第 1 名换成正确 448 的 1280 osnet-t60-a30-l30。v2 的第 1 名（1280 osnet-t60-ax-l60 τh 0.3）去掉复核档后正确 441、错认 0，v3 排第 8。**硬上限挡掉了覆盖最高的组合**：过下限、不过上限的 30 行里最高的是 1280 fused-t60-ax-l60 τh 0——正确 548，但 studio-06 有 2 个错认；其次 1280 fused-t60-ax-l30 τh 0（543，最差 6）。按约定不调 N。
  - **漏检拆解**（v3 第 1 名本身就是 τh 0 的行，所以「第 1 名」与「同配置 τh 0」是同一行，只拆一次）：243 个漏检格——**A 无框 0、B 有框无号 223、C 有号不在 1、D 留空 0**，另有超出原定四类的 **E「评分那一帧没有框盖住、±0.5 秒内有，且没有横跨该点的本人编号链」19 格**（单帧漏检，归检测器），归不进任何类的 0 格。按视频：studio-10 B 45；studio-06 B 178、C 1、E 18；case3 E 1；studio-05、case1 无漏检。A 类按真值状态拆：visible 0、occluded 0——评分器只对 visible 的人记漏检（occluded 的人没框记正确、有框记 phantom），所以 occluded 必然为 0。B 类细看：涉及 112 条链；193 格的框就在此人身上（框里离框躯干点最近的真值点就是此人），30 格框离别人更近；链没被认领的原因（按导出的外观 z 与本配置参数复现全局分配的变量筛选）——外观 z 低于 τ 0.6：111 格，与次优编号的差低于分配裕度 0.3：78 格，没有可用外观样本：29 格，满足条件但在全局分配里没分到：5 格。B、C 样例（视频、时间、人号、链 id 与时间范围）见 `missing_breakdown.json` 与报告页；C 类只有 1 格（studio-06 170 s 11 号，链 922 161.0–174.1 s，169.90 s 后到 170.30 s 前缺行）。
  - **一句话判断：按格数，下一个杠杆是分配（认领）**——243 格里 223 格是「有框、框所属的链却从没被认领」，最大的两个原因是外观 z 低于 τ 与分差低于分配裕度；检测（A + E）19 格、拼接（C）1 格、分档阈值（D）0 格。
  - 报告页已发布为私有 Artifact「T1 协议 v3 两档重排」（`report-v3/index.html`）：取舍曲线（横轴最差视频错认、纵轴正确，N = 1 竖线与覆盖下限横线，v2 与 v3 第 1 名都圈出）、前 5 名与按配置去重表（含 v2 规则名次列与 studio-08 列）、v2 规则前 5 名对照、被上限挡掉的行、漏检拆解与 B / C 样例。
  - **测试**：研究目录 `test_t1_grading` 14、`test_t1_grading_v2` 11、`test_t1_answers` 10、`test_t1_xsig` 15、`test_t1_identity_export` 6、`test_t1_v3` 15，共 71 条 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块未跑（未改界面代码）；`sparse_metrics.py --self-check studio-05` 分歧 0；`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…` 不变。**未验证**：验证集评分；封存集；界面测试；实际界面与真实 iPhone（本轮未改应用）。
- **身份阶段二次认领（位置续接 + 排他），协议不变、评分仍用 v3（2026-11-07）**：只读开发集选择，studio-08 只报告，**未读验证集**；不重跑检测、特征、BoxMOT，只重放身份阶段；`T1_PROTOCOL.json`（`d1a9db5c…`，协议 5 / 评分 v3）未改；v1 / v2 / v3 评分代码与结果文件未改动；本轮输出 `analysis/v4/`。τ = 0.6、分配裕度 0.3 的原分配逻辑不变；N = 1、下限 435 不变。
  - **实现（写进身份阶段，产品用；开关默认关闭）**：`t1_identity.second_claim` 与 `run_identity(..., reclaim=None, reclaim_log=None)`，在全局分配（含补桥）之后执行。规则 1 位置续接（前向：编号链结束 → 未认领链开始；后向：未认领链结束 → 编号链开始），间隔 ∈ (0, gap_t]，两端框底边中点距离 ≤ gap_d × 该视频该分辨率的中位框高；规则 2 排他，未认领链 ≥ 3 s 且其时间段内恰有一个编号覆盖率 < 80%、其余 K−1 个都 ≥ 80%。硬约束 H1（该编号在此时间段已有已认领链重叠 > 0.5 s）、H2（≥ 2 个编号满足）、H3（同一编号同一断点 ≥ 2 条未认领链满足续接门限，按门限计、在 H1 之前判），另加：同一轮新认领中同号且重叠 > 0.5 s 的都不认领。规则 1、2 交替直到没有新认领；每条记录链 id、起止、编号、规则、轮次、锚链、间隔、距离 / 中位框高、其余编号最低覆盖与全部门限。**补充约定（任务没有规定，需用户确认）**：二次认领链没有全局分配分差，两档里继承锚链置信度的最小值（规则 1 的锚是被续接的编号链，规则 2 的锚是覆盖其余编号的已认领链；`t1_v4.confidences`）。测试 `test_t1_reclaim.py` 16 条，先因模块与函数不存在报错，后全部通过：H1 / H2 / H3 各有反例，规则 1 前向 / 后向正例，规则 2 正例与「两个编号都空」反例，迭代触发第二次认领，覆盖不足 80% 算空，排他开关，同轮同号重叠互斥，置信度继承，开关关闭输出不变与开启确定性。`t1_identity.py` SHA `429ee58c…` → `dadc0f9d…`；`selftest` PASS。
  - **对齐与确定性**（`t1_replay_v4.py` → `analysis/v4/ALIGN_v4.json` = ALIGNED，不一致 0 处）：基础配置 20 组 = v3 前 8 名所在的 4 组 + 被硬上限挡掉的 30 行所在的 18 组（去重后共 20 组），× 6 段（开发集 5 段 + studio-08）。**开关关闭**：链级导出与 v3 导出逐字节相同 120 / 120，评分记录除墙钟耗时外相同 120 / 120，检测表相同 120 / 120；**12 个变体**：链划分、链起止与帧位置不变、原有编号不变 1,440 / 1,440；**每份都跑两次**，导出 + 二次认领记录 + 统计逐字节相同 1,560 / 1,560。评分时关闭变体与 v3 两档结果逐项相同（脚本内断言）。输入钉：提交 `4edf2ec7`、评分器 `0e9e8172…` 与 PLAN 一致、真值 / setup / 评估帧表 SHA 与 PLAN 一致、检测缓存与颜色描述子 SHA 记入 ALIGN_v4.json。
  - **全表**（20 组 × 13 个变体（含关闭）× 7 个 τh = 1,820 行，`table_v4.csv` 与报告页全表）：过下限 507 行，过上限 946 行，两者都过 57 行。**前几名（仅开发集候选，不算选定）**：1280 osnet-t60-a30-l30 · gap_t 4 / gap_d 1.5 / 排他开 · τh 0 / 0.15 / 0.3（三行输出相同）——正确 459、错认 studio-06 1 其余 0（合计 1）、漏检 233、重叠格 32、二次认领 10 条链，studio-08 正确 103 / 错认 0 / 漏检 76 / 重叠格 1；1280 osnet-t60-a30-l60 · gap_t 2 / gap_d 0.75 / 排他开 · τh 0——458、错认 1 / 2、漏检 235；1280 osnet-t60-a30-l60 · gap_t 4 / gap_d 0.75 / 排他开 · τh 0——457、错认 0 / 0、漏检 239。
  - **判定标准（事先定好：第 1 名正确 ≥ 500，且最差视频错认不增加）：未达到。** 第 1 名正确 459（v3 第 1 名 448，+11），最差视频错认 1（与 v3 相同，未增加）。
  - **与 v3 第 1 名的逐格差异**（1280 osnet-t60-a30-l30 τh 0 → 同配置 t4-d1.5-x1 τh 0）：漏检 → 正确 10 格（全部是 v3 拆解里的 B 类），重叠格 → 正确 1 格；按规则：规则 2 排他 9 格（含重叠格那 1 格）、规则 1 后向续接 2 格、前向 0 格；**漏检 → 错认 0 格**，其他变化 0 格。
  - **错认风险（全表）**：与同配置同 τh 的关闭行比，1,680 个变体行里错认合计增加的 624 行，最差视频错认增加的 586 行；正确变化 −3 到 +26，错认最多 +14。τh 0 下 20 组配置合计，二次认领越多的变体错认增加越多（gap_t 1 / gap_d 0.75 排他开：认领 2,519 条链，正确 +209、错认 +115；gap_t 4 / gap_d 1.5 排他开：认领 294 条，正确 +43、错认 +20）。正确多的组合都超过硬上限。
  - **1280 fused-t60-ax-l60**：12 个变体下仍全部被硬上限挡掉——最好正确 553（gap_t 2 / gap_d 0.75，但 studio-06 错认 7），关闭时 548 / 最差 2，gap_t 2 或 4、gap_d 1.5 时 550 / 548、最差 2；gap_d 0.75 的变体最差视频错认升到 4–8。
  - **两条样例链**（1280 osnet-t60-a30-l30）：**studio-10 链 38**（9.5–31.8 s，按真值 3 号）与 **studio-06 链 469**（74.7–91.6 s，按真值 2 号）在 12 个变体里**都没被认领**，第 1 名那一行仍留空。链 38：规则 1 在第 1 名的变体下过了门限与 H1 的只有 3 号（对的号），但被 H3 挡住——3 号链 2 在 8.6 s 的断点上有 11 条未认领碎链（8.7–9.8 s 交叉处切出的短段）同时满足门限，另一端链 54 的断点上有 3 条；规则 2 下 3 号覆盖 0%、4 号覆盖 76%，不是恰好一个编号空着。链 469：规则 1 唯一近距离的候选来自 1 号链 369，但 1 号在它的时间段内已有链重叠 16 s（H1）〔2026-11-08 更正：此句不准确，门限内其实有 1、9、3 三个编号，都先被 H3 弃、也都被 H1 挡，真值 2 号最近的断点在 68.7 s 之前，见下条「未认领链诊断」〕；规则 2 下 12 个编号里 9 个覆盖不足 80%。
  - **新的漏检拆解**（第 1 名，233 格）：A 0、B 213、C 1、D 0、E 19（studio-10 B 35；studio-06 B 178、C 1、E 18；case3 E 1）；A 类 visible / occluded 均为 0（漏检只对 visible 记）。剩余 B 类原因：外观 z 低于 τ 109、与次优编号的差低于分配裕度 70、没有外观样本 29、在全局分配里没分到 5。
  - 报告页已发布为私有 Artifact「T1 二次认领」（`report-v4/index.html`）。新代码：`t1_identity.second_claim`（身份阶段内）、`t1_v4.py`、`t1_replay_v4.py`、`t1_grading_v4.py`、`t1_v4_extra.py`、`t1_v4_report.py`、`test_t1_reclaim.py`。
  - **测试**：研究目录 `test_t1_grading` 14、`test_t1_grading_v2` 11、`test_t1_answers` 10、`test_t1_xsig` 15、`test_t1_identity_export` 6、`test_t1_v3` 15、`test_t1_reclaim` 16，共 87 条 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块未跑（未改界面代码）；`sparse_metrics.py --self-check studio-05` 分歧 0；`T1_PROTOCOL.json` `d1a9db5c…`、`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…` 不变；v1 产物 6,218 个文件哈希一致，v2 / v3 / xsig / answerfix 结果文件修改时间都早于本轮。**未验证**：验证集评分；封存集；界面测试；实际界面与真实 iPhone；二次认领在 Swift 端的实现。
  - 用户 2026-11-08 确认：二次认领链继承锚链置信度最小值的约定保留。
- **未认领链诊断（只诊断，不调参、不改规则，2026-11-08）**：对象是第 1 名 1280 osnet-t60-a30-l30 · t4-d1.5-x1 · τh 0（含 v4 二次认领）在开发集上剩下的 B 类漏检 213 格（分属 124 条未认领链），按链时长取前 20 条（覆盖 86 格；studio-06 15 条、studio-10 5 条），逐条在第 1 名变体的**最终编号**上复算二次认领的每道门限。只读开发集，studio-08 不在表内，**未读验证集**；代码逻辑与参数未改（`t1_identity.py` 仍 `dadc0f9d…`），输出 `analysis/v4/diag/`（`diag_v4.json`、`top20.csv`、`index.html`）。
  - **口径**：真值编号 = 评分帧上该链的框盖住、且记为漏检的舞者（v3 评分的点归属；`points_v3.json` 只有逐视频计数、没有逐格归属，所以在 B 格上按同一规则取），B 格分属多人时取格数最多者。「重叠链认对没有」= 该重叠链在本链时间段内各检查点的评分帧上，框是否盖住它所标编号本人的真值点。
  - **自检**：从全局分配结果重跑 `second_claim`，认领结果与 v4 重放逐条相同 5 / 5 段；最终编号下再跑一次没有新认领 5 / 5 段（迭代到不动点，逐条复算的前提）；漏检拆解复算与 `analysis_v4.json` 相同（B 213、E 19、C 1；B 原因 z<τ 109、分差不足 70、无外观 29、MILP 5）；前 20 条无一条复算为「可认领」（出现即报错停止）。
  - **studio-10 链 38**（9.5–31.8 s，真值 3 号，B 4 格）：H1 不挡（3 号在此时间段无已认领链）。规则 1 前向最近的 3 号断点是链 2，间隔 0.9 s、距离 0.132 中位框高，都在门限内，但这个断点上满足门限的未认领链 11 条，H3 弃；后向链 54，0.7 s、0.038，门限内，3 条，H3 弃。门限内的其他编号：5 号（H3 8 条，H1 重叠 21.9 s）、4 号（H3 11 / 3 / 3 条，H1 10.8 s）；过 H3、H1 后剩 0 个编号，H2 未触发。规则 2：覆盖 1 号 100%、2 号 100%、3 号 0%、4 号 76%、5 号 98%，空 2 个。全局分配没认领的原因：分差不足（3 号 z 0.79、4 号 0.62）。
  - **studio-06 链 469**（74.7–91.6 s，真值 2 号，B 4 格：2 号 3、6 号 1）：H1 不挡（2 号无重叠）。规则 1 前向最近的 2 号断点是链 41，在 68.7 s 之前（距离 0.185），超门限；后向没有任何 2 号链。门限内的其他编号 1 号（接链 369 前向 0.1 s，H3 5 条，H1 16.0 s）、9 号（接链 545 后向 0.3 s，H3 25 条，H1 1.8 s）、3 号（接链 557 后向 2.8 s，H3 9 条，H1 3.9 s），都先被 H3 弃、也都被 H1 挡，H2 未触发。规则 2 空 9 个编号。全局分配原因：z 低于 τ（2 号 0.31，最高的 6 号 0.44）。
  - **前 20 条汇总**：规则 1 对真值编号 **H3 弃 12 条**（studio-10 5、studio-06 7；真值编号至少一侧的断点在门限内，间隔 0.1–2.8 s、距离 0.015–0.797 中位框高，但同一断点上满足门限的未认领链 3–33 条），**超门限 8 条**（全在 studio-06，最近的同号断点离它 7.8–147.6 s）；**H2 一次也没有触发**（过 H3、H1 后 20 条都不剩编号）；**H1** 挡真值编号 2 条（studio-10 链 79 被 4 号链 87 重叠 5.2 s，studio-06 链 442 被 9 号链 444 重叠 2.3 s；重叠链在时间段内的检查点都认对，各 1 个；这两条也都被 H3 弃）；**规则 2** 20 条都空 ≥ 2 个编号（studio-10 2–3 / 5，studio-06 5–11 / 12）；全局分配原因 z<τ 13 条、分差不足 7 条。
  - **studio-06 各编号的已认领覆盖**（最终编号，整段 198.9 s）：2 号 3%（6.0 s 之后再没有 2 号链）、4 号 6%（40.8–140.4 s 空窗）、5 号 13%（6.6–66.9 s）、10 号 25%（57.5–122.6 s）；这四位舞者的 B 格 100 个，占 studio-06 B 类 178 格的 56%。超门限的 8 条，真值编号全是这四个号。studio-10 各编号覆盖 51%–93%。
  - 新代码（研究目录）：`t1_v4_diag.py`（只读复算）、`test_t1_v4_diag.py`、`t1_v4_diag_report.py`。报告页私有 Artifact「T1 未认领链诊断」。
  - **测试**：`test_t1_v4_diag` 先因模块不存在报错，实现后 12 / 12 OK；补「各编号整段覆盖」函数时新测试先红后绿，共 13 / 13 OK（其中 2 条在 7 个人造场景上与 `second_claim` 的实际认领逐一比对）。研究目录 100 条 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块未跑（未改界面代码）；`T1_PROTOCOL.json` `d1a9db5c…`、`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…`、`t1_identity.py` `dadc0f9d…` 不变；`analysis/v4/` 原有结果文件修改时间都早于本轮。**未验证**：验证集；封存集；studio-08；界面测试；实际界面与真实 iPhone；Swift 端实现。
- **二次认领 v5：改三处规则写法，门限网格事先定死，评分仍 v3（2026-11-08）**：只用开发集选择，studio-08 只报告，**未读验证集**；不重跑检测、特征、BoxMOT，只重放身份阶段；`T1_PROTOCOL.json`（`d1a9db5c…`）未改；N = 1、下限 435、τ = 0.6、分配裕度 0.3 不动；v1–v4 结果文件未改；输出 `analysis/v5/`。
  - **改动（`t1_identity.second_claim`，开关默认关）**：(1) H3 择一——同一断点满足门限的未认领链里，前向取开始最早者、后向取结束最晚者，另有候选与它相差 ≤ 0.5 s 才判歧义全弃；H1、H2 不变。(2) 规则 2 去掉 80% 覆盖——候选编号 = 该链时间段内没有任何已认领链与之重叠 > 0.5 s 的编号，恰剩一个就认领，min_len 3 s 不变。(3) 新增规则 3（`residual` = m_res，None 关）——规则 2 的候选 m ≥ 2 时比该链对这 m 个编号的外观 z（全局分配已算的 z，`run_identity` 现把它交给二次认领），最高 z > 0 且领先次高 ≥ m_res 就认领。每一轮依次执行规则 2 → 规则 1 → 规则 3，迭代到一整轮没有新认领（任务原文「规则 2 → 规则 1 → 规则 3，迭代到不动点」按此实现）。记录增加 `rule_no`、`break_candidates`、`min_overlap_of_other_numbers_s`、`m`、`pool`、`z_top`、`z_second`、`z_margin`。`t1_identity.py` `dadc0f9d…` → `e509a03e…`；v4 版本存档为 `archive/t1_identity.v4-dadc0f9d.py`（复现 v4 结果用；`t1_v4_diag.py` 的自检按 v4 规则写，重跑需改用存档）。Swift 端没有二次认领的实现，无从同步。
  - **补充约定（任务没有规定，需用户确认）**：① 规则 3 认领的链在两档里的置信度 = 池内外观裕度（最高 z − 次高 z）；规则 1、2 仍继承锚链置信度最小值（`t1_v5.confidences`）。② 规则 3 沿用 3 s 最短时长；没有外观样本（z 全空，数据里 z 要么全有要么全空）的链不参与规则 3。
  - **测试**：`test_t1_reclaim` 33 条。新加 H3 择一正例（前向、后向）、±0.5 s 真歧义反例（前向恰好 0.5 s 与同时开始、后向 0.4 s）、距离门限外的候选不算歧义、规则 2 由 H1 排除后剩一的正例（按链 38 的数字造：1、2 号 100%，5 号 98%，4 号 76% 即重叠 16.95 s，3 号 0%）、0.5 s 以内重叠不排除、规则 3 正例与裕度恰好等于 m_res、裕度不足反例、最高 z ≤ 0 反例、无外观样本、规则 3 开关、短链、规则 1 先于规则 3、规则 3 的认领在下一轮当锚、规则 3 置信度、`run_identity` 把全局 z 交给二次认领。先因 `t1_v5` 不存在报错，建模块后 22 条红（20 报错、2 失败），改 `second_claim` 后 33 / 33 OK。v4 的 16 条里两条按新规则改了预期：「覆盖不足 80% 算空」→「重叠 > 0.5 s 就排除」（不认领 → 认领 3 号），排他记录字段 `min_cover_of_other_numbers` → `min_overlap_of_other_numbers_s`；v4 版本存档 `archive/test_t1_reclaim.v4.py`。
  - **对齐与确定性**（`t1_replay_v5.py` → `analysis/v5/ALIGN_v5.json` = ALIGNED，不一致 0 处）：基础配置同 v4（20 组）× 6 段。全关：链级导出与 v3 逐字节相同 120 / 120，评分除墙钟耗时外相同 120 / 120，检测表相同 120 / 120；18 个变体链划分、起止、帧位置、z、裕度、原有编号不变 2,160 / 2,160；每份跑两次逐字节相同 2,280 / 2,280。评分时关闭变体与 v3 两档结果逐项相同（脚本内断言）。
  - **全表**（20 组 × 19 变体（含关闭）× 7 τh = 2,660 行，`table_v5.csv`）：过下限 785 行，过上限 1,161 行，两者都过 24 行。
  - **判定标准（事先定好：第 1 名正确 ≥ 500，且最差视频错认不增加）：未达到。** 第 1 名 **1280 osnet-t60-ax-l60 · gap_t 1 / gap_d 0.75 / 规则 3 m_res 0.15 · τh 0.3**：正确 490、开发集 5 段错认全 0、漏检 197、重叠格 37，二次认领 208 条链（规则 1 174、规则 2 6、规则 3 28）；studio-08 正确 94 / 错认 0 / 漏检 85 / 重叠格 1。m_res 0.3 的同一行各项分数相同排第 2；gap_t 2 的两行 489（studio-06 错认 1）。基础配置与 τh 都和 v4 第 1 名（1280 osnet-t60-a30-l30 · t4-d1.5-x1 · τh 0，459）不同。
  - **与同配置关闭比**（441 → 490，只看本轮规则）：规则 3 认回 40 格、规则 1 认回 10 格、规则 2 0 格；**引入错认 0 格**；漏检 → 重叠格 8 格（规则 3 7、规则 1 1），正确 → phantom 1 格（规则 1）。
  - **与 v4 第 1 名逐格比**（459 → 490，+31）：认回 57 格（规则 3 38、规则 1 6、原分配 13），**引入错认 0 格**；丢失 26 格（v4 那一行里规则 2 的链 8 格、原分配 16 格变漏检，本轮原分配 1 格变重叠格、规则 1 1 格变 phantom）；其他 13 格（规则 3 7 格漏检 → 重叠格等）。「原分配」几项含换配置与换 τh 的影响。
  - **第 1 名这一行的各规则**：规则 3 认领 28 条（全在 studio-06），显示 23 条，按评分帧 27 条认对、0 条认错、1 条无检查点，靠规则 3 认错的格 0。规则 1 认领 174 条，其中 161 条太短、没落在任何检查点上，12 条认对、1 条认错（未显示）。规则 2 认领 6 条（5 条认对、1 条有对有错），两档里全部留空：继承排除依据里最弱的置信度（studio-06 的 5 条每条有 12–47 条排除依据链），都低于 τh 0.3。
  - **全表风险**（τh 0，每个变体 20 组配置合计，逐格归因）：规则 3 开的 12 个变体靠规则 3 认对 417–568 格、认错 36–58 格；规则 1 认对 123–274 格、认错 80–141 格（三条规则里错认最多）；规则 2 认对 143–169 格、认错 1–14 格。2,520 个变体行里错认合计增加的 1,390 行、最差视频错认增加的 1,363 行；τh 0 下 18 个变体在 20 组配置上全部增加错认。v4 第 1 名的配置（a30-l30）在 v5 规则下 τh 0 正确 499–595，但 studio-06 错认 3–11，全部超上限。
  - **1280 fused-t60-ax-l60**：18 个变体下仍全部被硬上限挡掉；最高正确 576（gap_t 1 / gap_d 1.5 / m_res 0.15，τh 0），studio-06 错认 7；τh 0 下各变体最差视频错认 4–10。
  - **两条样例链**（1280 osnet-t60-a30-l30 的链划分）：**链 38** 18 个变体全部被规则 2 认领为 3 号，全部认对（其余编号最小重叠 10.8 s）。**链 469** 在规则 3 开着的 12 个变体里被规则 2 认领为 2 号（第 2–3 轮，规则 3 先认领了别的链、把其余编号排除掉之后），全部认对；规则 3 关的 6 个变体不认领。本轮第 1 名换成 ax-l60，链划分不同：链 38 的框分属 3 条链，都由全局分配给了 3 号，但两档里留空（裕度 < 0.3），10 / 15 / 25 / 30 s 仍漏检、20 s 仍是重叠格；链 469 的框分属链 522（规则 3 → 2 号，显示）、565（规则 1 → 2 号，显示）、604（未认领），75 / 80 / 85 s 变为正确，90 s 仍漏检。
  - **studio-06 的 2、4、5、10 号已认领覆盖**：v4 第 1 名 3% / 6% / 13% / 25% → 本轮第 1 名 76% / 63% / 51% / 62%；同配置关闭时已是 20% / 12% / 50% / 30%（换配置本身的影响）；两档里实际显示的 42% / 21% / 15% / 44%。
  - **新的漏检拆解**（第 1 名，197 格）：D 留空 112（本人号 98、别人号 14）、B 65、E 19、C 1（studio-10 D 34、B 7；studio-06 D 78、B 58、E 18、C 1；case3 E 1）。B 类 213 → 65，原因 z<τ 34、无外观样本 29、MILP 2；留空格大多是框上本来就是本人的号、因 τh 0.3 留空。
  - 新代码（研究目录）：`t1_identity.second_claim`（改）、`t1_v5.py`、`t1_replay_v5.py`、`t1_grading_v5.py`、`t1_v5_report.py`，`test_t1_reclaim.py`（改）。报告页私有 Artifact「T1 二次认领 v5」（`report-v5/index.html`）。
  - **回归**：研究目录 117 条测试 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块未跑（界面代码没动）；`T1_PROTOCOL.json` `d1a9db5c…`、`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…` 不变；v3 / v4 结果文件修改时间都早于本轮。**未验证**：验证集；封存集；界面测试；实际界面与真实 iPhone；Swift 端实现。
- **按来源校准置信度：先诊断、可分才校准；协议不变，评分仍 v3，N = 1 不动（2026-11-08）**：只读开发集，studio-08 只报告，**未读验证集**；`T1_PROTOCOL.json`（`d1a9db5c…`）、`t1_identity.py`（`e509a03e…`）未改；v1–v5 结果文件未改；输出 `analysis/v6/`。本轮达标标准（看结果前由用户定）：第 1 名正确 ≥ 500 且最差视频错认 ≤ 1（硬上限）。
  - **第一部分·诊断**（`t1_v6_diag.py` → `analysis/v6/diag/diag_v6.json`、`cells_v6.csv`；配置 1280 osnet-t60-ax-l60 · t1-d0.75-r15，τh 0）：每个有编号的计分格取「决定这一格」的链（正确格 = 盖住真值点、显示本人号的框；错认 / 重叠格 = 显示别人号的框；多条取置信度最高者），置信度沿用 v5。共正确 513、错认 5、重叠格 38（另有 80 个正确格是被遮挡且无框，不计）。按来源（正确格 10 / 50 / 90 分位 ‖ 错认格）：原分配 434 格 0.23 / 0.49 / ∞ ‖ 3 格 0.27 / 0.28 / 0.29；规则 1 15 格 0.11 / 0.35 / 0.92 ‖ 1 格 0.27；规则 2 17 格 0.03 / 0.05 / 0.13 ‖ 1 格 0.05；规则 3 47 格 0.27 / 0.51 / 1.08 ‖ 0 格。**停止条件：未触发**——原分配与规则 1 内错认中位数低于正确中位数（可分），规则 2 相等（不可分），规则 3 无错认；但错认格一共只有 5 个，可分的依据很薄。
    - (a) v5 第 1 名 τh 0.3 留空的 112 格：98 格本人号（τh 0 下正确），置信度 0.05 / 0.19 / 0.27，来源原分配 71、规则 2 17、规则 1 4、规则 3 6；另 14 格显示别人号，τh 0 下是错认 5、重叠格 9（来源原分配 11、规则 2 2、规则 1 1）——τh 0.3 用这 14 格换掉了 98 格正确。
    - (b) τh 0 的 5 个错认格（全在 studio-06）：35 s 2 号（链 230，原分配 7 号，0.293）与 35 s 7 号（链 254，原分配 2 号，0.264）是 2 / 7 互换；40 s 7 号（链 284，原分配 5 号，0.281）；95 s 9 号（链 487，规则 2 认领的 4 号，0.053）；125 s 2 号（链 810，规则 1 续接的 8 号，0.266）。
  - **第二部分·校准**（`t1_v6.confidences`，评分时算，单一 τh 与两档规则不变）：conf = raw − δ_来源；raw：原分配 = 次优裕度、规则 1 = 锚链置信度、规则 3 = 池内 z 裕度（均不变），规则 2 = min(1, 其余编号最小重叠秒数 / 3)（新；旧约定「继承锚链最小值」保留为 `rule2='inherit'` 开关只为回归）。δ 网格事先定死：δ_原分配 0，δ_规则1 ∈ {0, 0.15, 0.3}，δ_规则3 ∈ {0, 0.15}，δ_规则2 0，共 6 种；二次认领门限固定 t1-d0.75，m_res 0.15 / 0.3；τh 网格沿用。基础配置 4 组：v5 排名前 8 行所在的身份配置（1280 osnet-t60-ax-l60、a30-l60）+ 被挡的 1280 osnet-t60-ax-l30、ax-l60、fused-t60-ax-l60（去重）。**实现上的取法（任务没写死）**：规则 1 的 raw 取锚链的 raw（锚链的 δ 不往下传，免得续接链逐段累减）；δ 非 0 时 raw − δ 舍入到 1e-9，保住恰好等于 τh 的边界；「v5 旧约定」的对照行不参加排名。
  - **验证**：身份阶段重放（`t1_replay_v6.py` → `ALIGN_v6.json` = ALIGNED）：全关导出与 v3 逐字节相同 24 / 24、检测表相同 24 / 24、二次认领结果与 v5 逐项相同 48 / 48、两次重放逐字节相同 72 / 72。评分（`t1_grading_v6.py`，4 × 15 × 7 = 420 行）：δ 全 0 + 旧约定的点与 v5 逐项相同 336 / 336、两档显示逐条相同 336 / 336，关闭行与 v5 相同 168 / 168；评分脚本跑两次，四个输出文件逐字节相同（`analysis/v6/repeat_check.txt`）。
  - **判定：达到。** 第 1 名 **1280 osnet-t60-ax-l60 · t1-d0.75-r15 · δ1 0 · δ3 0（规则 2 新 raw）· τh 0.3**：正确 506、最差视频错认 1（studio-06，其余 0）、漏检 177、重叠格 39；studio-08 正确 94 / 错认 0 / 漏检 85。m_res 0.3 同分排第 2。参加排名 336 行，过下限 147、过上限 186、两者都过 17 行。
  - **起作用的是规则 2 的新 raw，不是 δ**：同配置同 τh 下，v5 旧约定 490（最差 0）；δ1 0 · δ3 0 506；δ1 0.15 或 0.3 · δ3 0 500；δ3 0.15 时 494 / 488；最差视频错认都是 1。δ_r1、δ_r3 取正值只减正确、不减错认（原分配的 3 个错认格在 τh 0.3 下本来就留空，δ_原分配固定为 0）。
  - **与 v5 第 1 名逐格比**（490 → 506）：全部变化来自规则 2 认领的链——认回 17 格、引入错认 1 格、漏检 → 重叠格 2 格、正确 → phantom 1 格。那 1 格错认就是诊断 (b) 里的 95 s 9 号（链 487）：其余编号最小重叠 0.901 s，新 raw ≈ 0.3003，刚过 τh 0.3（旧约定下 0.053 被留空）。
  - **D 类变化**：98 格「本人号被留空」现在 漏检 80、正确 17（全是规则 2 的链）、重叠格 1；原分配 71 格、规则 1 4 格、规则 3 6 格仍留空。第 1 名的漏检拆解 177 格：D 92（本人号 80、别人号 12）、B 65、E 19、C 1。错认按来源：规则 2 1 格，其余 0。τh 0 的 5 个错认格现在：漏检 4、错认 1。
  - **其他配置**：a30-l60 加二次认领后，过下限的行最差视频错认 4–19，最差 ≤ 1 的行正确最多 175，全被挡；ax-l30 最高 523（m_res 0.3、δ 全 0、τh 0.3）但最差 3。**1280 fused-t60-ax-l60 仍全部被挡**：最高正确 580（τh 0）但 studio-06 错认 7；最差视频错认 ≤ 1 的行正确最多 420，低于下限 435。
  - 新代码（研究目录）：`t1_v6_diag.py`、`test_t1_v6_diag.py`、`t1_v6.py`、`test_t1_v6.py`、`t1_replay_v6.py`、`t1_grading_v6.py`、`t1_v6_report.py`。报告页私有 Artifact「T1 置信度按来源校准」（`report-v6/index.html`）。
  - **测试**：`test_t1_v6_diag` 5 条、`test_t1_v6` 6 条（规则 2 公式 10.8 s → 1.0、1.8 s → 0.6；旧约定开关；δ 按来源减；δ 全 0 + 旧约定与 v5 相同；舍入保住边界；恰好等于 τh 算显示），都先因模块不存在报错，实现后通过。研究目录 128 条 OK；`t1_identity.py selftest` PASS；研究套件不开窗口的 267 条 OK，会开 Tk 窗口的 7 个模块未跑（界面代码没动）；协议与两个评分器哈希不变；v5 结果文件修改时间早于本轮。**未验证**：验证集；封存集；界面测试；实际界面与真实 iPhone；Swift 端实现（二次认领与校准置信度在 Swift 端都没有实现）。
- **冻结 T1 候选（读验证集之前，2026-11-08）**：锁定记录 `.tmp-tests/.../t1-matrix-20261104/analysis/lock/T1_LOCK.json`（`t1_lock.py` 生成，`--verify` 核对）。**锁定提交 `d7d81eded09cd1c04e3171934dab2e1c350cad74`**（分支 `claude/t1-lock`，从 main `4edf2ec7` 开出；未推送）：固定 LOCK 列出的全部文件与评分器、协议、STATUS、流程页；紧接着的第二次提交只把这个提交号写进 LOCK 的 `lock_commit` 字段（LOCK 其余内容与锁定提交逐字节相同）并更新本条与流程页。研究目录被 .gitignore 忽略，LOCK 列出的 29 个文件与 LOCK 本身按清单强制加入。
  - **锁定内容**：身份配置 1280 osnet-t60-ax-l60；二次认领 t1-d0.75，规则 3 开，m_res 0.3；置信度：原分配 = 次优裕度，规则 1 = 锚链 raw，规则 2 = min(1, 其余编号最小重叠秒数 / 3)，规则 3 = 池内 z 裕度，δ 全 0（`t1_v6.confidences(chains, delta={}, rule2='overlap')`）；τh 0.3（恰好等于算显示）；协议 5 / 评分 v3，硬上限 N = 1、下限 435。36 个代码与输入文件的 SHA-256（原样字节与 LF 归一两种，因为仓库开着 core.autocrlf）和 7 个关键函数源码的 SHA-256（`second_claim` `621245c9…`、`run_identity` `4c5fdfeb…`、`t1_v6.confidences` `a592a153…`、`rule2_raw`、`two_tier`、`sparse_metrics.score`、`score_v2`）；`t1_identity.py` `e509a03e…`、`t1_v6.py` `9c03dff5…`、`sparse_metrics.py` `0e9e8172…`、`sparse_metrics_v2.py` `ea113b0c…`、`T1_PROTOCOL.json` `d1a9db5c…`。
  - **r15 / r30 的选择**：两者在开发集各项合计并列（正确 506、错认 1、漏检 177、重叠格 39），选 r30 的理由是更保守（规则 3 要外观裕度 ≥ 0.3 才认领）；本决定在读取任何验证集内容之前作出（用户）。两者并非逐格相同：studio-06 有 5 格不同（45 s 4 号、55 s 4 号与 10 号、130 s 2 号、135 s 2 号），正确格各多 2 格、合计相同。
  - **事先声明的验证三行与通过标准**也写进了 LOCK：行 1 锁定行；行 2 同配置同 τh、二次认领关闭；行 3 v3 历史第 1 名 1280 osnet-t60-a30-l30 · off · τh 0。通过 = 每段验证视频错认 ≤ 1，且三段合计正确率 ≥ 60%。只跑这三行，验证集结果不得用于再次选择。
  - **锁定行在开发集重算**（`t1_locked_eval.py --split development`，先核对 LOCK，再对三行每段视频各跑两次身份阶段）：行 1 正确 506 / 错认 1 / 漏检 177 / 重叠格 39（计分格 725）；与 v6 的 r30 行**逐格相同**（725 格 0 格不同），与 v6 第 1 名 r15 行 5 格不同（即上面那 5 格）；行 2 = 441、行 3 = 448，与 v5 关闭行 5 / 5 段逐项相同；15 份身份阶段输出两次逐字节相同（`t1_lock_devcheck.py` → `analysis/lock/dev_recheck.json`）。
  - **验证集输入（只算哈希）**：源文件 `Desktop/case2.0/studio-01.mp4` `a0c51a2e…`、`studio-03.mp4` `d625d329…`、`studio-11.mp4` `93f68946…`，都与 `SUITE_POLICY.json` 的登记一致；未解码、未读帧。**三段都没有真值文件**：真值登记表（formalTruth：studio-05/10/06/08、case1、case3）与 `ground-truth/` 目录里都没有，`SUITE_POLICY.json` 标注状态为 `HOLD_UNTIL_STUDIO_05_USER_CONFIRMATION`（01、03）与 `HOLD_ORDER_AND_STUDIO_05_USER_CONFIRMATION`（11）；LOCK 里真值 SHA 记为空。也没有 setup（用户认领的 selections）与评估帧表；studio-01 有 2026-10-14 生成的候选包 `studio-01-pilot/`，03、11 没有；检测、特征、颜色描述子都没跑过。
  - **因此第二部分（验证集三行评分）本轮没有执行**：`t1_locked_eval.py --split validation` 在没有 `analysis/lock/VALIDATION_PLAN.json`（登记真值、setup、评估帧表、检测缓存与哈希）时拒绝运行，已实测。验证集至今未被评分，「验证集已读一次」尚未发生。
  - **需要用户确认的一点**：studio-01 的原文件名是「case1，4人（多人伴舞）」，studio-03 是「case3，5人」，与开发集 case1（4 人）、case3（5 人）同名同人数；开发集两段是 1920×1080 的 6.2 s / 11.3 s 短片，验证集是 2560×1440 的 34 s / 30 s。若是同一段表演，验证集与开发集并不独立。没有看画面，无法判断。
  - 新代码（研究目录）：`t1_lock.py`、`test_t1_lock.py`（3 条；与实现同一步写成，没有单独跑出红灯）、`t1_locked_eval.py`、`t1_lock_devcheck.py`。
- **验证集输入准备（锁定之后，2026-11-08）**：用户同意「先备好」，边界：只跑检测、特征、BoxMOT 与锁定行身份重放；身份输出只记「已生成 + SHA」与确定性，不看、不统计、不报告内容；标注用候选包只放原始帧与检测框；三行评分等真值标完再跑；分支先不推。新命名空间 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/t1-validation-20261108/`，脚本 `t1_validation_prep.py`，清单 `VALIDATION_PREP.json`（每步命令事件在 `commands/`，起止与耗时在 `steps.jsonl`）。锁定代码未改（`t1_lock.py --verify` 0 处不一致）。
  - **运行器**：从 `t1-matrix-20261104/runners` 复制，只把 `--asset` 白名单放宽到加上 studio-01 / 03 / 11（与开发集当时的做法相同），`baseline_detector.py` `edc1b683…` → `a58d011b…`、`baseline_runner.py` `e7cb47c4…` → `0e7293c6…`，另两个文件逐字节相同（`RUNNER_PATCH.json`）。
  - **已生成（只记 SHA 与耗时，3 段并行）**：候选包 640 检测（`prepare_pilot.py detect --no-frame-cache`）studio-01 `86b1a4ae…` 815 s、studio-03 `4a925625…` 805 s、studio-11 `ffd553be…` 898 s；BoxMOT ByteTrack 采样（`prepare_pilot.py track`）`ae706cdf…` 23 s、`d55a3adb…` 27 s、`041763f5…` 21 s；评估帧表（候选包 10 Hz 采样帧）`e457b9e7…`、`37c11a07…`、`f31835f3…`；1280 检测 `d0e6d3ef…` 1,921 s、`174e4398…` 1,888 s、`92010b8e…` 2,528 s；OSNet 特征 `29c48a2a…` 67 s、`7dc0bea8…` 59 s、`7adb88ef…` 125 s；颜色描述子（调用锁定的 `t1_colour.extract`，只把检测文件路径指到本目录；输出写在锁定代码读取的 `t1-matrix-20261104/colour/`，新文件）`1f0825a1…` 14 s、`e586cd7c…` 15 s、`2192b850…` 30 s。studio-01 在 2026-10-14 做的旧候选包 `studio-01-pilot/` 原样保留未用。
  - **标注用候选包**（`annotation/<asset>/BUNDLE.json`）：studio-01 `cc935fba…`、studio-03 `a145d3a7…`、studio-11 `de38f4a7…`。由候选包去掉 `tracklets`、`tracker_rows`、`pilot_config`、`tracking_seconds` 得到，按键名递归检查不含 track id / tracker id / 舞者编号 / 链 id；只剩原始帧（按需读原片，不落盘画面）与检测框（检测 id 形如 `f000000-d000`，是帧内序号）。用标注工具的读包函数核对：授权（annotation）通过、网格参数可得（需给 K）、检测框可载入；没有开窗口、没有解码画面。第一次运行时我写的「残留字段」检查把说明里列出的字段名误判成残留而失败，改成按键名检查后续跑通过。
  - **未执行**：BoxMOT 正式跟踪（4 种跟踪器 × 10 / 15 Hz）与锁定行身份重放——两者都要 setup 里的舞者种子（每位主舞在某一帧对应哪个框），验证集还没有。`tools/research/stage-setup.html` 只做首帧四角与 ROI，不做舞者认领；开发集 case1 / case3 / studio-06 / 08 的种子是 `t1_setup.derive_setup` 从冻结稀疏真值的检查点加候选包检测框推出来的。三行评分未执行。验证集至今未被评分，真值仍不存在。
  - **舞者种子办法（用户 2026-11-08 采纳「先标起始检查点、按 derive_setup 推出」）**：细化为前缀规则——从 0 s 起按时间顺序标，标到第一个「K 位主舞全部可选」的检查点为止（含；可选 = 可见、点落在恰好一个检测框里、该框没被别的主舞占用，与开发集同一函数判定）。这一点就是全量规则下的主帧（可选数上限为 K，并列取最早），之后没有补选，所以前缀推出的 setup 与用全量真值推出的逐字节相同；整段都没有这样的点时只能等全量真值标完再推。脚本 `t1-validation-20261108/t1_validation_setup.py`（`check` 只读草稿、报告还要标到哪一点；`write` 三段都满足后才写，写前先 `t1_lock.verify` 锁定代码、拒绝覆盖），直接调用未改动的 `t1_setup.derive_setup`，不另写规则。测试 `test_t1_validation_setup.py` 19 条：先用占位函数跑红（19 条报错），实现后 19 / 19 OK。开发集实测：对 case1、case3、studio-06、studio-08 的冻结真值套用前缀规则，推出的 setup 与 `t1-matrix-20261104/controls/` 当时的文件**逐字节相同**；前缀分别到 0 s、5 s、20 s，studio-06 没有 12 人全可选的检查点，退回全量规则，结果也相同。`write` 产出 `controls/<asset>-setup.json`（与开发集同格式，只有 selections）、`.derivation.json`、`.truth-prefix.json`（推种子时的前缀快照：完整真值冻结后其前缀必须与快照一致，否则 setup 与真值不同源），以及 `t1-matrix-20261104/analysis/lock/T1_LOCK_SUPPLEMENT.json`（K、起止、分辨率、fps、种子与上述文件的 SHA、生成脚本与 `derive_setup` 的 SHA；**T1_LOCK.json 本身不改**）。K 登记：studio-01 = 4（素材表只写「4 位主舞 + 若干伴舞」，待用户标注时确认）、studio-03 = 5、studio-11 = 6，草稿 K 不符则拒绝推。
  - **标注进度（2026-11-08）**：用户用 `sparse_annotate.py` 标完并导出 studio-01（8 / 8 检查点，K = 4）与 studio-03（8 / 8，K = 5），冻结件在仓库根目录 `studio-0{1,3}.identity-truth.sparse.json`（尚未登记进真值登记表）；`check` 报两段前缀都只需 0 s（4 / 4、5 / 5 可选）。studio-11 在画面裁切修复后标完并导出（36 / 36 检查点，K = 6）；`check` 报前缀要到 15.007 s（0.007 s 可选 0 / 6、5.007 s 0 / 6、10.007 s 4 / 6、15.007 s 6 / 6）。三段冻结件都在仓库根目录，尚未登记进真值登记表。
  - **setup 写定（2026-11-08，用户授权「标完就写并提交」）**：`t1_validation_setup.py write`（写前 `t1_lock.verify` 通过、`test_t1_validation_setup` 19 / 19 OK）。三段都是 `first_checkpoint_with_all_k_seedable`，无未选主舞：studio-01 K = 4、2560×1440、0–34.150 s、60 fps、前缀 [0 s]、setup `741afb22…`；studio-03 K = 5、2560×1440、0–30.350 s、59.999 fps、前缀 [0 s]、setup `8466d1f2…`；studio-11 K = 6、1920×1080、0.007–171.212 s、29.970 fps、前缀 [0.007, 5.007, 10.007, 15.007 s]、主帧 15.007 s、setup `a9e15697…`。推导记录 `55ba2bec…` / `9ceb1d2f…` / `e07fd882…`，前缀快照 `9596f552…` / `b5c1395b…` / `4af46b6c…`（都在 `t1-validation-20261108/controls/`）。补充记录 `t1-matrix-20261104/analysis/lock/T1_LOCK_SUPPLEMENT.json` `54ccd5fb…`（记 lock_commit `d7d81ede…`、T1_LOCK.json 的哈希、`derive_setup` 函数哈希 `6f513b9d…`、生成脚本与标注工具 `b05e5e6a…` 的哈希、每段的标注包 / 候选包 / 评估帧表 SHA）；T1_LOCK.json 与锁定代码未改。三段冻结真值的前缀与快照逐项比较：0 处差异。三段的「锁定补充」提交只含这些 setup 文件、补充记录、生成脚本及其测试、STATUS 与流程页；标注工具的裁切修复不在这笔提交里（仍未提交）。**锁定补充提交 `9ec38583`**（分支 `claude/t1-lock`，父提交 `57092b7e`，未推送）。
  - **验证集重放（锁定补充之后，2026-11-08）**：`t1-validation-20261108/t1_validation_replay.py`，清单 `VALIDATION_REPLAY.json`（`4ea87e4c…`），运行前核对锁定代码、运行器、setup 与补充记录、检测 / 特征 / 颜色 / 评估帧表全部一致。只记 SHA、耗时与确定性，**没有查看、统计或报告任何输出内容**。① BoxMOT 正式跟踪 1280 × {10, 15} Hz × {bytetrack, ocsort, botsort, deepocsort}，命令同开发集 `t1_run.track`，三段并行墙钟 318 s（单次 13–22 s）；每个跑两次：24 份逐字节都不同，逐叶比较只有顶层 `processing_seconds`（运行器写入的耗时）不同，去掉后 24 / 24 相同（`determinism/PREDICTIONS_COMPARE.json` `c68c3f29…`）。② 冻结复核信号 24 份，两次 24 / 24 逐字节相同。③ 锁定行身份重放（T1_LOCK 行 1：1280 osnet-t60-ax-l60 · t1-d0.75-r30 · 身份默认参数 = LOCK），调用与 `t1_locked_eval.evaluate` 相同；特征经 `reuse.features_dir` 指到验证目录（锁定代码原有机制），颜色读锁定位置：studio-01 `ebb9a184…`、studio-03 `85486681…`、studio-11 `28130955…`，两次逐字节相同 3 / 3，单次 0.2 / 0.1 / 0.5 s。输出在 `identity/`。身份阶段不读 BoxMOT 输出，BoxMOT 与信号只为与开发集流程对齐。
  - **验证集真值冻结登记（2026-11-08）**：`t1_validation_plan.py register` 把用户导出的三份冻结件移入 `tools/research/fixed-camera/ground-truth/`，登记表 `formalTruth` 新增 `studio-01`（`1f3739f6…`，8 检查点，K = 4）、`studio-03`（`6b310c86…`，8，K = 5）、`studio-11`（`746b64b7…`，36，K = 6），状态 `FROZEN_2026-11-08`、权威「用户逐格标注」；登记前核对已冻结、无缺项、源哈希 / K 与锁定补充一致、前缀与 setup 快照 0 差异；`library.frozen_truths` 10 条哈希全部通过。`SUITE_POLICY.json` 的标注状态仍为 HOLD（该文件在锁定清单里，未改）。`t1_validation_plan.py plan` 写 `analysis/lock/VALIDATION_PLAN.json`（`1dc412d9…`）。
  - **验证集评分：只跑一次，锁定行未通过（2026-11-08）**：`t1_locked_eval.py --split validation`（运行前 `t1_lock.verify` 0 处不一致；7.3 s），只跑 LOCK 事先声明的三行；九份身份输出两次逐字节相同，行 1 的三份与重放 SHA 一致。结果文件 `analysis/lock/locked_eval_validation.json`。

    | 行 | 视频 | 正确 | 错认 | 漏检 | 重叠格 | D 留空 | B | 计分格 |
    |---|---|---|---|---|---|---|---|---|
    | 1 锁定行（1280 osnet-t60-ax-l60 · t1-d0.75-r30 · τh 0.3） | studio-01 | 24 | 1 | 5 | 2 | 0 | 1 | 32 |
    | | studio-03 | 30 | 0 | 10 | 0 | 2 | 2 | 40 |
    | | studio-11 | 48 | **5** | 143 | 7 | 0 | 141 | 204 |
    | | 合计 | 102（**37.0%**） | 6 | 158 | 9 | 2 | 144 | 276 |
    | 2 同配置、二次认领关闭（τh 0.3） | studio-01 / 03 / 11 | 24 / 25 / 39 | 0 / 0 / 0 | 6 / 14 / 164 | 2 / 1 / 1 | 0 / 2 / 0 | 2 / 6 / 162 | 合计正确 88（31.9%） |
    | 3 v3 历史第 1 名（1280 osnet-t60-a30-l30 · 关闭 · τh 0） | studio-01 / 03 / 11 | 24 / 25 / 86 | 0 / 0 / 0 | 6 / 14 / 111 | 2 / 1 / 7 | 0 / 0 / 0 | 2 / 8 / 109 | 合计正确 135（48.9%） |

    漏检其余为 E 类（行 1：01 有 4 格、03 有 6 格、11 有 2 格）；studio-11 行 1 另有 phantom 1。**判定（只看行 1）：未通过，两条都没过**——studio-11 错认 5 > 1（超出 4）；三段合计正确率 102 / 276 = 37.0% < 60%（需 ≥ 166 格，差 64 格）。按 LOCK 的 if_fail：已在 `T1_PROTOCOL.json` 追加 `validationRead`（READ_ONCE / FAILED、结果、没过的两条与差距、此后再开发不得再读验证集、最终验收只剩封存集），T1 回开发集。追加后 `t1_lock.py --verify` 只报 `T1_PROTOCOL.json` 1 处变化（预期；LOCK 记的是追加前的哈希），`t1_locked_eval.py` 从此拒绝运行，也防止再读验证集。行 2、行 3 只作对照，按 LOCK 规则不得用于再次选择。**评分前的真值访问**：代理在评分前读过验证集真值两次，都与选择无关——推舞者种子（前缀检查点），以及裁切修复后核对 studio-01 / 03 的状态计数、点位纵向范围与检测框位置；没解码画面、没看身份输出（协议记录里同样写明）。封存集未读。
  - **标注工具画面裁切修复（2026-11-08，用户在 studio-11 报告「窗口与全屏切换时画面被裁切」）**：原因两处——画面只在标注动作时重绘，窗口尺寸变了不重绘；缩放只按画布宽度、不看画布高度。实测（studio-11 标注包、真实 Tk 窗口、草稿写临时目录）旧规则在**所有**窗口状态下都超出画布：默认 1420×1030 画布 1259×582、旧规则画 1259×708（下方约 18% 看不见），最大化画布 2399×921、旧规则画 2399×1349（约 32% 看不见）。修复：`display_size` 增加 `canvas_height`，按宽高同时约束、保持比例；画布 `<Configure>` 防抖 60 ms 后只重画画面与点位（`draw_canvas`，不重读帧、不改提示与当前编号）；点击仍按同一个 `self.display` 换算，所以旧版本记下的点位坐标本来就与所见画面一致。`sparse_annotate.py` `5d8de400…` → `b05e5e6a…`（LF）。`test_sparse_annotate.py` 新增 8 条（显示尺寸 3、重绘 5，用替身画布不开窗口）：先跑 8 条报错，修复后全文件 90 / 90 OK；研究套件不开窗口的 17 个模块 275 条 OK。修复后实测五种状态（窗口、最大化、切回窗口、全屏、切回 1100×760）画面都完整落在画布内，临时目录无写入，用户的 studio-11 草稿未动。**对已标两段的影响**：按候选包里离检查点最近的检测帧（score ≥ 0.3、NMS 0.5）核对，studio-01 / 03 的 16 个检查点里没有一个检测到的人中心落在最大化时被裁的区域（画面高度 68% 以下），被裁的最多是脚（最低框底 0.68–0.83）；用户点过的点最低在 0.558（01）、0.629（03）。判断两段真值不受影响，未要求重标。会开 Tk 窗口的 7 个测试模块未跑（其中只有 `test_library` 引用本工具，且把 `SparseAnnotationApp` 替换掉，不经过画面绘制）。
- **建议下一步**：① 跟踪器层面——让断轨少一些（轨迹存活时长 / 丢失次数纳入选配置；换用自带外观的跟踪器参数、放长 buffer 并看交叉时的代价），这是续接收益的上限；② 续接决定延后到样本干净再做（交叉结束后等 0.5–1 s 再比，避开混入旁人的帧）；③ lost 信号去抖；④ 新视频的 setup 请用户在工具里认领而不是推导；⑤ 协议层面：短片的预算口径与「覆盖时长」要不要进选配置规则，由用户决定；⑥ 颜色描述子保留为可选特征，移植到 iPhone 时成本低于 OSNet。配置未锁定，验证集与封存集未读。

## 预检标定（2026-11-11，产品侧，只读）

产品决定：封存集验收未过，功能保留、用户自选、标 Beta、配改错界面。为导入页预检标定阈值，只读 14 段视频现成的 1280 检测缓存、OSNet 特征和锚点时刻；研究代码与结果文件未动。脚本与输出：`docs/research/fixed-camera/precheck-calibration/`；规则写在 `docs/video-identity-import.md` 第 3 节。

- 锚点时刻的 IoU 重叠率 14 段全为 0（锚点本来按重叠最小选），不能当预检量；研究里的"锚点不可用率"要真值，产品算不出。
- 服装可分度 S = 留一锚点裕度（z 本人库 − max z 他人库）的 10 分位：能算的 9 段里 ≥ 0.27 的 5 段（09、07、10、08、01）正确率 71–99.5%、错认 ≤ 1；≤ 0.10 的 4 段（06、13、03、11）70–77%、错认 0–24；中间无样本，阈值取 0.2。
- 遮挡代理 C（框中心落入他框占比）、缺人代理 U、多人代理 X 按全帧算：C 与真值不可用率同向但 07 的 C = 0.20 仍 88%；X = 1.32 解释 01 的伴舞问题。三者只提示不分档。
- 未验证：应用内未实现；真实点击误差；阈值只有 9 段支持。

## 锚点间隔可行性模拟（2026-11-08，不是 T1 排名）

- **问题**：用户每隔 Δ 秒在画面上点一次 K 个人，机器只靠轨迹本身与位置续接把中间接起来，能接对多少。不改 `T1_PROTOCOL.json`、不动锁定代码，不跑新的检测与特征，封存集不读。九段：studio-05 / 06 / 10、case1、case3、studio-08、studio-01 / 03 / 11（验证集三段是用户本轮指定纳入的；T1 验证失败原样记录，本模拟不用于 T1 的任何选择）。模块 `t1-matrix-20261104/t1_anchor_sim.py`，测试 `test_t1_anchor_sim.py`，输出 `analysis/anchor-sim/`。
- **事先写定（PLAN `d7c8de44…`，跑之前写）**：通过 = step 2（每 10 秒）九段每段正确率 ≥ 90% 且每段错认 ≤ 1；否则不通过 → 这条路也停。用户 2026-11-08 决定：step 1（每 5 秒）时稀疏真值的每个检查点都是锚点、没有非锚点可评，所以 step 1 只报成本与锚点不可用率，「勉强」档取消；层 0 用 BoxMOT 1280 · 10 Hz · ByteTrack。我补定的口径：4 个组合（层 × 门限）各自判定，任一通过即通过；正确率按格合并、错认取 φ 平均；某段没有锚点的 φ 不参与；锚点不可用含「点不在框里 / 同时落在 ≥ 2 个框 / 与另一人同框」。
- **做法**：层 0 = ByteTrack 原始 track_id（不看 dancer_id）；层 1 = 锁定配置重放的链划分（8 段与已有身份输出 SHA 一致，studio-08 无记录）。锚点上按 v3 点归属给轨迹 / 链贴号；相邻锚点之间前向从锚 k、后向从锚 k+1，沿轨迹本身 + `second_claim` 规则 1 续接（关闭规则 2、3 原样调用）；两边一致采用、不一致冲突留空、单边采用；合并后同号重叠 > 0.5 s 跳数大的停下。只评非锚点检查点（FastScorerV2）；对照为锁定行、v3 历史第 1 名的现成逐格结果（studio-08 取 v6 / v2 重放，同法在 case1、studio-06 上与锁定评分逐格一致）。
- **结果：不通过，4 个组合都没达标**。step 2：层 0 锁定门限达标 2 / 9 段、九段合计正确率 60.5%、错认 37.0、冲突格 89.5；层 1 锁定门限达标 4 / 9（studio-05、case1、case3 95.0%、studio-08 91.7%），合计 65.2%、错认 4.0、冲突格 4.0；未达标的五段 studio-06 46.7%、studio-10 83.8%、studio-01 75.0%、studio-03 67.5%、studio-11 59.8%。放松门限（2 s, 1.5）两层都没多一段达标（层 0 60.5%、层 1 64.1%）。step 3 / 6 更低（层 1 锁定合计 57.8% / 42.4%）。同一批格上的对照（九段合计）：锁定行 59.4%（错认 3.5）、v3 历史第 1 名 58.1%（错认 0.5），step 3 相同，step 6 为 59.2% / 57.9%；每段视频上对照的正确率在各 step 下都等于它的整段正确率（按格合并后每个检查点做非锚点的次数相同），九段合计在 step 6 略变是因为 case1、case3 有 φ 没有锚点被跳过、各段权重变了。
- **层 0 vs 层 1**：外观拼接在这个用法下主要减少错认与冲突（step 2 锁定门限：错认 37.0 → 4.0、冲突格 89.5 → 4.0），正确率只多 4.7 个百分点，漏检反而多（172.0 → 184.5）——链更碎的段（studio-06 1,283 条链）位置续接接不上。
- **用户成本**：每分钟点击 = K × 60 / (5 × step)，step 2 为 24（K = 4）到 72（studio-06，K = 12）。锚点不可用率与 step 无关（按 φ 合并后每个检查点恰好当一次锚点）：层 1 下 studio-06 29.1%、studio-01 25.8%、studio-11 23.2%、studio-03 20.0%，其余 0–8.1%。
- **核对**：`test_t1_anchor_sim` 28 条：传播相关的纯函数与测试同一步写成、没有单独红灯（如实记录），以变异检查补证——冲突改成前向优先、取消排他、取消歧义、门限放大、不丢弃无锚点 φ，5 种改坏都被测试抓到；`simulate_phase` 先因不存在报错 4 条，实现后 28 / 28 OK；T1 研究目录 159 条 OK。同一输入跑三次（含加报告动作后的最终版代码），`results.json`（`a14d0c35…`）、`table.csv` 逐字节相同。锁定代码校验：代码文件 0 处不一致，只有 `T1_PROTOCOL.json` 因上一轮追加 `validationRead` 而不同（预期）。7 个 Tk 测试跳过。**未验证**：实际界面与真实 iPhone 的锚点交互、用户点击位置误差（模拟用真值点代替）、step 1 的锚点之间。

## 组合模拟：多锚点种子 + 外观全局分配 + 位置传播（2026-11-08，不是 T1 排名）

- **问题**：用户在一段视频里点 2–3 次「谁是几号」，外观匹配加位置传播合起来能接对多少。不改 `T1_PROTOCOL.json`、不改锁定代码（`t1_identity.py` 一字不动：它的 `map_seeds` 本来就接受同一舞者的多条 selection，但用户定的顺序要求外观分配排除已贴号片段，`solve` 没有这个入口，所以在新模块里写了带屏蔽的同一整数规划 `masked_solve`，屏蔽为空时与 `ti.solve` 在九段真实链上逐项相同）；不跑检测、特征、BoxMOT；封存集不读；九段同上一轮（含用户指定的验证集三段，不用于 T1 选择）。模块 `t1-matrix-20261104/t1_anchor_combo.py`，测试 `test_t1_anchor_combo.py`，输出 `analysis/anchor-sim-combo/`；`t1_anchor_sim.py` 拆出 `propagate_pieces` / `score_pieces` 供复用，拆后上一轮 `results.json`、`table.csv` 逐字节相同。
- **事先写定（PLAN `35077c68…`）**：用户预测与判定原样写入；我补定：两个变体（规则 3 开 / 关）各自判定、任一通过即通过；标号单位沿用上一轮的「相邻锚点之间的链片段」；冲突片段在外观分配与二次认领里也不再给号；外观种子库只取硬锚片段，自训练两轮同锁定流程，补桥不做；设置 B 在层 1 的框上数可选人数，按（可选人数降序、时间升序）贪心选、间隔 ≥ 20 s、最多 3 个。
- **结果：不通过**（两个变体在设置 B 都有 6 段没达标）。设置 B · 规则 3 开：studio-05 100% / 0、case1 100% / 0、case3 93.3% / 0 达标；studio-10 97.1% 但错认 2、studio-08 91.7% 但错认 3、studio-06 76.3% / 错认 7、studio-01 70.8% / 1、studio-03 70.0% / 0、studio-11 75.3% / 0 未达标；九段合计 82.2%、错认 13。规则 3 关合计 80.1%、错认 15（studio-11 降到 70.4%、错认 2）。同一批格上：仅位置传播 31.5%、仅外观（锁定行）57.5%。设置 A（每 30 s）组合 81.2% / 79.5%，设置 C（每 15 s）82.7% / 81.7%，都只有 3–4 段达标。
- **预测对照（设置 B）**：落在预测内 6 / 9 段（两个变体相同）。不在预测内：studio-08 91.7%（预测 ≥ 92%）、studio-10 97.1%（预测 70–80%）、studio-11 75.3% / 70.4%（预测 < 70%）。
- **来源拆解**：设置 B · 规则 3 开，比仅位置传播多认对 551 格：外观分配 491、规则 1 24、规则 2 11、规则 3 25；新增错认 9 格：外观分配 3、规则 1 2、规则 2 4（studio-08 的 3 格新增错认都来自规则 2）。规则 3 只在 studio-06（+15）与 studio-11（+10）有贡献。设置 A / C 的新增错认里出现「硬锚」（studio-08、studio-03）：该格在仅位置传播下是重叠格、错号框就是硬锚片段，组合新加的编号改变了 v3 的重叠格判定，于是记为错认。
- **设置 B 的锚点**：长视频都取满 3 个（studio-06 0 / 85 / 120 s，studio-10 15 / 50 / 90 s，studio-08 20 / 40 / 60 s，studio-11 15 / 35 / 95 s），被选时刻每人都可用（不可用 0）；短片段 studio-05、case1、case3 只放得下 1 个、studio-01 / 03 2 个。每分钟点击 3.3（studio-08）到 38.7（case1，6 s 短片段）。
- **核对**：`test_t1_anchor_combo` 14 条先全部报错（模块函数不存在），实现后 14 / 14 OK（写测试时一条选点预期按规则算错了，已改正后再实现）；T1 研究目录 173 条 OK。默认路径：run_identity 锁定行重放与已记录身份输出 SHA 相同 8 / 8 段（studio-08 无记录）；链划分 9 / 9 段与 run_identity 逐条相同；设置 A、C 的仅位置传播与上一轮 18 / 18 行相同（第一次核对因上一轮存的是 6 位小数而误报不等，改为取整后比较）；两次运行 `results.json`（`3ceb59dd…`）逐字节相同；锁定校验只有 `T1_PROTOCOL.json` 不同（上一轮 validationRead）。7 个 Tk 测试跳过。**未验证**：真实点击误差（用真值点代替点击，设置 B 也用真值挑「最清楚」的时刻）、实际界面、真实 iPhone。

## 封存集验收（2026-11-11，只跑一次）：不通过，项目止于此

- **运行**：
  - 命令：`t1_sealed_runner.py accept --plan t1-sealed-20261109/ACCEPT_PLAN.json --anchors analysis/sealed-acceptance/T2_LOCK_SUPPLEMENT_anchor_times.json --out analysis/sealed-acceptance/acceptance`。
  - 运行前自动核对 T1_LOCK（只有 `T1_PROTOCOL.json` 不同，属预期）与 T2_LOCK（0 处）。
  - 耗时 21 s；结果 `acceptance/results.json`（`550c9b1b…`）。
  - 三行逐段 `same_cells` 与 `deterministic` 都为真，没有触发切分。
  - 只跑了事先声明的三行；没跑别的变体、别的 n、别的 τ。
- **判定（PLAN 原文标准）**：

  | 视频 | K | 非锚点计分格 | 冻结设计正确率 | 错认 | 错认上限 | 结果 |
  |---|---|---|---|---|---|---|
  | studio-02 | 5 | 20 | 65.0%（13） | **2** | 1 | **错认超限** |
  | studio-04 | 4 | 12 | 66.7%（8） | 0 | 1 | 过 |
  | studio-07 | 4 | 140 | 87.9%（123） | 0 | 1 | 过 |
  | studio-09 | 5 | 195 | 99.5%（194） | 0 | 1 | 过 |
  | studio-13 | 9 | 351 | 74.9%（263） | **24** | 7.02 | **错认超限** |
  | 合计 | | 718 | **83.7%**（601） | 26 | | 合计 ≥ 78% 过 |

  - 每段正确率都 ≥ 65%；其中 studio-02 正好 65.0%，按 ≥ 判过。
  - **没过的两条**：
    - studio-02 错认 2，K ≤ 8 那一档上限是 1；
    - studio-13 错认 24，K > 8 那一档上限是 351 格 × 2% = 7.02。
- **对照两行**（只作参照，不参与判定）：

  | 行 | 合计正确率 | 错认合计 |
  |---|---|---|
  | 关二次认领 | 77.6%（557 / 718） | 16 |
  | v3 历史第 1 名（种子 = 同一组锚点点击） | 32.2%（231 / 718） | 7 |

  studio-02、04 只有 1 个锚点，三行结果相同。
- **对照预测（原文）**：「合计 78–84%」——实际 83.7%，落在预测内；「错认按 K 分别落在上面两档内」——没有落在档内，02、13 超限。
- **结论**：按 PLAN 原文「不通过 → 写明哪段哪条没过，项目止于此，不再调」，固定机位舞者身份自动化研究到此为止。
  - 结果只用来判定：没有拆解错认来源，也没有据此调整任何参数。
  - 封存集五段已读过一次，以后不能再当留出集。
- **流程记录**：
  - 真值由用户标注，K 都与素材表一致。
  - studio-02、04、07 的快照是导出后才记的，只能证明导出件与草稿一致；09、13 的快照在导出前记下。
  - 标注 studio-13 时改用新显示层 `sparse_annotate_view.py`：去掉了虚影小字，加了缩放。真值格式不变；锁定的 `sparse_annotate.py` 未改。

## 封存集准备与锚点时刻（2026-11-09，真值之前）

- **范围（与验证集那次相同）**：只跑候选包（640 检测 + ByteTrack）、标注包、评估帧表、1280 检测、OSNet 特征、颜色描述子、BoxMOT 1280 短轨迹（ByteTrack 10 Hz、空 setup）。只记耗时、数量、SHA；没看画面，也没统计任何内容。身份阶段没跑。脚本 `t1-sealed-20261109/t1_sealed_prep.py`，清单 `SEALED_PREP.json`（`3af53283…`）。各步都经 `SEALED_ACCEPTANCE_POLICY.json` 授权；`SUITE_POLICY.json` 未改。
- **耗时与产物**（评估帧数；1280 检测秒数；检测 / 特征 / 颜色 / BoxMOT 的 SHA 前 8 位）：

  | 视频 | 评估帧 | 1280 检测 | 检测 | 特征 | 颜色 | BoxMOT |
  |---|---|---|---|---|---|---|
  | studio-02 | 153 | 902 s | `d27757f0` | `10b1e993` | `a80546b4` | `3ac948a2` |
  | studio-04 | 124 | 867 s | `f421092b` | `02e901e6` | `db2798d0` | `8e018732` |
  | studio-07 | 1816 | 1626 s | `d119af5d` | `046dd6c4` | `3c52cfa0` | `5f64dae7` |
  | studio-09 | 2015 | 1642 s | `1032a7e8` | `0821baea` | `d6070b14` | `4c25f8ad` |
  | studio-13 | 2043 | 888 s | `6e2fcd64` | `7db58a47` | `ce525211` | `43e478ee` |

  标注包：studio-02 `b34ce819`（5 个检查点）、04 `9878eb88`（4）、07 `b956235b`（38）、09 `515bb2bc`（42）、13 `ee4b461b`（42）。
- **途中三次失败及处理**（都在 `steps.jsonl` 里有记录）：
  - ① 颜色步骤在 02 / 04 / 13 上被拒绝（DENY_SEALED）：锁定的 `t1_colour.source_capture` 固定读取 `SUITE_POLICY.json`。处理：只在颜色子进程里，把读到的 `SUITE_POLICY.json` 换成验收策略；锁定代码一个字节没改。
  - ② 07 / 09 的候选包跟踪被 BoxMOT 拒收：640 检测里有宽或高为 0 的框（报 `x2 > x1 and y2 > y1`）。处理：复制一份 `prepare_pilot.py` 到 `runners/`，只加一行，把这类框挡在 ByteTrack 之外，补丁记在 `PILOT_PATCH.json`。02 / 04 / 13 用的是仓库原版，因为它们没有这类框，两版输出相同。
  - ③ 07 / 09 的 1280 检测在约 950 s 时同一秒中断：退出码为空，没有报错，没有半截输出，判断是外部打断。两段从头重跑后完成。
- **标注包核对**：
  - 五段都不含 track id、链 id、舞者编号；检测框 id 只是帧内序号（`fNNNNNN-dNNN`）。
  - 用验收策略授权通过，标注工具能正常读包。
  - 画面按需从原片读取（`original_on_demand`），不落盘。
- **不用真值选锚点时刻**：
  - 先写选点计划 `SELECT_PLAN.json`（`bff9cb9d…`），再由锁定的 `t1_sealed_runner.py select` 只看层 1 检测框，在标注网格上选点（按 |框数 − K|、框间最大 IoU、时间排序贪心，间隔 ≥ 20 s）。
  - 结果写入 LOCK 补充 `analysis/sealed-acceptance/T2_LOCK_SUPPLEMENT_anchor_times.json`（`e2d62c11…`）：
    - studio-02 **5 s**
    - studio-04 **10 s**
    - studio-07 **5 / 45 / 180 s**
    - studio-09 **20 / 40 / 65 s**
    - studio-13 **60 / 80 / 135 s**
  - studio-02（15.3 s）和 04（12.4 s）短于 20 s，按冻结草案「短视频能放几个算几个」只放得下 1 个锚点。这与九段参考里 case1、case3、studio-05 的情况相同，不是改设计。
  - 这些时刻在真值存在之前就已定死。登记真值时，`t1_sealed_plan.py register` 会核对它们都落在真值网格上。
- **核对**：
  - `t2_lock.py --verify` 51 个文件 0 处不一致。
  - T1 锁定校验只有 `T1_PROTOCOL.json` 不同（验证集已读一次的记录，预期内）。
  - 准备与流程脚本（`t1_sealed_prep.py`、`t1_sealed_plan.py`）只负责编排，没有单测；判定逻辑都在锁定运行器里，有测试覆盖。
  - 封存集至今只解码出检测框，没看过画面，也没有真值。
- **未验证 / 未执行**：五段真值标注、登记、验收运行；7 个 Tk 测试。
- **登记前快照（提交 `ce74abd1` 之后补，随验收结果一并提交）**：对应用户要求「登记前核对前几个检查点与锚点时刻快照一致」。流程如下：
  - 用户先标完开头几个检查点和各锚点时刻，存草稿。
  - `t1_sealed_plan.py snapshot --asset <id>` 从草稿记快照到 `controls/<id>-truth-snapshot.json`。快照包含从第一个检查点起连续标完的那一段，加上各锚点时刻；不允许覆盖。终端只打印数量和哈希。
  - 用户标完其余检查点并导出。
  - `register` 逐格比对快照，任何一格改过都拒绝登记。
  - 登记的各项核对已抽成 `registration_problems`。`test_t1_sealed_plan` 共 10 条，先全部报错（函数不存在），实现后 10 / 10 OK。
- **标注进度（2026-11-10）**：
  - 已冻结导出，登记前核对试跑通过：studio-02、04、07、09。前三段是导出后才补的快照，只能证明导出件与草稿一致；09 的快照在导出前记下（0–20 s 的 5 个检查点 + 3 个锚点）。
  - studio-13：快照在导出前记下（0–35 s 的 8 个检查点 + 3 个锚点，`cec554947ba3`）。2026-11-11 00:34 用新界面标完并导出。
- **真值登记（2026-11-11）**：
  - 登记前逐段试跑核对，五段全部 0 问题：已冻结、无缺格、源哈希与 T2_LOCK 一致、网格与选点所用网格相同、锁定的锚点时刻都在网格上、快照逐格未改。五段 K 都与素材表一致：5 / 4 / 4 / 5 / 9。
  - `t1_sealed_plan.py register` 把五个冻结件移入 `tools/research/fixed-camera/ground-truth/`，登记表加 `FROZEN_SEALED_ACCEPTANCE` 条目。各段真值 SHA：
    - 02 `f01b56d674c4`
    - 04 `64f19015173e`
    - 07 `8862931b6c10`
    - 09 `d0f1f6ec0597`
    - 13 `a63bafffb6f7`
  - 检查点数依次为 5 / 4 / 38 / 42 / 42。
  - 登记表不在 T1 / T2 锁定清单里。
  - `accept-plan` 写 `ACCEPT_PLAN.json`（`cdc8438a…`）。
- **标注界面显示改进（2026-11-10，用户标 studio-13 时提出，随验收结果一并提交）**：
  - 用户反馈：画面中间「N号(上一点)」小字没用，还妨碍认人；希望 Ctrl+滚轮能缩放。
  - `sparse_annotate.py` 在 T2_LOCK 清单里，所以不改它，新建 `sparse_annotate_view.py`：继承原界面类，参数相同。
    - 虚影只给当前编号画一个不带字的虚线小圈；
    - Ctrl+滚轮以光标为中心缩放（1×–8×）；
    - 右键拖动平移；
    - Ctrl+0 复原。
  - 点击先换算成放大后画面上的位置，再交给原类，所以真值格式、草稿和导出都不变。
  - 测试 `test_sparse_annotate_view` 10 条：模块不存在时报错，实现后 10 / 10 OK。其中 3 条用假画布：无小字、放大后裁剪与点位、放大后点击换回原图坐标。
  - `test_sparse_annotate` 一起跑，共 100 条 OK；`t2_lock.py --verify` 0 处不一致。
  - 7 个 Tk 测试没跑：会弹窗，而且用户正在标注。真实窗口里的缩放、平移手感要等用户用了才算验证。

## T2 锁定：冻结设计与封存集验收（2026-11-09，读封存集之前）

- **提交**：① `3fcef999` 研究提交（锚点间隔模拟、组合模拟、诊断、r2、r3、seeded 核实、封存集验收 PLAN、封存集运行器，37 个文件；STATUS 与流程页只提交本会话的段落）；② **`c69ec91fa48ad5087b2bfde60a7081dc291fba92` T2 锁定提交**；③ 其后一笔只把这个提交号写进 `T2_LOCK.json` 的 `lock_commit` 并更新本条与流程页。分支 `claude/t1-lock`，未推送。
- **T2_LOCK.json**（`t1-matrix-20261104/analysis/sealed-acceptance/`，`t2_lock.py --build / --verify` 生成与核对）：设计冻结草案全文；51 个文件哈希（运行器 `t1_sealed_runner.py` 的 import 闭包——含 `t1_identity.py` 等锁定代码与全部锚点组合模块——加冻结草案、封存集 PLAN、两份策略、`policy.py`、T1_LOCK、T1_PROTOCOL、PLAN.json、九段复现与 r3 / seeded 结果）；封存集 PLAN 的标准 / 预测原文；五段源文件哈希（`policy.verify_asset` 只读字节算哈希并核对大小）：studio-02 `d15e7699…`、studio-04 `767e8e3f…`、studio-07 `2dff5559…`、studio-09 `abf36955…`、studio-13 `be32dadd…`；素材表 K 与时长；事先声明的三行（冻结设计；同配置关二次认领；v3 历史第 1 名 a30-l30 · 关 · τh 0，种子 = 同一组锚点点击）与「不跑别的变体、n、τ」。到验收跑完为止这些文件一个字节不改。
- **授权做法改了**：直接改 `SUITE_POLICY.json` 会让 `test_core`、`test_on_demand`、`test_policy_v3` 失败（它们读真实策略、断言封存集被拒绝），也会让 T1 锁定校验多报一处。改为新建 `tools/research/fixed-camera/SEALED_ACCEPTANCE_POLICY.json`（`068f8342…`，version 10）：只把五段移出 sealedIds、放进 developmentIds 与 annotation.allowedIds、partition 改 development 并标 `acceptanceRole = sealed-acceptance-once`；只在封存集命令里用 `--policy` 传入。核对：五段经它授权标注与跟踪、源文件哈希与大小通过；`SUITE_POLICY.json` 未改，五段仍 DENY_SEALED。
- **封存集运行器** `t1_sealed_runner.py`（不读 setup：短轨迹 → 锁定时刻的锚点点击 → 点击作拼接种子 → 冻结流程 + 两条对照 → v3 评分只评非锚点；`reproduce / select / accept` 三个动作，`accept` 运行前核对 T1_LOCK 与 T2_LOCK、输出目录已存在则拒绝）。九段复现：锚点时刻 9 / 9、冻结流程逐格结果 9 / 9 与 r3 / seeded 相同，两次运行一致，三行评同一批格；九段参考（不用于判定）：冻结设计 82.2% / 错认 6，关二次认领 76.8% / 4，v3 历史第 1 名（锚点点击作种子）38.5% / 6。测试：运行器 11 条（选时刻 / 对齐 / 关二次认领 / 非锚点格 6 条先红后绿；`judge` 4 条与实现同一步写成、没有红灯，用 4 种变异检查补证全部抓到；网格 1 条先红后绿），`test_t2_lock` 4 条先红后绿；T1 研究目录 215 条 OK。
- 封存集至今未读（只算过源文件哈希）。

## 封存集验收 PLAN（2026-11-09，读封存集之前写定）

- **用户决定（2026-11-09）**：残留错认接受，产品做改错界面，不限制人数。设计冻结草案第 9 步改为「不分档显示 + 改错界面」，`r3/DESIGN_FREEZE.md` 现为 `6b4190bd…`，草案里已无待定项（通过标准见下）。
- **验收 PLAN**：`t1-matrix-20261104/analysis/sealed-acceptance/PLAN.json`（`e64c1230…`），封存集 studio-02 / 04 / 07 / 09 / 13 只读一次，n = 3、不用真值选时刻、设计按冻结草案。标准原文：「错认：K ≤ 8 的视频每段 ≤ 1；K > 8 的视频每段 ≤ 非锚点计分格的 2%。正确率：每段 ≥ 65%，五段合计 ≥ 78%。」预测原文：「合计 78–84%；错认按 K 分别落在上面两档内。」通过 → 转产品实现、带改错界面；不通过 → 写明哪段哪条没过，项目止于此、不再调。PLAN 里记了冻结草案与 11 个研究模块 / 测试的哈希、锁定提交、九段参考结果（82.2% / 错认 6，含已读过的验证集，不作留出）。
- **素材表（未核实）**：studio-02 K 5、15.3 s；studio-04 K 4、12.4 s；studio-07 K 4、181.6 s、1280×694、有伴舞；studio-09 K 5、201.5 s；studio-13 K 9、204.3 s（适用 2% 那一档）。studio-02、04 短于 20 s，只放得下 1 个锚点。
- **读封存集之前的前提**（都写进了 PLAN）：① 封存集在 `SUITE_POLICY.json` 里是 DENY_SEALED，该文件在 T1_LOCK 清单内，放开标注授权需用户同意并记录（锁定校验会多报一处）；② 五段的 1280 检测与 OSNet 特征（只记 SHA）；③ 不读 setup 的封存集运行器，先在九段上逐字节复现 r3/seeded 才可用；④ 用户标注五段稀疏真值（标注包不带任何链号 / 编号）并冻结登记；⑤ PLAN、冻结代码、运行器一起提交，提交号补记。以上都还没做；封存集未读。

## 冻结设计核实：用锚点作拼接种子（2026-11-09）

- **用户决定（2026-11-09）**：层 1 链划分拼接时用用户的锚点点击作种子（替代锁定流程里由真值推出的 setup 种子）。设计冻结草案第 3 步已改写，「冻结前待用户决定」从 3 项减为 2 项（K 上限 / 错认容忍度与改错界面；封存集通过标准）。`r3/DESIGN_FREEZE.md` 现为 `0ae34daa…`。
- **核实**（只测量，不改设计、不做采纳判断；PLAN `e25ec5dc…` 先于运行写定）：模块 `t1-matrix-20261104/t1_anchor_combo_r3s.py`，测试 `test_t1_anchor_combo_r3s.py`（由锚点生成 selection 3 条先报错后通过，另 2 条锁定 `map_seeds` 行为测试：同一短轨迹两个编号都丢、同号合并），输出 `analysis/anchor-sim-combo/r3/seeded/`。锚点同 r3（选点只看检测框）；每个可用点击 → selection → 锁定的 map_seeds → stitch → chain_records，下游同 r3 变体 1。**结果：九段的链划分与 setup 种子拼出的逐条相同**（每条链包含的检测一一对应），切分前 81.7% / 错认 10、切分后 82.2% / 错认 6，逐段、逐刀都与 r3 相同——这批数据上拼接种子从未改变过任何一次拼接决定。两次运行 `results.json`（`38132ea8…`）逐字节相同；T1 研究目录 200 条 OK；锁定校验只有 `T1_PROTOCOL.json` 不同；7 个 Tk 测试跳过；封存集未读。

## 组合模拟 r3：锚定链的内部一致性切分 + 设计冻结草案（2026-11-08）

- **用户决定（2026-11-08）**：采用 n(K) = 3（与 K 无关），写进设计冻结草案供封存集验收 PLAN 引用；仓库里还没有封存集验收 PLAN 文件，冻结草案是 `t1-matrix-20261104/analysis/anchor-sim-combo/r3/DESIGN_FREEZE.md`（`c6e45312…`）。用户说明 r3 之后不再改设计。
- **范围**：设置 B、n = 3、不用真值选点、规则 2 开、无传播续接，九段；PLAN `64475b55…` 先于运行写定（含用户预测原文；注明 r2 第七项 n = 3 基线的错认实际是 10 而不是 13、本轮正确锚定链数与 r2 的 102 不同）。模块 `t1_anchor_combo_r3.py`，测试 `test_t1_anchor_combo_r3.py`。我补定：触发段在锚点之前时切在触发段终点（朝锚点一侧）；变体 2 没有锚点，触发段两端各切一刀、全部重新分配、只做一遍。
- **结果**：基线与 r2 逐格相同 9 / 9。**变体 1（只查硬锚链）采纳**：错认 10 → 6（studio-10 2 → 0、studio-06 7 → 5），九段合计 81.7% → 82.2%（+0.56 个点），没有一段错认增加。共切 3 刀，正是三条点名的链：studio-10 链 87 切在 60.9 s（真值换人 60–65 s 之间）、studio-06 链 487 切在 93.3 s（90–95 s 之间）、链 493 切在 73.3 s（真值 75–80 s，离区间 1.7 s）；三条切下的段后来都得到正确编号，各救回 1 格。误触发 0：88 条硬锚链里真值上全部正确的 85 条一条也没触发；另有 17 条因排除本链后锚定舞者的库为空而未查（studio-05 4、case1 4、case3 5、studio-03 2、studio-08 1、studio-01 1）。**变体 2（再查所有有编号的片段）不采纳**：没有片段触发，结果不变。预测对照：三个切点都在预测位置 ±2 s 内；错认少 4（预测少 4）；误触发 0（预测 ≤ 2）。
- **设计冻结草案**：检测 1280 → OSNet 外观 → 层 1 链划分（锁定 osnet-t60-ax-l60）→ 锚点 n = 3（不用真值选点）→ 硬锚（不做位置传播续接）→ 锚定链一致性切分（r3 变体 1）→ 外观全局分配（多锚点种子，τ 0.6、无裕度，重叠 > 0.5 s 屏蔽）→ 二次认领 t1-d0.75-r30（规则 2 开）→ 不分档显示；九段合计 82.2%、错认 6。**冻结前待用户决定**：① 链划分的拼接种子——模拟里层 1 链用的是锁定流程的 setup 种子（开发集由冻结真值推出、验证集由真值前缀推出），产品里没有，要选「用用户锚点作种子」或「不用种子」，两种都没跑过；② K 上限 / 错认容忍度与改错界面（studio-06 K = 12 仍 5 个错认）；③ 封存集的通过标准。封存集五段（只抄 SUITE_POLICY.json 素材表，metadataVerified = false）：studio-02 K 5、15.3 s；studio-04 K 4、12.4 s；studio-07 K 4、181.6 s、1280×694、有伴舞；studio-09 K 5、201.5 s、24 fps；studio-13 K 9、204.3 s。
- **核对**：14 条单元测试先全报错，实现后 3 条因「切点那一行归后一段」写错失败，修正后 14 / 14 OK；T1 研究目录 195 条 OK；两次运行 `results.json`（`50529c58…`）逐字节相同；锁定校验只有 `T1_PROTOCOL.json` 不同；7 个 Tk 测试跳过；封存集未读。**未验证**：真实点击误差、实际界面、真实 iPhone；拼接种子改口径后的链划分。

## 组合模拟 r2：简化 + 三项测量 + 锚点数随人数变化（2026-11-08）

- **范围与口径**：PLAN `6235276a…` 先于运行写定；模块 `t1-matrix-20261104/t1_anchor_combo_r2.py`，测试 `test_t1_anchor_combo_r2.py`（切链、跌破计数、真值换人区间 8 条，先全报错后 8 / 8 OK），输出 `analysis/anchor-sim-combo/r2/`。不跑检测、特征、BoxMOT；不改锁定代码；除规则 2 开关外不改参数；封存集未读。我在 PLAN 里补定 / 指出的：切链规则只用在第七项（第二至五项沿用原冲突处理以便对比）；用户点名的 studio-06 链 479 在设置 B 里不是硬锚链（诊断里硬锚错认来自 493、487），四条都画；短于 60 s 的实际是五段；外观曲线的外观库排除被测链自己的样本。
- **一、采纳**（传播阶段不续接）：设置 B 九段与上一轮组合基线逐段相同 9 / 9。
- **二、规则 2 关**：九段合计 82.2% / 错认 13 → 81.9% / 错认 12，错认只少 1、掉 0.37 个点，**事先条件（少 ≥ 3）不满足，后续保持规则 2 开**。studio-08 的 3 个规则 2 错认在规则 2 关时被规则 1 认成同样的错号；只有 studio-10 的 1 个规则 2 错认消失；studio-03 丢 2 格正确（70.0% → 63.3%）、studio-06 丢 4 格。
- **三、测量 1（锚定链外观曲线）**：换人处 z 都有可见的塌陷与交叉——studio-10 链 87（50 s 贴 4 号）在 60.9–62.9 s 窗锚定 z 0.82 → −0.11、2 号 z 升到 0.87，真值换人在 60–65 s 之间；studio-06 链 487（85 s 贴 4 号）在 93.3 s 窗 −0.07 对 9 号 0.66，真值在 90–95 s 之间；链 493（85 s 贴 9 号）在 75.3 s 之前锚定 z 为负、12 号 0.47–0.93，真值里 70–80 s 该框同时落着 12 号与别人；链 479 未被锚定（基线编号 3），它的框在 70 s 同时落着 3 号和 12 号的点。全部正确的锚定链 102 条（21.4 分钟）上「锚定 z 跌破其他最高 z ≥ 2 s」共 13 次（studio-11 5、studio-03 3、studio-10 3、studio-06 2），即每条 0.13 次、每分钟链时长 0.61 次；只有 1 个锚点的 studio-05、case1、case3 排除本链后外观库为空、没有 z，这三段的 0 次不代表没有。
- **四、测量 2（无样本）**：studio-06 25 格 / 20 个片段：长度阈值（片段帧数 < 3）11 个 / 15 格、与他框重叠 5 / 6、分数 < 0.5 4 / 4；studio-11 10 格 / 6 个片段：长度阈值 3 / 3、分数 < 0.5 2 / 6、重叠 1 / 1。这些片段都是整条短链（不是被窗口截短），每个检测都带 OSNet 向量。长度阈值（min_samples = 3）挡住的片段里 2 帧（阈值的 50%–100%）的：studio-06 4 个、studio-11 1 个。
- **五、测量 3（不用真值选 3 个锚点，规则 2 开）**：studio-06、case1、case3、studio-03 与真值选法选出的时刻相同、结果相同；studio-10 时刻全不同（50 / 100 / 155 vs 15 / 50 / 90 s）但结果相同（97.1% / 2 / 3，共同 160 格上也相同）；studio-11 75.3% → 74.7%（共同格 −0.6 个点）；studio-08 91.7% / 3 / 3 → 88.7% / 0 / 12（−3.0 个点，共同 156 格 −4.5 个点；错认 3 → 0、漏检 3 → 12）。
- **七、锚点数 n（不用真值选法）+ 切链**：共同格（所有 n 下都非锚点）上几乎不变：studio-06 n 3 / 4 / 6 / 8 = 76.8% / 76.8% / 77.0% / 77.3%（错认 7 / 7 / 6 / 6，点击 10.9 → 29.0 次/分），studio-11 n 3 / 4 / 6 都是 73.2% / 0，studio-10 n 3 / 4 都是 97.0% / 2，studio-08 n 3 / 4 都是 88.4% / 0。**切链 0 次**：任何 n 下都没有一条层 1 链被 ≥ 2 个锚点贴到（锚点间隔 ≥ 20 s，链都更短），所以切点误差、切错好链无数据；点名链 487、493、87 各只被一个锚点贴到、479 从未被锚定，它们的换人都发生在单锚点的链段里，这条切链规则管不到。**n(K) 建议：n = 3，与 K 无关**（依据见报告；锚点数在当前组合下不是瓶颈，也不等于 3 个够通过）；是否写进封存集验收 PLAN 由用户决定。
- **核对**：两次运行 `results.json`（`666ff06e…`）逐字节相同；T1 研究目录 181 条 OK；锁定校验只有 `T1_PROTOCOL.json` 不同（validationRead）；7 个 Tk 测试跳过。**未验证**：真实点击误差、实际界面、真实 iPhone；切链规则未在真实数据上触发。

## 组合模拟的错认诊断（2026-11-08，只诊断、不判通过）

- **范围**：设置 B、组合 · 规则 3 开、九段。只读现成结果并重跑模拟代码；不跑检测、特征、BoxMOT；不改锁定代码与门限；不排名、不判通过与否；结果不用于改参数；封存集未读。PLAN `1c81a261…` 先于变体运行写定（含用户原文的「值得」标准）。模块 `t1-matrix-20261104/t1_anchor_combo_diag.py`，输出 `analysis/anchor-sim-combo/diag/`。为取逐格细节，`t1_anchor_combo.run_combo` 改为同时返回片段 / 来源 / 二次认领记录 / 外观 z，并加传播门限参数（变体 1 用）；改后组合 `results.json` 逐字节不变，诊断里重跑的基线与组合结果逐段一致。
- **13 个错认**：来源外观分配 4、硬锚 3、规则 1 2、规则 2 4，**传播（端点续接）0**。13 格全部是「框被别人占了」（真值点只在他自己的框里，但那个框带着别人的号）。studio-06 7 格：外观分配 4（置信度 0.21–0.67，其中 2 格 < 0.3，正是 V2 去掉的那 2 格）、硬锚 2（离锚点 10 s）、规则 1 1（0.32）；studio-10 65 s 的 2 格是同一时刻 2 号与 4 号互换（硬锚链 87 带 4 号、规则 2 片段带 2 号；该片段与其余四个编号都重叠 5.2 s，置信度 1.0，被判空号的 2 号当时可见、点有框）；studio-08 100 / 105 / 110 s 三格是同一个规则 2 片段（98.9–114.9 s）：真值 4 号的已编号链只与它重叠 0.8 s（超过 0.5 s 容差）把 4 号排除，判为唯一空号的 3 号在这三个检查点都是遮挡，置信度 0.267；studio-01 30 s 1 格来自规则 1（0.62）。
- **变体**（每段正确率 / 错认）：V1（传播不续接）九段与基线逐格完全相同——基线里靠续接得到编号的片段在 V1 里改由外观分配或规则 1 得到编号（studio-06 原 19 个、studio-10 原 7 个），计分格上没有差别；V2（两档显示 τh 0.3）去掉错认 5 格（studio-06 外观 2、studio-08 规则 2 3），但丢正确 145 格（studio-06 73、studio-10 26、studio-08 25、studio-11 20、studio-01 1），掉 4.2–15.8 个点；V3 与 V2 基本相同。按事先写的「某段错认 ≤ 1 且正确率掉幅 ≤ 3 个点」，满足的段：V1 studio-05、case1、case3、studio-01、studio-03、studio-11；V2、V3 studio-05、case1、case3、studio-03。不下结论。
- **四段漏检拆解（组合基线）**：studio-06 58 格 = B 39（无样本 25、外观 z 低于 τ 11、分配没分到 3）、C 1、E 18，每位舞者已认领覆盖 52–79%（5 号 52%、9 号 54% 最低）；studio-11 35 格 = B 33（z 低于 τ 23、无样本 10）、C 1、E 1，覆盖 50–79%（6 号 50%、1 号 54%、5 号 55%）；studio-01 5 格 = B 1、E 4，覆盖 96–98%；studio-03 8 格 = B 2（无样本）、E 6，覆盖 90–100%。
- **附表**：非锚点计分格 studio-05 12、studio-06 456、studio-10 170、case1 8、case3 15、studio-08 168、studio-01 24、studio-03 30、studio-11 186。设置 B 的选点**用了真值**（真值点在层 1 框上的可选人数）。不用真值的替代选法（|框数 − K|、框间最大 IoU、时间升序，间隔 ≥ 20 s）与真值选法相同 4 / 9 段（case1、case3、studio-03、studio-06）；不同：studio-01 第二个锚点 20 s vs 25 s（差 5 s）、studio-05 5 s vs 0 s、studio-11 第三个 155 s vs 95 s（差 60 s）、studio-10 50 / 100 / 155 s vs 15 / 50 / 90 s、studio-08 45 / 100 / 195 s vs 20 / 40 / 60 s。替代选法只比了时刻，没有用它重跑组合。
- **核对**：诊断两次运行 `results.json`（`61552f5c…`）逐字节相同；T1 研究目录 173 条 OK；锁定校验只有 `T1_PROTOCOL.json` 不同（validationRead）；7 个 Tk 测试跳过。诊断模块本身没有单独的单元测试（只靠回归与确定性核对，如实记录）。**未验证**：真实点击误差、实际界面、真实 iPhone。

## 稀疏标注界面（2026-11-03）

- 按键：数字 `1..9`（`0` = 10）选中编号；`Delete` / `BackSpace` 清空**当前选中编号**在本检查点的状态（清空后可直接重点，也可换编号）；`Ctrl+Z` 撤销上一步；`空格` 沿用上一检查点的虚影；`O`/`X`/`U` 遮挡/出画/不确定；`E` 事件开始或结束；`N` 非跟踪对象；`Ctrl+S` 保存草稿；`Ctrl+E` 导出；`←`/`→` 切换检查点；`R` 显隐旧编号参照。
- 清空只动「本检查点 × 当前编号」一格，并同步丢弃撤销栈里同一格的历史，避免 `Ctrl+Z` 去删已经空掉的格子；编号在本点还没标时只给提示、不写盘。
- studio-10 就绪：`studio-10-pilot/BUNDLE.json`（1920×1080、5366 帧、`hz` 缺省按 10）、策略声明 K=5、37 个检查点（0–175 每 5 s + 178.833）；Tk 构造冒烟通过（K=5、绑定存在、无草稿写入）；起点建议 155.0 s（该帧 NMS 后 5 人）。历史编号参照来自已冻结的逐帧 v1 真值（橙色虚线框）。

## 冻结设计移植进 App（2026-11-11，产品侧，未真机验证）

- 只读开发集与 studio-08；验证集、封存集未读；研究代码与结果文件未改，没有调任何参数。
- 手机端组合是颜色描述子 + 960 输入（用户 2026-11-11 选定颜色描述子）。开发集上与冻结的 OSNet @1280 对照：studio-05/10、case1、case3 相同；studio-08 正确 149 → 142、错认 0 → 17；studio-06 正确 352 → 309、错认 5 → 31。完整四格表与偏离清单见 `docs/video-identity-import.md` 第 6 节。
- TypeScript 移植 `src/cv/identity/` 与 Python 在六段上逐格一致（`tests/identityPort.test.ts`；基准 `tools/research/identity-port/dump_reference.py` → `.tmp-tests/identity-port/fixtures/`，不入库）。冻结门限下六段都没有触发一致性切分，切分路径另用放宽门限（za_max 0.5 / zo_min 0.2）的运行对拍，那组不是冻结设计的结果。
- 未验证：Swift 的颜色描述子与 `t1_colour.py` 的数值一致性；真机检测与桌面缓存的差别；预检阈值在颜色模式下的标定。
