# PROTOCOL

这是本工作区的最小协议层。它用于防止桌面文件工作流因长上下文、自由聊天或路径记忆错误而跑偏。

所有角色在执行节点前都必须先读本文件。

## Canonical Paths

以下路径是唯一标准写法：

- 项目说明：`PROJECT.md`
- 当前状态：`STATE.md`
- 需求入口：`INBOX.md`
- 运行日志：`LOG.md`
- 任务队列：`tasks/TASKS.yaml`
- 当前任务卡：`tasks/<TASK_ID>.md`
- 工作流图：`workflows/simple_code_pipeline.yaml`
- handoff 模板：`handoffs/handoff_template.yaml`
- 角色 prompts：`prompts/*.md`
- 运行记录目录：`runs/`

不要创建根目录 `TASKS.yaml`。任务队列只能是 `tasks/TASKS.yaml`。

## Allowed Roles

工作流只允许以下六个角色：

- Orchestrator
- Worker
- Tester
- Quality Gate
- Committer
- Watchdog

不要创建、映射或分配任何第七个执行者。任务流转只写角色名，不写模型名、前端名、个人会话名或工具名。

## Agent ID Mapping

调用 subagent 时，`agent` 参数必须使用以下 id（不是角色名或显示名）：

| Role | agent id |
|------|----------|
| Orchestrator | `researcher`（重启后改为 `orchestrator`） |
| Worker | `worker` |
| Tester | `tester` |
| Quality Gate | `quality-gate` |
| Committer | `committer` |
| Watchdog | `watchdog` |

如果运行时 agent id 发生变化，以 `subagent(agent="?")` 返回的实际列表为准，并更新本表。

## Task Status

`tasks/TASKS.yaml` 中任务状态只允许：

- `todo`
- `claimed`
- `doing`
- `review`
- `done`
- `blocked`

任何角色都不能发明新任务状态。

## Workflow Nodes

`workflows/simple_code_pipeline.yaml` 中节点只允许：

- `orchestrator`
- `worker`
- `tester`
- `quality_gate`
- `committer`
- `watchdog`
- `done`
- `human`

## Handoff Status

handoff 的 `status` 只允许：

- `success`
- `failed`
- `blocked`
- `approved`
- `rejected`

`handoffs/handoff_template.yaml` 里的 `status: ""` 只是模板占位。实际 handoff 文件不能保留空状态。

## Route Events

`workflows/simple_code_pipeline.yaml` 中节点路由事件必须和 handoff status 对齐：

- `orchestrator.success -> worker`
- `orchestrator.blocked -> watchdog`
- `worker.success -> tester`
- `worker.blocked -> watchdog`
- `tester.success -> quality_gate`
- `tester.failed -> worker`
- `tester.blocked -> watchdog`
- `quality_gate.approved -> committer`
- `quality_gate.rejected -> worker`
- `quality_gate.blocked -> watchdog`
- `committer.success -> done`
- `committer.blocked -> watchdog`
- `watchdog.success -> orchestrator`
- `watchdog.blocked -> human`

## Completion Rules

角色不能只说“完成了”。完成必须同时满足：

- 有实际 handoff 文件。
- `role` 是六个允许角色之一。
- `node` 是允许节点之一。
- `status` 不是空字符串。
- `evidence` 非空。
- `files_changed` 能说明改了哪些文件，没改文件也要写明原因。
- `next_node` 与 workflow routes 匹配。

如果没有 evidence，不能把节点标记为完成。

## Blocked Rules

遇到以下情况，handoff 必须写 `status: blocked`：

- 权限问题。
- 依赖缺失。
- 环境不可用。
- 目标文件不存在且无法合理创建。
- 验证无法进行。
- 需要用户人工决定。

如果需要用户人工决定：

- `needs_human: true`
- `human_question` 必须非空

## Role Boundaries

- Orchestrator：只调度和维护状态，不写业务代码。
- Worker：只执行当前任务，不改任务排序。
- Tester：只测试，不修代码。
- Quality Gate：只审查，不继续开发。
- Committer：只整理提交说明，不执行 Git。
- Watchdog：只诊断卡住原因，不修代码。

## Non-Git Desktop Mode

当前模式是 `non-git desktop mode`。

- 不执行 Git 命令。
- 不要求 `.git` 存在。
- 不因为没有 Git 仓库而停止。
- 不要求 CLI runner。
- 不要求真实 API runner。

如果以后升级到 Git 或自动化 runner，必须先更新 `PROJECT.md`、`STATE.md` 和本协议。

## Quick Protocol Check

每个角色输出前都要检查：

1. 我是否只处理了当前节点职责？
2. 我是否读取了 `PROTOCOL.md`？
3. 我是否使用了标准路径？
4. 我的 `role` 是否属于六个允许角色？
5. 我的 handoff status 是否在允许列表内？
6. 我的 evidence 是否非空？
7. 我的 next_node 是否能在 workflow routes 中匹配？
8. 如果 blocked，是否写清楚 human_question 或阻塞原因？
