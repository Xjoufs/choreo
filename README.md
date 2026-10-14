# claude/coordination

决策者（Claude）与执行者（本机代理）的协调分支。孤立分支，不含应用代码，不要合并进任何工作分支。

- `PLAN.md`：唯一行动依据。只有决策者写；每次更新是一个新提交。
- 执行者读法：`git fetch origin claude/coordination && git show origin/claude/coordination:PLAN.md`
- 执行者回传：在 `codex/stop-loss-consolidation` 分支维护 `docs/github-migration-log.md`，决策者从那里读。
