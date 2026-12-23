# 第 1 步 · 检测

代码：`modules/choreo-pose/ios/VideoDetectionExporter.swift`（原生）、`src/native/videoDetection.ts`（解析）、`src/cv/bodyPoints.ts`。产出 `VideoDetectionResult`。引擎选择和打包见 [ios-native-auto-formation.md](../ios-native-auto-formation.md)。

这里只写规则和理由；数字以代码里的常量为准，本目录各篇都一样。

- **只检测，不认人。** 整段视频按固定帧率（`detectionFps`）找出所有人框，不分谁是谁。低于分数下限的框不出；够干净的框另附颜色描述子（`minimumScore`、`descriptorMinimumScore`）。这三个数和冻结的身份设计绑在一起，`scripts/check-ios-native.mjs` 核对。
- **关键点跟着框走。** 每个框带髋、膝、踝 6 点，`toIdentityFrames` 透传给身份管线。两种引擎的关节名不同，按同样顺序对照。
- **地面点取支撑脚**（`groundPointOf`）：两踝都可信时取更靠下的那个，因为站着的那只脚才在地上。
- **身高用髋到踝**（`bodyLengthOf`，× `BODY_LENGTH_TO_HEIGHT_RATIO` 折成身高）：框高会随举手、下蹲变化，髋到踝稳得多。
- **没有可信关键点时退回框底和框高**（`KEYPOINT_MIN_SCORE`），结果和没有关键点的旧数据完全一样。
