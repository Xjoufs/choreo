# T-108 Revision 03 Audit

Verdict: rejected

## Findings

### P1 - Task 6 readiness checks were not implemented

`scripts/check-video-focus-native.mjs` is unchanged. It still accepts
`focusCropPlanner` and `focusFrameCompositor` as inputs but never evaluates
either source.

The formatted readiness output still ends with `Task 4 native scope` and
contains no Task 6 crop, compositor, privacy, preview, timing, source, 720, or
atomic replacement result.

### P1 - Task 6 mutation coverage was not implemented

`tests/checkVideoFocusNative.test.mjs` is unchanged and contains no T-108
mutation fixtures. The passing command therefore proves only the older Task 4
checks and cannot detect removal of any accepted preview behavior.

### P2 - Required Worker handoff is still missing

`agent_workspace/handoffs/T-108-worker.yaml` was not created for the fourth
consecutive T-108 delivery attempt.

## Accepted correction

`tests/nativeChoreoVideoFocus.test.ts` now:

- rejects negative preview result time;
- covers empty and invalid job IDs, remote source and analysis URIs, invalid
  timestamps, and invalid aspect ratio;
- proves invalid requests do not call native;
- covers empty/remote result URI, invalid dimensions, and invalid result time;
- retains valid exact request forwarding and unavailable-module behavior.

`npm.cmd run test:video-focus` now exits 0. This bridge test file is frozen for
the next revision.

## Scope check

- Only the allowed bridge test changed.
- No accepted product source or forbidden export/UI scope changed.
- The two required checker files and handoff were not delivered.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| locate and parse `T-108-worker.yaml` | 1 | missing |
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | no Task 6 mutations |
| `npm.cmd run check:video-focus-native` | 0 | report still ends at Task 4 |
| `npm.cmd run typecheck` | 0 | pass |

## Evidence limitations

- Green native commands remain insufficient because their required Task 6
  checks do not exist.
- Windows still cannot compile or execute Swift/Core Image.

## Required revision

Implement only `agent_workspace/dispatches/T-108-revision-04.md`.

## Next route

`rejected -> worker`
