# T-108 Video Focus Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the isolated iPhone video-focus workflow from the approved Task 6 preview stage through private 2K export, resumable app state, user review UI, Photos/Files output, and Windows-verifiable EAS build readiness.

**Architecture:** Keep native video analysis and rendering inside the local `choreo-video-focus` Expo module. Expose a strictly normalized TypeScript bridge, persist only small feature-local job metadata, and drive a dedicated iPhone route that does not import formation or `.dance` business state. Preview and export share `FocusFrameCompositor`; unresolved mandatory review blocks export in both TypeScript and Swift.

**Tech Stack:** Expo SDK 54, React Native 0.81, TypeScript 5.9, Expo Modules Core, Swift 5.9, AVFoundation, Vision, Core Image, AsyncStorage, Expo Media Library, Expo Sharing, EAS Development Build.

## Global Constraints

- iPhone is the shipping target; Web is a Windows inspection surface only.
- Source videos must be local, at most 600 seconds, and at most 4096 pixels on the long edge.
- Export accepts only `source` and `9:16`; `maxLongEdge` is exactly `2560`.
- 9:16 output is at most `1440x2560`; all output dimensions are positive even integers and source video is never upscaled.
- `anonymization` is exactly `"mosaic"` and `preserveAudio` is exactly `true`.
- Preview and export use the same `FocusFrameCompositor` crop and mask rules.
- Any unresolved mandatory review interval blocks export in TypeScript and Swift.
- Target loss holds the last safe crop; it never zooms out or silently selects a nearby person.
- Job cleanup may remove only the standardized `Application Support/video-focus/<jobId>` tree and the named finalized output. It must never remove the imported source.
- Feature-local files must not import `ChoreographyContext`, `FormationMarker`, `projectStorage`, `.dance`, `ChoreoPose`, or MediaPipe.
- Existing Task 6 preview behavior remains intact.
- Stage and commit only files named by the active task. Preserve unrelated dirty-worktree changes.
- Windows checks do not prove Swift compilation, signed installation, runtime privacy, media quality, audio sync, memory, heat, or interruption behavior; those remain T-109.

---

## File Responsibility Map

### Native export

- `modules/choreo-video-focus/ios/FocusRenderer.swift`: AVAssetReader/Writer orchestration, even output sizing, video/audio append loops, progress, cancellation, partial-file lifecycle, and final result.
- `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`: shared crop and mosaic rendering for preview and export; no file or job ownership.
- `modules/choreo-video-focus/ios/FocusManifestStore.swift`: standardized job, manifest, preview, partial-output, and finalized-output paths plus containment checks.
- `modules/choreo-video-focus/ios/FocusJobRegistry.swift`: single-flight ownership, cancellation, and per-job I/O locks.
- `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`: request validation and Expo methods only; delegates rendering and deletion.
- `scripts/check-video-focus-native.mjs`: source-readiness predicates for the native export and wrapper contracts.
- `tests/checkVideoFocusNative.test.mjs`: positive fixture and one destructive mutation per required export guarantee.

### TypeScript control

- `src/native/ChoreoVideoFocus.ts`: injectable native boundary, request validation, unknown-result normalization, progress filtering, export and deletion APIs.
- `src/features/videoFocus/storage.ts`: AsyncStorage persistence under `choreostage.video-focus.jobs.v1`.
- `src/features/videoFocus/useVideoFocusJob.ts`: reducer/controller lifecycle, progress subscription, checkpoint cancellation, retry, and cleanup.
- `src/features/videoFocus/jobState.ts`: pure state transitions only.
- `tests/videoFocusNativeBridge.test.ts`: native boundary and fail-closed export tests.
- `tests/videoFocusStorage.test.ts`: persistence round-trip and forbidden-data tests.

### iPhone product flow

- `app/focus-video.tsx`: route wrapper only.
- `src/features/videoFocus/FocusVideoScreen.tsx`: screen-level orchestration and user-visible errors.
- `src/features/videoFocus/FocusVideoCanvas.tsx`: generic player plus contain-aware target tap overlay.
- `src/features/videoFocus/FocusProgressCard.tsx`: actual phase and processed-time display.
- `src/features/videoFocus/FocusReviewTimeline.tsx`: mandatory interval navigation and target correction.
- `src/features/videoFocus/FocusExportPanel.tsx`: aspect choice, preview, export, Photos, and Files actions.
- `tests/videoFocusIsolation.test.mjs`: source-level feature isolation and home-route contract.

### Acceptance documentation

- `docs/ios-focused-person-video-runbook.md`: T-109 device fixtures, measurements, and acceptance table.
- `agent_workspace/tasks/T-108.md`: A1 evidence and explicit T-109 boundary.

---

### Task 1: Native 2K Export, Audio, and Safe Cleanup

**Files:**
- Create: `modules/choreo-video-focus/ios/FocusRenderer.swift`
- Modify: `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- Modify: `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- Modify: `modules/choreo-video-focus/ios/FocusJobRegistry.swift`
- Modify: `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Modify: `scripts/check-video-focus-native.mjs`
- Modify: `tests/checkVideoFocusNative.test.mjs`

**Interfaces:**
- Consumes: `FocusExportRequest` dictionary fields matching the TypeScript type; `FocusManifest`; `FocusFrameCompositor.Input`; `FocusJobRegistry.isCancelled(jobId:)`.
- Produces: Expo `exportVideo(request)` returning `{ uri, width, height, durationMs }`; Expo `deleteJob(request)` returning `Void`; export progress events `{ jobId, phase: "export", processedMs, durationMs }`.

- [ ] **Step 1: Add failing native-readiness predicates**

Extend `evaluateVideoFocusNativeReadiness` with separate checks for:

```js
const task7Requirements = [
  "AVAssetReader",
  "AVAssetReaderVideoCompositionOutput",
  "AVAssetWriter",
  "AVAssetWriterInputPixelBufferAdaptor",
  "AVAssetReaderTrackOutput",
  "preserveAudio",
  "VNDetectFaceRectanglesRequest",
  "CIPixellate",
  "2560",
  ".partial.mp4",
  "finishWriting",
  "deleteJob",
];
```

Add destructive fixtures that remove each semantic group from otherwise valid Swift sources: request guards, even-size calculation, video reader/writer, audio path, per-frame face safety pass, cancellation cleanup, atomic rename, and containment-safe deletion.

- [ ] **Step 2: Run the native checker test and confirm the new checks fail**

Run:

```powershell
npm.cmd run test:video-focus-native-check
```

Expected: non-zero exit identifying missing Task 7 renderer/export guarantees while all existing Task 4 and Task 6 checks remain green.

- [ ] **Step 3: Add native request and result models**

In `FocusRenderer.swift`, define focused internal models:

```swift
struct FocusExportRequest {
  let jobId: String
  let uri: String
  let analysisUri: String
  let aspectRatio: String
  let maxLongEdge: Int
  let anonymization: String
  let preserveAudio: Bool
}

struct FocusExportResult {
  let uri: String
  let width: Int
  let height: Int
  let durationMs: Int

  var dictionary: [String: Any] {
    ["uri": uri, "width": width, "height": height, "durationMs": durationMs]
  }
}
```

Parsing must reject a malformed job ID, non-local URI, non-file analysis URI, source/manifest mismatch, unsupported aspect, `maxLongEdge != 2560`, `anonymization != "mosaic"`, `preserveAudio != true`, and any unresolved mandatory review.

- [ ] **Step 4: Add path ownership helpers**

Add focused methods to `FocusManifestStore`:

```swift
func partialExportURL(jobId: String) throws -> URL
func finalExportURL(jobId: String) throws -> URL
func validateOwnedURL(_ url: URL, jobId: String) throws -> URL
func deleteJobArtifacts(jobId: String, outputURL: URL?) throws
```

Standardize and resolve symlinks before comparison. `deleteJobArtifacts` must reject the manifest source URL and any path outside the job directory or exact finalized output.

- [ ] **Step 5: Implement even output sizing**

Calculate output from the oriented source:

```swift
static func outputSize(
  sourceWidth: Int,
  sourceHeight: Int,
  aspectRatio: String,
  maxLongEdge: Int
) throws -> CGSize
```

For `source`, preserve ratio and never upscale. For `9:16`, cap at `1440x2560`. Round both dimensions down to positive even integers.

- [ ] **Step 6: Implement video reading and writing**

Use `AVAssetReaderVideoCompositionOutput` with a composition that applies the preferred track transform. Configure H.264 through `AVAssetWriterInputPixelBufferAdaptor`. Preserve each source presentation timestamp and pass every frame through `FocusFrameCompositor`.

Before compositing each exported frame:

```swift
let faceRequest = VNDetectFaceRectanglesRequest()
```

Run the request on a maximum-720-long-edge derivative of that exact frame. Map detections back to normalized source coordinates. Add an expanded mask for every detected face not already covered by a non-target mask. A face can remain clear only when its center is unambiguously inside the upper 45% of the current target body box and no mandatory review overlaps the timestamp.

- [ ] **Step 7: Preserve source audio**

If the asset has an audio track, read it using `AVAssetReaderTrackOutput` and append it to a matching `AVAssetWriterInput` with original timestamps. If no audio track exists, finish with video only. Do not synthesize silence or modify duration.

- [ ] **Step 8: Add progress, cancellation, and atomic completion**

Emit export progress only when processed media time advances by at least 250 ms. Before each append and before final rename, check:

```swift
guard !jobRegistry.isCancelled(jobId: request.jobId) else {
  throw FocusRendererError.cancelled
}
```

Write to `<jobId>.partial.mp4`, call `finishWriting`, validate writer status, then move atomically to `<jobId>.mp4`. Every failure path removes the partial file and leaves `analysis.json` intact.

- [ ] **Step 9: Expose export and deletion through Expo**

In `ChoreoVideoFocusModule.definition()` add:

```swift
AsyncFunction("exportVideo") { (request: [String: Any]) -> [String: Any] in
  try self.renderer.export(dictionary: request) { event in
    self.sendEvent("onProgress", event.dictionary)
  }.dictionary
}

AsyncFunction("deleteJob") { (request: [String: Any]) throws -> Void in
  try self.renderer.deleteJob(dictionary: request)
}
```

Keep request parsing in the delegated renderer and keep the module method bodies small.

- [ ] **Step 10: Run Task 1 verification**

Run:

```powershell
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run test:video-focus
npm.cmd run typecheck
```

Expected: every command exits `0`; readiness names the Task 7 export, audio, privacy, cleanup, and bridge guarantees. Record that Swift compilation and runtime media properties remain unverified.

- [ ] **Step 11: Commit only Task 1 files**

```powershell
git add -- modules/choreo-video-focus/ios/FocusRenderer.swift modules/choreo-video-focus/ios/FocusFrameCompositor.swift modules/choreo-video-focus/ios/FocusManifestStore.swift modules/choreo-video-focus/ios/FocusJobRegistry.swift modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift scripts/check-video-focus-native.mjs tests/checkVideoFocusNative.test.mjs
git diff --cached --check
git commit -m "Implement native video focus export"
```

---

### Task 2: Strict Bridge, Persistence, and Controller

**Files:**
- Modify: `src/native/ChoreoVideoFocus.ts`
- Modify: `src/features/videoFocus/jobState.ts`
- Create: `src/features/videoFocus/storage.ts`
- Create: `src/features/videoFocus/useVideoFocusJob.ts`
- Create: `tests/videoFocusNativeBridge.test.ts`
- Create: `tests/videoFocusStorage.test.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: native `exportVideo`, `deleteJob`, `cancelJob`, `renderPreviewFrame`, `applyTargetCorrection`, `analyzeVideo`, and `onProgress`.
- Produces: `exportVideo(request, reviewIntervals)`, `deleteJob(input)`, `VideoFocusStoredJob`, `saveFocusJob`, `loadFocusJobs`, `deleteFocusJob`, and `useVideoFocusJob`.

- [ ] **Step 1: Write failing bridge tests**

Test exact literals and fail-closed export:

```ts
const reviews: FocusReviewInterval[] = [{
  id: "review-1",
  startMs: 1000,
  endMs: 2000,
  reason: "target_lost",
  resolved: false,
  mandatory: true,
}];

await assert.rejects(
  () => exportVideo({
    jobId: "focus-1",
    uri: "file:///dance.mov",
    analysisUri: "file:///analysis.json",
    aspectRatio: "9:16",
    maxLongEdge: 2560,
    anonymization: "mosaic",
    preserveAudio: true,
  }, reviews),
  /mandatory review/i,
);
assert.equal(nativeExportCalls, 0);
```

Also test malformed native export results, local output URI enforcement, positive even dimensions, duration domain, unavailable-module wording, and `deleteJob` not accepting the source URI as a deletion target.

- [ ] **Step 2: Run the bridge test and confirm it fails**

Append the new test to `test:video-focus`, then run:

```powershell
npm.cmd run test:video-focus
```

Expected: FAIL because export/deletion wrapper operations are absent.

- [ ] **Step 3: Extend the native wrapper**

Add native operations:

```ts
exportVideo(request: FocusExportRequest): Promise<unknown>;
deleteJob(request: {
  jobId: string;
  analysisUri: string;
  outputUri?: string;
}): Promise<unknown>;
```

Expose:

```ts
export async function exportVideo(
  request: FocusExportRequest,
  reviewIntervals: readonly FocusReviewInterval[],
): Promise<FocusExportResult>;

export async function deleteJob(input: {
  jobId: string;
  analysisUri: string;
  outputUri?: string;
}): Promise<void>;
```

Validate all request literals before calling native. Normalize every unknown native response field; do not cast unknown dictionaries to app types.

- [ ] **Step 4: Write failing persistence tests**

Define the persisted shape in the test:

```ts
const stored: VideoFocusStoredJob = {
  version: 1,
  jobId: "focus-1",
  video,
  target: { timestampMs: 1200, point: { x: 0.5, y: 0.4 } },
  analysisUri: "file:///analysis.json",
  reviewIntervals: [],
  corrections: [],
  aspectRatio: "source",
  outputUri: "file:///focus-1.mp4",
  updatedAt: 1,
};
```

Round-trip it through an injected key-value store and assert serialized JSON contains none of: `formations`, `formationMarkers`, `danceProject`, `.dance`, face embeddings, or frame bytes.

- [ ] **Step 5: Implement feature-local storage**

Use exactly:

```ts
export const VIDEO_FOCUS_STORAGE_KEY = "choreostage.video-focus.jobs.v1";
```

Implement:

```ts
export async function saveFocusJob(job: VideoFocusStoredJob): Promise<void>;
export async function loadFocusJobs(): Promise<VideoFocusStoredJob[]>;
export async function deleteFocusJob(job: VideoFocusStoredJob): Promise<void>;
```

`deleteFocusJob` calls native `deleteJob` before removing metadata. Storage imports no project or formation helper.

- [ ] **Step 6: Extend the pure reducer**

Add explicit actions for restore, correction result, preview, progress, retry, and reset. Preserve illegal-transition detection. `FAILED` must retain resumable analysis data; `RESET` returns `initialVideoFocusState`.

- [ ] **Step 7: Implement the controller hook**

Expose:

```ts
export interface UseVideoFocusJobResult {
  state: VideoFocusJobState;
  selectVideo(video: Readonly<VideoInfo>): void;
  selectTarget(input: { timeMs: number; point: FocusPoint }): Promise<void>;
  applyCorrection(input: FocusTargetCorrection): Promise<void>;
  renderPreview(input: {
    timeMs: number;
    aspectRatio: FocusAspectRatio;
  }): Promise<FocusPreviewResult>;
  exportVideo(aspectRatio: FocusAspectRatio): Promise<FocusExportResult>;
  cancel(): Promise<void>;
  retry(): Promise<void>;
  reset(): Promise<void>;
}
```

Generate `jobId` with alphanumeric, hyphen, and underscore only. Subscribe once to native progress and ignore events for other jobs. On AppState background, cancel analysis after its latest checkpoint. Export interruption is retryable and retains analysis.

- [ ] **Step 8: Run Task 2 verification**

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run typecheck
```

Expected: all exit `0`.

- [ ] **Step 9: Commit only Task 2 files**

```powershell
git add -- src/native/ChoreoVideoFocus.ts src/features/videoFocus/jobState.ts src/features/videoFocus/storage.ts src/features/videoFocus/useVideoFocusJob.ts tests/videoFocusNativeBridge.test.ts tests/videoFocusStorage.test.ts package.json
git diff --cached --check
git commit -m "Add resumable video focus controller"
```

---

### Task 3: Dedicated iPhone Flow and Output Actions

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
- Consumes: `useVideoPicker`, `VideoPlayer`, `mapPressToVideoPoint`, `useVideoFocusJob`, `expo-media-library`, `expo-sharing`, and Expo Router.
- Produces: `/focus-video`, target confirmation UI, real-stage progress, mandatory review correction, preview/aspect controls, export, Photos save, and Files share.

- [ ] **Step 1: Write the failing isolation test**

Read all files under `src/features/videoFocus`, `app/focus-video.tsx`, and `modules/choreo-video-focus`. Reject these business tokens:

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

Separately assert that `app/index.tsx` links to `/focus-video` while its existing formation action still links to `/editor`.

- [ ] **Step 2: Run the isolation test and confirm it fails**

```powershell
node tests/videoFocusIsolation.test.mjs
```

Expected: FAIL because the route and feature UI do not exist.

- [ ] **Step 3: Add Expo Media Library**

Run:

```powershell
npx.cmd expo install expo-media-library
```

Add the plugin and `NSPhotoLibraryAddUsageDescription` explaining that the app saves the processed video. Preserve the existing video-read permission text.

- [ ] **Step 4: Add a distinct home entry**

Add a card titled `单人跟拍`, subtitle `自动跟随本人，并给其他人的脸打码`, and action `开始处理` that only calls:

```ts
router.push("/focus-video");
```

Do not call `handleNewProject`, reset choreography state, set `autoAnalyze`, or rename the formation entry.

- [ ] **Step 5: Add the route wrapper**

`app/focus-video.tsx` contains only:

```tsx
import FocusVideoScreen from "../src/features/videoFocus/FocusVideoScreen";

export default function FocusVideoRoute() {
  return <FocusVideoScreen />;
}
```

Register it in `_layout.tsx` with title `单人跟拍` and native back navigation.

- [ ] **Step 6: Implement target selection**

Use `VideoPlayer` for playback. Overlay a feature-local `Pressable` whose layout is passed to `mapPressToVideoPoint`. Reject black-bar taps, pause after selection, draw a visible target box, and require confirmation before analysis. Show the 10-minute limit before opening the picker.

- [ ] **Step 7: Implement progress and mandatory review**

Display only:

- `正在分析人物`
- `正在生成预览`
- `正在导出视频`

Show actual `processedMs / durationMs`. Review rows seek to `startMs`, distinguish unresolved mandatory intervals, and call `applyCorrection` after the user reselects the target. Export remains disabled until all mandatory reviews resolve.

- [ ] **Step 8: Implement preview and export controls**

Allow `原比例` and `9:16`. Scrubbing calls the native 720p preview path. Export calls the controller with exact constants `2560`, `"mosaic"`, and `true`, and displays `最高 2K · 保留原声音`.

- [ ] **Step 9: Implement Photos and Files actions**

Photos:

```ts
const permission = await MediaLibrary.requestPermissionsAsync(true);
if (permission.granted) {
  await MediaLibrary.saveToLibraryAsync(outputUri);
}
```

Files:

```ts
await Sharing.shareAsync(outputUri, {
  mimeType: "video/mp4",
  UTI: "public.mpeg-4",
});
```

Permission denial, save failure, or share cancellation must retain the output URI and completed state.

- [ ] **Step 10: Run Task 3 verification**

Run:

```powershell
node tests/videoFocusIsolation.test.mjs
npm.cmd run test:video-focus
npm.cmd run typecheck
```

Start the Windows inspection surface and inspect the home plus `/focus-video` at 390x844. Confirm distinct feature labels, no document-level horizontal overflow, and no claim that native processing ran on Web.

- [ ] **Step 11: Commit only Task 3 files**

```powershell
git add -- app/focus-video.tsx src/features/videoFocus/FocusVideoScreen.tsx src/features/videoFocus/FocusVideoCanvas.tsx src/features/videoFocus/FocusProgressCard.tsx src/features/videoFocus/FocusReviewTimeline.tsx src/features/videoFocus/FocusExportPanel.tsx tests/videoFocusIsolation.test.mjs app/index.tsx app/_layout.tsx app.json package.json package-lock.json
git diff --cached --check
git commit -m "Add iPhone video focus workflow"
```

---

### Task 4: A1 Regression, Runbook, and EAS Build Readiness

**Files:**
- Create: `docs/ios-focused-person-video-runbook.md`
- Modify: `README.md`
- Modify: `agent_workspace/tasks/T-108.md`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`

**Interfaces:**
- Consumes: completed Tasks 1-3 and the existing `eas.json` development profile.
- Produces: reproducible Windows evidence, EAS input readiness, and a T-109 device-acceptance packet without unsupported runtime claims.

- [ ] **Step 1: Write the device runbook**

Define five uncommitted local fixture classes:

1. stable target with background faces;
2. fast horizontal movement;
3. crossing with a similarly sized person;
4. temporary occlusion;
5. temporary out-of-frame target.

For each clip, provide columns for duration, dimensions, target time/point, review intervals, corrections, aspect, output dimensions, processing time, peak memory, heat, face leaks, target switches, audio offset, and result.

- [ ] **Step 2: Add the exact T-109 acceptance boundary**

The runbook must require real-iPhone checks for both aspect ratios, Photos, Files, reopen, frame-by-frame privacy from 500 ms before to 500 ms after every hard event, duration within one source frame, and audio offset at most 50 ms at start/middle/end.

- [ ] **Step 3: Run the complete Windows verification set**

Run with full raw output:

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

Expected: every command exits `0`.

- [ ] **Step 4: Validate Expo and EAS input**

Run:

```powershell
npx.cmd expo config --type public
eas.cmd --version
```

Verify the resolved Expo config includes the local module through autolinking, the Media Library plugin, the iOS permission strings, bundle identifier, and the existing non-simulator `development` profile in `eas.json`. Do not start a signed build in A1.

- [ ] **Step 5: Inspect the final diff and state boundaries**

Run:

```powershell
git diff --check
git status --short --branch
```

Confirm T-108 reports Windows verification and EAS input readiness only. Keep T-109 `todo` / `human`; do not mark Swift compilation or device acceptance complete.

- [ ] **Step 6: Commit only Task 4 files**

```powershell
git add -- docs/ios-focused-person-video-runbook.md README.md agent_workspace/tasks/T-108.md agent_workspace/STATE.md agent_workspace/LOG.md
git diff --cached --check
git commit -m "Document video focus acceptance workflow"
```

- [ ] **Step 7: Produce the implementation handoff**

Report:

- commit IDs for Tasks 1-4;
- every verification command and exit code;
- any Web layout evidence path;
- whether Expo config resolved correctly;
- the exact T-109 blockers;
- a clear statement that no signed iPhone build or media-quality result was produced in A1.
