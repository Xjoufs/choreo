# Runs

这里记录每次实际执行。

当前 MVP 不要求自动 runner。桌面角色可以手动创建运行记录，用于说明某个任务经历了哪些节点。

建议命名：

- `R-001.yaml`
- `R-002.yaml`

建议字段：

```yaml
run_id: R-001
task_id: T-010
workflow: simple_code_pipeline
current_node: orchestrator
status: doing
handoffs:
  - handoffs/T-010-orchestrator.yaml
```

运行状态仍然必须和 `tasks/TASKS.yaml` 保持一致。
