# Product Status

Updated: 2026-08-07

## Product boundary

ChoreoStage has one active milestone: ship the retained formation-analysis loop on iPhone. The app imports a fixed-camera video, runs offline native pose analysis, produces reviewable formations and transitions, supports editing, and persists the result as a `.dance` project with an external video reference.

The complete repository state before consolidation is recoverable from checkpoint commit `89d70f9`. Retired directions are not copied into an archive folder.

## Consolidation evidence

- `b684877`: removed the separate video-processing product and workflow ledger.
- `d202c25`: removed inactive browser recognition and kept native formation analysis.
- `5cbdd6d`: replaced split playback implementations with one Expo Video adapter.
- Product-boundary, playback-boundary, TypeScript, native-recognition, and iOS-readiness checks pass on Windows.
- EAS configuration resolves the iOS bundle identifier `com.choreostage.app`, internal non-simulator Vision/MediaPipe development profiles, and the existing EAS project ID.

These facts establish repository readiness only. They do not prove Swift compilation, Apple signing, installation, real-media playback, recognition quality, memory, heat, energy, interruptions, or physical-device persistence.

## Single next milestone: T-104

Do not start another feature. Complete this evidence package instead:

1. Confirm an Apple Developer signing path and register the target iPhone UDID.
2. Build and install the `development` EAS profile on that physical iPhone.
3. Run the paired Vision 2D and MediaPipe evaluation cases and record results in `docs/native-pose-evaluation-results.json`.
4. On the same signed build, complete import, analysis, review, formation edit, save/share, import, video reselection, and project reopen.
5. Record failures honestly; keep analysis experimental if neither engine clears the configured thresholds.

T-104 remains incomplete until those device results exist. Additional Windows checks are not a substitute.

## Verification commands

```powershell
npm.cmd run test:product-boundary
npm.cmd run test:video-playback
npm.cmd run typecheck
npm.cmd run test:recognition-evaluation
npm.cmd run test:native-evaluation-config
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npx.cmd expo config --type public
```
