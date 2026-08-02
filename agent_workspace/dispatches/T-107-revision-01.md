# T-107 External AI Revision Packet 01

## Objective

Make the best-versus-second-best identity ambiguity gate reachable for multiple
plausible candidates and correct the tests that currently enforce unconditional
multi-candidate loss.

## Baseline

- T-106 is done.
- T-107 packet 01 was rejected because `FocusTargetTracker` returns before
  comparing the top two plausible candidates.
- Other T-107 source checks remain provisionally accepted.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-107.md`
- `agent_workspace/dispatches/T-107-01.md`
- `agent_workspace/audits/T-107-01-audit.md`
- `modules/choreo-video-focus/ios/FocusTargetTracker.swift`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `modules/choreo-video-focus/ios/FocusTargetTracker.swift`
- `tests/checkVideoFocusNative.test.mjs`
- `scripts/check-video-focus-native.mjs` only if the main readiness checker
  needs the same corrected structural requirement.
- Replace `agent_workspace/handoffs/T-107-worker.yaml`.

## Forbidden changes

- Do not modify any other Swift, TypeScript, UI, route, render, crop, export,
  formation, persistence, ChoreoPose, MediaPipe, dependency, task-state, or
  governance file.
- Do not perform Git write operations.

## Required correction

1. Keep the empty-candidate path:
   no plausible candidate produces `targetLost`.
2. Remove the unconditional `plausibleCandidates.count == 1` rejection.
3. Select `best` from the first sorted candidate.
4. Read `secondBestScore` from the second sorted candidate when present and use
   zero only when no second candidate exists.
5. Accept `best` only when:
   - IoU or center-distance spatial gate passes;
   - `best.totalScore >= minimumTotalScore`;
   - `best.totalScore - secondBestScore >= ambiguityMargin`.
6. If any gate fails, return the exact last stable bbox with confidence zero and
   `identityUncertain`.
7. Do not change the existing threshold values.
8. Preserve reacquisition review behavior.

## Required checker corrections

- The checker must fail if a `count == 1` guard is reintroduced before the
  best/second-best comparison.
- The checker must require second candidate score extraction before the margin
  guard.
- The checker must fail if `secondBestScore` is hardcoded to zero.
- The checker must fail if the margin guard is removed or reversed.
- Replace the mutation that currently requires unconditional multi-candidate
  uncertainty.

The Windows suite cannot execute Swift, so the source-structure and mutation
checks must specifically prove that the multi-candidate comparison path is
reachable rather than merely checking token presence.

## Acceptance criteria

- Two plausible candidates can reach the score-margin comparison.
- A decisive margin can accept the best candidate.
- An insufficient margin still creates `identityUncertain`.
- Empty candidates still create `targetLost`.
- Lost results still hold `lastStableBBox` exactly.
- All required commands exit 0.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- modules/choreo-video-focus/ios/FocusTargetTracker.swift tests/checkVideoFocusNative.test.mjs scripts/check-video-focus-native.mjs agent_workspace/handoffs/T-107-worker.yaml
```

## Evidence limitations

- Do not claim Swift compilation or real crossing behavior from Windows.
- T-109 remains responsible for real-iPhone crossing, occlusion, and
  out-of-frame evidence.

## Delivery format

Write valid YAML to `agent_workspace/handoffs/T-107-worker.yaml`. Use the exact
canonical packet path `agent_workspace/dispatches/T-107-revision-01.md`, list
every changed file and command exit result, and retain the Windows/iPhone
limitations.

