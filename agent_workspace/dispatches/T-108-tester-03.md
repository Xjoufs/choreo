# T-108 Tester Packet 03 - Verify Revision 06 scope fix

## Role

Act as independent `Tester`. Read:

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/dispatches/T-108-revision-06.md`
- `agent_workspace/audits/T-108-tester-02-audit.md`
- `agent_workspace/handoffs/T-108-worker.yaml`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

Only `agent_workspace/handoffs/T-108-tester.yaml` may be changed.

## Verify

- Reproduce the Tester 02 decoy and confirm `task6-preview-bridge` now fails.
- Confirm the positive source passes.
- Confirm finite, minimum, and maximum actual decoded-time terms must occur in
  the same real guard between declaration and conversion.
- Confirm tokens in nested functions cannot satisfy that guard.
- Ensure all earlier Task 6 mutations remain present.

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Require 22/22 readiness and all four Task 6 IDs.

Overwrite `agent_workspace/handoffs/T-108-tester.yaml` with:

- `success -> quality_gate` if all checks pass;
- `failed -> worker` for a reproducible defect;
- `blocked -> watchdog` for a real environment blocker.

Preserve the Windows/Swift/iPhone evidence boundary.

