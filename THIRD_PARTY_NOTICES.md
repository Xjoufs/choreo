# Third-Party Notices

本文件列出随 ChoreoStage App 运行时一起分发的第三方组件与模型及其许可。本仓库自身代码以 GNU Affero General Public License v3.0 发布，见 [LICENSE](LICENSE)。

## 模型

### pose-960.mlpackage

- 来源：OpenMMLab MMPose 1.3.2 的 RTMO-l 结构和预训练权重（`rtmo-l_16xb16-600e_body7-640x640-b37118ce_20231211.pth`），在本项目的舞蹈数据上微调后导出为 Core ML mlprogram FP16（输入 960×960，输出 (1, 300, 57)）。模型代码改写自 MMPose（`tools/rtmo-train/rtmo/`），导出代码在 `tools/rtmo-train/export/`。
- 许可：Apache-2.0（OpenMMLab），全文见 `tools/rtmo-train/LICENSES/APACHE-2.0-MMPose.txt`。
- 分发方式：打包时从 Release `rtmo-export-l-ft-e12` 下载，按 `modules/choreo-pose/ios/pose-960.manifest.json` 核对后打进 App；模型文件不入 git（`.gitignore` 覆盖 `*.mlmodel`、`*.mlpackage`、`*.mlmodelc`）。

## 原生（CocoaPods）依赖

以下一项由 `modules/choreo-pose/ios/ChoreoPose.podspec` 显式声明（2026-11 起不再依赖 MediaPipeTasksVision）。

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| ExpoModulesCore | 58.1.0 | MIT |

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
