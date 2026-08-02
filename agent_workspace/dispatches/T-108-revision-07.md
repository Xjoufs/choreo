# T-108 External AI Revision Packet 07

## Objective

Fix the cross-file Swift access-control failure found by Quality Gate and add
the missing regression guard.

## Read first

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/audits/T-108-revision-06-quality-gate.md`
- `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Allowed write scope

- `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-108-worker.yaml`

Everything else is frozen. Do not perform Git writes.

## Required change

1. Change only the access level of `FocusManifestStore.jobDirectory` so
   `ChoreoVideoFocusModule.swift` can call it from another file. Keep it
   internal to the module; do not make it `public`.
2. Preserve its safe job-ID validation and Application Support
   `video-focus/<jobId>` path construction.
3. Strengthen the structure-scoped manifest readiness check to reject
   `private func jobDirectory`.
4. Add a `replaceRequired` destructive mutation that changes the accepted
   declaration back to `private func jobDirectory` and asserts the relevant
   readiness check fails.
5. Tokens in comments must not satisfy the check.

## Verification

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Also validate the Worker YAML and trailing whitespace in the four allowed
files. State explicitly that Windows still did not compile Swift.

## Delivery

Overwrite `agent_workspace/handoffs/T-108-worker.yaml`, list exactly the four
allowed changed files, and route successful work to `tester`.

