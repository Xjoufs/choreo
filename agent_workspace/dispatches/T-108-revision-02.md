# T-108 External AI Revision Packet 02

## Objective

Finish the missing bridge tests, Task 6 native checks, timing safety, and Worker
handoff. The corrected crop geometry and existing accepted compositor behavior
must remain unchanged.

## Read first

- `agent_workspace/dispatches/T-108-revision-01.md`
- `agent_workspace/audits/T-108-revision-01-audit.md`
- `modules/choreo-video-focus/ios/FocusModels.swift`

## Allowed write scope

- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- `src/native/ChoreoVideoFocus.ts`
- `tests/nativeChoreoVideoFocus.test.ts`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

## Forbidden changes

- Do not modify crop geometry, crop tests, tracking, analysis, face
  association, manifest models/store, package files, dependencies, export,
  audio, Photos, Files, routes, screens, components, UI, formation,
  ChoreoPose, `.dance`, task state, audits, or dispatch files.
- Do not perform Git write operations.

## Required corrections

### 1. Finish TypeScript bridge validation and tests

- Match native job ID validation exactly: non-empty and only alphanumeric,
  `-`, or `_`.
- Keep local source, file analysis URI, timestamp, aspect, local result URI,
  positive integer dimensions, and result-time checks.
- Replace the obsolete test that accepts `timeMs: -1` with a rejection test.
- Test invalid job IDs such as `../bad`, remote source/analysis URIs,
  invalid timestamps, and invalid aspect ratio.
- For every invalid request, assert the fake native method was not called.
- Test remote/empty result URI, zero/negative/non-integer dimensions, and
  negative/out-of-domain result time.

### 2. Return and validate actual decoded time

- Validate `CMTimeGetSeconds(actualTime)` as finite, nonnegative, and at most
  600 seconds before integer conversion.
- Use deterministic millisecond rounding.
- Return `actualTimeMs` in `FocusPreviewResult`; the output file key may remain
  based on the requested cache key.
- Add a native source check and mutation that fail if the returned value is
  changed back to requested `timeMs` or if finite/domain guards are removed.

### 3. Bound nearest privacy samples

- Derive the allowed mask-sample distance from the manifest sampling interval
  or adjacent processed frame times.
- Reject preview when the nearest face-mask set is farther away than that
  explicit bound; do not apply an arbitrarily stale mask.
- Preserve exact-time and bounded-nearest selection and fail when no safe set
  exists.
- Add positive source checks and independent mutations for exact/nearest
  selection, the distance bound, and the fail-closed branch.

### 4. Validate compositor output dimensions

- Reject non-positive output width or height before computing scale.
- Preserve the accepted crop/mask rectangle validation, top-left conversion,
  normalized pixelation scale, per-mask compositing, crop-origin translation,
  and output sizing.
- Add a positive checker and a mutation for output-dimension validation.

### 5. Implement complete Task 6 native checks and mutations

The readiness report must contain explicit Task 6 checks for:

- exact crop constants and pixel-space ratio conversion;
- lost-history hold with no zoom/recenter fallback;
- malformed crop/mask fail-closed behavior;
- top-left-to-Core-Image conversion;
- normalized pixelation scale and per-mask compositing before crop/scale;
- positive output dimensions and crop-origin translation;
- actual decoded time validation and return;
- bounded nearest face-mask selection and fail-closed behavior;
- job, canonical analysis path, and source identity validation;
- Apple imports, no force unwrap, 720 limit, and atomic replacement;
- native plus TypeScript preview exposure and validation.

Each check must consume the relevant extracted source, and every listed
behavior needs a mutation that makes only its intended check fail. Comments or
unscoped tokens must not satisfy checks.

The command output must visibly report these Task 6 checks; merely loading the
source files is not sufficient.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift modules/choreo-video-focus/ios/FocusFrameCompositor.swift src/native/ChoreoVideoFocus.ts tests/nativeChoreoVideoFocus.test.ts scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs agent_workspace/handoffs/T-108-worker.yaml
```

## Delivery

Create valid YAML at `agent_workspace/handoffs/T-108-worker.yaml`. Name this
revision packet, list every changed file, record every command and exit code,
state that Swift was not compiled on Windows, and route to `tester`.
