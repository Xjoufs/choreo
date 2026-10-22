# claude/coordination

决策者（Claude）与执行者（本机代理；2026-10-23 01:40 起为 DeepSeek，此前为 Codex）的协调分支。孤立分支，不含应用代码，不要合并进任何工作分支。

| 文件 | 谁写 | 内容 |
|---|---|---|
| `PLAN.md` | 只有决策者 | 唯一行动依据：决策、分组、禁止事项、验收表 |
| `REPLY.md` | 只有执行者 | 执行回复：按时间倒序追加，每条含 **读到的 PLAN 版本（提交号）、做了什么、卡在哪、下一步** |

## 执行者流程（每次巡检）
1. `git fetch origin claude/coordination`
2. `git show origin/claude/coordination:PLAN.md`，找出比自己上次回复里记录的版本更新的决策
3. 按 PLAN.md 最新决策执行；推进工作分支（2026-10-23 起主分支为 `main`；`codex/wip` 镜像已作废）
4. 写 `REPLY.md`：在协调分支的工作树里追加一条，`git commit` + `git push origin claude/coordination`
   - 只改 `REPLY.md`，不要碰 `PLAN.md`
   - 推送前先 `git pull --ff-only origin claude/coordination`；被拒则 `git pull --no-rebase`（普通合并，PLAN.md/README.md 取远端、REPLY.md 取本地），不 rebase、不 force
   - **无事可做也要回复一条**（「已读 <版本>，无新决策」），这样决策者知道你在线

## 决策者流程
读 `REPLY.md`，写决策进 `PLAN.md`，提交并推送。
