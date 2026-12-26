# 第 1 步 · 检测

## iPad 单框异常

全新扫描在 iPad 上调用 `comparePoseBackends`，同一解码帧先走默认 Core ML。任一采样时刻已有多人便结束对照。默认结果持续至多一人时，才比较同一模型的 CPU 输出。按高置信框排除大面积重叠，至少三个不同时刻各有三人以上才允许整段切到 CPU。单人舞和短遮挡不足以触发。探测失败仍按原路径识别，视频在本机处理。没有调整模型权重和整段的检测阈值。

重开只留下扫描记录、没有点名进度的旧项目时，如果整段旧缓存每帧至多一人，允许重新扫描。已经在 iPad 检查过的结果标记为 `checkedOnPad`，单人视频再次打开可直接复用。取消或没有检测到人的扫描不覆盖已有缓存。未完成的点名、已经采用的结果和原存档不做迁移。计算路径以结果中的模型名区分。CPU 可能较慢。仍需在出现异常的 iPad 上比较真机帧、耗时和发热，不能从合成用例断定历史故障的原因。

代码：`modules/choreo-pose/ios/VideoDetectionExporter.swift`（原生）、`src/native/videoDetection.ts`（解析）、`src/cv/bodyPoints.ts`。产出 `VideoDetectionResult`。引擎选择和打包见 [ios-native-auto-formation.md](../ios-native-auto-formation.md)。

这里只写规则和理由；数字以代码里的常量为准，本目录各篇都一样。

- **只检测，不认人。** 整段视频按固定帧率（`detectionFps`）找出所有人框，不分谁是谁。低于分数下限的框不出；够干净的框另附颜色描述子（`minimumScore`、`descriptorMinimumScore`）。这三个数和冻结的身份设计绑在一起，`scripts/check-ios-native.mjs` 核对。
- **关键点跟着框走。** 每个框带髋、膝、踝 6 点，`toIdentityFrames` 透传给身份管线。两种引擎的关节名不同，按同样顺序对照。
- **地面点取支撑脚**（`groundPointOf`）：两踝都可信时取更靠下的那个，因为站着的那只脚才在地上。
- **身高用髋到踝**（`bodyLengthOf`，× `BODY_LENGTH_TO_HEIGHT_RATIO` 折成身高）：框高会随举手、下蹲变化，髋到踝稳得多。
- **没有可信关键点时退回框底和框高**（`KEYPOINT_MIN_SCORE`），结果和没有关键点的旧数据完全一样。
