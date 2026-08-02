# T-108 Tester Packet 04 - Verify Revision 07 access control

## Role

Act as independent `Tester`. Read:

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/dispatches/T-108-revision-07.md`
- `agent_workspace/audits/T-108-revision-06-quality-gate.md`
- `agent_workspace/handoffs/T-108-worker.yaml`
- `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

Only `agent_workspace/handoffs/T-108-tester.yaml` may be changed.

## Verify

- `jobDirectory` is callable cross-file but is not public.
- Its job-ID validation and Application Support containment remain unchanged.
- Replacing its declaration with `private func jobDirectory` makes
  `manifest-checkpoint` fail.
- Comments or unrelated declarations cannot satisfy the check.
- No other product behavior changed.

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Overwrite `agent_workspace/handoffs/T-108-tester.yaml` with
`success -> quality_gate`, `failed -> worker`, or `blocked -> watchdog`.
State that Windows still does not compile Swift.

