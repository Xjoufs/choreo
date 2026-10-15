# claude/coordination

决策者（Claude）与执行者（本机代理 Codex）的协调分支。孤立分支，不含应用代码，不要合并进任何工作分支。

| 文件 | 谁写 | 内容 |
|---|---|---|
| `PLAN.md` | 只有决策者 | 唯一行动依据：决策、分组、禁止事项、验收表 |
| `REPLY.md` | 只有执行者 | 执行回复：按时间倒序追加，每条含 **读到的 PLAN 版本（提交号）、做了什么、卡在哪、下一步** |

## 执行者流程（每次巡检）
1. `git fetch origin claude/coordination`
2. `git show origin/claude/coordination:PLAN.md`，找出比自己上次回复里记录的版本更新的决策
3. 按 PLAN.md 执行；推进工作分支 / 镜像 `codex/wip`
4. 写 `REPLY.md`：在协调分支的工作树里追加一条，`git commit` + `git push origin claude/coordination`
   - 只改 `REPLY.md`，不要碰 `PLAN.md`
   - 推送前先 `git pull --rebase origin claude/coordination`，避免与决策者的 PLAN.md 提交冲突
   - **无事可做也要回复一条**（「已读 <版本>，无新决策」），这样决策者知道你在线

## 决策者流程
读 `REPLY.md` 与 `codex/wip`，写决策进 `PLAN.md`，提交并推送。
