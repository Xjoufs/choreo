# Audits

`audits/` 保存 Codex 对外部 Worker 产出的独立审计报告。

审计必须基于任务包、实际 diff、Worker handoff 和独立验证结果。Codex 在审计
期间不得修改产品代码。报告只允许：

- `approved`
- `rejected`
- `blocked`

审计通过后才能更新任务状态并发布依赖它的下一任务。

