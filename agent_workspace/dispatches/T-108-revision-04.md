# T-108 External AI Revision Packet 04

## Objective

Add the missing Task 6 readiness checks and mutation coverage, then write the
Worker handoff. All product source and bridge tests are accepted and frozen.

## Read first

- `agent_workspace/audits/T-108-revision-03-audit.md`
- `agent_workspace/dispatches/T-108-revision-03.md`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

## Forbidden changes

- Do not modify any product source or existing bridge/crop test.
- Do not modify package files, dependencies, export, audio, Photos, Files,
  routes, screens, components, UI, formation, ChoreoPose, `.dance`, task state,
  audits, or dispatch files.
- Do not perform Git write operations.

## Required checker structure

Add four structure-scoped helpers to the readiness script:

1. `hasTask6CropPlanner(focusCropPlanner)`
2. `hasTask6FrameCompositor(focusFrameCompositor)`
3. `hasTask6PreviewBridge(swiftModule)`
4. `hasTask6PreviewWrapper(wrapperSource)`

Each helper must strip comments, extract the relevant type/function body, and
test decisive implementation structure rather than unscoped whole-file
tokens.

Add four visible readiness checks with stable IDs:

- `task6-crop-planner`
- `task6-frame-compositor`
- `task6-preview-bridge`
- `task6-preview-wrapper`

The `check:video-focus-native` output must print all four labels after the
existing Task 4 checks.

## Required positive coverage

### `task6-crop-planner`

Require:

- all five exact constants;
- pixel ratio multiplied by `sourceHeight / sourceWidth`;
- fixed-size x/y bound shifts;
- malformed time/bbox/duplicate rejection;
- first-lost rejection;
- lost crop copied exactly from `prev.normalizedCrop`;
- no loss fallback to full frame or newly expanded crop.

### `task6-frame-compositor`

Require:

- positive output dimensions;
- normalized crop and every mask validated before rendering;
- top-left `y = imageHeight * (1 - y - height)` conversion;
- normalized minimum mask dimension in the required pixelation scale;
- `CIPixellate` per mask;
- cropped mask composited before final crop/scale;
- crop-origin translation before scale;
- malformed mask/crop/output errors.

### `task6-preview-bridge`

Require:

- job ID, canonical analysis path, manifest job, and normalized manifest source
  validation;
- finite, nonnegative, at-most-600 actual decoded seconds before conversion;
- `.toNearestOrAwayFromZero`;
- returned `"timeMs": actualTimeMs`;
- exact/nearest face sample selection;
- explicit mask-distance calculation and comparison;
- throw when no mask set exists or the nearest set is stale;
- preview dimensions derived in pixel space with long edge 720;
- `replaceItemAt` for existing output and no remove-then-move gap;
- required Apple imports and no force unwrap.

### `task6-preview-wrapper`

Require:

- exact job ID regex;
- request validation before native loading/call;
- local source and file analysis URI validation;
- finite/domain timestamp and aspect validation;
- local result URI;
- positive integer dimensions;
- finite/domain result time;
- native `renderPreviewFrame` exposure.

## Required mutations

In `tests/checkVideoFocusNative.test.mjs`, use the real current sources and a
replacement helper that throws when the original needle is absent.

For each of the four check IDs:

- assert the current source passes;
- comment out the complete relevant source and assert the check fails;
- mutate every decisive requirement listed in its positive-coverage section
  and assert that same check fails.

At minimum, separate mutations must cover:

- each of the five crop constants;
- normalized aspect formula;
- bound shift and exact lost hold;
- output-dimension, crop, and mask validation;
- top-left `y`, normalized mask size, `CIPixellate`, per-mask composition, and
  crop-origin translation;
- each actual-time finite/min/max guard, rounding, and returned field;
- nearest-mask distance calculation, comparison, and fail-closed branches;
- job/analysis/source validation, `720`, and `replaceItemAt`;
- wrapper job/URI/time/aspect request guards and URI/dimension/time result
  guards.

Tokens in comments or unrelated functions must not satisfy a check.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs agent_workspace/handoffs/T-108-worker.yaml
```

The readiness command output must visibly include all four Task 6 labels.

## Delivery

Create valid YAML at `agent_workspace/handoffs/T-108-worker.yaml`. It must:

- name `agent_workspace/dispatches/T-108-revision-04.md`;
- list exactly the three allowed changed files;
- record all five commands and exit codes;
- preserve the Windows/Swift/iPhone limitation;
- route to `tester`.
