# TASK-ID External AI Task Packet

## Objective

用一句话描述本任务必须交付的结果。

## Baseline and dependencies

- 当前任务状态：
- 已满足依赖：
- 已知未验证项：

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/TASK-ID.md`

## Allowed write scope

- `exact/path/to/file`

## Forbidden changes

- 不修改 `agent_workspace` 治理文件或任务状态。
- 不修改允许范围之外的产品文件。
- 不把 Windows 静态检查描述成 iOS 真机证据。

## Implementation requirements

1. 写出可独立验收的具体要求。

## Acceptance criteria

- 写出与任务卡一致的可核验条件。

## Required verification

```powershell
exact-command
```

## Evidence limitations

- 明确哪些行为在当前平台无法验证。

## Delivery format

返回完整 changed-file 列表、命令和退出结果，并写入：

`agent_workspace/handoffs/TASK-ID-worker.yaml`

```yaml
task_id: TASK-ID
node: worker
role: Worker
status: success
summary: ""
input_files_read: []
files_changed: []
evidence: []
errors: []
risks: []
next_node: tester
needs_human: false
human_question: ""
```

如遇环境、依赖、权限或人工决定阻塞，使用 `status: blocked`、
`next_node: watchdog`，并如实填写错误和问题。

