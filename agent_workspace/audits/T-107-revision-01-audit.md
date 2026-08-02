# T-107 Revision 01 Audit

Verdict: rejected

## Findings

### P1 - No requested correction was applied

`FocusTargetTracker.swift` still contains:

```swift
guard plausibleCandidates.count == 1 else {
  return lostResult(timeMs: timeMs, reason: .identityUncertain)
}
```

The best/second-best score comparison remains unreachable whenever more than one
plausible body exists.

### P1 - The mutation suite still requires the rejected behavior

`tests/checkVideoFocusNative.test.mjs` still requires the `count == 1` guard and
still labels its removal as a failure. None of the checker corrections from
`T-107-revision-01.md` were applied.

### P2 - Worker handoff was not updated for the revision

The handoff still says no product-code changes were needed and still references
the nonexistent original path
`agent_workspace/dispatches/T-107-task-packet-01.md`. It does not mention or
evidence `agent_workspace/dispatches/T-107-revision-01.md`.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | pass, still enforces rejected guard |
| `npm.cmd run check:video-focus-native` | 0 | pass |
| `npm.cmd run typecheck` | 0 | pass |

## Evidence limitations

- The source defect is unchanged despite green checks.
- Windows cannot execute Swift; real crossing behavior remains unverified.

## Required revision

Implement `agent_workspace/dispatches/T-107-revision-02.md`. Do not return the
old handoff without applying and evidencing the requested source and test
changes.

## Next route

`rejected -> worker`

