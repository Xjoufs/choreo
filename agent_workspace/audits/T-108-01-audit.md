# T-108 Subtask 01 Audit

Verdict: rejected

## Findings

### P0 - Preview can silently render without required face masks

`ChoreoVideoFocusModule.swift` selects face masks only when
`faceSample.timeMs == requested timeMs`. The decoded frame can have a different
actual time, and a request between analysis samples normally has no exact
match. In that case the compositor receives an empty mask list and writes an
unmasked JPEG.

The compositor also skips an invalid or empty mask rect instead of failing
closed. This violates the privacy boundary: missing, malformed, or ambiguous
mask coverage must not silently produce an output.

### P0 - Top-left manifest boxes are rendered in the wrong Core Image space

The manifest stores normalized top-left boxes. Core Image uses a bottom-left
image coordinate space, but both face masks and the crop map normalized `y`
directly to pixel `y`. The mask and crop can therefore be vertically mirrored
relative to the intended person.

The pixelation scale is also calculated from a mask size already expressed in
pixels and multiplies it by the image long edge again. It must use the
normalized mask size in the specified formula.

### P1 - Source and 9:16 crop ratios use normalized dimensions incorrectly

The planners compare normalized crop width/height directly with the desired
pixel aspect ratio. Normalized coordinates must account for source dimensions.
For example, the current TypeScript planner produced:

```text
source: 1920x1080
requested aspect: source
actual crop pixel ratio: 3.160493827160493
expected pixel ratio: 1.7777777777777777
```

For a desired pixel ratio `R`, the normalized crop ratio must be
`R * sourceHeight / sourceWidth`. Preview output dimensions must likewise use
pixel crop dimensions, not only normalized width/height.

Tracked-frame smoothing independently clamps all four edges, which can also
change the fitted aspect ratio at frame boundaries instead of shifting the
bounded rectangle.

### P1 - Lost-target preview does not hold the previous safe crop

The preview bridge selects one target sample and passes an array containing
only that sample to `FocusCropPlanner.plan`. If the selected sample is
`.lost`, the planner rejects it as a first lost sample. The required behavior
is to plan the safe history through the selected time and copy the prior crop
exactly.

The Swift planner also does not reject invalid target boxes, negative or
duplicate times, or invalid state ordering, despite the mirror-contract
requirement.

### P1 - Preview request, manifest source, and response validation are incomplete

The TypeScript wrapper forwards the preview request without validating job ID,
local source URI, canonical file analysis URI, nonnegative timestamp, or
aspect ratio. Its response normalizer accepts remote output URIs, zero or
negative dimensions, and negative timestamps. An independent fake-module probe
confirmed all of those malformed values pass through.

The Swift bridge verifies the job and manifest path but never verifies
`manifest.sourceUri` against the requested source. A valid job/analysis path
can therefore be paired with a different local video.

### P1 - Native preview source is not ready to compile or atomically replace

`ChoreoVideoFocusModule.swift` imports only `ExpoModulesCore` while using
AVFoundation, Core Image, Core Graphics, and ImageIO-related types in the same
file. Swift imports are file-scoped.

The file also contains a force unwrap for the sRGB color space, which makes the
existing native scope check fail. Preview replacement removes the previous
file before moving the temporary file, creating a non-atomic gap. The
compositor scales a crop without first translating the crop origin to zero, so
the rendered image extent is not guaranteed to match the reported dimensions.

### P1 - Required Task 6 native checks and mutations were not implemented

The readiness script reads `FocusCropPlanner.swift` and
`FocusFrameCompositor.swift` but never evaluates either source. The mutation
suite contains no T-108 crop, compositor, privacy, preview, 720-limit,
manifest-source, or atomic-replacement mutations requested by the task packet.

### P2 - Required Worker handoff is missing

`agent_workspace/handoffs/T-108-worker.yaml` does not exist, so there is no
structured changed-file list, command evidence, or risk statement to reconcile
against the worktree.

## Scope check

- Product changes found are inside the packet's allowed product-file list.
- No full video export, audio, Photos, Files, route, screen, or UI
  implementation was found in this subtask.
- The required Worker handoff was not delivered.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| locate and parse `T-108-worker.yaml` | 1 | missing |
| `npm.cmd run test:video-focus` | 0 | pass, but assertions encode the wrong normalized aspect ratio and accept a negative preview timestamp |
| `npm.cmd run test:video-focus-native-check` | 1 | project readiness assertion failed |
| `npm.cmd run check:video-focus-native` | 1 | Task 4 native scope failed because the new module source contains a force unwrap |
| `npm.cmd run typecheck` | 0 | pass |
| independent 1920x1080 source-ratio probe | 0 | actual 3.160493827160493, expected 1.7777777777777777 |
| independent malformed preview bridge probe | 0 | invalid request and invalid response were accepted |

## Evidence limitations

- Windows cannot compile or execute the Swift/Core Image implementation.
- Pixel orientation, privacy coverage, color, memory, heat, and actual decoded
  frame timing still require a signed-iPhone run after source review passes.

## Required revision

Implement only `agent_workspace/dispatches/T-108-revision-01.md`.

## Next route

`rejected -> worker`
