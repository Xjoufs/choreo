# Third-Party Notices

本文件列出随 ChoreoStage App 运行时一起分发的第三方组件与模型及其许可。本仓库自身代码以 GNU Affero General Public License v3.0 发布，见 [LICENSE](LICENSE)。

## 模型

### yolo26s-pose-960.mlpackage

- 来源：Ultralytics YOLO26s-pose 权重 `yolo26s-pose.github.pt`（24,151,790 B，SHA-256 `a083adb42303728ae14c4bd6bd56d80da46f82fb2564dbd6f31dcc92ea321646`），由 ultralytics 8.4.104 导出为 Core ML（`imgsz=960`、`quantize=16`）。
- 许可：AGPL-3.0（Ultralytics）。
- 分发方式：由 App 的 yolo 引擎在运行时加载；模型文件不入 git（`.gitignore` 覆盖 `*.mlmodel`、`*.mlpackage`、`*.mlmodelc`）。

### pose_landmarker_lite.task

- 来源：MediaPipe Pose Landmarker Lite（Google），仓库路径 `modules/choreo-pose/ios/Resources/pose_landmarker_lite.task`，5,777,746 B，SHA-256 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`。
- 许可：Apache-2.0。

## 原生（CocoaPods）依赖

以下两项由 `modules/choreo-pose/ios/ChoreoPose.podspec` 显式声明。

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| MediaPipeTasksVision | 0.10.14 | Apache-2.0 |
| ExpoModulesCore | 58.1.0 | MIT |

- `MediaPipeTasksVision 0.10.14`：`s.dependency 'MediaPipeTasksVision', '0.10.14'`；本机无 `ios/Pods` 目录，未取本地 LICENSE 文件。许可经联网核实：CocoaPods 规格 `license.type = "Apache"`（`https://cdn.jsdelivr.net/cocoa/Specs/9/9/0/MediaPipeTasksVision/0.10.14/MediaPipeTasksVision.podspec.json`，HTTP 200），上游 `google-ai-edge/mediapipe` v0.10.14 的 `LICENSE` 为 Apache License 2.0（`https://raw.githubusercontent.com/google-ai-edge/mediapipe/v0.10.14/LICENSE`，HTTP 200）。来源：上述 podspec URL，核对日期 2026-10-25。
- `ExpoModulesCore 58.1.0`：对应 npm `expo-modules-core`（随 Expo SDK 58 的 `expo` 包安装），版本为 2026-11-19 `node_modules` 实测；MIT。

其余传递性依赖的许可见 `node_modules/*/LICENSE` 与 `ios/Pods/*/LICENSE`。

## Apple 系统框架

Vision、Core ML、AVFoundation、Foundation 等由 iOS SDK 提供，不随本仓库分发，其使用受 Apple SDK 许可约束。

## JavaScript/TypeScript 运行时依赖

以下版本为 2026-11-19 升级到 Expo SDK 58 后在 `node_modules` 实测的版本；全部为 MIT。

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| @expo/metro-runtime | 58.0.17 | MIT |
| @expo/vector-icons | 15.1.1 | MIT |
| @react-native-async-storage/async-storage | 2.2.0 | MIT |
| expo | 58.0.26 | MIT |
| expo-asset | 58.0.21 | MIT |
| expo-constants | 58.0.16 | MIT |
| expo-dev-client | 58.0.21 | MIT |
| expo-document-picker | 58.0.5 | MIT |
| expo-file-system | 58.0.14 | MIT |
| expo-font | 58.0.12 | MIT |
| expo-haptics | 58.0.8 | MIT |
| expo-image-picker | 58.0.10 | MIT |
| expo-linear-gradient | 58.0.4 | MIT |
| expo-linking | 58.0.17 | MIT |
| expo-localization | 58.0.5 | MIT |
| expo-router | 58.0.32 | MIT |
| expo-sharing | 58.0.23 | MIT |
| expo-status-bar | 58.0.5 | MIT |
| expo-video | 58.0.14 | MIT |
| react | 19.3.0 | MIT |
| react-dom | 19.3.0 | MIT |
| react-native | 0.88.1 | MIT |
| react-native-safe-area-context | 5.11.1 | MIT |
| react-native-screens | 4.30.1 | MIT |
| react-native-svg | 15.16.0 | MIT |
| react-native-web | 0.21.4 | MIT |

`devDependencies`（`@types/react`、`babel-preset-expo`、`typescript`、`yoga-layout`）不随 App 运行时分发，未在此列出。
