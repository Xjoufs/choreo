# T-108 External AI Revision Packet 06

## Objective

Close the single native-preview actual-time scope bypass found by Tester 02.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/audits/T-108-tester-02-audit.md`
- `agent_workspace/handoffs/T-108-tester.yaml`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

Everything else is frozen. Do not perform Git writes.

## Required change

Add a destructive test that:

1. replaces the real `actualTimeSeconds.isFinite` guard term with `true`;
2. inserts an uncalled nested or unrelated function inside the preview closure
   containing `actualTimeSeconds.isFinite`;
3. asserts `task6-preview-bridge` fails.

Then make `hasTask6PreviewBridge` require these terms in the same actual
decoded-time `guard` condition:

- `actualTimeSeconds.isFinite`
- `actualTimeSeconds >= 0.0`
- `actualTimeSeconds <= 600.0`

Tokens in nested functions, unrelated statements, or later code must not
satisfy the check. Keep the implementation minimal and structure-scoped. Do
not alter any other accepted mutation or positive requirement.

## Verification and delivery

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Readiness must remain 22/22 with all four Task 6 IDs. Validate YAML and trailing
whitespace. Overwrite `agent_workspace/handoffs/T-108-worker.yaml`, list
exactly the three allowed files, preserve Windows/Swift/iPhone limitations,
and route successful work to `tester`.

