# Native Direction Evaluation

## Current decision

On-device iOS analysis is the only active recognition direction. Apple Vision 2D and MediaPipe iOS share one normalized pose contract and one native identity tracker. Neither engine is the production default yet.

The target flow is:

`import -> detect -> native track IDs -> formations/transitions -> review -> edit/confirm -> save/export -> reopen`

## Implemented boundary

- `NativePoseEngine` is `vision-2d | mediapipe`.
- Both engines output `trackId`, `trackingState`, `identityConfidence`, bbox corners, `footPoint`, keypoint `score`, `identityBreaks`, and `needsReview`.
- `VNTrackObjectRequest` and `VNSequenceRequestHandler` own cross-frame identity continuity.
- TypeScript maps native track IDs to formation dancers without reassigning identities by nearest position.
- Formation editing, calibration, transitions, undo/redo, and `.dance` persistence share the same native-analysis result.
- Older persisted frames are migrated and marked for review rather than treated as trusted identity output.

Apple Vision uses `VNDetectHumanBodyPoseRequest` for multi-person 2D observations. MediaPipe uses Pose Landmarker in video mode; native tracking discards detector array order before identity assignment.

`MediaPipeTasksVision` is pinned to `0.10.14` in the local module podspec. Revalidate this pin before any native dependency upgrade.

## Paired evaluation

The repository stores manifests and aggregate results, not raw videos or detailed annotations:

- `docs/native-pose-evaluation-config.json`: ten-case manifest and acceptance thresholds.
- `docs/native-pose-evaluation-results.json`: paired device-run records and engine decision.
- `docs/native-pose-pre-evaluation-config.json`: preliminary supplied-asset inventory.
- `docs/native-pose-pre-evaluation-worklist.csv`: annotation worklist.

Selection is quality-first and lexicographic:

1. identity switches and track fragmentation;
2. expected-person recall;
3. normalized foot-point error;
4. review rate;
5. processing time, peak memory, and energy impact.

There is no composite score. If neither engine passes the thresholds, analysis remains experimental.

## T-104 completion gate

T-104 is complete only when a signed development build runs on a physical iPhone, both engines have paired real-video evidence, and the retained product flow succeeds through project reopen. Windows checks and mock output cannot close this gate.

## Primary references

- [Apple Vision 2D body pose](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest)
- [Apple Vision object tracking](https://developer.apple.com/documentation/vision/vntrackobjectrequest)
- [MediaPipe iOS Pose Landmarker sample](https://github.com/google-ai-edge/mediapipe-samples/tree/main/examples/pose_landmarker/ios)
