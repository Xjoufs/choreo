# Responsive Formation Stage and Empty Video State Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enlarge the square formation work surface responsively and reduce the no-video state to `请导入视频` without inactive playback controls.

**Architecture:** Put the viewport sizing formula in one pure TypeScript function so phone, laptop, and desktop behavior can be tested without rendering React Native. Keep the empty-state visual inside `MockVideoPlayer`, and gate `VideoPanel` controls with the existing real-video predicate so loaded-video playback remains untouched.

**Tech Stack:** Expo 54, React Native 0.81, TypeScript 5.9, Node test runner, existing source-boundary tests.

## Global Constraints

- The no-video display contains only the centered text `请导入视频`.
- Hide the placeholder icon, old English copy, mock-playing indicator, and inactive player controls when no real video is associated.
- Preserve the existing `选择视频` and `手动创建队形` actions.
- Preserve loaded, loading, playback-error, relink, and real-video compact-reference behavior.
- The stage stays square and centered.
- Stage side length is `max(0, min(760, windowWidth - 24, windowHeight * 0.72))`.
- Preserve stage colors, labels, dancer rendering, drag behavior, navigation, header, footer, and video-reference panel.
- Add no dependencies and do not refactor adjacent playback or editor logic.
- Browser verification must cover `390 x 844` and `1934 x 1216`.

---

## File map

- Create `src/components/formationStageSizing.ts`: pure viewport-to-stage-size calculation.
- Create `tests/formationStageSizing.test.ts`: executable phone, laptop, desktop, and undersized-viewport cases.
- Modify `src/components/FormationEditor.tsx`: consume the pure size and apply explicit square dimensions.
- Modify `src/components/video/MockVideoPlayer.tsx`: render only the approved empty-state copy.
- Modify `src/components/VideoPanel.tsx`: omit both full and compact controls only when no real video URI exists.
- Modify `tests/guidedWorkflowBoundary.test.mjs`: lock the approved empty-state structure and control gating.
- Modify `package.json`: include the pure stage-size test in `test:guided-workflow`.

### Task 1: Responsive formation stage

**Files:**
- Create: `src/components/formationStageSizing.ts`
- Create: `tests/formationStageSizing.test.ts`
- Modify: `src/components/FormationEditor.tsx:3-16,40-46,363-370,630-644`
- Modify: `tests/guidedWorkflowBoundary.test.mjs:369-375`
- Modify: `package.json:22`

**Interfaces:**
- Produces: `getFormationStageSize(windowWidth: number, windowHeight: number): number`
- Consumes: React Native `useWindowDimensions()` width and height.

- [ ] **Step 1: Write the failing executable sizing test**

Create `tests/formationStageSizing.test.ts`:

```ts
import assert from "node:assert/strict";

import { getFormationStageSize } from "../src/components/formationStageSizing";

assert.equal(getFormationStageSize(390, 844), 366);
assert.equal(getFormationStageSize(1280, 720), 518.4);
assert.equal(getFormationStageSize(1934, 1216), 760);
assert.equal(getFormationStageSize(10, 844), 0);

console.log("formation stage sizing tests passed");
```

Update `test:guided-workflow` in `package.json` so its TypeScript compile list includes:

```text
tests/formationStageSizing.test.ts src/components/formationStageSizing.ts
```

and its execution chain includes:

```text
node .tmp-tests/guided-workflow/tests/formationStageSizing.test.js
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```powershell
npm.cmd run test:guided-workflow
```

Expected: FAIL because `src/components/formationStageSizing.ts` does not exist.

- [ ] **Step 3: Implement the pure sizing function**

Create `src/components/formationStageSizing.ts`:

```ts
const MAX_STAGE_SIZE = 760;
const HORIZONTAL_MARGIN = 24;
const MAX_HEIGHT_RATIO = 0.72;

export function getFormationStageSize(
  windowWidth: number,
  windowHeight: number,
): number {
  return Math.max(
    0,
    Math.min(
      MAX_STAGE_SIZE,
      windowWidth - HORIZONTAL_MARGIN,
      windowHeight * MAX_HEIGHT_RATIO,
    ),
  );
}
```

- [ ] **Step 4: Apply the computed square size**

In `src/components/FormationEditor.tsx`, import `getFormationStageSize`, read both viewport dimensions, and compute once per render:

```ts
const { width: windowWidth, height: windowHeight } = useWindowDimensions();
const stageSize = getFormationStageSize(windowWidth, windowHeight);
```

Apply explicit dimensions:

```tsx
style={[styles.stageWrapper, { width: stageSize, height: stageSize }]}
```

Remove `flex: 1`, `maxWidth: 400`, and `maxHeight: 400` from `styles.stageWrapper`. Keep its margin, aspect ratio, centering, border, radius, background, positioning, and overflow unchanged.

Update the existing guided boundary assertion to require the helper import, width and height input, `stageSize`, and explicit square style; reject the obsolete literal `maxWidth: 400` and `maxHeight: 400`.

- [ ] **Step 5: Run stage tests and typecheck for GREEN**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run typecheck
```

Expected: all guided tests pass, the executable sizing test prints its success line, and TypeScript exits 0.

- [ ] **Step 6: Commit the responsive stage**

```powershell
git add -- package.json src/components/formationStageSizing.ts src/components/FormationEditor.tsx tests/formationStageSizing.test.ts tests/guidedWorkflowBoundary.test.mjs
git commit -m "fix: scale formation stage to the viewport"
```

### Task 2: Minimal no-video state

**Files:**
- Modify: `src/components/video/MockVideoPlayer.tsx:1-111`
- Modify: `src/components/VideoPanel.tsx:164,448-492`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`

**Interfaces:**
- Produces: `hasRealVideoSource: boolean`, derived only from a non-mock `videoInfo.uri` and independent of loaded/loading/error status.
- Produces: no-video placeholder text `请导入视频`; controls render only when `hasRealVideoSource` is true.

- [ ] **Step 1: Write failing empty-state boundary tests**

Append two tests to `tests/guidedWorkflowBoundary.test.mjs`:

```js
test("empty video state shows only the approved import prompt", () => {
  const source = read("src/components/video/MockVideoPlayer.tsx");

  assert.match(source, />请导入视频<\/Text>/);
  assert.doesNotMatch(source, /No Video Loaded|Tap "New"|Mock playback active/);
  assert.doesNotMatch(source, /Feather|placeholderIcon|playingIndicator/);
});

test("video controls render whenever a real video source exists", () => {
  const source = read("src/components/VideoPanel.tsx");

  assert.match(
    source,
    /const hasRealVideoSource = Boolean\([\s\S]*?videoInfo\?\.uri[\s\S]*?!videoInfo\.uri\.startsWith\("mock:\/\/"\)[\s\S]*?\)/,
  );
  assert.match(
    source,
    /\{hasRealVideoSource \? \(\s*variant === "compact" \? \(/[\s\S]*?<PlayerControls/[\s\S]*?\) : null\}/,
  );
});
```

- [ ] **Step 2: Run the focused suite and verify RED**

Run:

```powershell
npm.cmd run test:guided-workflow
```

Expected: FAIL because old English placeholder content and unconditional controls are still present.

- [ ] **Step 3: Reduce `MockVideoPlayer` to the approved copy**

Replace its implementation with:

```tsx
import { StyleSheet, Text, View } from "react-native";

export default function MockVideoPlayer() {
  return (
    <View style={styles.container}>
      <Text style={styles.prompt}>请导入视频</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#1a1c1e",
  },
  prompt: {
    color: "#888888",
    fontSize: 16,
    fontWeight: "600",
  },
});
```

Do not keep the timer, editor dispatch, icon, English text, subtitle, or mock-playing indicator.

- [ ] **Step 4: Gate full and compact controls on a real video**

In `VideoPanel`, preserve the existing loaded-state `hasVideo` behavior for the
video info chip and add a separate source-presence predicate:

```ts
const hasRealVideoSource = Boolean(
  videoInfo?.uri && !videoInfo.uri.startsWith("mock://"),
);
```

This predicate intentionally remains true while a real URI is loading or in an
error/relink state, preserving those existing controls and recovery paths.

Wrap the existing compact/full control branch without changing its contents:

```tsx
{hasRealVideoSource ? (
  variant === "compact" ? (
    <View style={styles.compactControls}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={editor.isPlaying ? "暂停视频" : "播放视频"}
        style={({ pressed }) => [
          styles.compactPlayButton,
          pressed && styles.compactPlayButtonPressed,
        ]}
        onPress={handleTogglePlay}
      >
        <Feather
          name={editor.isPlaying ? "pause" : "play"}
          size={18}
          color="#ffffff"
        />
      </Pressable>
      <Text style={styles.compactTime}>
        {Math.floor(editor.currentTime / 60)}:
        {Math.floor(editor.currentTime % 60).toString().padStart(2, "0")}
        {" / "}
        {Math.floor(duration / 60)}:
        {Math.floor(duration % 60).toString().padStart(2, "0")}
      </Text>
    </View>
  ) : (
    <PlayerControls
      isPlaying={editor.isPlaying}
      currentTime={editor.currentTime}
      duration={duration}
      playbackSpeed={editor.playbackSpeed}
      isMuted={isMuted}
      onTogglePlay={handleTogglePlay}
      onSeek={handleSeek}
      onSpeedChange={handleSpeedChange}
      onToggleMute={handleToggleMute}
      markers={formationMarkers}
      onAddMarker={onAddFormationMarker}
      onMarkerPress={onFormationMarkerPress}
      onDeleteMarker={onDeleteFormationMarker}
    />
  )
) : null}
```

- [ ] **Step 5: Run focused video and guided tests for GREEN**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:video-playback
npm.cmd run typecheck
```

Expected: all commands exit 0; no-video assertions pass; loaded-video boundary tests remain green.

- [ ] **Step 6: Commit the no-video state**

```powershell
git add -- src/components/video/MockVideoPlayer.tsx src/components/VideoPanel.tsx tests/guidedWorkflowBoundary.test.mjs
git commit -m "fix: simplify the empty video state"
```

### Task 3: Release gates and visual acceptance

**Files:**
- Modify only if evidence needs recording: `.superpowers/sdd/2026-08-08-guided-formation-workflow-ui/task-6-report.md` (ignored evidence, never staged).
- Create browser evidence under `.superpowers/sdd/2026-08-08-guided-formation-workflow-ui/screenshots/` (ignored evidence, never staged).

**Interfaces:**
- Consumes: committed Task 1 and Task 2 behavior.
- Produces: clean source gates, accepted comparison images, and—only after those pass—a signed EAS Preview build.

- [ ] **Step 1: Run all automated release gates**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:product-boundary
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npm.cmd run test:metro-hermes
npm.cmd run typecheck
git diff --check
git status --short
```

Expected: every command exits 0 and tracked worktree status is clean.

- [ ] **Step 2: Verify the phone viewport**

At `390 x 844`, capture the Video step with no real video and the dedicated formation route. Confirm:

- placeholder contains only `请导入视频`;
- no playback, speed, seek, or mute controls are present;
- `选择视频` and `手动创建队形` remain reachable;
- stage side is 366 px;
- document `scrollWidth` equals 390.

- [ ] **Step 3: Verify the desktop viewport**

At `1934 x 1216`, capture the same states. Confirm:

- stage side is 760 px rather than 400 px;
- stage remains centered and square;
- header, video reference, and previous/next footer do not overlap it;
- no horizontal or vertical page overflow is introduced.

- [ ] **Step 4: Compare source and implementation together**

Create combined comparison images using the user-provided annotated screenshots and the accepted prototype screenshots. Inspect the combined images and reject/rework the implementation if the stage still reads as a preview card or the old English/controls remain visible.

- [ ] **Step 5: Commit any test-only correction discovered by visual QA**

If visual QA finds a reproducible defect, add a failing regression test first, implement only that correction, rerun Tasks 1-3 gates, and commit with a focused `fix:` message. If no correction is needed, do not create an empty commit.

- [ ] **Step 6: Build the verified iOS Preview**

After the tracked worktree is clean and all visual/automated checks pass:

```powershell
npx.cmd --yes eas-cli build --platform ios --profile preview --non-interactive
```

Verify EAS reports `FINISHED`, `IOS`, `preview`, `INTERNAL`, `isForIosSimulator=false`, and a Git commit hash equal to local `HEAD`. Record the new build page and IPA URL. Do not claim physical-iPhone acceptance until the user installs and tests it.
