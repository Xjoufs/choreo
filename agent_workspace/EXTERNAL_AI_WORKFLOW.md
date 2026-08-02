# 外部 AI 执行与 Codex 审计工作流

## 当前模式

本项目采用单一控制者模式：

- Codex 负责发布任务、维护治理状态、独立复测和审计裁决。
- 外部 AI 以 `Worker` 角色执行产品实现和返工。
- Codex 审计期间不实现、不修复、不重构产品代码。
- 外部 AI 不修改任务状态、优先级、依赖关系或治理协议。

“外部 AI”只描述执行来源，不是第七个角色。所有任务和 handoff 仍只使用
`PROTOCOL.md` 规定的六个角色。

## 职责边界

### Codex 可以

- 检查仓库、任务依赖、历史证据和实际 diff。
- 创建或修改任务卡、任务包、审计报告和治理状态文件。
- 运行测试、类型检查、静态检查及其他审计命令。
- 作出 `approved`、`rejected` 或 `blocked` 裁决。
- 发布下一任务或范围明确的返工任务。

### Codex 不可以

- 在审计中顺手修改产品代码或测试来消除问题。
- 未经独立核验就采信 Worker 的完成声明。
- 在审计时扩大任务范围。
- 覆盖、回滚或清理无关的未提交改动。
- 未经用户单独要求执行 commit、amend、push 或历史改写。

### Worker 可以

- 阅读任务包及其列出的项目文件。
- 只修改任务包允许的文件。
- 增加任务明确要求的测试。
- 运行任务包要求的验证命令。
- 写入任务包指定的 Worker handoff 或交付报告。

### Worker 不可以

- 修改 `tasks/TASKS.yaml`、`STATE.md`、`LOG.md`、`INBOX.md`、
  `PROTOCOL.md` 或工作流定义。
- 修改任务状态、节点、优先级、依赖或负责人。
- 宣布自己的工作已通过 Quality Gate。
- 未说明原因就修改允许范围之外的文件。
- 隐瞒失败命令、缺失证据或未经验证的平台行为。

## 标准流程

### 1. 发布任务

Codex 从无阻塞任务中选择一个最小实现单元，在 `dispatches/` 发布完整任务包。
任务包必须包含：

- 任务 ID、目标和依赖状态；
- 必读文件；
- 精确的允许修改范围；
- 禁止修改的文件和行为；
- 验收条件；
- 必跑验证命令；
- Windows、iOS 真机和人工证据边界；
- Worker 交付格式。

只有任务包完整后，任务才进入 `doing` / `worker`。

### 2. 外部 AI 执行

用户把任务包交给外部 AI。Worker 完成后必须返回：

- 实现摘要；
- 完整 changed-file 列表；
- 执行过的命令及退出结果；
- 未解决错误、风险和平台限制；
- Worker handoff 路径或等价结构化报告。

没有 changed-file 列表和验证证据的完成声明不可审计。

### 3. Codex 审计

用户发送 `审计 <TASK_ID>` 后，Codex：

1. 读取任务卡、任务包、Worker 报告和实际 diff。
2. 检查是否越过允许修改范围。
3. 逐项核对验收条件。
4. 独立重跑适当的测试和静态检查。
5. 明确区分 Windows 静态证据和 iOS 真机证据。
6. 写入审计报告并作出一个裁决。

裁决沿用现有路由：

- 通过：`quality_gate.approved -> committer`
- 返工：`quality_gate.rejected -> worker`
- 外部环境、依赖、权限或人工决定：`quality_gate.blocked -> watchdog`

Codex 在该审计过程中不修改产品代码。

### 4. 返工

审计被拒绝时，Codex 发布范围不扩张的返工任务，内容只包括：

- 可复现的问题；
- 文件、行号、测试或运行证据；
- 必须达到的结果；
- 必跑回归检查；
- 保持不变的范围限制。

外部 AI 完成返工后，Codex 从头重新审计。重试次数沿用原协议。

### 5. 关闭并继续

审计通过后，Codex：

- 写 Quality Gate handoff；
- 更新 `tasks/TASKS.yaml`、`STATE.md` 和 `LOG.md`；
- 保留所有仍未经验证的平台限制；
- 发布下一个无阻塞任务。

Apple 签名、真实 iPhone、外部视频和人工标注等证据在真实存在前保持
`human` 节点。

## 文件约定

- 发布任务：`dispatches/<TASK_ID>-<sequence>.md`
- Worker handoff：`handoffs/<TASK_ID>-worker.yaml`
- 审计报告：`audits/<TASK_ID>-<sequence>.md`
- Quality Gate handoff：`handoffs/<TASK_ID>-quality_gate.yaml`

任务队列的唯一真相源仍是 `tasks/TASKS.yaml`。

