# iOS Native Auto-Formation

## Live Activities and iPad scanning

The iOS app reports a phase and a measured scan percentage to ActivityKit. The lock screen and Dynamic Island receive no project name, video URI, frame, or dancer identity. Waiting for labels, scanning, returning from the background, cancellation, interruption and completion are separate states. A stale activity asks the user to reopen the app. It does not claim the scan is still advancing. Playback continues to pause on backgrounding.

`plugins/withRecognitionActivity.js` adds the `ChoreoRecognition` WidgetKit target and its dependency to the generated Xcode project. Keep the extension identifier under the host bundle identifier in `app.json` and sign both targets with matching distribution certificates and separate profiles. Verify the embedded extension and build number on the uploaded build. The Expo project-template test exercises the target graph. Xcode compilation and on-device behavior require separate checks.

On iPad only, a new Core ML scan can compare a few decoded frames with the same model on CPU. The first multi-person result on the default backend rules out fallback. The CPU path requires repeated, confident, spatially distinct detections on the same images. A failed comparison leaves the normal path available. See [the detection rules](algorithms/1-detection.md).

The one home for the native side: what the module does, its engines, how it is built, and how the engine is judged. The delivery gate itself (T-104) is in [product-status.md](product-status.md). Model origin and licence are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## What is native and what is not

`import -> native per-frame detection -> naming -> offline identity in TypeScript -> formations/transitions -> review -> edit/confirm -> save/export -> reopen`

- `ChoreoPose` is a local Expo native module in `modules/choreo-pose`. It is unavailable in Expo Go and in the Windows browser preview.
- Native code only detects people. `ChoreoPose.detectVideo` runs the pose engine over the whole video at a fixed sampling rate and returns every person box above the score floor, with foot point, leg keypoints and a colour descriptor per box. The rate and score floors are constants in `VideoDetectionExporter.swift`, checked by `scripts/check-ios-native.mjs`.
- Who is who across frames is decided in TypeScript from the user's namings (`src/cv/identity/`, `src/cv/identityAnalysis.ts`), never by a native tracker.
- How many moments the user names is `initialAnchorCount` at first and `maxNamingsFor` in total, both in `src/cv/anchorChoice.ts`. The largest cast is `MAX_EXPECTED_PEOPLE`; 9 or more people is unverified on device.
- The first analysis of a project that has no formations yet is written straight into the project and the score opens (`AnalysisCompletion.applied`). Any later analysis is a preview that replaces the formations only when the user applies it. Undo and redo restore formations, transitions and analysis metadata together.

## Request and response boundary

```ts
ChoreoPose.detectVideo({ uri, engine: "coreml" }); // or the "vision-2d" fallback
ChoreoPose.extractVideoFrame({ uri, time, maxDimension: 1280 }); // the frame shown for naming
```

Both engines return the same normalized contract. Each frame carries rows `[x1, y1, x2, y2, score, footX, footY, descriptorIndex]` at `detectionFps`. Descriptors come as one base64 UInt16 block (3 body regions × 136 colour bins per row). `src/native/videoDetection.ts` parses both.

## Engines

`NativePoseEngine` is `coreml | vision-2d`, chosen at build time by `EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE` (see `eas.json`).

- `coreml` is the production default. It needs `pose-960.mlpackage` in `modules/choreo-pose/ios/Resources/`, which is not tracked in git; `scripts/check-coreml-model.mjs` (run as `eas-build-pre-install`) checks its bytes and SHA-256 against `modules/choreo-pose/ios/pose-960.manifest.json` before every build. When the compiled model is missing from the bundle the engine fails with an explicit error; it does not fall back to Vision on its own.
- `vision-2d` (Apple Vision) is the fallback: no bundled model, used only if Core ML misses the evaluation thresholds.

## Builds

```powershell
npx.cmd eas-cli build --platform ios --profile development-coreml # Metro development client, coreml
npx.cmd eas-cli build --platform ios --profile development        # Metro development client, vision-2d
npx.cmd eas-cli build --platform ios --profile preview            # standalone, coreml, ad hoc
npx.cmd eas-cli build --platform ios --profile production         # TestFlight / App Store, coreml
```

`.github/workflows/ios-dev-build.yml` runs the same profiles on a GitHub macOS machine when an `ios-dev-*`, `ios-preview-*` or `ios-testflight-*` tag is pushed.

An internal build installs only on iPhones in its ad hoc provisioning profile: open its EAS build page on the registered iPhone, click **Install**, and enable Developer Mode when iOS asks. `preview` runs without Metro or a connected computer; it is not a TestFlight or App Store release.

## Windows preview

Use mock native output only to inspect shared UI and data plumbing:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

Mock output is not recognition-quality, Swift-runtime, signing, or physical-device evidence.

## Engine evaluation

The repository stores manifests and aggregate results, not raw videos or detailed annotations:

- `docs/native-pose-evaluation-config.json`: ten-case manifest and acceptance thresholds.
- `docs/native-pose-evaluation-results.json`: device-run records and engine decision.
- `docs/native-pose-pre-evaluation-config.json`: preliminary supplied-asset inventory.
- `docs/native-pose-pre-evaluation-worklist.csv`: annotation worklist.

The decision is Core ML first (`selectNativePoseEngine` in `tools/evaluation/nativePoseEvaluation.ts`):

1. Core ML needs complete results for every configured case. If it meets every threshold (identity switches, missed-people rate, foot-point error, review rate), it is selected.
2. Only if Core ML misses a threshold are Apple Vision results needed; Vision is selected if it meets every threshold.
3. Otherwise analysis remains experimental.

There is no composite score. Processing time, peak memory and energy impact are recorded for every engine but are not thresholds.

References: [Core ML](https://developer.apple.com/documentation/coreml), [Apple Vision 2D body pose](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest), [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/), [EAS Build](https://docs.expo.dev/build/introduction/).
