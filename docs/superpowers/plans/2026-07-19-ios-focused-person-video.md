# iOS Focused Person Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a separate iOS feature that lets a user select themselves in an imported multi-person video, keeps the crop following that person, mosaics every other face, and exports a local 2K video with original audio.

**Architecture:** Add a standalone Expo native module named `ChoreoVideoFocus`, a standalone React Native feature boundary under `src/features/videoFocus`, and a dedicated `/focus-video` route. The native pipeline performs a low-resolution analysis pass, persists a private local manifest, exposes review and preview operations, then performs a second AVFoundation/Core Image render pass; formation analysis remains unchanged and shares no business state or persistence.

**Tech Stack:** Expo 54, Expo Router, React Native 0.81, TypeScript 5.9, Expo Modules Core, Swift 5.9, Apple Vision 2D, AVFoundation, Core Image, AsyncStorage, expo-media-library, existing `expo-av` player and dark studio tokens.

## Global Constraints

- This is a separate product feature from formation analysis; it must not read or write `ChoreographyContext`, `Formation`, `FormationMarker`, `projectStorage`, or `.dance` data.
- Use Apple Vision 2D only for this feature; do not add MediaPipe, Vision 3D, Python, Docker, a cloud service, face recognition, or biometric templates.
- The user selects the target by tapping a clear video frame; do not introduce selfie matching or cross-video identity memory.
- Keep all source media, manifests, corrections, previews, and exports on the iPhone; the processing path must issue no network request.
- Accept videos up to 600 seconds and up to 4K input dimensions.
- Analyze oriented frames at a maximum 1280x720 working size and an adaptive 5-10 FPS sample rate.
- Export either source aspect ratio or 9:16, with output long edge at most 2560 pixels; 9:16 is at most 1440x2560.
- Preserve source duration, orientation, and audio synchronization.
- When the target is lost, hold the last stable crop; do not zoom out and do not silently switch to another person.
- Only a face confidently associated with the selected target may remain clear. Every other detected or identity-uncertain face receives an expanded strong mosaic.
- Unresolved mandatory review intervals block export.
- Preserve the current Midnight Theatre visual system and a 44-point minimum touch target.
- Windows checks can verify TypeScript, source contracts, state transitions, and shared layout only. Vision, AVFoundation, memory, heat, audio sync, Photos export, and background behavior require a real iPhone development build.
- Preserve all unrelated dirty-worktree changes. During implementation, stage or commit only if the user separately authorizes it; the current `agent_workspace/PROTOCOL.md` declares non-git desktop mode.

---

### Task 1: Register the independent video-focus batch

**Files:**
- Modify: `agent_workspace/INBOX.md`
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Create: `agent_workspace/tasks/T-106.md`
- Create: `agent_workspace/tasks/T-107.md`
- Create: `agent_workspace/tasks/T-108.md`
- Create: `agent_workspace/tasks/T-109.md`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`

**Interfaces:**
- Consumes: the six-role vocabulary and allowed statuses/nodes from `agent_workspace/PROTOCOL.md`.
- Produces: an explicit T-106 through T-109 chain that cannot be confused with T-104 formation-engine evaluation or T-105 visual redesign.

- [ ] **Step 1: Record the approved product request in the inbox**

  Prepend this exact scope summary to `agent_workspace/INBOX.md`:

  ```markdown
  ## 2026-07-19 Independent iOS focused-person video feature

  - Add a separate iOS tool: import a multi-person video, tap the customer, follow that person, mosaic every other face, and export locally.
  - This feature is not part of formation analysis and must not use Formation, FormationMarker, ChoreographyContext, projectStorage, or .dance persistence.
  - Use Apple Vision 2D, AVFoundation, and Core Image entirely on-device.
  - Input is limited to 10 minutes and 4K; output offers source ratio or 9:16 with a 2560-pixel maximum long edge.
  - Target loss holds the last crop without zooming out or guessing another person; unresolved identity/privacy intervals require manual reselection before export.
  ```

- [ ] **Step 2: Add four exact task records**

  Append T-106 through T-109 to `agent_workspace/tasks/TASKS.yaml` before `allowed_statuses`:

  ```yaml
  - id: T-106
    title: Add isolated video-focus contracts and native module shell
    status: doing
    priority: 135
    depends_on:
      - T-103
    assigned_to: Worker
    current_node: worker
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-106.md
    acceptance:
      - Video-focus types, state, storage key, route, and native module are independent from formation analysis
      - Duration, coordinate, review, aspect-ratio, and 2K constraints have executable TypeScript tests
      - The local ChoreoVideoFocus Expo module autolinks on iOS without changing ChoreoPose

  - id: T-107
    title: Implement local Vision target and face analysis with review
    status: todo
    priority: 136
    depends_on:
      - T-106
    assigned_to: Worker
    current_node: orchestrator
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-107.md
    acceptance:
      - A tap selects one Vision 2D body and analysis tracks both forward and backward from that frame
      - Target loss holds the last crop and creates review instead of switching identity or zooming out
      - Every non-target or uncertain face produces an expanded mosaic track
      - Corrections reanalyze only the affected interval and persist to the local manifest

  - id: T-108
    title: Implement 2K local render and iPhone video-focus flow
    status: todo
    priority: 137
    depends_on:
      - T-107
    assigned_to: Worker
    current_node: orchestrator
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-108.md
    acceptance:
      - Source-ratio and 9:16 exports cap the long edge at 2560 and preserve audio, duration, and orientation
      - The home and dedicated route clearly separate video focus from formation analysis
      - Unresolved mandatory review blocks export
      - Completed output can be saved to Photos or shared to Files

  - id: T-109
    title: Run focused-video iOS device acceptance
    status: todo
    priority: 138
    depends_on:
      - T-108
    assigned_to: Quality Gate
    current_node: human
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-109.md
    acceptance:
      - A real iPhone completes import, target selection, analysis, review, preview, 2K export, save, and reopen
      - Crossing, occlusion, and out-of-frame clips do not silently switch the target
      - All non-target visible faces remain mosaicked in the exported video
      - Runtime, peak memory, heat, output size, and audio sync evidence are recorded
  ```

- [ ] **Step 3: Write task cards with the exact boundaries above**

  Create the four cards with these exact bodies:

  `agent_workspace/tasks/T-106.md`

  ```markdown
  # T-106 - Add isolated video-focus contracts and native module shell

  Owner: Worker
  Status: doing
  Depends on: T-103

  ## Scope
  Create `src/features/videoFocus`, `src/native/ChoreoVideoFocus.ts`, and `modules/choreo-video-focus` without importing formation business state. Add executable TypeScript and native-source readiness tests.

  ## Acceptance
  - Duration, coordinate, state, review, source-ratio, 9:16, and 2560-long-edge rules are tested.
  - ChoreoVideoFocus autolinks as a separate iOS Expo module with ExpoModulesCore only.
  - ChoreoPose and all formation persistence remain unchanged.

  ## Evidence
  `npm.cmd run test:video-focus`, `npm.cmd run test:video-focus-native-check`, `npm.cmd run check:video-focus-native`, and `npm.cmd run typecheck` must exit 0.
  ```

  `agent_workspace/tasks/T-107.md`

  ```markdown
  # T-107 - Implement local Vision target and face analysis with review

  Owner: Worker
  Status: todo
  Depends on: T-106

  ## Scope
  Implement Vision 2D body selection, bidirectional single-target tracking, face privacy masks, atomic manifest checkpoints, mandatory review intervals, and interval-local correction.

  ## Acceptance
  - A clear-frame tap binds one body and analysis covers video before and after that timestamp.
  - Lost or ambiguous targets hold the last bbox, never zoom out, never guess another identity, and create mandatory review.
  - Non-target and uncertain faces receive expanded masks.
  - Corrections update only the affected interval and retain unrelated review state.

  ## Evidence
  Windows source/contract tests must exit 0. Swift runtime behavior remains unverified until T-109 runs on a signed iPhone development build.
  ```

  `agent_workspace/tasks/T-108.md`

  ```markdown
  # T-108 - Implement 2K local render and iPhone video-focus flow

  Owner: Worker
  Status: todo
  Depends on: T-107

  ## Scope
  Implement the shared preview/export compositor, per-frame privacy safety pass, source-ratio and 9:16 rendering, audio preservation, local job state, the dedicated route, Photos save, and Files sharing.

  ## Acceptance
  - Output long edge is at most 2560; 9:16 is at most 1440x2560.
  - Unresolved review blocks export and cancellation deletes only partial output.
  - The home and route clearly separate video focus from formation analysis.
  - The output can be saved to Photos or shared to Files.

  ## Evidence
  All Windows checks and 390x844 layout inspection must pass. Media quality, privacy, memory, heat, and audio sync remain unverified until T-109.
  ```

  `agent_workspace/tasks/T-109.md`

  ```markdown
  # T-109 - Run focused-video iOS device acceptance

  Owner: Quality Gate
  Status: todo
  Node: human
  Depends on: T-108

  ## Scope
  Install a signed development build on a real iPhone and collect end-to-end evidence for stable, crossing, occlusion, and out-of-frame videos.

  ## Acceptance
  - Import, tap selection, analysis, review, preview, both export ratios, Photos save, Files share, and reopen all complete.
  - No silent target switch, no target-loss zoom-out, and no visible non-target face leak occurs.
  - Output orientation, duration, dimensions, and audio synchronization satisfy the runbook.
  - Runtime, peak memory, heat, output size, and interruption behavior are recorded.

  ## Blocker rule
  Keep this task at todo/human while Apple Developer Team access or a registered iPhone is unavailable. Windows evidence cannot complete this task.
  ```

- [ ] **Step 4: Verify task vocabulary and dependency order**

  Run:

  ```powershell
  rg -n "T-106|T-107|T-108|T-109|video-focus|focused-person" agent_workspace
  ```

  Expected: all four task IDs appear in `TASKS.yaml`, each task card exists, T-106 is the only new `doing` task, and no T-104/T-105 status changes appear.

- [ ] **Step 5: Record the Worker start checkpoint**

  Add synchronized entries to `STATE.md` and `LOG.md` stating that this is an independent feature, that T-104 remains the formation-engine device gate, and that T-109 is the separate focused-video device gate.

---

### Task 2: Define video-focus contracts, validation, geometry, and state

**Files:**
- Create: `src/features/videoFocus/types.ts`
- Create: `src/features/videoFocus/contract.ts`
- Create: `src/features/videoFocus/geometry.ts`
- Create: `src/features/videoFocus/jobState.ts`
- Create: `tests/videoFocusContract.test.ts`
- Create: `tests/videoFocusGeometry.test.ts`
- Create: `tests/videoFocusJobState.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: `VideoInfo` from `src/types/video.ts` only as immutable source metadata.
- Produces: `validateFocusVideo`, `normalizeFocusAnalysisResult`, `mapPressToVideoPoint`, `calculateFocusOutputSize`, `videoFocusReducer`, and the exact native request/response types used by every later task.

- [ ] **Step 1: Write failing contract tests**

  Create tests that assert these exact behaviors:

  ```ts
  import {
    normalizeFocusAnalysisResult,
    validateFocusVideo,
  } from "../src/features/videoFocus/contract";

  const valid = validateFocusVideo({
    uri: "file:///dance.mov",
    duration: 600,
    format: "mov",
    width: 3840,
    height: 2160,
    selectedAt: 1,
  });
  if (!valid.ok) throw new Error("600-second 4K input must be accepted");

  const tooLong = validateFocusVideo({
    uri: "file:///dance.mov",
    duration: 600.001,
    format: "mov",
    selectedAt: 1,
  });
  if (tooLong.ok || tooLong.code !== "video_too_long") {
    throw new Error("input above 600 seconds must be rejected");
  }

  const result = normalizeFocusAnalysisResult({
    jobId: "focus-1",
    analysisUri: "file:///focus-1.json",
    durationMs: 12000,
    sampleFps: 10,
    targetTrackId: "target-1",
    reviewIntervals: [{
      id: "review-1",
      startMs: 3000,
      endMs: 3400,
      reason: "target_lost",
      resolved: false,
      mandatory: true,
    }],
  });
  if (result.reviewIntervals[0].reason !== "target_lost") {
    throw new Error("review reason must survive normalization");
  }
  ```

- [ ] **Step 2: Write failing geometry tests**

  Cover contain-layout tap mapping, black-bar rejection, 9:16 output, source-ratio output, even dimensions, and 2560 long-edge capping:

  ```ts
  import {
    calculateFocusOutputSize,
    mapPressToVideoPoint,
  } from "../src/features/videoFocus/geometry";

  const point = mapPressToVideoPoint({
    pressX: 195,
    pressY: 422,
    viewWidth: 390,
    viewHeight: 844,
    videoWidth: 1920,
    videoHeight: 1080,
  });
  if (!point || Math.abs(point.x - 0.5) > 0.001) {
    throw new Error("center tap must map to normalized video center");
  }

  const portrait = calculateFocusOutputSize(3840, 2160, "9:16");
  if (portrait.width !== 1440 || portrait.height !== 2560) {
    throw new Error("9:16 2K output must be 1440x2560");
  }

  const source = calculateFocusOutputSize(3840, 2160, "source");
  if (source.width !== 2560 || source.height !== 1440) {
    throw new Error("source-ratio 4K input must cap at 2560x1440");
  }
  ```

- [ ] **Step 3: Write failing reducer tests**

  Assert the only legal happy-path transitions and export blocking:

  ```ts
  import {
    canExportFocusJob,
    initialVideoFocusState,
    videoFocusReducer,
  } from "../src/features/videoFocus/jobState";

  const selected = videoFocusReducer(initialVideoFocusState, {
    type: "VIDEO_SELECTED",
    video: {
      uri: "file:///dance.mov",
      duration: 10,
      format: "mov",
      selectedAt: 1,
    },
  });
  if (selected.status !== "selectingTarget") {
    throw new Error("video selection must enter target selection");
  }

  const blocked = {
    ...selected,
    status: "needsReview" as const,
    reviewIntervals: [{
      id: "r1",
      startMs: 1000,
      endMs: 1500,
      reason: "identity_uncertain" as const,
      resolved: false,
      mandatory: true,
    }],
  };
  if (canExportFocusJob(blocked)) {
    throw new Error("mandatory unresolved review must block export");
  }
  ```

- [ ] **Step 4: Add a dedicated Windows test script and verify failure**

  Add `test:video-focus` to `package.json` using the same compile-then-run pattern as existing tests:

  ```json
  "test:video-focus": "tsc --outDir .tmp-video-focus-tests --module commonjs --moduleResolution node --target es2020 --jsx react-jsx --noEmit false --skipLibCheck tests/videoFocusContract.test.ts tests/videoFocusGeometry.test.ts tests/videoFocusJobState.test.ts src/features/videoFocus/types.ts src/features/videoFocus/contract.ts src/features/videoFocus/geometry.ts src/features/videoFocus/jobState.ts src/types/video.ts && node .tmp-video-focus-tests/tests/videoFocusContract.test.js && node .tmp-video-focus-tests/tests/videoFocusGeometry.test.js && node .tmp-video-focus-tests/tests/videoFocusJobState.test.js"
  ```

  Run: `npm.cmd run test:video-focus`

  Expected: FAIL because the feature files and exports do not exist yet.

- [ ] **Step 5: Implement the exact shared types**

  Define these discriminated contracts in `types.ts`:

  ```ts
  export type FocusJobStatus =
    | "selectingVideo"
    | "selectingTarget"
    | "analyzing"
    | "needsReview"
    | "readyToExport"
    | "exporting"
    | "completed"
    | "cancelled"
    | "failed";

  export type FocusTrackingState = "new" | "tracked" | "reacquired" | "lost";
  export type FocusReviewReason =
    | "target_lost"
    | "identity_uncertain"
    | "target_face_uncertain"
    | "face_track_gap";
  export type FocusAspectRatio = "source" | "9:16";

  export interface FocusPoint { x: number; y: number }
  export interface FocusBBox { x1: number; y1: number; x2: number; y2: number }
  export interface FocusImageSize { width: number; height: number }

  export interface FocusReviewInterval {
    id: string;
    startMs: number;
    endMs: number;
    reason: FocusReviewReason;
    resolved: boolean;
    mandatory: boolean;
  }

  export interface FocusTargetSample {
    timeMs: number;
    bbox: FocusBBox;
    confidence: number;
    state: FocusTrackingState;
  }

  export interface FocusFaceMaskSample {
    trackId: string;
    timeMs: number;
    bbox: FocusBBox;
    confidence: number;
    targetAssociation: boolean;
  }

  export interface FocusCropSample {
    timeMs: number;
    crop: FocusBBox;
  }

  export interface FocusAnalysisRequest {
    jobId: string;
    uri: string;
    durationMs: number;
    targetTimestampMs: number;
    targetPoint: FocusPoint;
    sampleFps: number;
  }

  export interface FocusAnalysisResult {
    jobId: string;
    analysisUri: string;
    durationMs: number;
    sampleFps: number;
    targetTrackId: string;
    reviewIntervals: FocusReviewInterval[];
  }

  export interface FocusTargetCorrection {
    timeMs: number;
    point: FocusPoint;
  }

  export interface FocusPreviewRequest {
    jobId: string;
    uri: string;
    analysisUri: string;
    timeMs: number;
    aspectRatio: FocusAspectRatio;
  }

  export interface FocusPreviewResult {
    uri: string;
    width: number;
    height: number;
    timeMs: number;
  }

  export interface FocusExportRequest {
    jobId: string;
    uri: string;
    analysisUri: string;
    aspectRatio: FocusAspectRatio;
    maxLongEdge: 2560;
    anonymization: "mosaic";
    preserveAudio: true;
  }

  export interface FocusExportResult {
    uri: string;
    width: number;
    height: number;
    durationMs: number;
  }

  export interface FocusProgressEvent {
    jobId: string;
    phase: "analysis" | "preview" | "export";
    processedMs: number;
    durationMs: number;
  }
  ```

- [ ] **Step 6: Implement strict normalization and validation**

  `validateFocusVideo` accepts 0 < duration <= 600 and positive dimensions no larger than 4096 on either edge when dimensions are present. `normalizeFocusAnalysisResult` rejects missing job/manifest/target identifiers, clamps sample FPS to 5-10, sorts intervals, clamps them to duration, and never changes `resolved: false` to true.

- [ ] **Step 7: Implement geometry and reducer behavior**

  `mapPressToVideoPoint` computes the contain rectangle, rejects taps in letterbox/pillarbox space, and returns normalized top-left coordinates. `calculateFocusOutputSize` returns even dimensions, never upscales a source-ratio video, and caps the long edge at 2560. The reducer rejects illegal actions by returning the current state plus a stable `lastError` string; it never touches formation state.

- [ ] **Step 8: Run tests and typecheck**

  Run: `npm.cmd run test:video-focus`

  Expected: exit code `0` and all three test files complete without output errors.

  Run: `npm.cmd run typecheck`

  Expected: exit code `0`.

---

### Task 3: Scaffold the isolated ChoreoVideoFocus Expo module

**Files:**
- Create: `modules/choreo-video-focus/package.json`
- Create: `modules/choreo-video-focus/expo-module.config.json`
- Create: `modules/choreo-video-focus/src/index.ts`
- Create: `modules/choreo-video-focus/ios/ChoreoVideoFocus.podspec`
- Create: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Create: `scripts/check-video-focus-native.mjs`
- Create: `tests/checkVideoFocusNative.test.mjs`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: Expo Modules Core only.
- Produces: iOS module `ChoreoVideoFocus`, JS package `choreo-video-focus`, `getCapabilities()`, and static readiness commands independent from `ChoreoPose`.

- [ ] **Step 1: Write the failing native-readiness test**

  The checker must require all of these conditions:

  ```js
  moduleConfig?.ios?.modules?.includes("ChoreoVideoFocusModule")
  swiftModule.includes('Name("ChoreoVideoFocus")')
  swiftModule.includes('AsyncFunction("getCapabilities")')
  podspec.includes("ExpoModulesCore")
  moduleIndex.includes('requireNativeModule("ChoreoVideoFocus")')
  packageJson?.dependencies?.["choreo-video-focus"] === "file:modules/choreo-video-focus"
  ```

  Run: `node tests/checkVideoFocusNative.test.mjs`

  Expected: FAIL because the package and module do not exist.

- [ ] **Step 2: Create the package metadata and module export**

  Use this package identity:

  ```json
  {
    "name": "choreo-video-focus",
    "version": "0.1.0",
    "description": "On-device iOS focused-person video processing for ChoreoStage.",
    "main": "src/index.ts",
    "private": true,
    "license": "MIT",
    "peerDependencies": { "expo": "*" },
    "dependencies": { "expo-modules-core": "*" }
  }
  ```

  `expo-module.config.json` must expose only iOS and only `ChoreoVideoFocusModule`. `src/index.ts` must call `requireNativeModule("ChoreoVideoFocus")`.

- [ ] **Step 3: Create a working native capability method**

  The first Swift module must be functional rather than a throwing placeholder:

  ```swift
  import ExpoModulesCore

  public class ChoreoVideoFocusModule: Module {
    public func definition() -> ModuleDefinition {
      Name("ChoreoVideoFocus")

      AsyncFunction("getCapabilities") { () -> [String: Any] in
        [
          "platform": "ios",
          "engine": "apple-vision-2d",
          "maxDurationSeconds": 600,
          "maxInputLongEdge": 4096,
          "maxOutputLongEdge": 2560,
          "aspectRatios": ["source", "9:16"],
          "processingLocation": "on-device"
        ]
      }
    }
  }
  ```

- [ ] **Step 4: Add the podspec without MediaPipe**

  Set iOS 15.1, Swift 5.9, source files `ios/**/*.{h,m,mm,swift}`, and only `s.dependency 'ExpoModulesCore'`. The podspec must not mention `MediaPipeTasksVision` or `ChoreoPose`.

- [ ] **Step 5: Link the local package and add scripts**

  Run:

  ```powershell
  npm.cmd install ./modules/choreo-video-focus
  ```

  Add:

  ```json
  "check:video-focus-native": "node scripts/check-video-focus-native.mjs",
  "test:video-focus-native-check": "node tests/checkVideoFocusNative.test.mjs"
  ```

- [ ] **Step 6: Run static and regression checks**

  Run: `npm.cmd run test:video-focus-native-check`

  Run: `npm.cmd run check:video-focus-native`

  Expected: both exit `0`, identify `ChoreoVideoFocus` as a distinct Apple-only module, and leave `check:ios-native` output unchanged.

---

### Task 4: Implement the first-pass Vision analyzer and private manifest

**Files:**
- Create: `modules/choreo-video-focus/ios/FocusModels.swift`
- Create: `modules/choreo-video-focus/ios/FocusVisionDetector.swift`
- Create: `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- Create: `modules/choreo-video-focus/ios/FocusJobRegistry.swift`
- Create: `modules/choreo-video-focus/ios/FocusAnalyzer.swift`
- Modify: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Modify: `scripts/check-video-focus-native.mjs`
- Modify: `tests/checkVideoFocusNative.test.mjs`

**Interfaces:**
- Consumes: `FocusAnalysisRequest` dictionary with normalized top-left target point and target timestamp.
- Produces: `analyzeVideo(request)`, `cancelJob({ jobId })`, `onProgress` events, and a versioned local manifest referenced by `FocusAnalysisResult.analysisUri`.

- [ ] **Step 1: Extend the static test to fail on missing analysis primitives**

  Require source evidence for `VNDetectHumanBodyPoseRequest`, `VNDetectFaceRectanglesRequest`, `AVAssetImageGenerator`, `maximumSize`, `appliesPreferredTrackTransform`, `sampleFps`, `targetTimestampMs`, `FocusManifest`, `JSONEncoder`, atomic manifest replacement, `cancelJob`, and `sendEvent("onProgress"`.

  Run: `npm.cmd run test:video-focus-native-check`

  Expected: FAIL listing the missing analyzer primitives.

- [ ] **Step 2: Define Codable native models with one coordinate system**

  Use normalized oriented-image top-left coordinates throughout:

  ```swift
  struct FocusPoint: Codable { let x: Double; let y: Double }
  struct FocusBBox: Codable {
    let x1: Double; let y1: Double; let x2: Double; let y2: Double
  }
  enum FocusTrackingState: String, Codable { case new, tracked, reacquired, lost }
  enum FocusReviewReason: String, Codable {
    case targetLost = "target_lost"
    case identityUncertain = "identity_uncertain"
    case targetFaceUncertain = "target_face_uncertain"
    case faceTrackGap = "face_track_gap"
  }
  struct FocusBodyObservation: Codable {
    let bbox: FocusBBox
    let confidence: Double
  }
  struct FocusFaceObservation: Codable {
    let bbox: FocusBBox
    let confidence: Double
  }
  struct FocusTargetSample: Codable {
    let timeMs: Int
    let bbox: FocusBBox
    let confidence: Double
    let state: FocusTrackingState
  }
  struct FocusFaceMaskSample: Codable {
    let trackId: String
    let timeMs: Int
    let bbox: FocusBBox
    let confidence: Double
    let targetAssociation: Bool
  }
  struct FocusReviewInterval: Codable {
    let id: String
    let startMs: Int
    let endMs: Int
    let reason: FocusReviewReason
    var resolved: Bool
    let mandatory: Bool
  }
  struct FocusManifest: Codable {
    let version: Int
    let jobId: String
    let sourceUri: String
    let durationMs: Int
    let sampleFps: Double
    let sourceWidth: Int
    let sourceHeight: Int
    let targetTrackId: String
    var targetSamples: [FocusTargetSample]
    var faceSamples: [FocusFaceMaskSample]
    var reviewIntervals: [FocusReviewInterval]
  }
  ```

- [ ] **Step 3: Implement oriented 720p observation extraction**

  `FocusVisionDetector` performs both requests on the same `CGImage`. For body pose observations, derive the bbox from recognized points with confidence >= 0.2; reject bodies with fewer than six usable joints. Convert Vision bottom-left rectangles to normalized top-left rectangles once at the detector boundary. Return every face above confidence 0.1 so privacy favors recall.

- [ ] **Step 4: Implement request validation and initial target selection**

  `FocusAnalyzer` must reject duration above 600 seconds, target point outside `[0,1]`, sample FPS outside 5-10 after clamping, and undecodable target frames. At `targetTimestampMs`, select the highest-confidence body whose bbox contains the tap; if none contains it, throw `target_not_found` without creating a manifest.

- [ ] **Step 5: Implement sampled frame iteration and actual progress**

  Configure `AVAssetImageGenerator` with:

  ```swift
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: 1280, height: 720)
  generator.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
  generator.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)
  ```

  Sample from the selected frame forward and backward so a target selected after the beginning can still be tracked across the complete video. Emit progress using processed sample count and actual duration; do not generate simulated percentages.

- [ ] **Step 6: Persist manifests atomically and checkpoint analysis**

  Store manifests under Application Support in `video-focus/<jobId>/analysis.json`. Write `analysis.next.json`, call `FileManager.replaceItemAt`, and checkpoint every 50 sampled frames. A repeated `analyzeVideo` request with the same job ID resumes only when source URI, duration, target timestamp, target point, and sample FPS match the checkpoint metadata.

- [ ] **Step 7: Implement cancellation without deleting the source**

  `FocusJobRegistry` uses `NSLock` around a set of cancelled job IDs. Every frame loop checks cancellation before decode and before checkpoint write. `cancelJob` removes preview and partial output files but retains a valid analysis checkpoint; it never removes the imported source URI.

- [ ] **Step 8: Run Windows source checks**

  Run: `npm.cmd run test:video-focus-native-check`

  Run: `npm.cmd run check:video-focus-native`

  Expected: exit code `0` with explicit analyzer, manifest, checkpoint, cancellation, and progress checks. Record that this does not compile Swift on Windows.

---

### Task 5: Add target continuity, privacy masks, review intervals, and correction

**Files:**
- Create: `modules/choreo-video-focus/ios/FocusTargetTracker.swift`
- Create: `modules/choreo-video-focus/ios/FocusFacePrivacyTracker.swift`
- Create: `modules/choreo-video-focus/ios/FocusReviewBuilder.swift`
- Modify: `modules/choreo-video-focus/ios/FocusAnalyzer.swift`
- Modify: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Create: `src/features/videoFocus/review.ts`
- Create: `tests/videoFocusReview.test.ts`
- Modify: `package.json`
- Modify: `tests/checkVideoFocusNative.test.mjs`

**Interfaces:**
- Consumes: body/face observations, selected target bbox, and optional `FocusTargetCorrection`.
- Produces: complete target samples, expanded face-mask samples, merged mandatory review intervals, and `applyTargetCorrection(request)`.

- [ ] **Step 1: Write failing review-domain tests**

  Add tests for contiguous interval merging, no silent identity switch, mandatory export blocking, and correction resolution:

  ```ts
  import {
    mergeFocusReviewIntervals,
    resolveFocusReviewAt,
  } from "../src/features/videoFocus/review";

  const merged = mergeFocusReviewIntervals([
    { id: "a", startMs: 1000, endMs: 1200, reason: "target_lost", resolved: false, mandatory: true },
    { id: "b", startMs: 1250, endMs: 1400, reason: "target_lost", resolved: false, mandatory: true },
  ], 100);
  if (merged.length !== 1 || merged[0].endMs !== 1400) {
    throw new Error("nearby equal-reason intervals must merge");
  }

  const resolved = resolveFocusReviewAt(merged, 1300);
  if (!resolved[0].resolved) {
    throw new Error("correction time inside interval must resolve that interval");
  }
  ```

  Append this test and `review.ts` to `test:video-focus`.

  Run: `npm.cmd run test:video-focus`

  Expected: FAIL because review helpers do not exist.

- [ ] **Step 2: Implement single-target tracking with ambiguity gates**

  `FocusTargetTracker` owns one `VNTrackObjectRequest`. On each sampled frame, combine the Vision prediction with fresh body detections. Accept a reacquisition only when the best candidate has IoU >= 0.05 or normalized center distance <= 0.18, total score >= 0.45, and a margin >= 0.08 over the second candidate. Otherwise append a `.lost` sample using the last stable bbox and create `identity_uncertain` or `target_lost` review; never select the largest or nearest person as an unconditional fallback.

- [ ] **Step 3: Hold the last crop without zooming out**

  Lost samples copy the last stable bbox and set confidence to zero. They must not expand the bbox, move its center, or substitute another person's bbox. Reacquired samples remain mandatory review until a correction confirms the identity boundary.

- [ ] **Step 4: Associate faces privacy-first**

  A face is target-associated only when its center lies in the upper 45% of the target body bbox, its width is between 8% and 75% of body width, and the association is unambiguous. Expand every non-target or uncertain mask by 30% horizontally and 40% vertically, clamp to `[0,1]`, and smooth only against the same face track. New faces receive new mask tracks immediately.

- [ ] **Step 5: Build mandatory review intervals**

  Merge adjacent events of the same reason when the gap is at most one sample interval. Emit:

  - `target_lost` for missing target observations;
  - `identity_uncertain` for ambiguous body matching or reacquisition;
  - `target_face_uncertain` when no face can be safely exempted for a visible target;
  - `face_track_gap` when a previously visible non-target face lacks a safe interpolated mask.

  Every interval is `mandatory: true` and `resolved: false` initially.

- [ ] **Step 6: Implement interval-local correction**

  Add native `applyTargetCorrection({ jobId, analysisUri, timeMs, point })`. Load the manifest, verify the point selects a body at `timeMs`, re-run tracking from one stable sample before the containing review interval through one stable sample after it, rebuild face associations and crop samples only in that window, atomically replace the manifest, and return the updated review summary.

- [ ] **Step 7: Complete pure review helpers and tests**

  `mergeFocusReviewIntervals` sorts without mutating input and retains `mandatory: true` if either interval is mandatory. `resolveFocusReviewAt` resolves only intervals containing the correction time; it does not resolve unrelated privacy gaps.

  Run: `npm.cmd run test:video-focus`

  Expected: exit code `0`.

- [ ] **Step 8: Extend and run native source checks**

  Require `VNTrackObjectRequest`, `ambiguityMargin`, `lastStableBBox`, `target_lost`, `identity_uncertain`, `target_face_uncertain`, `face_track_gap`, mask expansion, and `applyTargetCorrection`.

  Run: `npm.cmd run test:video-focus-native-check`

  Expected: exit code `0`.

---

### Task 6: Implement crop planning and frame preview

**Files:**
- Create: `modules/choreo-video-focus/ios/FocusCropPlanner.swift`
- Create: `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- Modify: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Create: `src/features/videoFocus/crop.ts`
- Create: `tests/videoFocusCrop.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: manifest target/face samples, source dimensions, timestamp, and `source | 9:16` aspect.
- Produces: deterministic crop keyframes and `renderPreviewFrame(request): FocusPreviewResult` using the same mosaic compositor as final export.

- [ ] **Step 1: Write failing crop tests**

  Test head/foot safety margins, edge clamping, smoothing limits, and exact loss behavior:

  ```ts
  import { planFocusCropSamples } from "../src/features/videoFocus/crop";

  const samples = planFocusCropSamples([
    { timeMs: 0, bbox: { x1: 0.4, y1: 0.1, x2: 0.6, y2: 0.9 }, confidence: 0.9, state: "tracked" },
    { timeMs: 100, bbox: { x1: 0.4, y1: 0.1, x2: 0.6, y2: 0.9 }, confidence: 0, state: "lost" },
  ], "9:16");
  if (JSON.stringify(samples[1].crop) !== JSON.stringify(samples[0].crop)) {
    throw new Error("lost target must hold the last crop exactly");
  }
  ```

  Append the test and `crop.ts` to `test:video-focus`.

- [ ] **Step 2: Implement deterministic crop planning in TypeScript**

  Expand tracked target bboxes by 20% of body height above the head, 8% below the feet, and 35% on each side before fitting the output aspect. Clamp to the source frame. Limit tracked-frame crop-center movement to 12% of frame width per second and scale change to 18% per second. A `.lost` sample copies the preceding crop byte-for-byte.

- [ ] **Step 3: Mirror the exact crop rules in Swift**

  `FocusCropPlanner` uses the same margin constants, aspect fitting, clamping, movement limits, and lost-sample hold rule. Put constants in one Swift enum and one TypeScript constant object with matching names so the source checker can compare values.

- [ ] **Step 4: Implement the shared mosaic compositor**

  `FocusFrameCompositor` receives an oriented `CIImage`, normalized crop rect, and non-target mask rects. Apply `CIPixellate` with scale `max(18, min(maskWidth, maskHeight) * imageLongEdge / 7)`, crop each pixelated result to the expanded mask rect, composite over the original, then crop and scale to the requested output size. Target-associated masks are omitted only when confidence and association are safe in the manifest.

- [ ] **Step 5: Implement timestamp preview rendering**

  `renderPreviewFrame` decodes one oriented frame with `AVAssetImageGenerator`, loads and interpolates the nearest manifest samples, composites masks and crop at a maximum preview long edge of 720, writes a JPEG under `video-focus/<jobId>/previews/<timeMs>-<aspect>.jpg`, and returns its URI and dimensions. Re-rendering the same key replaces the previous preview atomically.

- [ ] **Step 6: Run crop and contract tests**

  Run: `npm.cmd run test:video-focus`

  Expected: exit code `0`, including exact hold-without-zoom behavior.

  Run: `npm.cmd run test:video-focus-native-check`

  Expected: exit code `0` with CropPlanner and shared compositor checks.

---

### Task 7: Implement AVFoundation 2K export with audio and cleanup

**Files:**
- Create: `modules/choreo-video-focus/ios/FocusRenderer.swift`
- Modify: `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- Modify: `modules/choreo-video-focus/ios/FocusJobRegistry.swift`
- Modify: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Modify: `scripts/check-video-focus-native.mjs`
- Modify: `tests/checkVideoFocusNative.test.mjs`

**Interfaces:**
- Consumes: `FocusExportRequest`, a resolved manifest, and progress/cancellation closures.
- Produces: `exportVideo(request): FocusExportResult`, source-ratio or 9:16 H.264 MP4, original audio timeline, actual export progress, and deterministic partial-file cleanup.

- [ ] **Step 1: Make source checks fail on missing renderer guarantees**

  Require `AVAssetReader`, `AVAssetReaderVideoCompositionOutput`, `AVAssetWriter`, `AVAssetWriterInputPixelBufferAdaptor`, an audio reader output and writer input, `CIPixellate`, a per-frame `VNDetectFaceRectanglesRequest` safety pass, `maxLongEdge`, `2560`, `.mp4`, progress events, cancellation checks, `deleteJob`, path containment checks, and partial-output removal.

  Run: `npm.cmd run test:video-focus-native-check`

  Expected: FAIL listing missing render primitives.

- [ ] **Step 2: Reject unsafe export requests before creating output**

  `exportVideo` must load the manifest and reject when source URI differs, any mandatory review remains unresolved, aspect ratio is not `source` or `9:16`, `maxLongEdge` is not exactly 2560, audio preservation is false, or anonymization is not `mosaic`.

- [ ] **Step 3: Calculate even 2K output dimensions**

  Source ratio preserves source orientation and never upscales. 9:16 uses at most 1440x2560. Round both dimensions down to even integers and verify neither dimension is zero before starting `AVAssetWriter`.

- [ ] **Step 4: Build oriented frame reading and writing**

  Use `AVAssetReaderVideoCompositionOutput` with 32BGRA pixel buffers and a video composition that applies the preferred track transform. Configure H.264 at the calculated dimensions, preserve source frame timing, and render each frame through `FocusFrameCompositor` with interpolated crop and mask samples.

  Before compositing each output frame, run `VNDetectFaceRectanglesRequest` on a maximum-720-long-edge derivative of that exact frame. Map detections back to normalized source coordinates. Any detected face not already covered by a non-target mask receives an immediate expanded mask. A face may remain clear only when its center is unambiguously inside the upper 45% of the interpolated target body bbox and no review boundary overlaps the timestamp. This per-frame safety pass prevents a face that appears between 5-10 FPS analysis samples from leaking into the export.

- [ ] **Step 5: Preserve audio synchronization**

  If the source has audio, use a separate `AVAssetReaderTrackOutput` and matching `AVAssetWriterInput`. Append samples with original presentation timestamps. If the source has no audio track, complete successfully with video only. Do not synthesize silence or change duration.

- [ ] **Step 6: Emit real progress and honor cancellation**

  Compute `processedMs` from each video sample presentation timestamp. Emit only when processed time advances by at least 250 ms. On cancellation, reader failure, writer failure, or disk error, cancel reading/writing, delete the partial MP4, retain the analysis manifest, and return a stable error code.

- [ ] **Step 7: Finalize output atomically**

  Write to `<jobId>.partial.mp4`, wait for both video and audio inputs to finish, call `finishWriting`, then move to `<jobId>.mp4`. Return actual dimensions and duration from the finalized asset. Never overwrite the imported source URI.

  Add `deleteJob({ jobId, analysisUri, outputUri })` to remove only files contained by Application Support `video-focus/<jobId>` and the named finalized output. Resolve and standardize every URL before deletion; reject any path outside those roots. The method must not accept or delete the imported source URI.

- [ ] **Step 8: Run static readiness checks**

  Run: `npm.cmd run test:video-focus-native-check`

  Run: `npm.cmd run check:video-focus-native`

  Expected: exit code `0` and explicit confirmation of reader/writer, audio, mosaic, 2K, progress, cancellation, and cleanup source contracts. Record that output quality and audio sync remain unverified until Task 10.

---

### Task 8: Add the JS bridge, local job store, and controller hook

**Files:**
- Create: `src/native/ChoreoVideoFocus.ts`
- Create: `src/features/videoFocus/storage.ts`
- Create: `src/features/videoFocus/useVideoFocusJob.ts`
- Create: `tests/videoFocusNativeBridge.test.ts`
- Create: `tests/videoFocusStorage.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: native `getCapabilities`, `analyzeVideo`, `applyTargetCorrection`, `renderPreviewFrame`, `exportVideo`, `cancelJob`, and progress events.
- Produces: normalized Promise APIs, reducer actions, storage key `choreostage.video-focus.jobs.v1`, resumable job summaries, and cleanup methods without importing formation code.

- [ ] **Step 1: Write failing bridge tests with an injected native module**

  Test that requests use exact literals, unknown native results are normalized, native-unavailable errors mention an iOS development build, and unresolved review prevents wrapper export before native invocation.

  ```ts
  import { createChoreoVideoFocusClient } from "../src/native/ChoreoVideoFocus";

  let exportCalls = 0;
  const client = createChoreoVideoFocusClient({
    getCapabilities: async () => ({}),
    analyzeVideo: async () => ({}),
    applyTargetCorrection: async () => ({}),
    renderPreviewFrame: async () => ({}),
    exportVideo: async () => { exportCalls += 1; return {}; },
    cancelJob: async () => undefined,
    deleteJob: async () => undefined,
  });

  await client.exportVideo({
    jobId: "focus-1",
    uri: "file:///dance.mov",
    analysisUri: "file:///analysis.json",
    aspectRatio: "9:16",
    maxLongEdge: 2560,
    anonymization: "mosaic",
    preserveAudio: true,
  }, [{
    id: "r1",
    startMs: 1,
    endMs: 2,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
  }]).then(
    () => { throw new Error("unsafe export must reject"); },
    () => undefined,
  );
  if (exportCalls !== 0) throw new Error("native export must not be invoked");
  ```

- [ ] **Step 2: Write failing persistence tests**

  Serialize and restore a job with video metadata, analysis URI, review summary, corrections, selected aspect, and output URI. Assert the JSON contains no `formations`, `formationMarkers`, `danceProject`, face embedding, or raw frame bytes.

- [ ] **Step 3: Implement a strict injectable bridge**

  Load `requireNativeModule("ChoreoVideoFocus")` only inside the default-client factory so tests can inject a module. Normalize every result through `contract.ts`; never cast an unknown native dictionary directly to an app type. Subscribe to `onProgress` and ignore events whose job ID is not the active job.

- [ ] **Step 4: Implement a separate job store**

  Use only `choreostage.video-focus.jobs.v1`. Persist small job metadata and manifest/output URIs in AsyncStorage; keep frame tracks inside the native manifest file. `deleteFocusJob` calls native `deleteJob` before removing metadata. It must never call `saveProject`, `loadProject`, `exportProjectJSON`, or `.dance` helpers.

- [ ] **Step 5: Implement the controller hook**

  `useVideoFocusJob` owns the reducer, subscribes to real progress, and exposes:

  ```ts
  selectVideo(video: VideoInfo): void;
  selectTarget(input: { timeMs: number; point: FocusPoint }): Promise<void>;
  applyCorrection(input: FocusTargetCorrection): Promise<void>;
  renderPreview(input: { timeMs: number; aspectRatio: FocusAspectRatio }): Promise<FocusPreviewResult>;
  exportVideo(aspectRatio: FocusAspectRatio): Promise<FocusExportResult>;
  cancel(): Promise<void>;
  reset(): Promise<void>;
  ```

  It pauses analysis work on AppState background by calling `cancelJob` after the latest checkpoint, marks export interruption as retryable, and resumes analysis with the same job ID when returning to the foreground.

- [ ] **Step 6: Run bridge, storage, and type tests**

  Append new tests and source files to `test:video-focus`.

  Run: `npm.cmd run test:video-focus`

  Run: `npm.cmd run typecheck`

  Expected: both exit `0`.

---

### Task 9: Build the separate iPhone flow and output actions

**Files:**
- Create: `app/focus-video.tsx`
- Create: `src/features/videoFocus/FocusVideoScreen.tsx`
- Create: `src/features/videoFocus/FocusVideoCanvas.tsx`
- Create: `src/features/videoFocus/FocusProgressCard.tsx`
- Create: `src/features/videoFocus/FocusReviewTimeline.tsx`
- Create: `src/features/videoFocus/FocusExportPanel.tsx`
- Create: `tests/videoFocusIsolation.test.mjs`
- Modify: `app/index.tsx`
- Modify: `app/_layout.tsx`
- Modify: `app.json`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: `useVideoPicker`, generic `VideoPlayer`, `useVideoFocusJob`, dark studio tokens, Expo Router, expo-media-library, and expo-sharing.
- Produces: a distinct home tool entry, target tap UI, actual-stage progress, review/reselection timeline, preview frames, aspect selection, export, Photos save, and Files sharing.

- [ ] **Step 1: Write the isolation source test first**

  `tests/videoFocusIsolation.test.mjs` reads every file under `src/features/videoFocus`, `app/focus-video.tsx`, and `modules/choreo-video-focus`, then fails if it finds any of these business imports or strings:

  ```js
  const forbidden = [
    "ChoreographyContext",
    "useChoreography",
    "FormationMarker",
    "projectStorage",
    "saveProject",
    "loadProject",
    ".dance",
    "ChoreoPose",
    "MediaPipe",
  ];
  ```

  It separately verifies that `app/index.tsx` links to `/focus-video` and still links the formation import handler to `/editor`.

  Run: `node tests/videoFocusIsolation.test.mjs`

  Expected: FAIL because the route and feature UI do not exist.

- [ ] **Step 2: Add Photos support with Expo-compatible dependency resolution**

  Run:

  ```powershell
  npx.cmd expo install expo-media-library
  ```

  Add `expo-media-library` to `app.json` plugins and add `NSPhotoLibraryAddUsageDescription` with user-facing copy explaining that it saves the processed video. Keep the existing video-read permission description.

- [ ] **Step 3: Add a distinct home entry without changing formation import**

  Add a separate raised card below the formation hero titled `单人跟拍`, subtitle `自动跟随你，并给其他人的脸打码`, and a `开始处理` action that only calls `router.push("/focus-video")`. Do not reuse `handleNewProject`, reset choreography state, set `autoAnalyze`, or rename the formation hero.

- [ ] **Step 4: Add the dedicated route**

  `app/focus-video.tsx` renders only `FocusVideoScreen`. Register it in `_layout.tsx` with title `单人跟拍` and a native back button. The screen may be under global providers structurally, but it must not import or consume them.

- [ ] **Step 5: Implement target selection canvas**

  Reuse generic `VideoPlayer` for playback. Overlay a feature-local `Pressable` whose layout is mapped through `mapPressToVideoPoint`; reject taps in contain black bars. Pause on selection, show a clear target box, and require one confirmation tap before starting analysis. The UI displays the 10-minute limit before opening the picker and reports picker permission/load errors using existing patterns.

- [ ] **Step 6: Implement real-stage progress and review**

  Show only `正在分析人物`, `正在生成预览`, or `正在导出视频`, plus actual processed time over duration. `FocusReviewTimeline` renders mandatory intervals in amber/red, seeks to interval start, and presents `重新点击本人`. Applying a correction updates only that interval and disables export until every mandatory interval is resolved.

- [ ] **Step 7: Implement preview and export controls**

  Let the user choose `原比例` or `9:16`. Scrubbing requests a 720-long-edge native preview frame that uses the same crop/mosaic compositor as export. The export panel states `最高 2K · 保留原声音` and calls the wrapper with exact constants `2560`, `mosaic`, and `preserveAudio: true`.

- [ ] **Step 8: Add Photos and Files output actions**

  After successful export, `保存到相册` requests add-only permission and calls `MediaLibrary.saveToLibraryAsync(outputUri)`. `保存到文件` calls `Sharing.shareAsync(outputUri, { mimeType: "video/mp4", UTI: "public.mpeg-4" })`. Neither action changes job completion or deletes the output on user cancellation.

- [ ] **Step 9: Verify isolation, type safety, and portrait layout**

  Run: `node tests/videoFocusIsolation.test.mjs`

  Run: `npm.cmd run test:video-focus`

  Run: `npm.cmd run typecheck`

  Expected: all exit `0`.

  Inspect the home and `/focus-video` shell at 390x844 on Windows. Verify the two features have separate labels/actions, there is no document-level horizontal overflow, and unsupported Web state does not claim that Vision or export ran.

---

### Task 10: Complete regression checks and real-iPhone acceptance

**Files:**
- Create: `docs/ios-focused-person-video-runbook.md`
- Create: `agent_workspace/handoffs/T-106_worker.yaml`
- Create: `agent_workspace/handoffs/T-107_worker.yaml`
- Create: `agent_workspace/handoffs/T-108_worker.yaml`
- Create after device evidence: `agent_workspace/handoffs/T-109_quality_gate.yaml`
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`
- Modify: `agent_workspace/INBOX.md`

**Interfaces:**
- Consumes: completed T-106 through T-108 code and an active Apple Developer Team for T-109.
- Produces: reproducible Windows evidence, a signed development build procedure, real-device evidence, and honest workflow state.

- [ ] **Step 1: Write a runbook with exact fixture classes**

  Require at least five local, uncommitted videos covering:

  1. stable target with several background faces;
  2. fast horizontal target movement;
  3. target crossing another similarly sized person;
  4. temporary occlusion;
  5. temporary out-of-frame target.

  For each clip, record duration, dimensions, chosen target frame/point, review intervals, corrections, output aspect, output dimensions, processing time, peak memory, heat observation, non-target face leaks, target switches, audio offset, and final result.

- [ ] **Step 2: Run the complete Windows verification set**

  Run:

  ```powershell
  npm.cmd run typecheck
  npm.cmd run test:video-focus
  npm.cmd run test:video-focus-native-check
  npm.cmd run check:video-focus-native
  node tests/videoFocusIsolation.test.mjs
  npm.cmd run test:recognition-evaluation
  npm.cmd run test:ios-native-check
  npm.cmd run check:ios-native
  ```

  Expected: every command exits `0`. Existing formation-analysis test output and readiness output remain unchanged except for independent package-lock additions.

- [ ] **Step 3: Prepare the device build only after Apple Team activation**

  Verify `eas.cmd account:view` and Apple Developer membership first. Once an active Team is visible, run:

  ```powershell
  eas.cmd device:create
  eas.cmd build --platform ios --profile development
  ```

  Expected: the device is registered and EAS produces an installable signed development build. If Apple still reports no team, keep T-109 at `todo`/`human`; do not mark the feature device-verified.

- [ ] **Step 4: Execute the real-device workflow**

  On the registered iPhone, complete import, target selection, analysis, every mandatory review correction, preview, source-ratio export, 9:16 export, Photos save, Files share, and reopen for at least the stable, crossing, occlusion, and out-of-frame clips.

- [ ] **Step 5: Inspect privacy and identity frame-by-frame around hard events**

  Review exported frames from 500 ms before through 500 ms after every crossing, occlusion, face-track gap, and reacquisition. Acceptance requires no silent target switch, no zoom-out during target loss, and no visible non-target face without an expanded mosaic. Any leak or wrong target returns T-107 or T-108 to Worker with exact timestamp evidence.

- [ ] **Step 6: Verify media properties**

  Confirm source ratio and 9:16 output dimensions have long edge <= 2560, duration differs from source by no more than one source frame, audio offset is <= 50 ms at start/middle/end checks, orientation is correct, and the original source file remains unchanged.

- [ ] **Step 7: Synchronize workflow state honestly**

  Route T-106 through T-108 using Worker and Tester evidence as each deliverable completes. Mark T-109 done only after Quality Gate evidence from a real iPhone. Keep T-104 unchanged because it belongs to the separate formation dual-engine evaluation.
