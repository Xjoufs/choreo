# ChoreoStage Stop-Loss iOS Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce ChoreoStage to one iPhone formation-analysis product, replace the deprecated playback stack, and reach the first real EAS/iPhone delivery gate without adding features.

**Architecture:** Keep Expo Router, the shared `StudioEditor.tsx`, formation editing/persistence, and the local `choreo-pose` Expo module. Remove the focused-person product, browser/Docker recognition, the separate Web editor, and the historical multi-role workflow. Native `ChoreoPose` remains the only runtime analysis entry point; `expo-video` becomes the single cross-platform playback adapter.

**Tech Stack:** Expo SDK 54, React Native 0.81, Expo Router 6, TypeScript 5.9, Expo Modules Swift, `expo-video` 3.x, EAS Build.

---

## Task 1: Add an executable product-boundary contract

**Files:**
- Create: `tests/activeProductBoundary.test.mjs`
- Modify: `package.json`

1. Write a Node assertion test that describes the accepted product rather than implementation details. It must assert:
   - the only app routes are `index`, `editor`, `formation-viewer`, `settings`, and `_layout`;
   - `package.json` contains `choreo-pose` and does not contain `choreo-video-focus`;
   - the focused-video runtime and workflow roots do not exist;
   - active route and runtime files do not import the focused-video product.
2. Add `test:product-boundary` to `package.json`.
3. Run `node tests/activeProductBoundary.test.mjs` and verify it fails against the current product surface.
4. Leave the red test uncommitted and continue directly to Task 2.

## Task 2: Remove the focused-person product and workflow ledger

**Files:**
- Modify: `app/_layout.tsx`, `app/index.tsx`, `src/i18n/translations.ts`, `package.json`, `package-lock.json`
- Delete: `app/focus-video.tsx`, `src/features/videoFocus/`, `src/native/ChoreoVideoFocus.ts`, `modules/choreo-video-focus/`
- Delete: `tests/videoFocus*.{ts,mjs}`, `tests/nativeChoreoVideoFocus.test.ts`, `scripts/check-video-focus-native.mjs`, `docs/ios-focused-person-video-runbook.md`
- Delete: `.reasonix/skills/`, `agent_workspace/`, `handoffs/`, `STATE.md`, `PROJECTS.md`

1. Remove the focused-video route registration, home card, copy, package scripts, local-module dependency, tests, and implementation.
2. Remove the six-role workflow ledger and duplicate root status documents. Preserve `.reasonix` desktop metadata because it is app-owned and untracked.
3. Regenerate the lockfile with `npm.cmd install --package-lock-only --ignore-scripts` after editing dependencies.
4. Run `node tests/activeProductBoundary.test.mjs`; it must pass.
5. Run `npm.cmd run typecheck` and fix only breakage caused by this task.
6. Commit the boundary test and implementation together: `refactor: remove the retired focused-video product`.

## Task 3: Remove browser/Docker recognition while preserving native analysis

**Files:**
- Modify: `src/screens/StudioEditor.tsx`, `src/components/FormationEditor.tsx`, `src/state/ChoreographyContext.tsx`, `src/cv/index.ts`, `src/i18n/translations.ts`, `package.json`, `package-lock.json`
- Delete: `app/demo.tsx`, `src/screens/StudioEditor.web.tsx`, `services/recognition-service/`
- Delete: `src/components/AIAssistPanel.tsx`, `src/components/RecognitionDebugPanel.tsx`, `src/components/RecognitionProgress.tsx`, `src/components/RecognitionSourceSwitch.tsx`
- Delete: `src/state/AICandidateContext.tsx`
- Delete: `src/cv/CVPipelineSource.ts`, `src/cv/dockerRecognitionAdapter.ts`, `src/cv/markerFrameRecognition.ts`, `src/cv/frameExtraction.ts`, `src/cv/PoseDetector.ts`, `src/cv/VideoFrameExtractor.ts`, `src/cv/MultiPersonTracker.ts`, `src/cv/ResultAssembler.ts`, `src/cv/tracking.ts`, `src/cv/demo/`
- Delete: tests that exercise only the retired browser/Docker paths

1. Extend `activeProductBoundary.test.mjs` to forbid `@mediapipe/tasks-vision`, `react-native-webview`, the Web/Docker runtime roots, and their imports. Run it and verify red.
2. Remove the `AICandidateProvider`, browser recognition debug UI, candidate overlay, and CV source-switch state from the retained editor and formation editor.
3. Remove the legacy recognition-source effect from `ChoreographyContext`; keep native `runNativeAutoFormationAnalysis`, review/apply actions, calibration, formation state, and project persistence unchanged.
4. Delete proven-unreachable Web/Docker/demo modules, their tests, and their package dependencies. Keep domain modules used by native analysis, including `autoFormationAnalysis`, `nativePoseEvaluation`, formation utilities, and the `choreo-pose` module.
5. Reduce `test:recognition-evaluation` to the retained domain/native/persistence tests and regenerate the lockfile.
6. Run `node tests/activeProductBoundary.test.mjs`, `npm.cmd run typecheck`, `npm.cmd run test:recognition-evaluation`, `npm.cmd run test:ios-native-check`, and `npm.cmd run check:ios-native`.
7. Commit: `refactor: keep native formation recognition only`.

## Task 4: Replace custom playback with `expo-video`

**Files:**
- Create: `tests/videoPlaybackBoundary.test.mjs`
- Modify: `src/components/video/VideoPlayer.tsx`, `src/components/VideoPanel.tsx`, `package.json`, `package-lock.json`
- Delete: `src/components/video/NativeVideoPlayer.tsx`, `src/components/video/WebVideoPlayer.tsx`

1. Write a focused structural test that requires one `expo-video` adapter, forbids `expo-av`, and forbids platform-specific playback implementations. Run it and verify red.
2. Install the SDK-compatible package with `npx.cmd expo install expo-video`; remove `expo-av`.
3. Reimplement the existing `VideoPlayer` prop contract with `useVideoPlayer` and `VideoView`. Preserve play/pause, rate, seek threshold, time updates, end handling, mute/volume, `contentFit="contain"`, and mock-URI fallback. Do not add native controls, caching, PiP, or background playback.
4. Update stale playback comments and remove the two old implementations.
5. Run `node tests/videoPlaybackBoundary.test.mjs`, `node tests/activeProductBoundary.test.mjs`, and `npm.cmd run typecheck`.
6. Commit: `refactor: migrate playback to expo-video`.

## Task 5: Consolidate status and operator documentation

**Files:**
- Create: `docs/product-status.md`
- Modify: `README.md`, `docs/ios-native-auto-formation.md`, `docs/native-direction-evaluation.md`
- Delete: obsolete browser/Docker reports, runbooks, configs, and superseded focused-video/external-control plans and specs

1. Rewrite `README.md` around the retained iPhone journey, local setup, native development-build requirement, and exact verification commands.
2. Create `docs/product-status.md` with the checkpoint commit `89d70f9`, the retained product boundary, current verification state, and the single remaining T-104 physical-iPhone gate.
3. Keep only native pose evaluation material that is still needed to run paired Vision/MediaPipe tests; remove active instructions for Docker, browser recognition, focused-video, and the retired agent workflow.
4. Run `rg -n "focus-video|choreo-video-focus|expo-av|recognition-service|Docker YOLO|agent_workspace|Reasonix" README.md docs app src modules package.json` and ensure hits exist only in the stop-loss design/plan as historical rationale.
5. Run the two boundary tests and `npm.cmd run typecheck`.
6. Commit: `docs: make iPhone formation delivery the only milestone`.

## Task 6: Prove the Windows-verifiable iOS build inputs

**Files:**
- Modify only if verification exposes an in-scope configuration defect: `app.json`, `eas.json`, `scripts/check-ios-native.mjs`, `tests/checkIosNative.test.mjs`

1. Run the final local acceptance set with uncropped output:
   - `npm.cmd run typecheck`
   - `npm.cmd run test:product-boundary`
   - `node tests/videoPlaybackBoundary.test.mjs`
   - `npm.cmd run test:recognition-evaluation`
   - `npm.cmd run test:ios-native-check`
   - `npm.cmd run check:ios-native`
   - `npx.cmd expo config --type public`
   - `npx.cmd expo export --platform web --output-dir .tmp-web-export`
2. Start the Web build and inspect `/` and `/editor` at 390 x 844. Confirm navigation works and there is no horizontal overflow; record this only as shared-layout evidence.
3. Run `npx.cmd eas-cli whoami`, `npx.cmd eas-cli project:info`, and `npx.cmd eas-cli device:list` to establish Expo login, project linkage, and registered-device state.
4. If account, Apple credentials, and at least one registered iPhone are already available, run `npx.cmd eas-cli build --platform ios --profile development --non-interactive` and wait for the cloud build result. If any prerequisite is missing or EAS requires interactive Apple/device action, stop at that exact human gate; do not replace it with another static check.
5. Commit any necessary configuration correction separately as `fix: make the iOS development build reproducible`. Do not create a commit when verification required no code changes.

## Task 7: Final review and branch integration

1. Run `git diff 89d70f9..HEAD --check` and inspect the complete diff for accidental formation-domain changes.
2. Re-run every final acceptance command whose relevant files changed after Task 6.
3. Use the `superpowers:requesting-code-review` and `superpowers:verification-before-completion` checklists.
4. Use `superpowers:finishing-a-development-branch` to fast-forward the consolidation branch only after all local checks pass; report physical-iPhone/EAS evidence separately from Windows-verifiable evidence.
