# T-106 External AI Revision Packet 02

## Objective

Correct the typed bridge contract and add meaningful available-module,
normalization, event, and mutation tests without changing Swift or expanding
T-106 scope.

## Baseline and dependencies

- T-106 revision 01 created the app-facing wrapper.
- Independent audit found a real `cancelJob` request mismatch and missing
  required test/event/checker coverage.
- Existing commands currently exit 0, but their coverage is insufficient.
- T-107 remains `todo` / `orchestrator`.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-106.md`
- `agent_workspace/dispatches/T-106-revision-01.md`
- `agent_workspace/audits/T-106-revision-01-audit.md`
- `src/native/ChoreoVideoFocus.ts`
- `tests/nativeChoreoVideoFocus.test.ts`
- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- Modify `src/native/ChoreoVideoFocus.ts`.
- Modify `tests/nativeChoreoVideoFocus.test.ts`.
- Modify `scripts/check-video-focus-native.mjs`.
- Modify `tests/checkVideoFocusNative.test.mjs`.
- Modify `package.json` only if the existing test command needs a mechanical
  source/test-list correction.
- Replace `agent_workspace/handoffs/T-106-worker.yaml` with the new truthful
  Worker handoff.

## Forbidden changes

- Do not modify Swift files.
- Do not modify ChoreoPose, formation analysis, persistence, `.dance`, or
  T-107/T-108/T-109 product files.
- Do not modify task-state or protocol governance files.
- Do not add dependencies.
- Do not commit, push, reset, revert, or reformat unrelated code.

## Required corrections

1. Make the TypeScript native interface and call match Swift exactly:
   `cancelJob({ jobId: string })`.
2. Expose a typed app-facing subscription for `onProgress` with a removable
   subscription; keep event subscription separate from operation methods.
3. Add a test seam that can supply an available fake native module on Windows
   without changing runtime behavior.
4. Test all of these paths against the available fake:
   - `getCapabilities`;
   - valid `analyzeVideo` response;
   - valid `applyTargetCorrection` response;
   - `cancelJob` receives exactly `{ jobId }`;
   - `onProgress` listener registration and removal;
   - malformed required identifiers;
   - missing or non-array `reviewIntervals`;
   - invalid review reason;
   - non-boolean `resolved` and `mandatory`;
   - non-finite required numbers.
5. Keep the unavailable-module test.
6. Do not cast an arbitrary review reason into the domain union.
7. Do not use `Boolean(value)` for native boolean fields. Require actual
   booleans.
8. Do not silently replace missing malformed review state with an empty array.
9. Extend the source checker so the wrapper check requires:
   `getCapabilities`, `analyzeVideo`, `applyTargetCorrection`, `cancelJob`,
   `onProgress`, and the `ChoreoVideoFocus` module name.
10. Add one mutation test for removing or renaming each required wrapper
    operation and the progress subscription. Each mutation must fail the
    wrapper check for the intended reason.

## Acceptance criteria

- The TypeScript and Swift `cancelJob` request shapes agree.
- Available and unavailable module paths are both executed by tests.
- Valid analysis and correction results normalize successfully.
- Malformed identity, number, reason, review-array, and boolean fields reject.
- A typed progress listener can be registered and removed.
- Removing any required wrapper operation makes the static checker fail.
- All required commands exit 0.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- src/native/ChoreoVideoFocus.ts tests/nativeChoreoVideoFocus.test.ts scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs package.json agent_workspace/handoffs/T-106-worker.yaml
```

## Evidence limitations

- Windows validates TypeScript and source contracts only.
- Do not claim Swift compilation, Vision runtime behavior, or iPhone execution.

## Delivery format

Update `agent_workspace/handoffs/T-106-worker.yaml` with:

- exact changed files;
- each command and exit result;
- the names of all available-module and malformed-response cases executed;
- remaining Windows/iOS limitations.

Use `status: success`, `next_node: tester` only if every required check and case
passes. Otherwise use `status: blocked`, `next_node: watchdog` and report the
exact blocker.

