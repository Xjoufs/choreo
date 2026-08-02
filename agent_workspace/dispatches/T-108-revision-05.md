# T-108 External AI Revision Packet 05

## Objective

Complete the destructive mutation matrix rejected by the independent Tester.
Do not change accepted product behavior.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/dispatches/T-108-revision-04.md`
- `agent_workspace/dispatches/T-108-tester-01.md`
- `agent_workspace/audits/T-108-tester-01-audit.md`
- `agent_workspace/handoffs/T-108-tester.yaml`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

## Frozen files and behavior

- Do not modify Swift product source, TypeScript product source, existing
  video-focus domain/bridge tests, package files, routes, UI, formation code,
  exports, audio, Photos, Files, or governance files.
- Do not weaken, delete, skip, or consolidate an existing mutation merely to
  make the suite pass.
- Do not perform Git write operations.

## Required work

Use `replaceRequired` or an equivalent helper that fails if the accepted source
needle is absent. Add a separate mutation for every missing case listed in
`audits/T-108-tester-01-audit.md`.

At minimum, the final Task 6 mutation matrix must independently break and
reject:

### Crop planner

- each of all five constants;
- normalized aspect formula;
- both x and y fixed-size bound shifts, including `smoothCrop`;
- invalid time, invalid bbox, duplicate/out-of-order time;
- first lost sample;
- exact `prev.normalizedCrop` hold;
- the no-new-crop/no-full-frame loss branch.

### Frame compositor

- positive output dimensions;
- normalized crop validation;
- every-mask validation;
- top-left/Core Image y conversion;
- normalized mask dimension in pixelation scale;
- `CIPixellate`;
- cropped mask composition before final crop;
- crop-origin translation;
- malformed mask, crop, and output error paths.

### Native preview bridge

- job ID validation;
- canonical analysis path;
- manifest job identity;
- symlink/standardized source normalization and equality;
- actual decoded-time finite, minimum, and maximum guards separately;
- deterministic rounding and returned actual time;
- nearest-mask distance calculation and comparison separately;
- empty mask-set and stale-mask fail-closed branches separately;
- pixel-space crop width and height;
- 720 long-edge limit;
- atomic `replaceItemAt` with no prior removal;
- native `renderPreviewFrame` exposure and required imports/no-force-unwrap if
  those are part of the positive checker.

### TypeScript preview wrapper

- exact job-ID regex declaration and its use;
- request validation before native loading;
- source URI and analysis URI independently;
- finite, minimum, and maximum request time separately;
- aspect allowlist;
- result local URI;
- positive integer width and height separately;
- finite, minimum, and maximum result time;
- exported wrapper and native `mod.renderPreviewFrame(request)` call.

If a new mutation currently passes, strengthen only the corresponding
structure-scoped readiness helper. Do not add whole-file token checks.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Also verify:

- readiness visibly reports all four Task 6 IDs and 22/22 total checks;
- `T-108-worker.yaml` parses as YAML;
- no trailing whitespace exists in the three allowed files.

## Delivery

Overwrite `agent_workspace/handoffs/T-108-worker.yaml` with a truthful Revision
05 handoff. It must list exactly the three allowed changed files, include every
command with its real exit code, retain Windows/Swift/iPhone limitations, and
route `status: success` to `next_node: tester`.

