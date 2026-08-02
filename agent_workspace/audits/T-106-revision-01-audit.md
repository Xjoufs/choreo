# T-106 Revision 01 Audit

Verdict: rejected

## Findings

### P1 - `cancelJob` sends the wrong native argument shape

`src/native/ChoreoVideoFocus.ts` declares and calls
`cancelJob(jobId: string)`, while
`modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift` declares
`cancelJob` with a `[String: Any]` request and reads `request["jobId"]`.

The TypeScript bridge therefore sends a string where the native Expo function
expects `{ jobId: string }`. The current Windows test cannot detect this because
it exercises only the unavailable-module path.

### P1 - Required available-module and response tests were not implemented

The task packet requires tests for:

- an available native module;
- an unavailable native module;
- a valid analysis response;
- a malformed analysis response.

`tests/nativeChoreoVideoFocus.test.ts` covers only the unavailable-module path
and export presence. It never injects or mocks an available native module, never
executes response normalization, and cannot detect the `cancelJob` argument
mismatch.

The Worker handoff's statement that these paths are covered is not supported by
the test file.

### P1 - Progress event subscription has no typed app-facing API

Swift declares and emits `onProgress`, but
`src/native/ChoreoVideoFocus.ts` exposes no typed listener or subscription
boundary. This fails the packet requirement to keep progress event typing
separate from method calls.

### P2 - The wrapper checker does not verify required operations

`scripts/check-video-focus-native.mjs` checks only whether the wrapper contains
`requireNativeModule?.("ChoreoVideoFocus")`. It does not fail when
`getCapabilities`, `analyzeVideo`, `applyTargetCorrection`, `cancelJob`, or the
progress subscription is removed from the wrapper.

The three new mutation cases change only wrapper presence or module name. They
do not satisfy the packet requirement that omitting a required operation must
fail the checker.

### P2 - Review-state normalization accepts malformed values

`normalizeReviewInterval` casts any non-empty reason string to the domain union
and converts arbitrary values with `Boolean(...)`. For example, `"false"`
becomes `true`. A missing `reviewIntervals` value is silently replaced with an
empty array.

This does not meet the requirement to reject malformed native results without
fabricating review state.

## Scope check

- Changed product files are within the published T-106 revision scope.
- No Swift, ChoreoPose, formation, persistence, or T-107/T-108/T-109 product
  file change was reported in the Worker handoff.
- Worker wrote the required handoff and did not edit task-state governance
  files.

## Acceptance check

- Passed: `src/native/ChoreoVideoFocus.ts` exists and imports on Windows.
- Passed: the wrapper names all four native operations.
- Passed: unavailable-module behavior is explicit.
- Failed: `cancelJob` does not match the native request contract.
- Failed: no typed `onProgress` subscription is exposed.
- Failed: available-module, valid-response, and malformed-response tests are
  absent.
- Failed: the native checker does not verify each required wrapper operation.
- Failed: malformed review state is silently coerced.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| `npm.cmd run test:video-focus` | 0 | pass, but required paths are untested |
| `npm.cmd run test:video-focus-native-check` | 0 | pass, but wrapper operation mutations are absent |
| `npm.cmd run check:video-focus-native` | 0 | pass, static coverage gap remains |
| `npm.cmd run typecheck` | 0 | pass |
| scoped `git diff --check` | 0 | pass |

## Evidence limitations

- Windows does not compile or execute the Swift bridge.
- No signed-iPhone result is claimed.
- Passing commands do not override uncovered acceptance requirements or the
  statically demonstrated request-shape mismatch.

## Required revision

Implement only `agent_workspace/dispatches/T-106-revision-02.md`.

## Next route

`rejected -> worker`

