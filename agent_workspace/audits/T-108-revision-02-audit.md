# T-108 Revision 02 Audit

Verdict: rejected

## Findings

### P1 - Required bridge tests were not changed and the suite still fails

`tests/nativeChoreoVideoFocus.test.ts` is unchanged from the prior rejected
revision. It still asserts that a native preview result with `timeMs: -1`
passes through.

The implementation correctly rejects that result, so
`npm.cmd run test:video-focus` exits 1 at the same obsolete assertion as the
previous audit.

None of the required invalid-request no-native-call cases or malformed
response cases were added.

### P1 - Task 6 native checks and mutation tests remain completely absent

`scripts/check-video-focus-native.mjs` and
`tests/checkVideoFocusNative.test.mjs` were not changed in Revision 02. The
readiness script still only reads the crop/compositor files without evaluating
them, and its output still reports Task 4 as the final native implementation
check.

There are no Task 6 positive checks or mutations for crop geometry, lost hold,
privacy compositing, actual decoded time, bounded mask selection, output
dimensions, source identity, 720 limit, or atomic replacement.

The two green native commands therefore do not verify the work requested by
this packet.

### P2 - Required Worker handoff is still missing

`agent_workspace/handoffs/T-108-worker.yaml` was not created for the third
consecutive T-108 delivery attempt.

## Accepted product-source corrections

- TypeScript job IDs now match the native alphanumeric/`-`/`_` contract.
- A fresh fake-module probe confirmed `../bad` is rejected before native; call
  count remains zero.
- Native validates actual decoded seconds before deterministic millisecond
  conversion and returns `actualTimeMs`.
- Nearest mask selection has an explicit sampling-derived distance bound and
  fails closed beyond it.
- The shared compositor rejects non-positive output dimensions.
- Previously accepted crop, coordinate, privacy, source identity, 720-limit,
  and atomic replacement behavior remains present.
- No forbidden export or UI scope expansion was found.

The product source is frozen for the next revision. Remaining work is tests,
checks, mutations, and handoff only.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| locate and parse `T-108-worker.yaml` | 1 | missing |
| `npm.cmd run test:video-focus` | 1 | unchanged obsolete negative-time assertion |
| `npm.cmd run test:video-focus-native-check` | 0 | no Task 6 mutations |
| `npm.cmd run check:video-focus-native` | 0 | report still ends at Task 4 |
| `npm.cmd run typecheck` | 0 | pass |
| invalid job ID fake-module probe | 0 | rejected before native, call count 0 |

## Evidence limitations

- Windows does not compile or execute Swift/Core Image.
- Accepted product source still lacks the required executable static and
  mutation guards.

## Required revision

Implement only `agent_workspace/dispatches/T-108-revision-03.md`.

## Next route

`rejected -> worker`
