# T-107 External AI Revision Packet 02

## Objective

Apply the previously missed multi-candidate ambiguity correction. This is an
implementation task, not a request to rerun the unchanged test suite.

## Required files to change

- `modules/choreo-video-focus/ios/FocusTargetTracker.swift`
- `tests/checkVideoFocusNative.test.mjs`
- `agent_workspace/handoffs/T-107-worker.yaml`

`scripts/check-video-focus-native.mjs` may change only if needed to mirror the
corrected tracker structural check.

## Forbidden changes

- Do not modify any other product, UI, render, crop, export, formation,
  persistence, ChoreoPose, dependency, task-state, or governance file.
- Do not perform Git write operations.

## Exact source correction

In `FocusTargetTracker.track`:

1. Keep the empty-candidate `targetLost` guard.
2. Delete the `plausibleCandidates.count == 1` guard entirely.
3. Assign `best = plausibleCandidates[0]`.
4. Assign
   `secondBestScore = plausibleCandidates.dropFirst().first?.totalScore ?? 0.0`.
5. Run the existing spatial, minimum-score, and ambiguity-margin guard for both
   single- and multi-candidate frames.
6. Keep the existing `identityUncertain` lost result when any gate fails.
7. Keep exact last-bbox hold and reacquisition review behavior unchanged.

The finished function must allow two candidates with a decisive score margin to
select `best`, while two close scores still return `identityUncertain`.

## Exact test correction

In `tests/checkVideoFocusNative.test.mjs`:

- Replace the positive requirement for
  `guard plausibleCandidates.count == 1` with a negative requirement forbidding
  that guard.
- Require `best` and `secondBestScore` to be assigned after the empty guard and
  before the score-margin guard.
- Require the second score to come from
  `plausibleCandidates.dropFirst().first?.totalScore`.
- Add mutations that must fail when:
  - a `count == 1` early return is reintroduced;
  - `secondBestScore` is replaced by constant zero;
  - second-candidate extraction is removed;
  - the ambiguity subtraction is reversed or removed.
- Remove the old mutation whose expected behavior says every multiple-candidate
  frame must be uncertain.

## Worker handoff correction

Replace `agent_workspace/handoffs/T-107-worker.yaml` with valid YAML that:

- lists this exact packet:
  `agent_workspace/dispatches/T-107-revision-02.md`;
- lists the actual changed files;
- does not claim “no product-code changes”;
- records each verification command and Windows/iPhone limitations.

## Required verification

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
git diff --check -- modules/choreo-video-focus/ios/FocusTargetTracker.swift tests/checkVideoFocusNative.test.mjs scripts/check-video-focus-native.mjs agent_workspace/handoffs/T-107-worker.yaml
```

## Delivery rule

Do not report completion unless the `count == 1` guard is absent from
`FocusTargetTracker.track`, the corrected mutation suite exits 0, and the
Worker handoff names this revision packet.

