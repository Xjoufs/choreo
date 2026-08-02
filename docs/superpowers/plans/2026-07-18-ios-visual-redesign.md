# ChoreoStage iPhone Visual Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the existing React Native iPhone flow into a focused dark media studio while preserving video import, native analysis, review, formation editing, persistence, and `.dance` behavior.

**Architecture:** Keep the existing routes, contexts, and native contracts. Add a small shared dark-theme token set and one reusable stage-artwork component, then restyle the home and native editor surfaces around the existing handlers. Web remains a Windows layout-inspection surface only; `StudioEditor.web.tsx` and legacy recognition adapters are not promoted or redesigned.

**Tech Stack:** Expo Router, React Native, TypeScript, `expo-linear-gradient`, existing vector icons and SVG support, existing test scripts.

## Global Constraints

- Target the iPhone portrait product; iPad-specific layout is out of scope.
- Use `#090A0F` for the app background, `#14151C` for primary surfaces, `#1C1E27` for raised surfaces, `#F7F5F0` for primary text, `#9699A8` for secondary text, `rgba(255,255,255,0.08)` for hairlines, `#8878FF` for the primary accent, `rgba(136,120,255,0.28)` for accent glow, `#68DDBB` for success, `#F1C66D` for warning, and `#FF746C` for errors.
- Preserve a 44-point minimum interactive target and avoid essential text below 11 points.
- Do not add Skia, Rive, Reanimated, a bottom-sheet library, or any other dependency.
- Do not change native pose contracts, recognition behavior, project routing, or `.dance` compatibility.
- Do not expose benchmark, engine-scoring, or development diagnostics in the iPhone product UI.
- Windows verification proves shared React Native layout only; iOS rendering and physical-device behavior remain T-104 evidence.
- Do not commit, push, publish, or run EAS unless the user explicitly asks.

---

### Task 1: Dark visual tokens and reusable stage artwork

**Files:**
- Modify: `src/constants/theme.ts`
- Create: `src/components/StageArtwork.tsx`

**Interfaces:**
- Consumes: React Native `View` and `StyleSheet` only.
- Produces: `STUDIO_COLORS`, `STUDIO_SPACE`, `STUDIO_RADIUS`, and `StageArtwork({ compact?: boolean, active?: boolean })` for the home and saved-project covers.

- [x] **Step 1: Add named studio tokens without breaking legacy imports**

  Keep `TEAL`, `RED`, `INK`, and other existing exports intact. Add immutable objects with the exact palette and spacing from Global Constraints so only redesigned native surfaces opt into the new visual system.

- [x] **Step 2: Implement the stage artwork primitive**

  Render a clipped near-black stage, perspective guide lines, a front-of-stage line, six dancer markers, and two restrained trajectory lines using React Native views. `compact` reduces marker and label sizing; `active` adds the violet halo. The component must set `pointerEvents="none"` and must not animate continuously.

- [x] **Step 3: Verify the new primitive compiles**

  Run: `npm.cmd run typecheck`

  Expected: exit code `0` with no TypeScript errors.

### Task 2: Rebuild the iPhone home around import and recent projects

**Files:**
- Modify: `app/index.tsx`
- Modify: `app/_layout.tsx`

**Interfaces:**
- Consumes: existing `pickVideo`, `openProject`, project-storage hooks, `StageArtwork`, and Expo Router navigation.
- Produces: a compact top bar, one stage-led import card, visual recent-project cards, and one honest example entry.

- [x] **Step 1: Preserve behavior before replacing presentation**

  Retain the current video picker, project reset, `autoAnalyze=1` navigation, saved-project restore, mock-project navigation, loading state, and picker-error behavior. Do not alter their function signatures or control flow.

- [x] **Step 2: Replace the marketing hierarchy**

  Build the screen in this order: compact wordmark/settings row; full-width `LinearGradient` stage canvas; overlaid title `把视频变成队形`; primary action `导入舞蹈视频`; recent-project section; one example-project row; one muted Web-only layout note. Remove the three-step explainer, duplicated demo cards, English eyebrow labels, and the large Windows warning.

- [x] **Step 3: Make saved projects visual and honest**

  Render the newest saved project as a feature card with `StageArtwork compact`, title, dancer count, modified date, and review status. Render any remaining projects as compact rows. When there are no saved projects, show a quiet empty-state line and reuse the same import handler rather than inventing another flow.

- [x] **Step 4: Keep the route chrome native**

  Confirm the Expo stack keeps the home and editor headers hidden and uses the app background color behind transitions so a white flash is not introduced.

- [x] **Step 5: Verify TypeScript and 390 x 844 home layout**

  Run: `npm.cmd run typecheck`

  Expected: exit code `0`.

  Start the existing Web preview, inspect at `390 x 844`, and verify `document.documentElement.scrollWidth === window.innerWidth`, the import action is visible without scrolling, and no product-level scoring/debug controls are present.

### Task 3: Compact editor navigation, save action, and project menu

**Files:**
- Modify: `src/components/Header.tsx`
- Modify: `src/screens/StudioEditor.tsx`

**Interfaces:**
- Consumes: existing undo/redo availability, `handleSaveProject`, `handleExportProject`, `handleImportProject`, project metadata, and analysis/review state.
- Produces: `Header` props `onSave?: () => void`, `saveStatus?: string`, and the existing header props; an inline compact project menu controlled by local presentation state only.

- [x] **Step 1: Redesign `Header` as a 64-point dark navigation bar**

  Keep back, undo, and redo behavior. Add a top-level save control with an accessible label, use violet only for the enabled save action, and present the project title as the sole text hierarchy. Remove the oversized subtitle/settings treatment from this screen.

- [x] **Step 2: Connect the existing save handler**

  Pass `handleSaveProject` and the current save status to `Header`; do not duplicate persistence logic. Disable or visually mute save only according to the existing saving state.

- [x] **Step 3: Replace the horizontal project action bar**

  Add local `projectMenuOpen` state. Render one compact status row with a state dot, plain-language project/analysis status, BPM/dancer metadata, and a `项目` button. When expanded, show existing export/import actions in one raised surface; close it after an action begins.

- [x] **Step 4: Simplify journey and automatic-analysis presentation**

  Replace the four-step card and stacked page-wide banners with one state capsule plus a raised contextual review/preview surface. Use only these user-facing states: `等待分析`, `分析中`, `结果待确认`, `需要复核`, `已完成`. Do not show fake percentages or engine comparisons.

- [x] **Step 5: Preserve explicit confirmation**

  Keep generated formations preview-only until the user applies them. Lead review surfaces with plain-language reasons and keep track IDs as secondary details. Preserve all current confirmation, retry, identity-binding, and transition-review handlers.

- [x] **Step 6: Verify editor logic remains type-safe**

  Run: `npm.cmd run typecheck`

  Expected: exit code `0`, with no changes required in native pose or storage contracts.

### Task 4: Restyle formation stage and timeline as one dark editing surface

**Files:**
- Modify: `src/components/FormationEditor.tsx`
- Modify: `src/components/FormationTimeline.tsx`

**Interfaces:**
- Consumes: all existing formation selection, drag, layer, review, transition, seek, add/delete, undo/redo, and Web-debug guards.
- Produces: the same component signatures and callbacks with dark-stage presentation only.

- [x] **Step 1: Restyle the formation editor without touching gestures**

  Convert outer surfaces, toolbars, stage bands, labels, and controls to the studio palette. Use violet plus a restrained halo for selected dancers and neutral light markers for unselected dancers. Keep the front-of-stage orientation visible and keep all existing gesture hit targets.

- [x] **Step 2: Keep diagnostics out of the native product**

  Preserve the existing `Platform.OS === "web"` guard around development diagnostics. Do not move any debug or benchmark control into the native toolbar.

- [x] **Step 3: Restyle the timeline as a film strip**

  Use dark frames, subtle hairlines, violet selected/playhead state, and amber local review indicators. Preserve horizontal scrolling and existing selection/seek behavior; do not introduce page-level horizontal width.

- [x] **Step 4: Verify component contracts and regressions**

  Run: `npm.cmd run typecheck`

  Expected: exit code `0`.

  Run: `npm.cmd run test:recognition-evaluation`

  Expected: exit code `0` with all recognition regression assertions passing.

### Task 5: Workflow synchronization and final verification

**Files:**
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/tasks/T-105.md`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`
- Modify: `agent_workspace/INBOX.md`
- Create: `agent_workspace/handoffs/T-105_worker_visual_redesign.yaml`

**Interfaces:**
- Consumes: the fixed roles and statuses in `agent_workspace/PROTOCOL.md`.
- Produces: synchronized evidence that T-105 was returned from user visual review to Worker, implemented, verified, and handed to Tester without altering T-104.

- [x] **Step 1: Register the visual rejection before implementation**

  Change T-105 from `review`/`Quality Gate` to `doing`/`Worker`, set `current_node: worker`, increment `retry_count` to `1`, and record the approved Midnight Theatre acceptance additions. Keep T-104 exactly `todo` at `human`.

- [x] **Step 2: Record Worker completion evidence**

  After implementation and verification, route T-105 to `review`/`Tester`, create a worker handoff listing changed files and verification outputs, and synchronize `STATE.md`, `LOG.md`, and `INBOX.md`.

- [x] **Step 3: Run exact final checks**

  Run: `npm.cmd run typecheck`

  Run: `npm.cmd run test:recognition-evaluation`

  Run: `npm.cmd run test:ios-native-check`

  Run: `npm.cmd run check:ios-native`

  Expected: all four commands exit `0`. This repository's `agent_workspace/PROTOCOL.md` declares non-git desktop mode, so Git commands are intentionally excluded from this workflow check.

- [x] **Step 4: Perform final layout inspection**

  Inspect the home at `390 x 844`; capture a screenshot; verify no document-level horizontal overflow, the primary import control is above the fold, the example project is clearly marked as an example, and Windows is described only as layout preview. Record that native editor rendering still requires the later iOS device pass in T-104.

- [x] **Step 5: Stop before repository publication**

  Do not stage, commit, push, create a PR, run EAS, or claim physical-device validation. Report the exact local verification boundary to the user.
