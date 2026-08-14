# iPhone Core Flow Recovery Report

## Outcome

The four source-level failures reported from the previous iPhone preview have targeted fixes and regression coverage:

- Video replacement preserves supported iPhone containers, clears stale analysis state, and does not report playback ready until the first frame renders.
- Native stage taps use measured window coordinates and add a dancer from an iOS-shaped touch event.
- Generated formation cards expand an inline read-only preview.
- Review counts affected formations instead of raw observations. Low-confidence and temporary-missing observations collapse to one formation-level diagnostic; identity choices are grouped by dancer and limited to valid dancers in that formation.

Raw recognition diagnostics remain persisted for technical evidence. They are no longer the primary user workload.

## Commits

- `7553130` `fix: make video readiness truthful`
- `3b52bcf` `fix: accept native stage taps`
- `73bf595` `fix: open generated formation previews`
- `4f67f34` `fix: bound formation review decisions`

Source candidate: `4f67f349300d78087a7eb5ac542bfc21598aee37` on `codex/stop-loss-consolidation`.

## Verification

Fresh checks on the committed source all exited 0:

- `npm.cmd run test:guided-workflow` (including 32 workflow/component boundaries, native touch behavior, preview disclosure, and the 46-issue review fixture)
- `npm.cmd run test:video-reference`
- `npm.cmd run test:video-playback`
- `npm.cmd run test:recognition-evaluation` (review reducer 14/14; stable dancer slots 10/10)
- `npm.cmd run test:product-boundary`
- `npm.cmd run test:ios-native-check`
- `npm.cmd run test:metro-hermes`
- `npm.cmd run typecheck`
- `git diff --check`

Tracked files were clean before the EAS attempt. Existing unrelated untracked files were preserved.

## Delivery blockers

### Expo EAS

The committed source was compressed and uploaded successfully with the iOS `preview` profile for `@wwwwwinter/choreo-stage` / `com.choreostage.app`. Credentials and the registered physical iPhone were found. Expo then rejected the build before creating a build job because the account has exhausted its Free-plan iOS builds for August 2026. The quota resets on 2026-09-01. Consequently there is no new build ID, IPA, or installation URL.

The project does not currently configure `expo-updates`, `runtimeVersion`, or a preview update channel. An OTA update cannot safely replace the missing native build without first shipping a newly configured binary.

### Chrome

Chrome was required as the auxiliary visual surface, but browser control could not connect. Diagnostics found Chrome installed while the current execution environment could not see a Chrome user-data directory, enabled extension transport, or native-host manifest. No alternate browser was substituted and no Chrome acceptance is claimed.

## Physical iPhone acceptance checklist

Run this only after a new Preview binary is available:

1. Import the original 36-second phone video and confirm an actual first frame is visible before **Start analysis** is enabled.
2. Play, pause, seek near the end, and confirm the displayed duration agrees with the video and no review time exceeds it.
3. Replace the video and confirm the previous analysis, calibration, transitions, and playback error do not survive.
4. Manually create a formation; tap three distinct stage positions and confirm exactly three dancers appear where tapped.
5. Return to Review; open and close both generated formation previews.
6. Confirm the heading reports affected formations rather than dozens of raw issues; low-confidence/missing evidence appears once per formation; identity choices only name existing dancers.
7. Resolve or accept the formation-level decisions, confirm the transition separately, then apply the formations.
8. Save, force-close, relaunch, and confirm the applied choreography and video reference restore without reopening resolved review work.

## Evidence boundary

The automated results prove TypeScript/source behavior and Windows-compatible static contracts. They do not prove AVFoundation decoding, signed-iPhone runtime behavior, native touch delivery, Apple Vision results, or the complete saved-project lifecycle on the user's device. Physical acceptance remains pending because a new installable build could not be created.
