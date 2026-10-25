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
| ExpoModulesCore | 3.0.30 | MIT |

- `MediaPipeTasksVision 0.10.14`：`s.dependency 'MediaPipeTasksVision', '0.10.14'`；本机无 `ios/Pods` 目录，未取本地 LICENSE 文件。许可经联网核实：CocoaPods 规格 `license.type = "Apache"`（`https://cdn.jsdelivr.net/cocoa/Specs/9/9/0/MediaPipeTasksVision/0.10.14/MediaPipeTasksVision.podspec.json`，HTTP 200），上游 `google-ai-edge/mediapipe` v0.10.14 的 `LICENSE` 为 Apache License 2.0（`https://raw.githubusercontent.com/google-ai-edge/mediapipe/v0.10.14/LICENSE`，HTTP 200）。来源：上述 podspec URL，核对日期 2026-10-25。
- `ExpoModulesCore 3.0.30`：对应 npm `expo-modules-core`，版本为 2026-10-25 本机 `node_modules` 实测；MIT。

其余传递性依赖的许可见 `node_modules/*/LICENSE` 与 `ios/Pods/*/LICENSE`。

## Apple 系统框架

Vision、Core ML、AVFoundation、Foundation 等由 iOS SDK 提供，不随本仓库分发，其使用受 Apple SDK 许可约束。

## JavaScript/TypeScript 运行时依赖

以下版本为 2026-10-25 在本机 `node_modules` 实测版本；全部为 MIT。

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| @expo/metro-runtime | 6.1.2 | MIT |
| @expo/vector-icons | 15.1.1 | MIT |
| @react-native-async-storage/async-storage | 2.2.0 | MIT |
| expo | 54.0.36 | MIT |
| expo-asset | 12.0.13 | MIT |
| expo-constants | 18.0.13 | MIT |
| expo-dev-client | 6.0.21 | MIT |
| expo-document-picker | 14.0.8 | MIT |
| expo-file-system | 19.0.23 | MIT |
| expo-font | 14.0.12 | MIT |
| expo-haptics | 15.0.8 | MIT |
| expo-image-picker | 17.0.11 | MIT |
| expo-linear-gradient | 15.0.8 | MIT |
| expo-linking | 8.0.12 | MIT |
| expo-localization | 17.0.9 | MIT |
| expo-router | 6.0.24 | MIT |
| expo-sharing | 14.0.8 | MIT |
| expo-status-bar | 3.0.9 | MIT |
| expo-video | 3.0.16 | MIT |
| react | 19.1.0 | MIT |
| react-dom | 19.1.0 | MIT |
| react-native | 0.81.5 | MIT |
| react-native-safe-area-context | 5.6.2 | MIT |
| react-native-screens | 4.16.0 | MIT |
| react-native-svg | 15.12.1 | MIT |
| react-native-web | 0.21.2 | MIT |

`devDependencies`（`@types/react`、`babel-preset-expo`、`typescript`、`yoga-layout`）不随 App 运行时分发，未在此列出。
