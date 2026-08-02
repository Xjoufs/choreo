# T-108 Revision 01 Audit

Verdict: rejected

## Findings

### P1 - Required video-focus test command fails

The wrapper now correctly rejects a negative native preview timestamp, but
`tests/nativeChoreoVideoFocus.test.ts` still asserts that `-1` must pass
through. Consequently, the required `npm.cmd run test:video-focus` command
exits 1.

The revision packet explicitly required removing this obsolete assertion and
adding malformed request/response coverage. Those bridge tests were not
updated.

### P1 - Task 6 native checks and mutation coverage are still absent

`scripts/check-video-focus-native.mjs` reads `FocusCropPlanner.swift` and
`FocusFrameCompositor.swift` but never evaluates either input. The successful
native checker output still ends at the prior Task 4 structure and contains no
crop, privacy compositor, preview timing, 720 limit, source identity, or
atomic replacement check.

`tests/checkVideoFocusNative.test.mjs` contains no T-108 mutation cases. Thus
both native commands can pass after deleting or breaking the new Task 6
behavior.

### P1 - TypeScript job ID validation does not match the native contract

The wrapper validates only that `jobId` is non-empty. Native accepts only
alphanumeric, `-`, and `_` characters. An independent fake-module probe showed
that `jobId: "../bad"` reaches the native module, contrary to the packet's
requirement to reject an invalid job ID before the native call.

### P1 - Preview timing is not safely represented

The native bridge captures `actualTime` from `AVAssetImageGenerator` and uses
it for crop and mask lookup, but returns the requested `timeMs`, not
`actualTimeMs`. This violates the preview result contract and prevents callers
from knowing which frame was actually rendered.

The `CMTimeGetSeconds(actualTime)` result is converted to `Int` without first
checking that it is finite and inside the supported domain.

Face masks are selected from the globally nearest timestamp with no maximum
distance derived from `sampleFps` or processed frame times. A stale mask from
a distant frame can therefore be applied and treated as safe instead of
failing closed.

### P1 - Reusable compositor does not validate output dimensions

`FocusFrameCompositor` validates crop and mask rectangles but does not reject
zero or negative output width/height before division and transforms. The
shared compositor boundary must reject malformed requested output dimensions.

### P2 - Required Worker handoff is still missing

`agent_workspace/handoffs/T-108-worker.yaml` was not created. There is no
structured file list, command evidence, or Windows/iPhone limitation record.

## Accepted corrections

- TypeScript and Swift crop geometry now account for pixel-space aspect ratio.
- A fresh 1920x1080 source-ratio probe returns exactly
  `1.7777777777777777`.
- Edge clamping shifts a fixed-size crop rather than truncating individual
  edges.
- Native preview plans target crop history through the decoded time.
- The compositor validates rectangles, converts top-left boxes to Core Image
  coordinates, uses normalized mask scale, and fails on malformed masks.
- The preview source identity is compared with the manifest.
- File-scoped Apple imports, force-unwrap removal, and atomic replacement are
  present.
- No final video export or UI scope expansion was found.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| locate and parse `T-108-worker.yaml` | 1 | missing |
| `npm.cmd run test:video-focus` | 1 | obsolete negative-time assertion fails |
| `npm.cmd run test:video-focus-native-check` | 0 | pass, but contains no Task 6 mutations |
| `npm.cmd run check:video-focus-native` | 0 | pass, but reports only prior Task 4 structure |
| `npm.cmd run typecheck` | 0 | pass |
| independent 1920x1080 source-ratio probe | 0 | 1.7777777777777777 as expected |
| invalid job ID fake-module probe | 0 | `../bad` reached native |

## Evidence limitations

- Windows does not compile or execute Swift/Core Image.
- The accepted source corrections still need executable Task 6 mutation
  guards and later signed-iPhone verification.

## Required revision

Implement only `agent_workspace/dispatches/T-108-revision-02.md`.

## Next route

`rejected -> worker`
