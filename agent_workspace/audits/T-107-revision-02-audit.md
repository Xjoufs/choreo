# T-107 Revision 02 Audit

Verdict: rejected

## Findings

### P1 - Required negative mutation coverage remains incomplete

The tracker source now correctly allows multiple plausible candidates to reach
the best/second-best score-margin gate. However, the revision packet also
required the checker to fail when:

- a `count == 1` early return is reintroduced;
- `secondBestScore` is hardcoded to zero;
- second-candidate extraction is removed;
- the score subtraction is reversed.

The updated suite adds only one mutation that removes the ambiguity-margin
expression. The positive checker forbids `count == 1`, but it does not require
the exact second-candidate extraction or its ordering before the margin guard.
The other required mutations are absent.

As written, a future change can hardcode `secondBestScore = 0.0` while retaining
the expected margin tokens and still satisfy the checker.

### P2 - Worker handoff still references the wrong task packet

The handoff lists the nonexistent
`agent_workspace/dispatches/T-107-task-packet-01.md` instead of the executed
revision packet.

## Technical finding closure

The product-source defect is fixed:

- the unconditional `count == 1` guard is gone;
- empty candidates still produce `targetLost`;
- best and second-best scores now reach the spatial, minimum-score, and margin
  guard;
- lost-bbox and reacquisition behavior remain unchanged.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| parse `T-107-worker.yaml` | 0 | pass |
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | pass, required mutations incomplete |
| `npm.cmd run check:video-focus-native` | 0 | pass |
| `npm.cmd run typecheck` | 0 | pass |
| scoped `git diff --check` | 0 | pass |

## Evidence limitations

- Windows cannot execute Swift.
- Corrected source structure still needs the requested regression guard before
  Quality Gate approval.

## Required revision

Implement only `agent_workspace/dispatches/T-107-revision-03.md`.

## Next route

`rejected -> worker`

