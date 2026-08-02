# T-107 External AI Revision Packet 03

## Objective

Complete the missing regression checks and correct the Worker handoff reference.
The tracker product source is accepted and must not change in this round.

## Allowed write scope

- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-107-worker.yaml`

## Forbidden changes

- Do not modify `FocusTargetTracker.swift` or any other product file.
- Do not modify scripts, package files, dependencies, UI, render, crop, export,
  formation, persistence, task-state, or governance files.
- Do not perform Git write operations.

## Required positive checker structure

Update the `target-continuity-gates` check so it requires all of these:

- no `guard plausibleCandidates.count == 1` early return;
- non-empty candidate guard before `best`;
- `let best = plausibleCandidates[0]`;
- exact second-candidate extraction from
  `plausibleCandidates.dropFirst().first?.totalScore ?? 0.0`;
- best assignment and second-candidate extraction before the
  ambiguity-margin guard;
- exact `best.totalScore - secondBestScore >= ambiguityMargin`.

## Required mutations

Each mutation must make `target-continuity-gates` fail:

1. Insert a `count == 1` early return before `best`.
2. Replace second-candidate extraction with
   `let secondBestScore = 0.0`.
3. Replace `dropFirst().first?.totalScore` with a value that does not read the
   second sorted candidate.
4. Reverse the subtraction to
   `secondBestScore - best.totalScore >= ambiguityMargin`.
5. Remove the ambiguity-margin comparison entirely.

Use `replaceRequired` or another mutation helper that fails loudly if the
expected original source fragment is absent.

## Worker handoff

Replace the valid YAML handoff so it:

- names `agent_workspace/dispatches/T-107-revision-03.md`;
- lists only the two files changed in this round;
- records all verification exits;
- preserves the Windows/iPhone limitation;
- does not claim that the tracker changed during revision 03.

## Required verification

```powershell
npm.cmd run test:video-focus-native-check
npm.cmd run test:video-focus
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- tests/checkVideoFocusNative.test.mjs agent_workspace/handoffs/T-107-worker.yaml
```

## Delivery rule

Do not report completion until all five mutations are present and independently
cause the intended checker failure.

