# Dispatches

`dispatches/` 保存由 Codex 发布、可直接交给外部 AI 的 Worker 任务包。

每个任务包必须：

- 对应 `tasks/TASKS.yaml` 中的一个任务；
- 声明精确的允许修改范围和禁止修改范围；
- 给出可执行的验收条件和验证命令；
- 说明 Windows 证据不能替代哪些 iOS 真机证据；
- 要求 Worker 返回结构化交付报告。

外部 AI 不得通过任务包获得修改治理文件或任务状态的权限。

