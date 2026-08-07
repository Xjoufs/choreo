# iOS Native Auto-Formation

## Operator flow

1. Import a fixed-camera dance video on iPhone.
2. Enter an expected dancer count from 1 through 8.
3. Run `ChoreoPose.analyzeVideo` with `vision-2d` or `mediapipe`.
4. Review identity breaks, low-confidence tracks, generated formations, and transitions.
5. Edit and confirm the timeline.
6. Save or share a `.dance` project, then reselect the external source video when reopening it on another device.

The native module owns detection and cross-frame identity tracking. TypeScript consumes stable `trackId` values and converts them into editable formation and transition records.

## Development build

`ChoreoPose` is a local Expo native module in `modules/choreo-pose`. It is unavailable in Expo Go and in the Windows browser preview.

The two development profiles embed their engine choice on the remote builder:

```powershell
npx.cmd eas-cli build --platform ios --profile development           # vision-2d
npx.cmd eas-cli build --platform ios --profile development-mediapipe # mediapipe
```

The MediaPipe engine also requires this bundled model:

```text
modules/choreo-pose/ios/Resources/pose_landmarker_lite.task
```

## Request and response boundary

```ts
ChoreoPose.analyzeVideo({
  uri,
  engine: "vision-2d", // or "mediapipe"
  expectedPeople,
  sampleFps: 1,
  maxFormations: 16,
  minStableSeconds: 1.5,
});
```

Every returned person includes `trackId`, `trackingState`, `identityConfidence`, bbox corners, `footPoint`, keypoint `score`, and `needsReview`. Frames include `identityBreaks` and `needsReview`.

Generated analysis is a preview. Applying it replaces the active formation set only after an explicit user action; undo and redo restore formations, markers, transitions, and analysis metadata together.

## Windows preview

Use mock native output only to inspect shared UI and data plumbing:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

Mock output is not recognition-quality, Swift-runtime, signing, or physical-device evidence.

## Device acceptance

T-104 remains open until both engines have paired real-video results and the signed app completes the full import-to-reopen workflow on a physical iPhone. Record engine results in `docs/native-pose-evaluation-results.json` and follow the thresholds in `docs/native-pose-evaluation-config.json`.
