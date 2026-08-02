# PROJECTS.md — Visualizing Dance Choreography

## 2026-07 iPhone-only product direction

- Product target: iPhone only. A dedicated iPad layout may be added later.
- Web is not a shipping product; `npm.cmd run web` exists only for Windows UI inspection and historical regression checks.
- Android is not in the active product scope.
- The active UI work is the end-user iPhone flow: project home, video import, automatic analysis, formation review/editing, and save/export.
- Internal engine scoring is not part of the product UI; T-104 remains the separate real-video and physical-device evidence gate.

## 2026-07 Native dual-engine integration

- Product flow: upload video -> native pose analysis -> fixed formations and transitions -> explicit review -> edit/confirm -> save/export.
- Native engines under evaluation: Apple Vision 2D and MediaPipe iOS.
- Native tracking owns `trackId`; TypeScript does not reconstruct identity from dancer proximity.
- Existing formation editor, marker timeline, manual drag, undo/redo, and `.dance` persistence remain the product shell.
- Web/Docker/CV recognition is an experimental regression path and is hidden from the default Web UI.
- Engine selection is blocked on ten paired external-video runs and one physical iOS development-build acceptance run. No default engine has been declared.
- Canonical evidence files: `docs/native-pose-evaluation-config.json`, `docs/native-pose-evaluation-results.json`, and `docs/recognition-evaluation-runbook.md`.

## 项目概述

Expo/React Native iPhone 应用，用于舞蹈编排可视化。
支持视频导入、AI 姿态识别、舞台坐标映射、路径编辑与导出。

## 技术栈

| 层级 | 技术 |
|------|------|
| 框架 | Expo SDK 54 + React Native 0.81 |
| 路由 | expo-router |
| 语言 | TypeScript 5.9 |
| 图形 | react-native-svg |
| AI 识别 | iOS Native Apple Vision 2D / MediaPipe 双引擎评测中；Web/Docker 仅回归参考 |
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
