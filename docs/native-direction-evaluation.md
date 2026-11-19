# Native Direction Evaluation

## Current decision

On-device iOS analysis is the only active recognition direction. The Core ML engine (`coreml`, the in-house `pose-960` model) is the production default. Apple Vision 2D (`vision-2d`) is the fallback: it needs no bundled model and is used only if Core ML misses the T-104 thresholds. MediaPipe was removed on 2026-11-19.

The target flow is:

`import -> native per-frame detection -> naming (role numbers) -> offline identity in TypeScript -> formations/transitions -> review -> edit/confirm -> save/export -> reopen`

## Implemented boundary

- `NativePoseEngine` is `coreml | vision-2d`.
- Native code only detects people: `detectVideo` samples the video (10 Hz, detection score floor 0.3) and returns per-frame bboxes, foot points and keypoints in one normalized contract for both engines. `extractVideoFrame` supplies stills for naming.
- Identity is assigned offline in TypeScript (`src/cv/identity/*`, `src/cv/identityAnalysis.ts`) from the user's role-number naming, not by a native tracker.
- Formation editing, calibration, transitions, undo/redo, and `.dance` persistence share the same analysis result. Uncertain formations and transitions carry `needsReview` for the user to confirm.

The Core ML engine fails with an explicit error when `pose-960.mlmodelc` is missing from the resource bundle; it does not fall back to Vision on its own. The engine is chosen at build time by `EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE` (see `eas.json`).

## Evaluation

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

## T-104 completion gate

T-104 is complete only when a signed Core ML build runs on a physical iPhone, Core ML (and, if it misses a threshold, Apple Vision) has real-video evidence, and the retained product flow succeeds through project reopen. Windows checks and mock output cannot close this gate.

## Primary references

- [Core ML](https://developer.apple.com/documentation/coreml)
- [Apple Vision 2D body pose](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest)
