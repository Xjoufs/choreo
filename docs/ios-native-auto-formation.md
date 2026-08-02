# iOS Native Auto-Formation Evaluation

## Product path

Native Studio keeps the existing post-upload flow:

1. User selects a local fixed-camera video and dancer count.
2. `ChoreoPose.analyzeVideo` runs an explicitly selected `vision-2d` or `mediapipe` detector.
3. Both detectors normalize into one observation contract.
4. `VNTrackObjectRequest` owns stable identities and emits loss/reacquisition events.
5. TypeScript creates fixed formations and transition intervals without re-guessing identity.
6. Review states remain visible while users edit, confirm, save, and reopen `.dance` projects.

No Docker service is required for this mobile path. Automatic analysis remains experimental until the ten-video and physical-device evidence gates pass.

## Native build requirement

`ChoreoPose` is a local Expo native module at `modules/choreo-pose`, so Expo Go cannot run it. Build iOS with EAS:

```powershell
npm.cmd install
npx eas build --platform ios --profile development
```

MediaPipe additionally requires:

```text
modules/choreo-pose/ios/Resources/pose_landmarker_lite.task
```

## Request contract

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

## Local mock analysis

Use the mock only to validate UI and persistence plumbing without Apple signing:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

The mock still passes through the real TypeScript formation, reducer, timeline, and `.dance` path. It is not recognition-quality evidence.

## Legacy Web path

`services/recognition-service` remains an experimental regression adapter. Expose it only with `EXPO_PUBLIC_CHOREO_EXPERIMENTAL_WEB_CV=1`.
