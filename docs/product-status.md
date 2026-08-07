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
- EAS build `832e725a-8aa1-4675-8cff-1c819765214b` finished successfully from commit `47d3d70` with the Vision profile, remote Apple signing, and the registered iPhone in its provisioning profile.
- EAS build `42e30efa-a527-448e-b8b8-9ed8b0b8fb55` finished successfully from commit `8ada1da0b205c0af5ff8f3b54676378c2dffb2d4` with the standalone internal `preview` profile, remote Apple signing, registered-iPhone provisioning, and [IPA installation link](https://expo.dev/artifacts/eas/2s2Rt2tU2-3l2m1_Bb8tmBKJsrMAGhdE4zEC0yA2_Iw.ipa).

The successful EAS build proves Swift compilation, archive creation, and remote signing for that commit. It does not prove installation, real-media playback, recognition quality, memory, heat, energy, interruptions, or physical-device persistence.

## Single next milestone: T-104

Do not start another feature. Complete this evidence package instead:

1. Request the signed Vision `preview` profile build with `npx.cmd eas-cli build --platform ios --profile preview`; after it is available, install it on the registered physical iPhone and enable Developer Mode if requested.
2. Complete import, Vision analysis, review, formation edit, save/share, import, video reselection, and project reopen.
3. Build the `development-mediapipe` profile, then run the paired real-video evaluation cases and record results in `docs/native-pose-evaluation-results.json`.
4. Record failures honestly; keep analysis experimental if neither engine clears the configured thresholds.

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
npx.cmd expo export --platform web --output-dir .tmp-web-export
```
