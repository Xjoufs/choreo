# T-108 Tester Packet 01 Audit

## Decision

`failed -> worker`

The Tester result is accepted. Runtime commands are green, but Revision 04
explicitly required a separate destructive mutation for every decisive Task 6
condition. The current suite covers only 5 crop, 5 compositor, 7 bridge, and 9
wrapper mutations and therefore does not satisfy that acceptance criterion.

## Verified evidence

- `npm.cmd run test:video-focus`: exit 0.
- `npm.cmd run test:video-focus-native-check`: exit 0.
- `npm.cmd run check:video-focus-native`: exit 0, 22/22.
- `npm.cmd run typecheck`: exit 0.
- `agent_workspace/handoffs/T-108-worker.yaml`: valid Worker handoff.
- All four Task 6 IDs and comment-only rejection cases are present.

## Missing destructive cases

### Crop planner

- `footMargin`
- `sideMargin`
- `maxCenterMovementPerSecond`
- `maxScaleChangePerSecond`
- malformed time, bbox, and duplicate-time rejection
- y-bound shifting
- no-loss-fallback behavior

### Frame compositor

- normalized crop validation
- every-mask validation
- per-mask composition before final crop
- malformed mask/crop/output error paths where not already coupled to another
  mutation

### Native preview bridge

- job ID validation
- canonical analysis path
- manifest job identity
- normalized source-path construction
- actual-time minimum and maximum
- empty face-mask fail-closed branch
- pixel-space crop width and height
- mask-distance calculation separately from its comparison

### TypeScript preview wrapper

- exact job-ID regex declaration
- finite and maximum request time
- positive result height
- finite result time normalization
- public/native `renderPreviewFrame` exposure

## Scope for return

Only strengthen:

- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

Product source and all governance files remain frozen for the Worker.

