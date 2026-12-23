# Product Status

## Product boundary

ChoreoStage has one active milestone: ship the retained formation-analysis loop on iPhone. The app imports a fixed-camera video, runs offline native pose analysis, produces reviewable formations and transitions, supports editing, and persists the result as a `.dance` project with an external video reference.

Retired directions (the separate focused-video product, browser recognition, MediaPipe) are not copied into an archive folder; they are recoverable from git.

## Open milestone: T-104, physical-iPhone evidence

T-104 is complete only when all of this exists for a current signed build (`preview` or `development-coreml`):

1. The build is installed on the registered physical iPhone. A build from before the `detectVideo` path (August 2026 and earlier) is not evidence.
2. Import, Core ML analysis, review, formation edit, save/share, import, video reselection, and project reopen succeed on that phone.
3. The real-video evaluation cases have run with `coreml` and are recorded in `docs/native-pose-evaluation-results.json`. Only if Core ML misses a threshold, the same cases have also run with `vision-2d` (`development` profile). The cases, thresholds and decision rule are in [ios-native-auto-formation.md](ios-native-auto-formation.md#engine-evaluation).
4. Failures are recorded honestly; analysis stays experimental if neither engine clears the thresholds.

A successful EAS build proves Swift compilation, archive creation and signing for its commit. Windows checks and mock output cannot close this gate. What has been tried on real devices so far is in the [verification log](development-workflow.html#latest).
