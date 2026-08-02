# Native Pose Dual-Engine Evaluation Runbook

## Evidence files

- Case manifest: `docs/native-pose-evaluation-config.json`
- Aggregate result record: `docs/native-pose-evaluation-results.json`
- Evaluation code: `src/cv/nativePoseEvaluation.ts`
- Historical Web regression set: `docs/recognition-evaluation-config.json`

Raw videos and detailed frame annotations stay outside Git. Use the stable external keys in the manifest to pair local media, CVAT exports, and result records.

## Prepare the ten videos

Use fixed-camera footage with the full stage basically visible and at most eight dancers. The manifest covers stable formations, lateral movement, crossings, short occlusion, temporary exits, count variation, and scale variation.

For each video in CVAT:

1. Assign a stable identity label to every dancer track.
2. Mark both foot/ankle ground-contact positions at sampled timestamps.
3. Mark occluded and outside states explicitly.
4. Label stable formation intervals and transition intervals.
5. Export the annotation and retain it under the manifest's external annotation key.

## Preliminary eight-clip batch

The externally supplied batch is inventoried in `docs/native-pose-pre-evaluation-config.json`; its annotation queue is `docs/native-pose-pre-evaluation-worklist.csv`. Raw MP4 files remain outside Git and the local absolute path is stored only in the ignored `local-evaluation-assets` mapping.

- Five clips are controlled core candidates after local contact-sheet review.
- `case1.mp4` is stress-only because partial non-target people remain visible at the frame edges.
- `case2.mp4` is stress-only because ten dancers exceed the current eight-person limit.
- `case6.mp4` is stress-only because camera motion and a bystander violate the fixed-camera acceptance assumption.
- All eight clips have completed preliminary contact-sheet review; this is not a substitute for frame-level annotation.
- Human identity, foot-point, occlusion/outside, formation, and transition labels are still pending.
- At least five additional controlled clips are required. Fixed-camera eight-person, clear crossing, short occlusion, and exit/re-entry coverage are still missing.

Use this batch for annotation rehearsal, native smoke tests, and paired preliminary comparisons. Do not merge it into the official ten-case decision as complete evidence, and do not select a production engine from it.

## Run both engines

Use the same physical device, development build, video, expected-person count, sampling rate, and thermal starting condition for both runs. Set `request.engine` explicitly to `vision-2d` and then `mediapipe`; do not rely on a hidden default.

Record for every case and engine:

- identity switches and track fragments;
- missed-person rate;
- normalized foot-point error;
- formation-segment and transition-interval accuracy;
- frame/formation review rate;
- total processing time and seconds per source-video minute;
- peak memory and Xcode Energy Log impact.

`evaluateNativePoseCase`, `aggregateNativePoseEvaluation`, and `selectNativePoseEngine` implement the common calculations and decision order. Unsupported measurements remain `null`; they are not replaced with optimistic zeroes.

## Decision rule

The evaluator first requires complete paired results for all ten case IDs. Each engine must then pass the configured thresholds. Qualifying engines are compared in this order:

1. identity continuity;
2. people recall;
3. foot-point error;
4. review rate;
5. runtime, peak memory, and energy impact.

Do not average these dimensions into a composite score. If evidence is incomplete, the decision is `insufficient-evidence`. If neither engine passes, the decision is `no-qualified-engine` and automatic analysis remains experimental.

## Physical-device product acceptance

After an engine is selected, complete one clean development-build workflow on a real iOS device:

1. upload a fixed-camera video;
2. run analysis;
3. inspect every pending identity/review state;
4. manually correct and confirm formations;
5. save/export the `.dance` project;
6. close and reopen the app;
7. reopen the project and verify track metadata, review state, formations, and transitions.

Static readiness checks on Windows do not satisfy this step.

## Legacy Web regression

The previous three-video/fifteen-frame Web evaluation remains available for adapter regression only. Docker YOLO Pose and browser MediaPipe are not candidates in the native production-engine decision.
