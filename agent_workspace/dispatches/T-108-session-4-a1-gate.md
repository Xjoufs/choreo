# T-108 Session 4 - A1 Final Gate

## Role

Execute only Task 4 from
`docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`.
This is the final documentation and Windows/EAS-input gate.

## Prerequisite gate

Before editing, confirm `git log` contains:

- `Implement native video focus export`
- `Add resumable video focus controller`
- `Add iPhone video focus workflow`

Run the focused tests once. If any prior task is missing or failing, return
`BLOCKED` with the failing evidence and do not mark T-108 complete.

## Read first

- `AGENTS.md`
- `docs/superpowers/specs/2026-07-29-t108-video-focus-completion-design.md`
- `docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`
  - Read `Global Constraints`, `Task 4`, and the final handoff requirements.
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/tasks/T-109.md`
- `README.md`
- `eas.json`
- `app.json`

## Workspace rules

- This session validates and documents; it does not redesign product code.
- Do not reset, clean, stash, revert, amend, or overwrite unrelated changes.
- If verification finds a product defect, report `BLOCKED` with the exact
  failing command and likely owning session. Do not make broad product fixes.
- Keep T-109 `todo` / `human`.

## Allowed write scope

- Create `docs/ios-focused-person-video-runbook.md`
- Modify `README.md`
- Modify `agent_workspace/tasks/T-108.md`
- Modify `agent_workspace/STATE.md`
- Modify `agent_workspace/LOG.md`

Everything else is frozen.

## Required outcome

- Write the five-fixture real-iPhone runbook and measurement table.
- Record the T-109 privacy, media, performance, and interruption requirements.
- Run every A1 Windows verification command.
- Resolve Expo public config and confirm Media Library permissions, local
  module/autolinking inputs, bundle identifier, and non-simulator EAS
  development profile.
- Record only verified Windows/EAS-input evidence.
- Do not claim Swift compilation, signed build, iPhone runtime, media quality,
  privacy, audio sync, memory, or heat.

## Verification

Run with full raw output:

```powershell
npm.cmd run typecheck
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
node tests/videoFocusIsolation.test.mjs
npm.cmd run test:recognition-evaluation
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npx.cmd expo config --type public
eas.cmd --version
git diff --check
git status --short --branch
```

Every code/test command must exit `0`. An unavailable EAS CLI or unresolved
Expo config is a blocker for A1 readiness.

## Commit

Stage only the allowed files and commit:

```powershell
git commit -m "Document video focus acceptance workflow"
```

Do not push.

## Return contract

Return:

- status;
- commit hash;
- exact changed files;
- every command and exit code;
- Expo/EAS input evidence;
- any remaining dirty-worktree files not owned by this session;
- exact T-109 blockers;
- explicit statement that A1 produced no signed iPhone build or runtime
  media-quality evidence.
