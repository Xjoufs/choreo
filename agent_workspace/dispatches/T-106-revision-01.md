# T-106 External AI Revision Packet 01

## Objective

Complete the missing typed TypeScript bridge for the existing isolated
`ChoreoVideoFocus` Expo module without changing its Swift analysis behavior.

## Baseline and dependencies

- T-103 is complete.
- Existing video-focus domain tests and native static checks pass.
- The native package already exports `ChoreoVideoFocus` from
  `modules/choreo-video-focus/src/index.ts`.
- Audit finding: `src/native/ChoreoVideoFocus.ts`, required by T-106, is absent.
- T-107 remains `todo` / `orchestrator` until this revision passes audit.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-106.md`
- `agent_workspace/audits/T-106-migration-audit.md`
- `src/native/ChoreoPose.ts` for the repository's native-wrapper conventions
- `src/features/videoFocus/types.ts`
- `modules/choreo-video-focus/src/index.ts`

## Allowed write scope

- Create `src/native/ChoreoVideoFocus.ts`.
- Create `tests/nativeChoreoVideoFocus.test.ts`.
- Modify `package.json` only to include the new test in
  `test:video-focus`.
- Modify `scripts/check-video-focus-native.mjs` only to verify the typed wrapper.
- Modify `tests/checkVideoFocusNative.test.mjs` only to add mutation coverage
  for the new wrapper check.
- Write `agent_workspace/handoffs/T-106-worker.yaml`.

## Forbidden changes

- Do not modify any Swift file.
- Do not modify `src/native/ChoreoPose.ts`.
- Do not modify formation analysis, Formation, FormationMarker,
  ChoreographyContext, projectStorage, or `.dance` persistence.
- Do not modify T-107/T-108/T-109 product code.
- Do not edit `tasks/TASKS.yaml`, `STATE.md`, `LOG.md`, `INBOX.md`,
  `PROTOCOL.md`, workflow files, dispatch files, or audit files.
- Do not add dependencies.
- Do not commit, amend, push, reset, or revert.

## Implementation requirements

1. Export a typed native-module interface for the existing methods:
   `getCapabilities`, `analyzeVideo`, `applyTargetCorrection`, and `cancelJob`.
2. Reuse request and result types from `src/features/videoFocus/types.ts`;
   do not duplicate domain types.
3. Provide an availability check that does not throw when the native module is
   unavailable in a non-iOS or unsigned environment.
4. Validate the minimum response boundary before returning analysis or
   correction results; do not silently fabricate identifiers or review state.
5. Keep event subscription typing for `onProgress` separate from method calls.
6. Tests must cover an available module, an unavailable module, a valid
   analysis response, and a malformed response.
7. The native checker must fail when the wrapper no longer refers to
   `ChoreoVideoFocus` or omits one required operation.

## Acceptance criteria

- `src/native/ChoreoVideoFocus.ts` exists and is the typed app-facing bridge.
- The bridge can be imported during Windows tests without requiring an iOS
  runtime.
- All four existing native operations have typed boundaries.
- Malformed native results are rejected explicitly.
- ChoreoPose and formation persistence remain unchanged.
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

- These checks validate TypeScript behavior and Swift source structure only.
- Do not claim that Swift compiles or that Vision runs on Windows.
- Real iPhone behavior remains outside T-106.

## Delivery format

Write `agent_workspace/handoffs/T-106-worker.yaml`:

```yaml
task_id: T-106
node: worker
role: Worker
status: success
summary: ""
input_files_read: []
files_changed: []
evidence: []
errors: []
risks: []
next_node: tester
needs_human: false
human_question: ""
```

Return a concise summary with the exact changed files and every command's exit
result. If blocked, use `status: blocked`, `next_node: watchdog`, and record the
exact blocker.
