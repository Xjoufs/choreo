# Native Direction Evaluation

## Current decision

Native video analysis is the active direction, but it is still experimental. Apple Vision 2D and MediaPipe iOS share one pose contract and one native identity tracker. A default production engine must not be declared until the ten-video paired evaluation and physical-device acceptance are complete.

The target flow is:

`upload -> detect -> native track IDs -> formations/transitions -> explicit review -> edit/confirm -> save/export`

## Implemented boundary

- `NativePoseEngine` is `vision-2d | mediapipe`.
- Both engines output `trackId`, `trackingState`, `identityConfidence`, `x1/y1/x2/y2` bbox, `footPoint`, keypoint `score`, `identityBreaks`, and `needsReview`.
- `VNTrackObjectRequest` and `VNSequenceRequestHandler` own cross-frame identity continuity.
- TypeScript maps stable native track IDs to formation dancers and does not use nearest-position reassignment.
- Existing `Formation`, `FormationMarker`, `FormationTransition`, editing, undo/redo, and `.dance` persistence remain in place.
- Legacy persisted native frames are migrated and marked for review instead of being treated as trusted identity output.

## Engine implementations

Apple Vision uses `VNDetectHumanBodyPoseRequest` for multi-person 2D observations. It does not use the prominent-person-oriented 3D body-pose path. MediaPipe follows the structure of the official iOS video sample, but its per-frame array order is discarded before identity assignment.

The podspec pins `MediaPipeTasksVision` to `0.10.14`, matching the official sample's Podfile, and uses the sample's `options.baseOptions.modelAssetPath` configuration shape. This pin must be revalidated before any dependency upgrade.

References:

- [Apple Vision 2D body pose](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest)
- [Apple Vision 3D body-pose guidance](https://developer.apple.com/documentation/vision/identifying-3d-human-body-poses-in-images)
- [Apple Vision object tracking](https://developer.apple.com/documentation/vision/vntrackobjectrequest)
- [MediaPipe iOS Pose Landmarker sample](https://github.com/google-ai-edge/mediapipe-samples/tree/main/examples/pose_landmarker/ios)
- [MediaPipe iOS sample Podfile](https://github.com/google-ai-edge/mediapipe-samples/blob/main/examples/pose_landmarker/ios/Podfile)

## Mature-project reuse boundary

- [CVAT](https://github.com/cvat-ai/cvat): video-track annotation and review workflow.
- [DanceTrack](https://github.com/DanceTrack/DanceTrack): dance-domain identity continuity and HOTA/IDF1 evaluation ideas.
- [ByteTrack](https://github.com/FoundationVision/ByteTrack): detection-to-track association ideas.
- [TrackLab](https://github.com/TrackingLaboratory/tracklab): modular evaluation data contracts.
- [MMPose](https://github.com/open-mmlab/mmpose): pose schema and benchmark conventions.

These projects are references only. Their Python/CUDA runtimes are not dependencies of the iOS app.

## Evidence gate

The repository stores the ten-case manifest and aggregate result records, not source videos. Selection is lexicographic and quality-first:

1. identity switches and track fragmentation;
2. expected-person recall;
3. normalized foot-point/stage error;
4. review rate;
5. processing time, peak memory, and energy impact.

There is no composite score. If both engines miss acceptance thresholds, the feature stays experimental.
