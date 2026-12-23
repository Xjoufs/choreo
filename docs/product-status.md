# Product Status

Updated: 2026-11-19

## Product boundary

ChoreoStage has one active milestone: ship the retained formation-analysis loop on iPhone. The app imports a fixed-camera video, runs offline native pose analysis, produces reviewable formations and transitions, supports editing, and persists the result as a `.dance` project with an external video reference.

The complete repository state before consolidation is recoverable from checkpoint commit `89d70f9`. Retired directions are not copied into an archive folder.

## Consolidation evidence

- `b684877`: removed the separate video-processing product and workflow ledger.
- `d202c25`: removed inactive browser recognition and kept native formation analysis.
- `5cbdd6d`: replaced split playback implementations with one Expo Video adapter.
- Product-boundary, playback-boundary, TypeScript, native-recognition, and iOS-readiness checks pass on Windows.
- EAS configuration resolves the iOS bundle identifier `com.choreostage.app`, internal non-simulator Vision (fallback) and Core ML development profiles (the MediaPipe profile was removed on 2026-11-19), and the existing EAS project ID.
- EAS build `832e725a-8aa1-4675-8cff-1c819765214b` finished successfully from commit `47d3d70` with the Vision profile, remote Apple signing, and the registered iPhone in its provisioning profile.
- EAS build `42e30efa-a527-448e-b8b8-9ed8b0b8fb55` finished successfully from commit `8ada1da0b205c0af5ff8f3b54676378c2dffb2d4` with the standalone internal `preview` profile, remote Apple signing, registered-iPhone provisioning, and its [EAS build/Install page](https://expo.dev/accounts/wwwwwinter/projects/choreo-stage/builds/42e30efa-a527-448e-b8b8-9ed8b0b8fb55).

The successful EAS build proves Swift compilation, archive creation, and remote signing for that commit. The signed IPA has been generated, but physical-iPhone installation and real-media behavior remain unverified; neither installation, recognition quality, memory, heat, energy, interruptions, nor physical-device persistence is proven.

## Single next milestone: T-104

Do not start another feature. Complete this evidence package instead:

1. Install a current Core ML build (`preview` or `development-coreml`, built with `modules/choreo-pose/ios/Resources/pose-960.mlpackage` present) on the registered physical iPhone. Enable Developer Mode if requested. The August preview build above predates the current analysis path and is not T-104 evidence.
2. Complete import, Core ML analysis, review, formation edit, save/share, import, video reselection, and project reopen.
3. Run the real-video evaluation cases with `coreml` and record results in `docs/native-pose-evaluation-results.json`.
4. Only if Core ML misses a threshold, build the `development` (Apple Vision fallback) profile, run the same cases with `vision-2d`, and record them too.
5. Record failures honestly; keep analysis experimental if neither engine clears the configured thresholds.

T-104 remains incomplete until those device results exist. Additional Windows checks are not a substitute.

## Verification commands

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run check:ios-native
npx.cmd expo config --type public
npx.cmd expo export --platform web --output-dir .tmp-web-export
```

`npm.cmd test` runs every test, including the layer and product-boundary checks in `tests/architecture.test.mjs` (the separate `test:*` scripts were folded into it in December 2026).
