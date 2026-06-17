# PROJECT

## 本项目目标

用本地文件工作流管理“Visualizing Dance Choreography”移动端项目的任务流转。

## 当前阶段

T-010 已完成：根目录 Expo / React Native 工程作为第一版移动端技术基线。

## 协议入口

所有角色执行前必须读取 `PROTOCOL.md`，并遵守其中的状态、路径、路由、角色边界和 handoff 规则。

## 固定角色

工作流只包含：

1. Orchestrator
2. Worker
3. Tester
4. Quality Gate
5. Committer
6. Watchdog

## 不做的事情

1. 不把工作流绑定到任何模型、前端或个人会话。
2. 不设立第七个执行者或替代角色。
3. 不依赖本地 Git 仓库。
4. 不做真实无人值守，只做文件协议和流程模板。

## 未来升级方向

1. 用户确认后重新拆分后续任务。
2. 需要 Git 辅助时先更新协议。
3. 需要自动化 runner 时先更新协议和状态文件。
