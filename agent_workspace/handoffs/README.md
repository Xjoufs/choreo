# Handoffs

handoff 是六个角色之间的结构化交接记录。

每个节点完成后，必须复制 `handoff_template.yaml` 并填写一个新的 handoff 文件。

建议命名：

- `T-010-orchestrator.yaml`
- `T-010-worker.yaml`
- `T-010-tester.yaml`
- `T-010-quality_gate.yaml`
- `T-010-committer.yaml`

## 必须遵守

- `role` 必须是六个允许角色之一。
- `node` 必须能在 `workflows/simple_code_pipeline.yaml` 中找到。
- 没有 `evidence`，不能说任务完成。
- 遇到权限、依赖、环境问题，`status` 必须写 `blocked`。
- 需要用户人工决定时，`needs_human` 必须写 `true`，并填写 `human_question`。
- handoff 只记录当前节点结果，不替其他节点做决定。
