# T-108 Task 6 Quality Gate Approval

## Decision

The crop planning, privacy compositor, and 720p frame-preview substage is
approved. T-108 itself remains open for native 2K export, JS orchestration,
UI, Photos/Files, and device acceptance.

## Accepted scope

- deterministic source and 9:16 crop planning;
- exact lost-target crop hold;
- top-left/Core Image coordinate conversion;
- per-mask `CIPixellate` compositing;
- manifest/source/job validation;
- bounded nearest privacy masks and fail-closed preview;
- atomic JPEG preview replacement;
- TypeScript preview request/result validation;
- complete Task 6 structure checks and destructive mutation matrix;
- module-internal manifest job-directory access.

## Fresh evidence

- `npm.cmd run test:video-focus`: exit 0.
- `npm.cmd run test:video-focus-native-check`: exit 0.
- `npm.cmd run check:video-focus-native`: exit 0, 22/22.
- `npm.cmd run typecheck`: exit 0.
- Tester 04: `success -> quality_gate`.

## Remaining boundary

Windows did not compile Swift and cannot establish AVFoundation, Vision, Core
Image, privacy quality, heat, memory, or signed-iPhone behavior.

