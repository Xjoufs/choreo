# PROJECTS.md — Visualizing Dance Choreography

## 项目概述

Expo/React Native 跨平台应用，用于舞蹈编排可视化。
支持视频导入、AI 姿态识别、舞台坐标映射、路径编辑与导出。

## 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Expo SDK 54 + React Native 0.81 |
| 路由 | expo-router |
| 语言 | TypeScript 5.9 |
| 图形 | react-native-svg |
| AI 识别 | MediaPipe Pose (计划) |
| 视频 | expo-av, expo-video-thumbnails |
| 存储 | AsyncStorage (项目持久化) |

## 架构

```
src/
├── types/          # 类型契约
│   ├── choreography.ts
│   ├── editor.ts
│   ├── project.ts
│   ├── recognition.ts  ← RecognitionDataSource 接口
│   └── video.ts
├── data/           # 数据源实现
│   ├── MockRecognitionSource.ts  ← mock 实现
│   └── mockChoreography.ts
├── state/          # 状态管理 (useReducer)
│   ├── ChoreographyContext.tsx
│   └── ...
├── cv/             # 真实 CV pipeline (T-027~T-032 新增)
│   ├── VideoFrameExtractor.ts
│   ├── PoseDetector.ts
│   ├── MultiPersonTracker.ts
│   ├── ResultAssembler.ts
│   ├── CVPipelineSource.ts  ← RecognitionDataSource 实现
│   └── types.ts
├── utils/          # 工具函数
│   ├── calibration.ts  ← DLT 透视变换 (T-018)
│   ├── pathInterpolation.ts
│   └── ...
├── components/     # UI 组件
├── screens/        # 页面
└── hooks/          # 自定义 hooks
```

## 当前阶段

**Phase 6: Product Pivot — AI 团舞扒谱编辑器** — T-048 到 T-059

产品转向：从轨迹识别工具变为 ArrangeUs 式关键队形序列编辑器。
核心不是路线图，而是队形卡片序列。手动模式完整可用，AI 只是加速器。
详见 `agent_workspace/runs/T-048-product-pivot-PRD.md`
