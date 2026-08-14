# iPhone Core Flow Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the physical-iPhone path so a selected video is only usable after a visible first frame, stage taps create dancers, generated formations have a working read-only preview, and review is bounded to formation-level decisions.

**Architecture:** Keep Expo Video, the existing formation editor, Apple Vision/native analysis, and persisted raw diagnostics. Tighten the boundaries between picker, player, analysis, and review: video replacement clears dependent state; the player owns readiness and authoritative duration; native touch conversion uses native coordinates; review derives a compact presentation model without deleting diagnostic evidence.

**Tech Stack:** Expo 54, React Native, TypeScript, expo-video, expo-image-picker, react-native-svg, Node test runner, EAS preview builds.

## Global Constraints

- Preserve the current guided workflow and dedicated formation route.
- Do not replace the recognition engine or remove persisted raw diagnostics.
- Add behavior tests against real pure functions/reducers before changing production behavior. Source-boundary assertions may supplement but cannot replace behavior tests.
- Keep changes surgical. Preserve unrelated untracked files and do not push.
- Windows/source/Chrome/EAS checks are not physical-iPhone acceptance. Device acceptance remains a separate final gate.

---

### Task 1: Make video selection, readiness, and duration truthful

**Files:**
- Modify: `src/services/projectVideoReference.ts`
- Modify: `src/services/projectVideoStorage.ts`
- Modify: `src/components/video/videoPlaybackState.ts`
- Modify: `src/components/video/VideoPlayer.tsx`
- Modify: `src/components/VideoPanel.tsx`
- Modify: `src/state/ChoreographyContext.tsx`
- Modify: `src/screens/GuidedProjectEditor.tsx`
- Modify: `src/native/ChoreoPose.ts`
- Modify: `tests/projectVideoReference.test.ts`
- Modify: `tests/projectVideoStorageBoundary.test.mjs`
- Modify: `tests/videoReliabilityRemediation.test.ts`
- Modify: `tests/nativeChoreoPose.test.ts`
- Create: `tests/videoReplacement.test.ts`
- Modify: `package.json`

**Interfaces:**
- `createProjectVideoMediaPath(selectedAt, extension)` accepts only `mp4 | mov | m4v`.
- `PlaybackEventState` records both video-track presence and whether the first frame rendered.
- `VideoPlaybackEvent` adds `firstFrameRender`; `sourceLoad` remains metadata/track validation and cannot produce `ready` by itself.
- `VideoPlayer` reports authoritative duration separately from readiness.
- `ChoreographyAction` adds one video-replacement action that sets `loading` and clears prior analysis, calibration, transitions, selection-dependent review state, and playback error; duration reconciliation updates only the current video.
- Native analysis filters non-finite frames and frames later than `duration + 1 / sampleFps` before building formations.

- [x] Add RED tests proving `.mp4`, `.mov`, and `.m4v` are preserved, unsupported/traversal extensions are rejected, and legacy supported media migrates with its real extension.
- [x] Run the focused media tests and record the expected failures.
- [x] Implement the minimal supported-extension path logic and copy behavior.
- [x] Add RED state-machine tests proving `sourceLoad` and `readyToPlay` remain `loading` until `firstFrameRender`, while missing tracks and decoder errors remain errors.
- [x] Add RED reducer/controller tests proving video replacement clears stale `autoAnalysis`, calibration, transitions, errors, and resets editor time through the guided controller.
- [x] Add RED frame-boundary tests proving non-finite/out-of-range native timestamps cannot create review data beyond the video duration.
- [x] Wire `VideoView.onFirstFrameRender`, duration reporting, replacement state, and frame filtering with the minimum production changes.
- [x] Run `npm.cmd run test:video-playback`, the focused media/native tests, and `npm.cmd run typecheck` until GREEN.
- [x] Commit only Task 1 paths with message `fix: make video readiness truthful`.

### Task 2: Fix native stage tap coordinate conversion

**Files:**
- Modify: `src/utils/stageCoords.ts`
- Modify: `src/hooks/useFormationEditor.ts`
- Modify: `src/components/FormationEditor.tsx`
- Create: `tests/formationStageInteraction.test.ts`
- Modify: `package.json`

**Interfaces:**
- Export a small coordinate resolver that accepts web-shaped or native-shaped event coordinates plus a measured stage layout and returns a normalized point or `null`.
- Web uses `clientX/clientY` with `getBoundingClientRect`; native uses `pageX/pageY` with `measureInWindow` layout.

- [x] Add a RED behavior test using an iOS-shaped event with `pageX/pageY` and no `clientX/clientY`; assert the center touch resolves to `{x: 0.5, y: 0.5}` and an outside touch is rejected.
- [x] Add a RED integration boundary asserting an empty-stage release calls the existing add-dancer path once with that normalized point.
- [x] Replace the native fallback's `clientX/clientY` use with the tested resolver and measure via `stageRef.current.measureInWindow`.
- [x] Run the focused interaction test, `npm.cmd run test:guided-workflow`, and `npm.cmd run typecheck` until GREEN.
- [x] Commit only Task 2 paths with message `fix: accept native stage taps`.

### Task 3: Make generated formation previews open in place

**Files:**
- Modify: `src/components/workflow/ReviewStep.tsx`
- Modify: `src/components/FormationViewerStage.tsx`
- Create: `src/components/workflow/reviewPresentation.ts`
- Create: `tests/reviewPresentation.test.ts`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`
- Modify: `package.json`

**Interfaces:**
- `PreviewFormation` becomes an accessible 44-point `Pressable` with `expanded` state.
- Expanded content renders the existing read-only `FormationViewerStage`; preview does not navigate or mutate accepted choreography.
- `reviewPresentation.ts` exposes a pure preview-disclosure state transition and view-model helpers shared by preview and Task 4.

- [x] Add a RED behavior test for the real disclosure state transition: first activation expands the selected formation, second activation collapses it, and activating another card moves the preview without mutating formation data.
- [x] Add a supplemental component boundary asserting the card is a `Pressable`, renders `FormationViewerStage` only for the expanded ID, and does not call `onOpenFormation`, `onApplyAnalysis`, or any edit action.
- [x] Implement the pressable disclosure and reuse `FormationViewerStage`, adding only the dark/read-only styling needed for the current screen.
- [x] Run the focused preview test, `npm.cmd run test:guided-workflow`, and `npm.cmd run typecheck` until GREEN.
- [x] Commit only Task 3 paths with message `fix: open generated formation previews`.

### Task 4: Replace raw issue lists with bounded formation-level review

**Files:**
- Modify: `src/components/workflow/reviewPresentation.ts`
- Modify: `src/components/workflow/ReviewStep.tsx`
- Modify: `tests/reviewPresentation.test.ts`
- Modify: `tests/formationReviewReducer.test.ts`
- Modify: `package.json`

**Interfaces:**
- `buildFormationReviewPresentation(formations, videoDuration)` returns one summary per formation plus deduplicated actionable identity decisions.
- Repeated `identity-ambiguous` intervals collapse by formation, dancer, and sorted candidate set; a four-dancer formation can expose at most four identity decisions.
- `low-confidence` and `missing-dancer` stay diagnostic and produce one formation-level quality summary, not individual accept buttons.
- All displayed ranges are finite, zero-length duplicate rows are omitted, and end times clamp to authoritative video duration.

- [x] Add RED pure tests with 46 raw issues proving the primary count is the number of affected formations, low-confidence/missing rows collapse to one summary per formation, and identity decisions are bounded by dancer count.
- [x] Add RED tests proving repeated candidate sets deduplicate deterministically and visible times never exceed a 36-second duration.
- [x] Update `ReviewStep` to render the derived summaries, identity decisions, one formation acceptance action, and the existing separate transition confirmations.
- [x] Keep raw `reviewIssues`, `identityBreaks`, and `unassignedTracks` untouched in persisted analysis.
- [x] Run the focused presentation/reducer tests, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:guided-workflow`, and `npm.cmd run typecheck` until GREEN.
- [x] Commit only Task 4 paths with message `fix: bound formation review decisions`.

### Task 5: Verify the complete flow and produce a device build

**Files:**
- Modify: `docs/superpowers/plans/2026-08-14-iphone-core-flow-recovery.md` (checkboxes/results only)
- Create: `docs/superpowers/reports/2026-08-14-iphone-core-flow-recovery.md`

- [x] Run fresh full gates: `npm.cmd run test:guided-workflow`, `npm.cmd run test:video-playback`, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:product-boundary`, `npm.cmd run test:ios-native-check`, `npm.cmd run test:metro-hermes`, `npm.cmd run typecheck`, and `git diff --check`.
- [x] Inspect the final diff for unrelated changes and verify the worktree's tracked files are clean after commits.
- [ ] Run the app in Chrome only as an auxiliary responsive check for 390x844 and desktop widths; do not use Chrome to accept native video or touch behavior.
- [ ] Upload the committed source to Expo EAS with the iOS `preview` profile and record build ID, source commit, profile, simulator flag, and install URL.
- [x] Provide a physical-iPhone checklist covering first-frame visibility, play/pause/seek, three stage taps, both previews, bounded review, apply/save/relaunch.
- [ ] Mark the task complete only after automated gates are green and clearly label physical-iPhone acceptance as pending until the user reports the device results.
