# T-108 Revision 02 Implementation Plan

## Changes needed:

### 1. src/native/ChoreoVideoFocus.ts
- Add job ID regex validation (alphanumeric + -_)
- Add job ID validation test coverage

### 2. tests/nativeChoreoVideoFocus.test.ts
- Replace obsolete negative timeMs acceptance test with rejection test
- Add invalid job ID tests (../bad, etc.)
- Add remote source/analysis URI rejection tests
- Add invalid aspect ratio rejection tests
- Add malformed response tests (remote/empty URI, zero/negative/non-integer dims, negative timeMs)
- Assert fake native NOT called for invalid requests

### 3. modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift
- Validate CMTimeGetSeconds(actualTime) as finite, nonnegative, ≤600 before Int conversion
- Use deterministic rounding
- Return actualTimeMs in result (not requested timeMs)
- Add max distance bound for nearest face-mask selection

### 4. modules/choreo-video-focus/ios/FocusFrameCompositor.swift
- Add output dimension validation (reject non-positive)

### 5. scripts/check-video-focus-native.mjs
- Add Task 6 checks for: crop constants, pixel-space ratio, lost-history hold, malformed crop/mask,
  top-left-to-CI conversion, pixelation scale, per-mask compositing, output dims, crop-origin translation,
  actual decoded time validation/return, bounded nearest mask selection, job/manifest/source validation,
  Apple imports, no force unwrap, 720 limit, atomic replacement, preview exposure

### 6. tests/checkVideoFocusNative.test.mjs
- Add T-108 mutation cases for all Task 6 checks
- Each mutation must make only its intended check fail

### 7. agent_workspace/handoffs/T-108-worker.yaml
- Create valid YAML handoff
