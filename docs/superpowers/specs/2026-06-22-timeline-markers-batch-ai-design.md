# Timeline Markers Batch AI Design

## Decision

Use an open-ended marker workflow: the user right-clicks the video progress bar to add as many formation markers as needed. The app does not require the user to pre-enter a total number of formations.

This matches the editing flow teachers already use: watch, scrub, mark key moments, then review generated drafts.

## Goals

- Let the user define formation keyframes directly on the video progress bar.
- Preserve normal left-click and drag seek behavior.
- Use right-click on the progress bar to create a formation marker at that time.
- Batch-generate AI formation drafts for all unprocessed markers.
- Keep human confirmation as the authority; AI output is a draft, not a final formation.

## Non-Goals

- Do not make AI-generated formations final without review.
- Do not run full-video tracking.
- Do not change the Docker recognition API.
- Do not move this workflow to Native in this phase.
- Do not require the user to decide the exact formation count before watching the video.

## User Flow

1. User uploads a video and completes optional four-point calibration.
2. User plays or scrubs the video.
3. Left-click or drag on the progress bar seeks as it does today.
4. Right-click on the progress bar adds a marker at the clicked timestamp.
5. Markers appear on the progress bar and in the formation timeline.
6. User can drag a marker to adjust its time, click it to seek, or delete it.
7. User clicks "Batch AI Generate".
8. The app processes markers sequentially:
   - extract frame at marker time
   - call Docker YOLO Pose
   - map candidates to stage
   - create or update a draft formation
9. Each draft is marked as needing review.
10. User reviews each draft, drags/adds/deletes dancers, then confirms it as a saved formation.

## Interaction Rules

- Left-click on progress bar: seek.
- Left-drag on progress bar thumb or track: scrub.
- Right-click on progress bar: prevent browser context menu and add marker.
- Right-click on an existing marker: open a small marker menu with delete and rename.
- Drag marker: adjust marker timestamp.
- Click marker: seek to marker time and select linked draft formation if one exists.
- Batch button only processes markers that are not already `done` unless the user chooses rerun.

## Marker Data Model

Markers are local project data, separate from confirmed formations until reviewed.

```ts
interface FormationMarker {
  markerId: string;
  time: number;
  label: string;
  status: "new" | "queued" | "running" | "draft" | "done" | "error";
  expectedPeople: number;
  linkedFormationId?: string;
  lastRun?: MarkerAIRunSummary;
}

interface MarkerAIRunSummary {
  engine: "docker-yolo-pose" | "mediapipe-web";
  model?: string;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected: number;
  calibrated: boolean;
  error?: string;
}
```

The confirmed `Formation` remains the source of truth for saved choreography.

## Components

- `PlayerControls`: adds marker rendering and right-click marker creation on the progress bar.
- `VideoPanel`: passes marker events through to the Web editor.
- `StudioEditor.web`: owns Web marker workflow state and batch actions.
- `AIAssistPanel` or extracted AI service helper: reuse current single-frame Docker recognition logic for each marker.
- `FormationTimeline`: displays marker-linked draft formations and status badges.

If implementation makes `AIAssistPanel` too large, extract a pure helper such as `runDockerRecognitionForFrame()` before adding batch behavior.

## Batch AI Behavior

Batch generation should be sequential at first. Parallel calls would increase UI complexity and service load without clear benefit.

For each marker:

1. Set marker status to `running`.
2. Seek/extract the video frame at marker time without requiring the user to manually pause.
3. Call Docker recognition.
4. Build candidates using existing calibration and candidate filtering.
5. Create a draft formation if none exists, or update the linked draft if rerun was requested.
6. Store run summary on the marker.
7. Set status to:
   - `draft` if candidates were created
   - `error` if frame extraction or recognition failed
   - `draft` with warning if accepted count is lower than expected

The UI should never silently skip a marker.

## Review States

- `new`: marker exists, no AI run yet.
- `queued`: waiting for batch processing.
- `running`: currently processing.
- `draft`: AI generated a formation but user has not confirmed it.
- `done`: user reviewed and confirmed the formation.
- `error`: AI run failed; marker remains available for rerun.

Low confidence, degraded mapping, and under-detected markers should be visually distinct. They are review-needed, not hard failures.

## Error Handling

- Docker service unavailable: stop batch after first service failure and show a clear action to start Docker or use single-frame fallback.
- Frame extraction failure: mark only that marker as `error` and continue to the next marker if the video remains usable.
- Missing calibration: allow generation, but mark drafts as approximate mapping.
- Duplicate markers within a small time threshold: show a warning and allow the user to keep or merge them.
- Marker rerun: preserve the previous confirmed formation unless the user explicitly chooses to replace the draft.

## Testing

Unit tests:

- progress coordinate to timestamp conversion
- right-click marker creation without breaking left-click seek
- marker reducer/status transitions
- batch runner handles success, under-detected, frame error, and service unavailable

Manual regression:

- upload video -> right-click add 3 markers -> batch generate -> review each draft -> confirm -> save/export
- left-click and drag still seek normally
- right-click marker delete works
- Docker unavailable path is explicit
- uncalibrated path creates approximate drafts with warning

## Implementation Tasks

- T-086: Progress bar marker layer
- T-087: Batch AI marker runner
- T-088: Draft review and confirmation workflow
- T-089: Acceptance scoring integration for marker runs

## Future Extension

The selected product behavior is open-ended marker count. If later user testing shows teachers prefer planning exact counts first, add an optional "target formation count" helper without making it required.
