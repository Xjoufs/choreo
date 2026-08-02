# 六角色文件工作流

这个工作区用于让桌面前端里的六个固定角色通过本地文件协作完成任务。它不是自动化平台，也不是 Web 系统，而是一套最小可用的文件协议。

## 六个角色

- Orchestrator
- Worker
- Tester
- Quality Gate
- Committer
- Watchdog

工作流只承认这六个角色。不要把角色映射到模型、前端、个人会话、工具或额外执行者。

## 它解决什么问题

多角色协作容易出现这些问题：

- 长上下文跑偏。
- compact 后遗忘细节。
- 角色在频道里自由聊天导致流程混乱。
- 调度者凭记忆排序，产生幻觉。
- Worker 说完成了，但没有证据可验证。
- 环境、依赖、权限问题让流程卡住。

本工作区用 YAML 和 Markdown 把流程落地到文件里，减少对聊天上下文的依赖。

## 为什么不用长上下文

长上下文适合讨论，不适合作为流程状态。任务状态、当前节点、验收标准、证据和交接内容必须写进文件。这样即使桌面前端 compact、换窗口、换角色，也能从文件恢复。

## 为什么不用自由聊天

自由聊天容易让多个角色同时改变方向。这里要求每个角色只做一个节点职责，并通过结构化 handoff 交接。频道或聊天只能辅助说明，不能替代 `tasks/TASKS.yaml`、任务卡和 handoff。

## 当前状态

当前只保留 `T-010`：原生移动端工程骨架与技术基线。

后续任务需要用户重新确认后，由 Orchestrator 写入 `tasks/TASKS.yaml` 和对应任务卡。

## Git 边界

当前仓库存在 Git。Codex 可以用只读 Git 命令检查状态、diff 和历史，但不会
自动 commit、amend、push、reset、checkout 或改写历史。任何 Git 写操作都需要
用户单独授权。

## 使用方式

当前采用外部 AI 执行模式，完整规则见 `EXTERNAL_AI_WORKFLOW.md`：

1. Codex 读取协议、状态、任务队列和依赖，选择一个无阻塞任务。
2. Codex 在 `dispatches/` 发布完整任务包，再把任务设为 `doing` / `worker`。
3. 用户把任务包交给外部 AI；外部 AI 以 Worker 身份实现并写 handoff。
4. 用户发送 `审计 <TASK_ID>`；Codex 检查实际 diff 并独立运行验证。
5. Codex 在 `audits/` 写 `approved`、`rejected` 或 `blocked` 报告。
6. 通过后 Codex 更新状态并发布下一任务；不通过则发布范围明确的返工包。
7. Codex 在审计中不修改产品代码，也不未经授权执行 Git 提交操作。

## 每个角色应该读哪些文件

- Orchestrator：`PROTOCOL.md`、`PROJECT.md`、`STATE.md`、`INBOX.md`、`tasks/TASKS.yaml`、`workflows/simple_code_pipeline.yaml`、`prompts/orchestrator.md`
- Worker：`PROTOCOL.md`、当前任务卡、`tasks/TASKS.yaml`、相关项目文件、`prompts/worker.md`
- Tester：`PROTOCOL.md`、Worker handoff、当前任务卡、`tasks/TASKS.yaml`、`prompts/tester.md`
- Quality Gate：`PROTOCOL.md`、Tester handoff、当前任务卡、`tasks/TASKS.yaml`、`prompts/quality_gate.md`
- Committer：`PROTOCOL.md`、最终 handoff、当前任务卡、`prompts/committer.md`
- Watchdog：`PROTOCOL.md`、`tasks/TASKS.yaml`、`LOG.md`、相关 handoff、`prompts/watchdog.md`

## 每个节点完成后如何写 handoff

每个节点完成后，复制：

`handoffs/handoff_template.yaml`

填写为新的 handoff 文件。建议命名：

`handoffs/T-010-worker.yaml`

如果没有 `evidence`，不能说任务完成。如果遇到权限、依赖、环境问题，`status` 必须写 `blocked`。如果需要用户人工决定，`needs_human` 写 `true`，并填写 `human_question`。

## 任务卡住时怎么办

1. 当前角色在 handoff 里写 `status: blocked`。
2. 写清楚 `errors`、`risks`、`needs_human` 和 `human_question`。
3. Orchestrator 把 `tasks/TASKS.yaml` 中任务状态改为 `blocked`。
4. Watchdog 检查是否是重复失败、缺字段、权限问题、依赖问题或环境问题。
5. 用户回答后，Orchestrator 再决定恢复到哪个节点。
