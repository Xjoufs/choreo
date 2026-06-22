# Recognition Evaluation Runbook

## Purpose

The acceptance set is the existing `docs/recognition-evaluation-config.json`: 3 videos, 15 timestamped frames, and manual foot-point annotations.

T-084 adds a run-record layer so each manual browser test can be compared instead of judged by feel.

## Record Each Frame

For every frame, record:

- `rawDetected`: model persons returned before filtering.
- `accepted`: AI candidates shown on the stage.
- `degraded`: accepted candidates marked as degraded.
- `rejected`: rejection reason counts from AI Inspector.
- `manualAdjusted`: whether the user moved or added points before confirming.
- `aiImagePoints`: normalized image-space candidate points before manual correction.
- `confirmedImagePoints`: normalized image-space points after manual correction when available.

Start from `docs/recognition-evaluation-runs.example.json`. For evaluated frames, remove `failureReason`.

## Scoring

Use `evaluateRecognitionRunRecords(config, records, options)` from `src/cv/recognitionEvaluation.ts`.

The report returns one row per configured frame:

- `evaluated`: run record exists and can be scored.
- `missing_run`: no matching run record exists.
- `failed`: run record exists but has a `failureReason`.

Summary metrics include recall, precision, AI average pixel error, confirmed average pixel error, and total raw/accepted/degraded/rejected/manualAdjusted counts.

## Decision Rule

Use the 15-frame baseline to decide the next optimization:

- High raw recall but high confirmed error: improve calibration and mapping UX.
- Good accepted count but high manual adjustment: improve candidate foot-point selection.
- Low raw recall across several frames: evaluate RTMPose/MMPose or a stronger server-side model.
- Good metrics on Web: keep Native as viewer-first instead of rebuilding AI editing on mobile.

