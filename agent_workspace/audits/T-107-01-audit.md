# T-107 Task Packet 01 Audit

Verdict: rejected

## Findings

### P1 - Multi-candidate identity selection never uses the ambiguity margin

`FocusTargetTracker.track` sorts plausible candidates, but immediately requires
`plausibleCandidates.count == 1`. Any frame with two plausible bodies returns
`identityUncertain` before `best`, `secondBestScore`, and
`best.totalScore - secondBestScore >= ambiguityMargin` are evaluated.

Consequences:

- a clear best candidate can never be accepted when another plausible dancer is
  present;
- `secondBestScore` is always zero on the reachable success path;
- the advertised best-versus-second-best ambiguity gate is effectively dead;
- crossing scenes create unnecessary loss/review even when continuity evidence
  is decisive.

This directly violates T-107 requirement 6.

### P1 - The mutation suite enforces the defective branch

`tests/checkVideoFocusNative.test.mjs` requires the
`plausibleCandidates.count == 1` guard and treats removing it as a failure with
the message that multiple plausible candidates must always remain uncertain.

The Worker report's claim that the existing implementation satisfies all 18
requirements is therefore contradicted by both the source and its checker.

### P2 - Worker handoff references a nonexistent dispatch path

The handoff lists
`agent_workspace/dispatches/T-107-task-packet-01.md`, but the canonical packet
is `agent_workspace/dispatches/T-107-01.md`.

## Scope check

- The Worker reported no product-code change.
- No forbidden T-108, formation, ChoreoPose, persistence, MediaPipe, cloud, or
  UI change was found in the T-107 handoff.
- The handoff itself parses as valid YAML.

## Acceptance check

- Passed by current static evidence: same-frame Vision body and face detection,
  top-left coordinates, tap-contained initial selection, bidirectional
  sampling, exact lost-bbox hold, mandatory review reasons, privacy mask
  expansion, local correction boundaries, checkpointing, and cancellation
  boundaries.
- Failed: a clear best among multiple plausible candidates cannot pass the
  identity ambiguity gate.
- Failed: the negative test suite preserves rather than rejects that defect.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| parse `T-107-worker.yaml` with `js-yaml` | 0 | pass |
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | pass, but codifies the defect |
| `npm.cmd run check:video-focus-native` | 0 | pass |
| `npm.cmd run typecheck` | 0 | pass |
| scoped `git diff --check` | 0 | pass |

## Evidence limitations

- Windows cannot execute the Swift tracker.
- Green static checks do not establish correctness when their expected source
  pattern is itself wrong.
- Real crossing behavior remains unverified until signed-iPhone testing.

## Required revision

Implement only `agent_workspace/dispatches/T-107-revision-01.md`.

## Next route

`rejected -> worker`

