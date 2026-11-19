# iOS Native Auto-Formation

## Operator flow

1. Import a fixed-camera dance video on iPhone.
2. Enter how many dancers to number (1 through 15; 9 or more is unverified on device, see `MAX_EXPECTED_PEOPLE`).
3. `ChoreoPose.detectVideo` runs the pose engine over the whole video at 10 Hz and returns every person box with score ≥ 0.3, plus a colour descriptor per box.
4. Name every dancer on up to three clear moments. The offline identity stage in TypeScript (`src/cv/identity/`, `src/cv/identityAnalysis.ts`) links short tracks and assigns the numbers.
5. Review generated formations and transitions, swap numbers where they are wrong, edit and confirm.
6. Save or share a `.dance` project, then reselect the external source video when reopening it on another device.

The native module only detects. Who is who across frames is decided in TypeScript after the namings; the earlier native first-frame selection and tracking path (`analyzeVideo`) was removed in 2026-11.

## Development build

`ChoreoPose` is a local Expo native module in `modules/choreo-pose`. It is unavailable in Expo Go and in the Windows browser preview.

The two development profiles embed their engine choice on the remote builder:

```powershell
npx.cmd eas-cli build --platform ios --profile development-coreml # coreml (production engine)
npx.cmd eas-cli build --platform ios --profile development        # vision-2d (fallback)
```

The Core ML engine requires this model, which is not tracked in git; `scripts/check-coreml-model.mjs` (`eas-build-pre-install`) verifies it before every build:

```text
modules/choreo-pose/ios/Resources/pose-960.mlpackage
```

## Request and response boundary

```ts
ChoreoPose.detectVideo({ uri, engine: "coreml" }); // or the "vision-2d" fallback
ChoreoPose.extractVideoFrame({ uri, time, maxDimension: 1280 }); // the frame shown for naming
```

Each frame carries rows `[x1, y1, x2, y2, score, footX, footY, descriptorIndex]` at `detectionFps` (10). Descriptors come as one base64 UInt16 block (3 body regions × 136 colour bins per row). `src/native/videoDetection.ts` parses both.

Generated analysis is a preview. Applying it replaces the active formation set only after an explicit user action; undo and redo restore formations, markers, transitions, and analysis metadata together.

## Windows preview

Use mock native output only to inspect shared UI and data plumbing:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

Mock output is not recognition-quality, Swift-runtime, signing, or physical-device evidence.

## Device acceptance

T-104 remains open until Core ML has real-video results (plus Apple Vision results if Core ML misses a threshold) and the signed app completes the full import-to-reopen workflow on a physical iPhone. Record engine results in `docs/native-pose-evaluation-results.json` and follow the thresholds in `docs/native-pose-evaluation-config.json`.
