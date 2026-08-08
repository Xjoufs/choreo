# iOS Video Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure an iPhone-selected video is converted to a playback-compatible app-owned MP4, survives save/reopen, and produces a visible relink or playback error instead of a silent black rectangle.

**Architecture:** Treat the ImagePicker URI as a temporary import input. A focused media service creates a safe relative path under `Paths.document`, copies the iOS-exported H.264/AAC file there, and resolves that path when a project is reopened. Local project persistence may retain the relative media reference; portable `.dance` export never embeds an app-container URI. `expo-video` events are translated into the existing video state so playback failures are visible.

**Tech Stack:** Expo 54, React Native, TypeScript, `expo-image-picker`, `expo-file-system`, `expo-video`, Node test runner, `tsc`.

## Global Constraints

- Reuse the current video context, player controls, visual tokens, and project format version.
- Do not add a custom transcoder or another playback library. On iOS, use `ImagePicker.VideoExportPreset.HighestQuality`, which requests an H.264/AAC export.
- Do not delete the user's source asset or any existing project data when preparation fails.
- Persist only a validated relative path below `choreostage-media/`; reject traversal and absolute paths.
- Local saves and portable `.dance` exports have intentionally different video-reference behavior.
- Automated Windows checks do not prove iPhone codec, audio, orientation, or lifecycle behavior.

---

## Task 1: Define the durable video-reference contract

**Files:**

- Create: `src/services/projectVideoReference.ts`
- Create: `tests/projectVideoReference.test.ts`
- Modify: `src/types/video.ts`
- Modify: `src/types/project.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the failing pure contract tests**

Create `tests/projectVideoReference.test.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectVideoMediaPath,
  isSafeProjectVideoMediaPath,
} from "../src/services/projectVideoReference";

test("creates an app-owned relative MP4 path", () => {
  assert.equal(
    createProjectVideoMediaPath(1786182896789),
    "choreostage-media/video-1786182896789.mp4",
  );
});

test("accepts only a relative path below the project media directory", () => {
  assert.equal(isSafeProjectVideoMediaPath("choreostage-media/video-a.mp4"), true);
  assert.equal(isSafeProjectVideoMediaPath("../video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("C:/video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("file:///video-a.mp4"), false);
  assert.equal(isSafeProjectVideoMediaPath("other/video-a.mp4"), false);
});
```

Add a focused script to `package.json`:

```json
"test:video-reference": "tsc tests/projectVideoReference.test.ts src/services/projectVideoReference.ts --outDir .tmp-tests/video-reference --module commonjs --target es2022 --esModuleInterop --skipLibCheck && node --test .tmp-tests/video-reference/tests/projectVideoReference.test.js"
```

- [ ] **Step 2: Run the test to prove the contract is missing**

Run:

```powershell
npm.cmd run test:video-reference
```

Expected: TypeScript fails because `projectVideoReference.ts` and its exports do not exist.

- [ ] **Step 3: Implement the pure path helper**

Create `src/services/projectVideoReference.ts`:

```ts
export const PROJECT_MEDIA_DIRECTORY = "choreostage-media";

export function createProjectVideoMediaPath(selectedAt: number): string {
  if (!Number.isFinite(selectedAt) || selectedAt <= 0) {
    throw new Error("Video import timestamp must be a positive number.");
  }
  return `${PROJECT_MEDIA_DIRECTORY}/video-${Math.trunc(selectedAt)}.mp4`;
}

export function isSafeProjectVideoMediaPath(mediaPath: string): boolean {
  if (mediaPath.includes("..") || mediaPath.includes(":") || mediaPath.startsWith("/")) {
    return false;
  }

  return mediaPath.startsWith(`${PROJECT_MEDIA_DIRECTORY}/`) && mediaPath.endsWith(".mp4");
}
```

Extend `VideoInfo` in `src/types/video.ts` without making the runtime URI optional:

```ts
export interface VideoInfo {
  uri: string;
  mediaPath?: string;
  duration: number;
  format: string;
  fileSize?: number;
  width?: number;
  height?: number;
  selectedAt: number;
}
```

Extend the persisted `VideoMeta` in `src/types/project.ts`:

```ts
export interface VideoMeta {
  uri?: string;
  mediaPath?: string;
  requiresRelink?: boolean;
  duration: number;
  format: string;
  fileSize?: number;
  width?: number;
  height?: number;
  selectedAt?: string;
}
```

Add the two user-recoverable error codes to `VideoError`:

```ts
code: "PERMISSION_DENIED" | "USER_CANCELLED" | "UNSUPPORTED_FORMAT" | "LOAD_FAILED" | "VIDEO_MISSING" | "PLAYBACK_FAILED";
```

- [ ] **Step 4: Run the focused test and typecheck**

Run:

```powershell
npm.cmd run test:video-reference
npx.cmd tsc --noEmit
```

Expected: both exit 0.

- [ ] **Step 5: Commit the contract**

```powershell
git add package.json src/types/video.ts src/types/project.ts src/services/projectVideoReference.ts tests/projectVideoReference.test.ts
git commit -m "test: define durable project video references"
```

## Task 2: Prepare an iOS-compatible app-owned working copy

**Files:**

- Create: `src/services/projectVideoStorage.ts`
- Create: `tests/projectVideoStorageBoundary.test.mjs`
- Modify: `src/hooks/useVideoPicker.ts`
- Modify: `package.json`

- [ ] **Step 1: Add a structural regression test for the iOS import boundary**

Create `tests/projectVideoStorageBoundary.test.mjs`:

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const picker = readFileSync("src/hooks/useVideoPicker.ts", "utf8");
const storage = readFileSync("src/services/projectVideoStorage.ts", "utf8");

test("iOS video selection requests a compatible export", () => {
  assert.match(picker, /videoExportPreset:\s*ImagePicker\.VideoExportPreset\.HighestQuality/);
});

test("prepared videos are copied below the document directory", () => {
  assert.match(storage, /new Directory\(Paths\.document, PROJECT_MEDIA_DIRECTORY\)/);
  assert.match(storage, /source\.copy\(destination\)/);
  assert.match(storage, /isSafeProjectVideoMediaPath/);
});
```

Append this test to `test:video-reference`:

```json
"test:video-reference": "tsc tests/projectVideoReference.test.ts src/services/projectVideoReference.ts --outDir .tmp-tests/video-reference --module commonjs --target es2022 --esModuleInterop --skipLibCheck && node --test .tmp-tests/video-reference/tests/projectVideoReference.test.js tests/projectVideoStorageBoundary.test.mjs"
```

- [ ] **Step 2: Run the test to verify the preparation path is absent**

Run:

```powershell
npm.cmd run test:video-reference
```

Expected: the boundary test fails because the storage service and export preset are absent.

- [ ] **Step 3: Implement the media storage service**

Create `src/services/projectVideoStorage.ts`:

```ts
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { ImagePickerAsset } from "expo-image-picker";
import type { VideoInfo } from "../types/video";
import {
  createProjectVideoMediaPath,
  isSafeProjectVideoMediaPath,
  PROJECT_MEDIA_DIRECTORY,
} from "./projectVideoReference";

export type ResolvedProjectVideo =
  | { status: "ready"; uri: string }
  | { status: "relink"; message: string };

export function preparePickedVideo(asset: ImagePickerAsset, selectedAt: number): VideoInfo {
  if (Platform.OS === "web") {
    return toVideoInfo(asset, selectedAt, asset.uri);
  }

  const mediaPath = createProjectVideoMediaPath(selectedAt);
  const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });

  const source = new File(asset.uri);
  const destination = new File(Paths.document, mediaPath);
  source.copy(destination);

  return {
    ...toVideoInfo(asset, selectedAt, destination.uri),
    mediaPath,
    format: "mp4",
  };
}

export function resolveProjectVideo(mediaPath?: string, legacyUri?: string): ResolvedProjectVideo {
  if (mediaPath) {
    if (!isSafeProjectVideoMediaPath(mediaPath)) {
      return { status: "relink", message: "项目中的视频路径无效，请重新关联视频。" };
    }

    const file = new File(Paths.document, mediaPath);
    return file.exists
      ? { status: "ready", uri: file.uri }
      : { status: "relink", message: "项目视频已移动或删除，请重新关联视频。" };
  }

  if (legacyUri) {
    const file = new File(legacyUri);
    return file.exists
      ? { status: "ready", uri: file.uri }
      : { status: "relink", message: "旧项目的视频已失效，请重新关联视频。" };
  }

  return { status: "relink", message: "此项目未包含视频文件，请重新关联视频。" };
}

function toVideoInfo(asset: ImagePickerAsset, selectedAt: number, uri: string): VideoInfo {
  return {
    uri,
    duration: asset.duration ? Math.round(asset.duration / 1000) : 0,
    format: asset.fileName?.split(".").pop()?.toLowerCase() ?? "mp4",
    fileSize: asset.fileSize,
    width: asset.width,
    height: asset.height,
    selectedAt,
  };
}
```

The installed Expo 54 declaration exposes `File.exists` as a boolean property and `File.copy(destination)` as a synchronous method; keep those exact signatures.

- [ ] **Step 4: Route picker success through preparation**

In `src/hooks/useVideoPicker.ts`, import `Platform` and `preparePickedVideo`, request the iOS system export, then return only the prepared copy:

```ts
const result = await ImagePicker.launchImageLibraryAsync({
  mediaTypes: ["videos"],
  allowsEditing: false,
  videoExportPreset:
    Platform.OS === "ios"
      ? ImagePicker.VideoExportPreset.HighestQuality
      : ImagePicker.VideoExportPreset.Passthrough,
});

if (result.canceled || !result.assets[0]) {
  return { status: "cancelled" };
}

const selectedAt = Date.now();
const videoInfo = preparePickedVideo(result.assets[0], selectedAt);
return { status: "success", videoInfo };
```

Map a copy/export exception to the existing `LOAD_FAILED` error result; do not mutate the current project video until preparation has succeeded.

- [ ] **Step 5: Run the focused checks**

Run:

```powershell
npm.cmd run test:video-reference
npx.cmd tsc --noEmit
```

Expected: both exit 0.

- [ ] **Step 6: Commit the preparation path**

```powershell
git add package.json src/hooks/useVideoPicker.ts src/services/projectVideoStorage.ts tests/projectVideoStorageBoundary.test.mjs
git commit -m "feat: prepare durable iOS video copies"
```

## Task 3: Separate local persistence from portable export

**Files:**

- Modify: `src/services/projectStorage.ts`
- Create: `tests/projectVideoPersistence.test.ts`
- Modify: `app/index.tsx`
- Modify: `src/screens/StudioEditor.tsx`
- Modify: `src/state/ChoreographyContext.tsx`

- [ ] **Step 1: Add failing persistence tests**

Create `tests/projectVideoPersistence.test.ts` with a minimal state fixture matching the existing `tests/projectAutoAnalysis.test.ts` style:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { exportProjectJSON, stateToProjectFile } from "../src/services/projectStorage";

const state = {
  choreography: {
    title: "Video reference",
    bpm: 120,
    timeSignature: "4/4",
    dancers: [],
    beatMarkers: [],
    waveform: [],
    formations: [],
    formationMarkers: [],
  },
  confirmedIds: [],
  correctionPointsMap: {},
  correctedPathsMap: {},
  videoInfo: {
    uri: "file:///private/app-container/choreostage-media/video-1.mp4",
    mediaPath: "choreostage-media/video-1.mp4",
    duration: 36,
    format: "mp4",
    selectedAt: 1786182896789,
  },
  calibration: null,
  autoAnalysis: null,
  formationTransitions: [],
} as never;

const editor = {
  beat: 0,
  segment: "Stage",
  selectedId: 1,
  editMode: "Select",
  pathStrength: 50,
  visible: true,
  solo: false,
  currentTime: 0,
  playbackSpeed: 1,
} as never;

test("local project data keeps only the relative media reference", () => {
  const file = stateToProjectFile(state, editor);
  assert.equal(file.video?.mediaPath, "choreostage-media/video-1.mp4");
  assert.equal(file.video?.uri, undefined);
  assert.equal(file.video?.requiresRelink, false);
});

test("portable export requests relinking and removes device paths", () => {
  const file = JSON.parse(exportProjectJSON(state, editor));
  assert.equal(file.video.mediaPath, undefined);
  assert.equal(file.video.uri, undefined);
  assert.equal(file.video.requiresRelink, true);
});
```

Append `tests/projectVideoPersistence.test.ts` and its compiled output to `test:video-reference`, using the same `tsc` flags already present in `test:recognition-evaluation`.

- [ ] **Step 2: Run the storage test and observe the failing behavior**

```powershell
npm.cmd run test:video-reference
```

Expected: assertions fail because local and portable serialization currently share the same absolute `uri`.

- [ ] **Step 3: Add an explicit serialization mode**

Change the public serializer in `src/services/projectStorage.ts`:

```ts
export interface ProjectSerializationOptions {
  portable?: boolean;
}

export function stateToProjectFile(
  state: ChoreographyState,
  editor: EditorState,
  options: ProjectSerializationOptions = {},
): DanceProjectFile {
  const video = state.videoInfo
    ? {
        duration: state.videoInfo.duration,
        format: state.videoInfo.format,
        fileSize: state.videoInfo.fileSize,
        width: state.videoInfo.width,
        height: state.videoInfo.height,
        selectedAt: state.videoInfo.selectedAt,
        mediaPath: options.portable ? undefined : state.videoInfo.mediaPath,
        requiresRelink: options.portable || !state.videoInfo.mediaPath,
      }
    : undefined;

  return buildProjectFile(state, editor, video);
}
```

Keep the existing object construction inside a local `buildProjectFile` helper or inline it once; do not duplicate the full serializer. `saveProject` calls the default mode. `exportProjectJSON` calls:

```ts
const projectFile = stateToProjectFile(state, editorState, { portable: true });
```

- [ ] **Step 4: Resolve media before restoring context state**

In the existing `handleLoadProject` in `app/index.tsx`, resolve `projectFile.video` before `RESTORE_PROJECT_DATA`:

```ts
const resolved = resolveProjectVideo(projectFile.video?.mediaPath, projectFile.video?.uri);

const videoInfo = resolved.status === "ready" && projectFile.video
  ? {
      ...projectFile.video,
      uri: resolved.uri,
      selectedAt: parseSavedTimestamp(projectFile.video.selectedAt),
    }
  : null;

dispatch({
  type: "RESTORE_PROJECT_DATA",
  payload: {
    videoInfo,
    videoStatus: resolved.status === "ready" ? "loaded" : "error",
    calibration: projectFile.calibration,
    confirmedIds: projectFile.editor.confirmedIds,
    correctionPointsMap: projectFile.editor.correctionPointsMap,
    correctedPathsMap: projectFile.editor.correctedPathsMap,
    formations,
    formationMarkers: projectFile.formationMarkers ?? [],
    autoAnalysis: projectFile.autoAnalysis ?? null,
    formationTransitions: projectFile.formationTransitions ?? [],
    selectedFormationId: formations[0]?.formationId ?? null,
  },
});

dispatch({
  type: "SET_VIDEO_ERROR",
  payload: resolved.status === "relink"
    ? { code: "VIDEO_MISSING", message: resolved.message }
    : undefined,
});
```

Keep the remainder of the editor-state restore and navigation unchanged. In `StudioEditor`'s `.dance` import handler, preserve its current video-less restore and additionally dispatch `SET_VIDEO_ERROR` with `VIDEO_MISSING` when `projectFile.video?.requiresRelink` is true.

- [ ] **Step 5: Run persistence and type checks**

```powershell
npm.cmd run test:video-reference
npx.cmd tsc --noEmit
```

Expected: all exit 0, and serialized JSON contains neither a picker cache URI nor an app-container URI.

- [ ] **Step 6: Commit persistence compatibility**

```powershell
git add package.json app/index.tsx src/services/projectStorage.ts src/screens/StudioEditor.tsx src/state/ChoreographyContext.tsx tests/projectVideoPersistence.test.ts
git commit -m "fix: restore project videos from durable references"
```

## Task 4: Surface player loading and decode failures

**Files:**

- Modify: `src/components/video/VideoPlayer.tsx`
- Modify: `src/components/VideoPanel.tsx`
- Modify: `tests/videoPlaybackBoundary.test.mjs`

- [ ] **Step 1: Add failing player-observability assertions**

Extend `tests/videoPlaybackBoundary.test.mjs`:

```js
test("video player observes status and track events", () => {
  assert.match(playerSource, /useEventListener\(player,\s*["']statusChange["']/);
  assert.match(playerSource, /useEventListener\(player,\s*["']sourceLoad["']/);
  assert.match(playerSource, /useEventListener\(player,\s*["']videoTrackChange["']/);
});

test("video panel renders a recovery action for playback failures", () => {
  assert.match(panelSource, /PLAYBACK_FAILED/);
  assert.match(panelSource, /重新关联视频/);
});
```

- [ ] **Step 2: Run the boundary test and observe failure**

```powershell
node --test tests/videoPlaybackBoundary.test.mjs
```

Expected: event and recovery-action assertions fail.

- [ ] **Step 3: Translate `expo-video` events into a small playback state**

Add this public state to `src/components/video/VideoPlayer.tsx`:

```ts
export type VideoPlaybackState =
  | { status: "loading" }
  | { status: "ready"; hasVideoTrack: boolean }
  | { status: "error"; message: string };

interface VideoPlayerProps {
  uri: string;
  onPlaybackStateChange?: (state: VideoPlaybackState) => void;
}
```

Register the installed Expo 54 event names and payloads:

```ts
useEventListener(player, "statusChange", ({ status, error }) => {
  if (status === "loading") {
    onPlaybackStateChange?.({ status: "loading" });
  } else if (status === "error") {
    onPlaybackStateChange?.({
      status: "error",
      message: error?.message ?? "视频无法解码，请重新关联或转换视频。",
    });
  }
});

useEventListener(player, "sourceLoad", () => {
  onPlaybackStateChange?.({ status: "ready", hasVideoTrack: player.videoTrack !== null });
});

useEventListener(player, "videoTrackChange", ({ videoTrack }) => {
  if (videoTrack === null) {
    onPlaybackStateChange?.({ status: "error", message: "视频文件没有可播放的画面轨道。" });
  }
});
```

Keep `timeUpdate` and `playToEnd` behavior unchanged. The installed Expo 54 declarations use `statusChange`, `sourceLoad`, `videoTrackChange`, `error?.message`, `player.videoTrack`, and the `readyToPlay` status; use those exact names.

- [ ] **Step 4: Render an error card with retry and relink actions**

In `src/components/VideoPanel.tsx`, translate player errors to `PLAYBACK_FAILED` and show existing tokenized button styles:

```tsx
{playbackError ? (
  <View accessibilityRole="alert" style={styles.playbackError}>
    <Text style={styles.playbackErrorTitle}>视频无法播放</Text>
    <Text style={styles.playbackErrorMessage}>{playbackError.message}</Text>
    <View style={styles.playbackErrorActions}>
      <Pressable accessibilityRole="button" onPress={() => setPlaybackError(null)}>
        <Text>重试</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onRelinkVideo}>
        <Text>重新关联视频</Text>
      </Pressable>
    </View>
  </View>
) : null}
```

Add `onRelinkVideo?: () => void` to `VideoPanel` props. The guided Video step will provide it; until that screen lands, the current parent passes its existing picker handler.

- [ ] **Step 5: Run playback and type checks**

```powershell
node --test tests/videoPlaybackBoundary.test.mjs
npm.cmd run test:video-playback
npx.cmd tsc --noEmit
```

Expected: all exit 0.

- [ ] **Step 6: Commit observable playback**

```powershell
git add src/components/video/VideoPlayer.tsx src/components/VideoPanel.tsx tests/videoPlaybackBoundary.test.mjs
git commit -m "fix: surface iOS video playback failures"
```

## Task 5: Run the video reliability gate

**Files:**

- Modify only if a check exposes a defect in files already listed by this plan.

- [ ] **Step 1: Run all video and persistence checks from a clean command prompt**

```powershell
npm.cmd run test:video-reference
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npx.cmd tsc --noEmit
git diff --check
```

Expected: every command exits 0.

- [ ] **Step 2: Inspect the exact changed-file boundary**

```powershell
git status --short
git diff --stat HEAD~4..HEAD
```

Expected: only files named in this plan are changed or committed; pre-existing untracked debug files remain untouched.

- [ ] **Step 3: Record the device acceptance still required**

The video layer is not accepted until an installed iPhone preview passes all of these:

- Import an iPhone-recorded MOV containing HEVC or HDR content.
- Confirm visible frames and audio, seek near the middle, pause, resume, and change playback rate.
- Save, force-quit, reopen, and confirm the same prepared copy plays.
- Remove or invalidate a test copy and confirm the project shows `重新关联视频` instead of a black player.
- Relink a replacement video and confirm existing formations remain intact.

Do not report these device items as passed from Windows source checks or an EAS build status.
