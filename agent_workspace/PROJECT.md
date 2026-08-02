# PROJECT

## 本项目目标

用本地文件工作流管理“Visualizing Dance Choreography”移动端项目的任务流转。

## 当前阶段

项目采用 iPhone 优先的 Expo / React Native 与本地 iOS 模块技术基线。
当前产品实现由外部 AI 以 Worker 角色执行，Codex 负责发布任务和独立审计。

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
3. 不由 Codex 在审计过程中实现或修复产品代码。
4. 不允许 Worker 修改治理状态或自行宣布审计通过。
5. 不做真实无人值守；用户负责把任务包交给外部 AI，并把结果交回审计。

## 未来升级方向

1. 根据审计结果发布后续任务或返工包。
2. 需要 Git 写操作时由用户单独授权。
3. 需要自动化 runner 时先更新协议和状态文件。
