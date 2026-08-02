# T-107 Revision 03 Audit

Verdict: approved

## Findings

None.

## Scope check

- Revision 03 changed only the mutation suite and Worker handoff.
- The accepted tracker source was not changed again.
- No T-108, UI, render, crop, export, formation, persistence, ChoreoPose,
  dependency, or task-state product change was included.

## Acceptance check

- Passed: initial tap selection remains body-contained and fail-closed.
- Passed: forward and backward analysis paths remain present.
- Passed: empty candidates produce `targetLost`.
- Passed: multiple candidates reach best/second-best ambiguity comparison.
- Passed: insufficient score margin produces `identityUncertain`.
- Passed: lost samples hold `lastStableBBox` with confidence zero.
- Passed: reacquisition remains identity review.
- Passed: uncertain and non-target faces retain expanded masks and privacy-gap
  review.
- Passed: correction remains interval-local and preserves unrelated privacy
  review.
- Passed: checkpoint, cancellation, formation isolation, and ChoreoPose
  isolation remain intact.
- Passed: all five required regression mutations fail the intended continuity
  gate.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| parse and validate `T-107-worker.yaml` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | pass |
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run check:video-focus-native` | 0 | pass |
| `npm.cmd run typecheck` | 0 | pass |
| scoped `git diff --check` | 0 | pass |

## Evidence limitations

- Windows does not compile or execute Swift.
- Real crossing, occlusion, out-of-frame behavior, privacy coverage, memory,
  heat, and energy remain unverified until a signed-iPhone run.

## Required revision

None.

## Next route

`approved -> committer`

