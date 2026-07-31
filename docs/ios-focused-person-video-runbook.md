# iOS Focused-Person Video Device Acceptance Runbook

This runbook is the T-109 real-iPhone acceptance procedure for the T-108
focused-person video workflow. A1 Windows checks and Expo/EAS configuration
checks do not satisfy any device result in this document.

## Preconditions

- Use a registered physical iPhone and a signed, non-simulator development
  build.
- Record the iPhone model, iOS version, build identifier, free storage, source
  video frame rate, and ambient conditions.
- Keep all five source clips local and uncommitted. Do not add fixture videos,
  extracted frames, faces, or derived exports to Git.
- Start each fixture from a cold app launch, then repeat the interruption and
  reopen checks from the persisted job.
- Test both `source` and `9:16` for every fixture.

## Five Local Fixture Classes

1. `stable-background-faces`: a stable target with one or more background
   faces throughout the clip.
2. `fast-horizontal`: the target moves quickly across most of the frame width.
3. `similar-size-crossing`: a similarly sized person crosses or overlaps the
   selected target.
4. `temporary-occlusion`: the target is partially and then fully occluded
   before reappearing.
5. `temporary-out-of-frame`: the target exits the frame and later returns.

For each fixture, record the initial selection as `timeMs`, normalized
`pointX`, and normalized `pointY`. List every mandatory review interval and
every correction; do not summarize multiple intervals as a single pass.

## Measurement Table

Create two rows per fixture, one for each aspect ratio. Use `not run`, not a
guess, for any missing measurement.

| Fixture | Duration / fps | Source dimensions | Target time / point | Review intervals | Corrections | Aspect | Output dimensions | Processing time | Peak memory | Heat | Face leaks | Target switches | Audio offset start / middle / end | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stable-background-faces |  |  |  |  |  | source |  |  |  |  |  |  |  | not run |
| stable-background-faces |  |  |  |  |  | 9:16 |  |  |  |  |  |  |  | not run |
| fast-horizontal |  |  |  |  |  | source |  |  |  |  |  |  |  | not run |
| fast-horizontal |  |  |  |  |  | 9:16 |  |  |  |  |  |  |  | not run |
| similar-size-crossing |  |  |  |  |  | source |  |  |  |  |  |  |  | not run |
| similar-size-crossing |  |  |  |  |  | 9:16 |  |  |  |  |  |  |  | not run |
| temporary-occlusion |  |  |  |  |  | source |  |  |  |  |  |  |  | not run |
| temporary-occlusion |  |  |  |  |  | 9:16 |  |  |  |  |  |  |  | not run |
| temporary-out-of-frame |  |  |  |  |  | source |  |  |  |  |  |  |  | not run |
| temporary-out-of-frame |  |  |  |  |  | 9:16 |  |  |  |  |  |  |  | not run |

## Required End-to-End Checks

For every fixture and both aspect ratios:

1. Import the local video, pause, tap the target, and confirm the selection.
2. Complete analysis. Record actual processing time and every mandatory review
   interval.
3. Correct each interval at its start. Confirm export remains blocked while
   any mandatory interval is unresolved.
4. Generate the 720-long-edge preview and inspect crop behavior and mosaic
   coverage.
5. Export the final H.264 MP4. Confirm the source file still exists and is
   unchanged.
6. Save the completed output to Photos and share it to Files. Open both saved
   copies and compare their media properties with the app output.
7. Force-quit and reopen the app. Confirm the job, corrections, aspect, and
   completed output recover without importing formation or `.dance` state.

## Privacy and Identity Acceptance

- Inspect frame by frame from 500 ms before through 500 ms after every crossing,
  occlusion, out-of-frame boundary, reacquisition, and mandatory-review
  boundary.
- A non-target or uncertain face must never appear without mosaic coverage.
- The selected target must never silently switch to another person.
- During target loss, the crop must hold the last safe crop. It must not zoom
  out or follow a nearby person.
- Record each visible face leak and target switch with fixture, aspect, time,
  frame number, and screenshot or screen-recording evidence. Any occurrence is
  a failure.

## Media Acceptance

- Verify orientation and the selected aspect ratio.
- Verify positive even dimensions, no source upscaling, long edge at most 2560,
  and `9:16` at most `1440x2560`.
- Compare source and output duration using frame counts or precise media
  metadata. The difference must be no more than one source frame.
- Measure audio offset at the start, middle, and end. The absolute offset at
  each point must be at most 50 ms.
- Confirm clips without an audio track export successfully without synthesized
  silence when such a fixture is included.

## Performance, Heat, and Interruption Acceptance

- Record wall-clock analysis time, preview time, export time, peak memory, and
  output size for each row.
- Record thermal state before the run, peak thermal state, and whether the
  device becomes uncomfortably hot or iOS displays a temperature warning.
- During analysis, background and foreground the app. Confirm it stops at a
  checkpoint and resumes without losing accepted corrections.
- During export, cancel once and interrupt once by backgrounding or terminating
  the app. Confirm partial output is removed, the imported source and analysis
  remain, and export can be retried.
- Deny Photos permission and cancel Files sharing once. Confirm the finalized
  output and completed job remain available.

## Result Rule

T-109 passes only when all ten fixture/aspect rows pass the end-to-end, privacy,
identity, media, performance, heat, persistence, and interruption checks.
Apple Developer Team access, a registered iPhone, a signed build, and the
measurements above are human/device blockers. Windows source tests, Web layout
screenshots, Expo public config, and EAS CLI availability cannot replace them.
