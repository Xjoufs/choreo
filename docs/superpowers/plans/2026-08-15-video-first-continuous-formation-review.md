# Video-First Continuous Formation Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the accordion-based review page with a video-first, horizontally continuous formation review flow whose people labels come only from real analyzed video boxes, while making dancer visuals consistently blue by default and user-customizable.

**Architecture:** Keep the existing `VideoPanel`, editor time context, reducers, and guided route. Add pure mapping/presentation helpers, a read-only video label overlay, a horizontally paged sequence component, and one shared stage backdrop. Dancer color is an optional persisted property; one reducer action applies it across the same dancer ID in formal formations and current analysis data with one undo snapshot.

**Tech Stack:** Expo SDK 54, React Native 0.81, React 19, TypeScript 5.9, `react-native-svg`, `expo-video`, Node test runner, existing PowerShell/npm scripts.

## Global Constraints

- Target iOS first; use Web at 390×844 and 1934×1216 for development-time visual and interaction regression only.
- Reuse the existing video player and shared editor playback state; never mount a second player in the review screen.
- Video labels must come from a valid analyzed frame, matching `trackId`, valid `bbox`, and real video dimensions. Never infer a video position from stage coordinates.
- The primary UI must not expose “低置信度”, “漏检”, raw track IDs, confidence values, or raw issue counts.
- Formation navigation is one horizontal time-ordered sequence, not independent expandable cards.
- All dancers default to `#2F80ED`; color changes occur only after selection and apply to the same dancer ID across the whole piece.
- Keep existing reducer undo/redo semantics and `.dance` backward compatibility.
- No new runtime dependency, no recognition-model change, no cloud service, and no push.
- Every production change starts with a failing test and ends with focused plus full gates.

---

## File Map

**Create**

- `src/components/workflow/reviewVideoOverlay.ts` — pure nearest-frame and track-to-label mapping.
- `src/components/workflow/ReviewPersonOverlay.tsx` — render already-normalized labels over the contained video rectangle.
- `src/components/workflow/FormationReviewSequence.tsx` — horizontal formation/transition navigation with explicit previous/next controls.
- `src/components/FormationStageBackdrop.tsx` — shared dark stage grid, zones, front/back labels, and proscenium.
- `src/utils/dancerAppearance.ts` — default color and immutable cross-formation color propagation.
- `tests/reviewVideoOverlay.test.ts` — executable mapping and fail-closed overlay tests.
- `tests/dancerAppearance.test.ts` — executable default and propagation tests.
- `tests/formationReviewSequence.test.ts` — executable ordered sequence/timing helpers.

**Modify**

- `src/types/formation.ts` — add optional persisted `color`.
- `src/components/DancerMarker.tsx` — render the stored color or the single default blue.
- `src/components/FormationViewerStage.tsx` — use shared dark stage visuals and `DancerMarker`; remove the automatic color pool.
- `src/components/FormationEditor.tsx` — use shared backdrop; select first, then expose name/color/depth properties.
- `src/hooks/useFormationEditor.ts` — expose whole-piece color update.
- `src/state/ChoreographyContext.tsx` — add one history-aware `SET_DANCER_COLOR` action across choreography and analysis.
- `src/components/VideoPanel.tsx` — accept optional normalized review labels and render one overlay in the existing video area.
- `src/components/workflow/reviewPresentation.ts` — retain merged source track IDs and build user-facing review questions.
- `src/components/workflow/ReviewStep.tsx` — compose video, current question, sequence, confirmation, and detail disclosure.
- `src/screens/GuidedProjectEditor.tsx` — pass video relink to review and handle unresolved-identity apply confirmation.
- `tests/reviewPresentation.test.ts` — cover merged source IDs and non-technical presentation.
- `tests/formationReviewReducer.test.ts` — cover color propagation and one-step undo.
- `tests/guidedWorkflowBoundary.test.mjs` — reject accordions/raw terminology/multicolor pools and require one video plus continuous sequence.
- `package.json` — compile and run the three new focused TypeScript tests in `test:guided-workflow`.

---

### Task 1: Truthful Video Person Labels

**Files:**

- Create: `src/components/workflow/reviewVideoOverlay.ts`
- Create: `src/components/workflow/ReviewPersonOverlay.tsx`
- Create: `tests/reviewVideoOverlay.test.ts`
- Modify: `src/components/workflow/reviewPresentation.ts`
- Modify: `tests/reviewPresentation.test.ts`
- Modify: `src/components/VideoPanel.tsx`
- Modify: `package.json`

**Interfaces:**

- Consumes: `NativePoseFrameDetection[]`, `FormationDancer[]`, current time, sample FPS, and highlighted source track IDs.
- Produces:

```ts
export interface ReviewVideoLabel {
  dancerId: number;
  trackId: string;
  normalizedX: number;
  normalizedY: number;
  highlighted: boolean;
}

export function buildReviewVideoLabels(input: {
  frames: NativePoseFrameDetection[];
  dancers: FormationDancer[];
  currentTime: number;
  sampleFps: number;
  highlightedTrackIds?: string[];
  reviewTrackLabels?: ReadonlyMap<string, number>;
}): ReviewVideoLabel[];
```

- `IdentityReviewDecision` gains `sourceTrackIds: string[]` so the highlighted real detection survives grouping.
- `VideoPanel` gains `reviewLabels?: ReviewVideoLabel[]`; no other caller changes behavior.

- [ ] **Step 1: Write failing overlay tests**

Add tests that assert:

```ts
assert.deepEqual(
  buildReviewVideoLabels({
    frames: [frameAt10WithTrack1Box],
    dancers: [{ id: 1, name: "1", x: 50, y: 50, trackId: "track-1" }],
    currentTime: 10,
    sampleFps: 1,
    highlightedTrackIds: ["track-1"],
  }),
  [{
    dancerId: 1,
    trackId: "track-1",
    normalizedX: 0.5,
    normalizedY: 0.2,
    highlighted: true,
  }],
);
```

Also assert empty output for a frame farther than `0.55 / sampleFps`, zero image size, inverted/out-of-bounds boxes, unknown tracks, and non-finite current time. Assert `reviewTrackLabels` can label an ambiguous source track with the current proposed dancer ID without mutating frames.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```powershell
npm.cmd run test:guided-workflow
```

Expected: TypeScript cannot resolve `reviewVideoOverlay.ts` or the new exported function.

- [ ] **Step 3: Implement the pure fail-closed mapper**

Select the nearest finite frame, require distance `<= 0.55 / sampleFps`, validate image size and box ordering, then map box top-center into `[0,1]` coordinates. Use `reviewTrackLabels` first and the formation dancer `trackId` map second. Sort labels by `dancerId`, then `trackId` for deterministic output.

- [ ] **Step 4: Preserve source tracks in presentation grouping**

Merge `sourceTrackIds` with stable uniqueness when repeated ambiguity issues for one dancer collapse into one `IdentityReviewDecision`. Extend the existing presentation tests to prove two issue IDs with overlapping tracks produce one decision and sorted unique source IDs.

- [ ] **Step 5: Render the overlay inside the existing player**

`ReviewPersonOverlay` accepts `labels` and the existing contain-mode `videoRect`. Position each 28 pt label with:

```ts
left: videoRect.offsetX + label.normalizedX * videoRect.renderedW - 14
top: videoRect.offsetY + label.normalizedY * videoRect.renderedH - 14
```

Render it once inside `VideoPanel.videoArea`, after `VideoPlayer` and before calibration controls. Empty labels render `null`. Highlighting uses an amber ring; the fill remains default blue.

- [ ] **Step 6: Run Task 1 tests and commit**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:video-playback
npm.cmd run typecheck
git diff --check
```

Expected: all exit `0`.

Commit exact Task 1 paths:

```powershell
git add -- package.json src/components/VideoPanel.tsx src/components/workflow/reviewPresentation.ts src/components/workflow/reviewVideoOverlay.ts src/components/workflow/ReviewPersonOverlay.tsx tests/reviewPresentation.test.ts tests/reviewVideoOverlay.test.ts
git commit -m "feat: map review labels to real video tracks"
```

---

### Task 2: Shared Stage Visuals and Whole-Piece Dancer Color

**Files:**

- Create: `src/components/FormationStageBackdrop.tsx`
- Create: `src/utils/dancerAppearance.ts`
- Create: `tests/dancerAppearance.test.ts`
- Modify: `src/types/formation.ts`
- Modify: `src/components/DancerMarker.tsx`
- Modify: `src/components/FormationViewerStage.tsx`
- Modify: `src/components/FormationEditor.tsx`
- Modify: `src/hooks/useFormationEditor.ts`
- Modify: `src/state/ChoreographyContext.tsx`
- Modify: `tests/formationReviewReducer.test.ts`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`
- Modify: `package.json`

**Interfaces:**

- Produces:

```ts
export const DEFAULT_DANCER_COLOR = "#2F80ED";
export function dancerDisplayColor(dancer: FormationDancer): string;
export function applyDancerColor(
  formations: Formation[],
  dancerId: number,
  color: string,
): Formation[];
```

- `FormationDancer` gains `color?: string`.
- `ChoreographyAction` gains:

```ts
{ type: "SET_DANCER_COLOR"; payload: { dancerId: number; color: string } }
```

- `useFormationEditor` exposes `setDancerColor(dancerId: number, color: string): void`.

- [ ] **Step 1: Write failing color and reducer tests**

Prove:

- missing/blank/invalid color returns `#2F80ED`;
- a valid `#RRGGBB` color is retained;
- `applyDancerColor` updates matching dancer IDs, preserves unmatched object references, and returns the original array for an invalid/no-op request;
- reducer action updates choreography formations, `autoAnalysis.formations`, and `autoAnalysis.segments` in one history entry;
- `UNDO_FORMATION_EDIT` restores all three surfaces.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:recognition-evaluation
```

Expected: missing `dancerAppearance.ts`, missing `color`, and missing action failures.

- [ ] **Step 3: Implement color helpers and reducer action**

Accept only `/^#[0-9A-Fa-f]{6}$/`; normalize to uppercase. The reducer returns the original state for invalid/no-op color. A real update uses `withFormationEditHistory` once and maps choreography formations plus analysis formations/segments.

- [ ] **Step 4: Share the stage backdrop**

Move only the repeated stage border, three depth zones, grid, Chinese front/back labels, and proscenium into `FormationStageBackdrop`. Keep gesture handling in `FormationEditor`. Use the same backdrop in `FormationViewerStage`, switch the viewer to dark background, and render dancers through `DancerMarker`.

Delete `DANCER_COLORS` and `getDancerColor` from `FormationViewerStage`. Add a boundary assertion that these names and the white `#fbfcfc` stage no longer exist.

- [ ] **Step 5: Change dancer tap from immediate rename to selection**

Keep the existing selected-dancer state. A tap selects and reveals a 44 pt property row with name, six accessible color choices, and back/middle/front controls. The name button opens the existing `TextInput`; a color button calls `setDancerColor`.

Use this fixed palette only:

```ts
["#2F80ED", "#00A6A6", "#7B61FF", "#F2994A", "#EB5757", "#F2C94C"]
```

No automatic per-index assignment and no per-formation color scope.

- [ ] **Step 6: Run Task 2 tests and commit**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:recognition-evaluation
npm.cmd run test:product-boundary
npm.cmd run typecheck
git diff --check
```

Expected: all exit `0`.

Commit exact Task 2 paths:

```powershell
git add -- package.json src/types/formation.ts src/components/FormationStageBackdrop.tsx src/components/DancerMarker.tsx src/components/FormationViewerStage.tsx src/components/FormationEditor.tsx src/hooks/useFormationEditor.ts src/state/ChoreographyContext.tsx src/utils/dancerAppearance.ts tests/dancerAppearance.test.ts tests/formationReviewReducer.test.ts tests/guidedWorkflowBoundary.test.mjs
git commit -m "feat: unify stage and dancer appearance"
```

---

### Task 3: Continuous Formation Sequence

**Files:**

- Create: `src/components/workflow/FormationReviewSequence.tsx`
- Create: `tests/formationReviewSequence.test.ts`
- Modify: `package.json`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`

**Interfaces:**

- Produces:

```ts
export type ReviewSequenceItem =
  | { type: "formation"; id: string; time: number; formation: Formation }
  | { type: "transition"; id: string; time: number; transition: FormationTransition };

export function buildReviewSequence(
  formations: Formation[],
  transitions: FormationTransition[],
  videoDuration?: number,
): ReviewSequenceItem[];
```

- Component props:

```ts
interface FormationReviewSequenceProps {
  formations: Formation[];
  transitions: FormationTransition[];
  videoDuration?: number;
  selectedItemId: string | null;
  onSelect: (item: ReviewSequenceItem) => void;
}
```

- [ ] **Step 1: Write failing sequence tests**

Prove formations sort by finite clamped `videoTime`, only transitions whose endpoints exist are inserted between adjacent formations, transition time is its clamped midpoint, duplicate IDs are ignored deterministically, and empty input returns `[]`.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```powershell
npm.cmd run test:guided-workflow
```

Expected: missing sequence module/function.

- [ ] **Step 3: Implement the pure sequence builder**

Do not mutate inputs. Order by time and original index. Insert at most one transition between each adjacent pair. Clamp every navigation time to `[0, videoDuration]` when duration is valid.

- [ ] **Step 4: Implement the horizontal component**

Use a horizontal `FlatList`/`ScrollView` with snap paging, 12 pt gaps, and a card width derived from the viewport so the next card edge remains visible. Formation pages render `FormationViewerStage`; transition pages render a compact from/to label and time range, not a second invented stage.

Previous/next 44 pt buttons call the same `onSelect` path as swiping. A compact rail below shows every item in order and makes the selected item visible. The component owns no reducer state.

- [ ] **Step 5: Add structural boundary coverage**

Assert the new component is horizontal, has explicit previous/next controls, renders `FormationViewerStage`, and contains no `expanded`, `chevron-down`, or independent preview disclosure state.

- [ ] **Step 6: Run Task 3 tests and commit**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run typecheck
git diff --check
```

Expected: all exit `0`.

Commit exact Task 3 paths:

```powershell
git add -- package.json src/components/workflow/FormationReviewSequence.tsx tests/formationReviewSequence.test.ts tests/guidedWorkflowBoundary.test.mjs
git commit -m "feat: add continuous formation review sequence"
```

---

### Task 4: Recompose the Review Flow

**Files:**

- Modify: `src/components/workflow/ReviewStep.tsx`
- Modify: `src/screens/GuidedProjectEditor.tsx`
- Modify: `src/components/workflow/reviewPresentation.ts`
- Modify: `tests/reviewPresentation.test.ts`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`

**Interfaces:**

- `ReviewStepProps` gains `onRelinkVideo: () => void`.
- `ReviewStep` reads current playback time/dispatch through `useEditor` and builds labels through Task 1.
- `GuidedProjectEditor` passes the existing `relinkVideo` function.

- [ ] **Step 1: Write failing review-flow boundary tests**

Require this order in `ReviewStep`:

```tsx
<VideoPanel reviewLabels={reviewLabels} onRelinkVideo={onRelinkVideo} />
<CurrentReviewQuestion ... />
<FormationReviewSequence ... />
```

Reject `PreviewFormation`, `previewDisclosure`, `toggleExpandedPreviewFormation`, visible “低置信度”, visible “漏检”, and raw issue counts. Require the exact primary copy “这里有一段没看清”, “播放视频看看这个队形是否正确。” and “画面中标记为”.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```powershell
npm.cmd run test:guided-workflow
```

Expected: current accordion and technical copy violate the new assertions.

- [ ] **Step 3: Replace accordion state with selected sequence state**

Initialize selection to the first review-affected formation, otherwise the first sequence item. Selecting a sequence item pauses playback and dispatches `SET_CURRENT_TIME` to its navigation time. Keep one selected identity decision; entering it seeks to its start time and supplies its `sourceTrackIds` to the overlay builder.

- [ ] **Step 4: Render only the current actionable question**

For diagnostic-only groups show one card with “队形正确” and “打开编辑”. For ambiguity show one dancer question at a time with current and candidate answers. After an answer, recompute presentation and advance to the next question or formation.

Confirming a formation also confirms the one pending transition that leads directly into it. Do not render a separate transition-review list or require a second confirmation for the same visual change.

Put raw reasons, confidence, and source track IDs only under a collapsed “识别详情” disclosure whose accessible state announces expanded/collapsed. The summary count remains affected formations, never issue count.

- [ ] **Step 5: Add unresolved-identity apply confirmation**

When pending identity decisions remain, `GuidedProjectEditor` uses `Alert.alert` with:

```text
还有 N 个人没有确认
仍使用当前编号吗？
```

Actions are “返回检查” and “仍然使用”. Only the latter invokes `analysis.apply`. Diagnostic-only prompts do not block the one-tap formation confirmation path.

- [ ] **Step 6: Run Task 4 tests and commit**

Run:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npm.cmd run test:product-boundary
npm.cmd run typecheck
git diff --check
```

Expected: all exit `0`.

Commit exact Task 4 paths:

```powershell
git add -- src/components/workflow/ReviewStep.tsx src/components/workflow/reviewPresentation.ts src/screens/GuidedProjectEditor.tsx tests/reviewPresentation.test.ts tests/guidedWorkflowBoundary.test.mjs
git commit -m "feat: make formation review video first"
```

---

### Task 5: Browser Acceptance, Regression, and Test-Fixture Cleanup

**Files:**

- Temporary only: `app/review-fixture.tsx`
- Modify only if a failing acceptance proves a product defect: files already listed in Tasks 1–4.
- Delete before final handoff: `app/review-fixture.tsx`

**Interfaces:**

- Uses the actual `ReviewStep`, `VideoPanel`, stage components, reducers, and deterministic four-dancer fixture.
- Produces no shipped fixture route or test-only product behavior.

- [ ] **Step 1: Upgrade the temporary fixture**

Give dancers stable `trackId`s and add analyzed frames with real `imageSize` and valid `bbox` values. Keep 46 raw issues to prove the UI stays bounded. Do not add fixture-only branches to production code.

- [ ] **Step 2: Start Web and inspect 390×844**

Run:

```powershell
npx.cmd expo start --web --port 8093 --clear
```

In the user-selected in-app browser, verify:

- one video area;
- one current question;
- horizontal Formation 1 → transition → Formation 2 order;
- swipe/next changes the stage and current time;
- all dancer markers are blue by default;
- no primary technical terms or raw issue count;
- no horizontal page overflow;
- every visible action is at least 44 pt.

- [ ] **Step 3: Inspect 1934×1216**

Verify the content has a sensible max width, the stage is not a tiny centered square, the sequence remains one continuous strip, and the page does not duplicate mobile and desktop primary layouts.

- [ ] **Step 4: Exercise interactions**

Use the fixture to select an identity question, verify the correct source track highlights, resolve it once, confirm the number of remaining decisions falls, navigate to Formation 2, confirm that formation and its inbound transition together, and change a dancer color in the full editor. Reload project state where practical to verify persistence.

- [ ] **Step 5: Remove the temporary route**

Delete only `app/review-fixture.tsx` with `apply_patch`. Preserve all other pre-existing untracked files.

- [ ] **Step 6: Run the complete fresh gate**

Run each command separately and record exit code/output:

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:video-reference
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npm.cmd run test:product-boundary
npm.cmd run test:ios-native-check
npm.cmd run test:metro-hermes
npm.cmd run typecheck
git diff --check
```

Expected: every command exits `0`; `git status --short` contains no tracked product changes outside Tasks 1–4.

- [ ] **Step 7: Commit any acceptance-driven fix and report boundaries**

If browser acceptance required a product fix, stage only the exact changed Task 1–4 paths and commit:

```powershell
git commit -m "fix: close continuous review acceptance gaps"
```

Report Web evidence separately from unverified iPhone behavior. Do not claim video-label stability, native gestures, persistence after app termination, or signed-build behavior until an installable EAS build is available and tested on the physical iPhone.
