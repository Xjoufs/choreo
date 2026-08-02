# T-108 External AI Revision Packet 03

## Objective

Complete only the missing bridge tests, Task 6 readiness checks, mutation
coverage, and Worker handoff. Product source is accepted and must not change.

## Read first

- `agent_workspace/dispatches/T-108-revision-02.md`
- `agent_workspace/audits/T-108-revision-02-audit.md`
- `tests/nativeChoreoVideoFocus.test.ts`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `tests/nativeChoreoVideoFocus.test.ts`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

## Forbidden changes

- Do not modify any TypeScript or Swift product source.
- Do not modify package files, dependencies, crop tests, export, audio, Photos,
  Files, routes, screens, components, UI, formation, ChoreoPose, `.dance`,
  task state, audits, or dispatch files.
- Do not perform Git write operations.

## Required bridge-test corrections

1. Replace the existing negative-result-time acceptance block with an
   `assertRejects` case.
2. Add invalid request cases for:
   - empty and `../bad` job IDs;
   - remote source URI;
   - remote analysis URI;
   - negative, non-finite, and above-domain timestamps;
   - invalid aspect ratio.
3. For every invalid request, use a fake native method that increments a call
   counter and assert the counter remains zero.
4. Add malformed response cases for:
   - empty and remote URI;
   - zero, negative, fractional, NaN, or infinite dimensions;
   - negative, non-finite, or above-domain actual time.
5. Retain valid request exact-object forwarding and unavailable-module tests.

## Required Task 6 readiness checks

Extend `evaluateVideoFocusNativeReadiness` with structure-scoped checks that
actually consume `focusCropPlanner`, `focusFrameCompositor`, `swiftModule`, and
`wrapperSource`. The formatted command output must visibly include separate
Task 6 results covering:

- exact crop constants and pixel-space ratio conversion;
- fixed-size bound shifting and exact lost-history hold;
- crop/mask/output-dimension fail-closed validation;
- top-left-to-Core-Image conversion;
- normalized pixelation scale and per-mask compositing before crop/scale;
- crop-origin translation before scaling;
- actual decoded time finite/domain validation, deterministic conversion, and
  returned `actualTimeMs`;
- bounded nearest mask selection and stale-mask rejection;
- job ID, canonical analysis path, and manifest source identity validation;
- Apple imports, no force unwrap, preview long edge 720, and atomic replacement;
- native plus TypeScript preview exposure and boundary validation.

Checks must inspect function/type bodies after comments are stripped. A token
in a comment or unrelated function must not satisfy a check.

## Required mutation coverage

For every behavior listed above:

- start from the real current source fixture;
- use a replacement helper that fails if its original needle is absent;
- mutate or remove the decisive behavior;
- assert only the intended readiness check becomes false.

At minimum include mutations for:

- every exact crop constant;
- normalized ratio formula;
- lost crop copied from previous crop;
- malformed mask and output-dimension guards;
- top-left `y` conversion;
- normalized mask size and `CIPixellate`;
- per-mask composition order;
- crop-origin translation;
- each actual-time finite/min/max guard, rounding, and returned field;
- mask distance calculation, bound comparison, and throw branch;
- job/source/analysis validation;
- `720`;
- `replaceItemAt`;
- TypeScript job/URI/time/aspect and response validation.

Comment out each complete Task 6 source fixture and assert the corresponding
check fails.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- tests/nativeChoreoVideoFocus.test.ts scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs agent_workspace/handoffs/T-108-worker.yaml
```

## Delivery

Create valid YAML at `agent_workspace/handoffs/T-108-worker.yaml`. It must:

- name `agent_workspace/dispatches/T-108-revision-03.md`;
- list exactly the four allowed files that changed;
- record all five verification commands and exit codes;
- state that Swift was not compiled on Windows;
- route to `tester`.

Do not report completion while any command exits nonzero or the readiness
output lacks explicit Task 6 checks.
