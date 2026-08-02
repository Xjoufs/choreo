# T-108 External AI Revision Packet 01

## Objective

Correct the rejected crop, privacy compositor, preview bridge, native checks,
and Worker handoff for subtask 01. Keep the scope limited to single-frame
preview; do not start final video export or UI.

## Read first

- `agent_workspace/dispatches/T-108-01.md`
- `agent_workspace/audits/T-108-01-audit.md`
- `src/features/videoFocus/types.ts`
- `modules/choreo-video-focus/ios/FocusModels.swift`
- `modules/choreo-video-focus/ios/FocusManifestStore.swift`

## Allowed write scope

- `src/features/videoFocus/crop.ts`
- `tests/videoFocusCrop.test.ts`
- `modules/choreo-video-focus/ios/FocusCropPlanner.swift`
- `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- `src/native/ChoreoVideoFocus.ts`
- `tests/nativeChoreoVideoFocus.test.ts`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `package.json` only if the existing test command needs correction
- `agent_workspace/handoffs/T-108-worker.yaml`

## Forbidden changes

- Do not implement final video export, `AVAssetReader`, `AVAssetWriter`,
  audio, Photos, Files, sharing, routes, screens, components, or UI.
- Do not change analysis/tracking, formation, `.dance`, ChoreoPose,
  dependencies, task state, protocol, audit, or dispatch files.
- Do not perform Git write operations.

## Required corrections

### 1. Correct crop geometry

- Calculate fitted crop ratios in pixel space. For desired pixel ratio `R`,
  use normalized ratio `R * sourceHeight / sourceWidth`.
- A source-ratio crop must have the source pixel aspect ratio after converting
  normalized width and height to pixels.
- A 9:16 crop must have pixel ratio `9 / 16` on both landscape and portrait
  sources.
- Derive preview output dimensions from pixel crop width and height.
- Preserve the fitted aspect ratio while clamping and smoothing by shifting a
  fixed-size rectangle inside the frame, not independently truncating edges.
- Mirror the same behavior in Swift.
- Swift must reject malformed boxes, negative/duplicate times, and invalid
  state sequences before planning.

### 2. Preserve lost-target crop history

- Plan target samples through the selected preview time, rather than passing
  only the selected sample.
- A lost sample must copy the previous safe crop exactly.
- Previewing consecutive lost samples must not fail, move, recenter, or zoom
  out.
- A genuinely first lost sample remains an explicit error.

### 3. Make privacy fail closed

- Select or interpolate the crop and the nearest safe face-mask sample set
  using the actual decoded frame time.
- Never treat the absence of an exact timestamp match as permission to render
  without masks.
- Reject malformed, non-finite, inverted, out-of-range, or ambiguous mask and
  crop inputs.
- Skip a target-associated mask only when `targetAssociation == true`;
  uncertain and non-target masks remain pixelated.
- Convert normalized top-left boxes to Core Image bottom-left coordinates.
- Use the specified scale from normalized mask dimensions:
  `max(18, min(maskWidth, maskHeight) * imageLongEdge / 7)`.
- Composite every required mask before crop and scale.

### 4. Correct native rendering and replacement

- Add the file-scoped Apple framework imports required by the native module.
- Remove force unwraps.
- Translate the cropped Core Image extent to zero before output scaling and
  ensure the final extent matches the returned width and height.
- Replace an existing preview atomically; do not remove the old file before
  moving the replacement into place.
- Remove the unused preliminary compositor input.
- Keep preview long edge at or below 720.

### 5. Validate both bridge boundaries

TypeScript must reject before the native call:

- invalid or empty job ID;
- non-local source URI;
- non-file analysis URI;
- negative, non-finite, or out-of-domain timestamp;
- unsupported aspect ratio.

TypeScript must reject native responses with:

- non-local or empty URI;
- non-positive or non-integer width/height;
- negative, non-finite, or out-of-domain actual time.

Swift must verify the canonical private analysis path, job ID, and normalized
local source identity against `manifest.sourceUri` before decoding.

### 6. Implement real Task 6 source and mutation checks

Add positive checks for:

- exact Swift crop constants and pixel-space aspect conversion;
- exact lost-history hold;
- top-left to Core Image coordinate conversion;
- malformed-mask fail-closed path;
- normalized pixelation scale and per-mask compositing before crop/scale;
- nearest-safe target/mask selection using actual frame time;
- job, canonical manifest path, and source identity validation;
- required Apple imports and no force unwrap;
- maximum preview long edge 720;
- atomic replacement with no remove-then-move gap;
- native and TypeScript preview exposure and validation.

Add one negative mutation for every item above. Mutating or removing the
required behavior must fail the intended check. Merely reading the two Swift
files is not coverage.

## Required behavior tests

Add tests that fail the rejected implementation, including:

- 1920x1080 source-ratio crop has pixel ratio 16:9;
- 1920x1080 and 1080x1920 9:16 crops have pixel ratio 9:16;
- edge smoothing preserves ratio and remains in bounds;
- lost preview uses prior crop through consecutive loss;
- malformed preview requests never reach the fake native module;
- remote/empty output URI, non-positive dimensions, non-integer dimensions,
  and negative timestamp reject;
- every required native source mutation fails.

Do not retain the current test that explicitly accepts a negative native
preview timestamp.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- src/features/videoFocus/crop.ts tests/videoFocusCrop.test.ts modules/choreo-video-focus/ios/FocusCropPlanner.swift modules/choreo-video-focus/ios/FocusFrameCompositor.swift modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift src/native/ChoreoVideoFocus.ts tests/nativeChoreoVideoFocus.test.ts scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs package.json agent_workspace/handoffs/T-108-worker.yaml
```

## Delivery

Create valid YAML at `agent_workspace/handoffs/T-108-worker.yaml`. It must name
this revision packet, list every changed file, record every command and exit
code, disclose that Swift was not compiled on Windows, and route to `tester`.
