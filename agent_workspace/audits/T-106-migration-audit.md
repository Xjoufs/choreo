# T-106 Migration Audit

Verdict: rejected

## Findings

### P1 - Required TypeScript native bridge is missing

`agent_workspace/tasks/T-106.md` requires
`src/native/ChoreoVideoFocus.ts`, but that file does not exist. The repository
currently exposes only the untyped package-level object from
`modules/choreo-video-focus/src/index.ts`.

This leaves the TypeScript application without the task-card bridge boundary for
capabilities, analysis, correction, cancellation, and progress events. The
passing native source checker does not cover this required file.

## Scope check

- `src/features/videoFocus/` is isolated from Formation, FormationMarker,
  ChoreographyContext, projectStorage, `.dance`, ChoreoPose, and MediaPipe.
- `modules/choreo-video-focus/` is a separate iOS Expo module.
- No focused-video source import of formation business state was found.
- The required `src/native/ChoreoVideoFocus.ts` scope item is absent.

## Acceptance check

- Passed: duration, coordinate, state, review, source-ratio, 9:16, and
  2560-long-edge TypeScript checks.
- Passed: separate iOS Expo module and ExpoModulesCore-only pod dependency.
- Passed: static source checks report no ChoreoPose or formation coupling.
- Failed: complete TypeScript native bridge boundary required by the task card.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | pass |
| `npm.cmd run check:video-focus-native` | 0 | pass |
| `npm.cmd run typecheck` | 0 | pass |
| `Test-Path src/native/ChoreoVideoFocus.ts` | false | required file missing |

## Evidence limitations

- Windows checks do not compile or run Swift.
- No signed iPhone runtime evidence is claimed.
- The dirty worktree does not provide an isolated before/after commit for the
  focused-video files, so the audit relies on current file boundaries and
  executable checks.

## Required revision

Implement only the typed TypeScript bridge and tests described by
`agent_workspace/dispatches/T-106-revision-01.md`.

## Next route

`rejected -> worker`

