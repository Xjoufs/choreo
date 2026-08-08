# Guided Formation Workflow UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the mobile all-in-one editor with a guided Video → Analysis → Review flow and navigate every formation creation or selection into a dedicated full-screen formation editor.

**Architecture:** `/editor` becomes a controller whose visible phase is derived from existing project and analysis state. Phase components contain one primary task each and share extracted analysis/project-action hooks. `/formation/[formationId]` validates the requested formation, selects it in `ChoreographyContext`, and renders the existing editor with a compact synchronized video reference. No second domain store is introduced.

**Tech Stack:** Expo Router 6, React Native, TypeScript, existing context/reducer hooks, existing `Header`, `VideoPanel`, `FormationTimeline`, `FormationEditor`, theme tokens, Node structural tests.

## Global Constraints

- Execute this plan only after the video reliability and stable dancer identity plans pass their automated gates.
- Reuse `STUDIO_COLORS`, `STUDIO_RADIUS`, `STUDIO_SPACE`, existing controls, and existing formation editing behavior.
- Do not duplicate choreography, selection, edit history, calibration, or playback state in route-local stores.
- `/editor` owns only Video, Analysis, and Review. `/formation/[formationId]` owns formation editing.
- Project import/export and analysis diagnostics never render on the formation route.
- Creating or opening a formation must navigate; it must not merely reveal a lower section on the same scroll view.
- Every icon-only control keeps a 44 x 44 minimum target, accessibility label, disabled state, and visible focus/pressed state.
- A 390 x 844 web render is layout evidence only, not physical-iPhone acceptance.

---

## Task 1: Define the derived workflow phase

**Files:**

- Create: `src/workflow/guidedProjectFlow.ts`
- Create: `tests/guidedProjectFlow.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the failing phase tests**

Create `tests/guidedProjectFlow.test.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { deriveGuidedProjectPhase } from "../src/workflow/guidedProjectFlow";

test("a project without a playable video stays on Video", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: false,
    analysisStatus: "idle",
    hasAnalysis: false,
  }), "video");
});

test("a running analysis owns the full Analysis screen", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: true,
    analysisStatus: "running",
    hasAnalysis: false,
  }), "analysis");
});

test("a completed or restored analysis opens Review", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: true,
    analysisStatus: "idle",
    hasAnalysis: true,
  }), "review");
});

test("a failed analysis returns to Video with recovery actions", () => {
  assert.equal(deriveGuidedProjectPhase({
    hasVideo: true,
    analysisStatus: "failed",
    hasAnalysis: false,
  }), "video");
});
```

Add a `test:guided-workflow` script that compiles this test and `src/workflow/guidedProjectFlow.ts` with the same CommonJS test flags used elsewhere, then runs the compiled file.

- [ ] **Step 2: Run the test and confirm the phase helper is absent**

```powershell
npm.cmd run test:guided-workflow
```

Expected: TypeScript reports the missing module.

- [ ] **Step 3: Implement the phase derivation**

Create `src/workflow/guidedProjectFlow.ts`:

```ts
export type GuidedProjectPhase = "video" | "analysis" | "review";
export type AutoAnalysisStatus = "idle" | "running" | "success" | "failed";

export interface GuidedProjectPhaseInput {
  hasVideo: boolean;
  analysisStatus: AutoAnalysisStatus;
  hasAnalysis: boolean;
}

export function deriveGuidedProjectPhase(input: GuidedProjectPhaseInput): GuidedProjectPhase {
  if (!input.hasVideo) return "video";
  if (input.analysisStatus === "running") return "analysis";
  if (input.hasAnalysis || input.analysisStatus === "success") return "review";
  return "video";
}
```

- [ ] **Step 4: Run the focused test and typecheck**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run typecheck
```

Expected: both exit 0.

- [ ] **Step 5: Commit the phase model**

```powershell
git add package.json src/workflow/guidedProjectFlow.ts tests/guidedProjectFlow.test.ts
git commit -m "test: define guided project workflow phases"
```

## Task 2: Extract project actions and automatic analysis from the monolith

**Files:**

- Create: `src/hooks/useProjectFileActions.ts`
- Create: `src/hooks/useAutoFormationAnalysis.ts`
- Create: `tests/guidedWorkflowHooksBoundary.test.mjs`
- Modify: `src/screens/StudioEditor.tsx`
- Modify: `package.json`

- [ ] **Step 1: Add a structural extraction test**

Create `tests/guidedWorkflowHooksBoundary.test.mjs`:

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const projectHook = readFileSync("src/hooks/useProjectFileActions.ts", "utf8");
const analysisHook = readFileSync("src/hooks/useAutoFormationAnalysis.ts", "utf8");

test("project file actions use the existing storage service", () => {
  assert.match(projectHook, /saveProject/);
  assert.match(projectHook, /exportProjectJSON/);
  assert.match(projectHook, /importProjectJSON/);
});

test("analysis hook uses the native analysis boundary", () => {
  assert.match(analysisHook, /runNativeAutoFormationAnalysis/);
  assert.match(analysisHook, /SET_AUTO_FORMATION_ANALYSIS/);
  assert.match(analysisHook, /APPLY_AUTO_FORMATION_ANALYSIS/);
});
```

Append this MJS test to `test:guided-workflow` after the compiled pure test.

- [ ] **Step 2: Run the structural test and observe missing hooks**

```powershell
npm.cmd run test:guided-workflow
```

Expected: file reads fail because the hooks do not exist.

- [ ] **Step 3: Extract project file actions without changing behavior**

Move the current `handleSave`, `handleExport`, and `handleImport` logic from `StudioEditor` into `useProjectFileActions`. Use the existing contexts internally and return:

```ts
export interface ProjectFileActions {
  saveStatus: "idle" | "saving" | "saved" | "error";
  save: () => Promise<void>;
  exportProject: () => Promise<void>;
  importProject: () => Promise<void>;
}

export function useProjectFileActions(): ProjectFileActions {
  const { state: choreography, dispatch } = useChoreography();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  return createProjectFileActions(choreography, editor, dispatch, editorDispatch);
}
```

`createProjectFileActions` may remain a private hook body helper. Preserve the current DocumentPicker, Sharing, `RESTORE_PROJECT_DATA`, `RESTORE_EDITOR`, relink state, and alerts. Do not add another import/export UI inside the hook.

- [ ] **Step 4: Extract the analysis lifecycle**

Move `AutoAnalysisStatus`, `requestExpectedPeople`, `runAutoAnalysisForVideo`, pending-result apply, retry, and error state into `useAutoFormationAnalysis`:

```ts
export interface AutoFormationAnalysisController {
  status: AutoAnalysisStatus;
  error: string | null;
  engineLabel: string;
  run: (videoInfo: VideoInfo) => Promise<void>;
  apply: () => void;
  retry: () => Promise<void>;
  cancel: () => void;
}
```

`run` calls `runNativeAutoFormationAnalysis` with the existing request fields and stores its result through `SET_AUTO_FORMATION_ANALYSIS`. `apply` runs only from the Review screen's explicit confirmation. When no formations exist it dispatches `APPLY_AUTO_FORMATION_ANALYSIS` with `replaceExisting: true`. When formations already exist, it first shows an alert whose default action is `保留现有队形`; only the destructive `替换为分析结果` choice dispatches with `replaceExisting: true`. The reducer therefore never replaces manual work merely because analysis finished. `retry` uses current `choreo.videoInfo`; it rejects safely when no video exists. `cancel` marks the local run idle and ignores a late result by checking a monotonically increasing run token before dispatch.

Use the existing configured engine and calibration. Keep the iOS expected-people prompt and 1-through-8 validation unchanged in this extraction.

- [ ] **Step 5: Keep `StudioEditor` temporarily functional through the hooks**

Replace its local action implementations with calls to the two hooks. Do not rearrange UI in this task. This isolates behavior before route-level changes.

- [ ] **Step 6: Run behavior boundaries and typecheck**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:recognition-evaluation
npm.cmd run test:product-boundary
npm.cmd run typecheck
```

Expected: all exit 0 and `StudioEditor` still owns the current UI temporarily.

- [ ] **Step 7: Commit behavior extraction**

```powershell
git add package.json src/hooks/useProjectFileActions.ts src/hooks/useAutoFormationAnalysis.ts src/screens/StudioEditor.tsx tests/guidedWorkflowHooksBoundary.test.mjs
git commit -m "refactor: extract project and analysis controllers"
```

## Task 3: Build one-task-at-a-time Video, Analysis, and Review surfaces

**Files:**

- Create: `src/components/workflow/WorkflowProgress.tsx`
- Create: `src/components/workflow/ProjectOverflowMenu.tsx`
- Create: `src/components/workflow/VideoStep.tsx`
- Create: `src/components/workflow/AnalysisStep.tsx`
- Create: `src/components/workflow/ReviewStep.tsx`
- Create: `src/screens/GuidedProjectEditor.tsx`
- Modify: `src/components/FormationTimeline.tsx`
- Create: `tests/guidedWorkflowBoundary.test.mjs`
- Modify: `package.json`

- [ ] **Step 1: Write the failing surface-boundary test**

Create `tests/guidedWorkflowBoundary.test.mjs`:

```js
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("guided project screen has phase-specific surfaces", () => {
  const source = readFileSync("src/screens/GuidedProjectEditor.tsx", "utf8");
  assert.match(source, /deriveGuidedProjectPhase/);
  assert.match(source, /<VideoStep/);
  assert.match(source, /<AnalysisStep/);
  assert.match(source, /<ReviewStep/);
  assert.doesNotMatch(source, /<FormationEditor/);
});

test("workflow step components exist", () => {
  for (const name of ["VideoStep", "AnalysisStep", "ReviewStep", "WorkflowProgress"]) {
    assert.equal(existsSync(`src/components/workflow/${name}.tsx`), true);
  }
});

test("review source does not render raw track rows", () => {
  const source = readFileSync("src/components/workflow/ReviewStep.tsx", "utf8");
  assert.doesNotMatch(source, /identityBreaks\.map/);
  assert.doesNotMatch(source, /unassignedTracks\.map/);
  assert.doesNotMatch(source, /未绑定轨迹/);
});
```

Append this test to `test:guided-workflow`.

- [ ] **Step 2: Run the boundary test and observe the missing surfaces**

```powershell
npm.cmd run test:guided-workflow
```

Expected: missing file assertions fail.

- [ ] **Step 3: Build a compact workflow indicator and project menu**

`WorkflowProgress` receives only the current phase and renders `视频`, `分析`, `复核` with `accessibilityRole="progressbar"` and an accessibility value from 1 through 3. Reuse theme colors; do not add a gradient.

`ProjectOverflowMenu` owns one 44 x 44 `more-horizontal` button. When expanded, it renders only `保存项目`, `导出 .dance`, and `导入 .dance`, wired to `ProjectFileActions`. It closes after any action and has `accessibilityState={{ expanded }}`.

- [ ] **Step 4: Build the Video step**

Define explicit props:

```ts
interface VideoStepProps {
  analysisError: string | null;
  calibrationMode: boolean;
  calibrationPoints: StagePoint[];
  onStartAnalysis: () => void;
  onCreateManually: () => void;
  onRelinkVideo: () => void;
  onToggleCalibration: () => void;
  onClearCalibration: () => void;
  onCalibrationPoint: (point: StagePoint) => void;
}
```

Render one full `VideoPanel` with the calibration props, a compact calibration row (`校准舞台` / `取消校准` and `清除校准` when available), a specific error/relink card when `videoStatus === "error"`, primary `开始分析`, and secondary `手动创建队形`. Do not render analysis results, formation cards, import/export cards, or `FormationEditor`.

- [ ] **Step 5: Build the Analysis step**

Define:

```ts
interface AnalysisStepProps {
  engineLabel: string;
  sampledFrames: number;
  detectedSlots: number;
  onCancel: () => void;
}
```

Render progress, current engine, sampled-frame count, dancer-slot count, and one cancel action. Keep a compact still/video reference no taller than 112 pt. Do not render formation editing tools.

- [ ] **Step 6: Build the Review step**

Define:

```ts
interface ReviewStepProps {
  pendingApplication: boolean;
  onApplyAnalysis: () => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: () => void;
  onResolveIssue: (formationId: string, issueId: string, dancerId?: number) => void;
}
```

When `state.autoAnalysis?.applicationStatus === "preview"`, display `state.autoAnalysis.formations`; otherwise display `state.choreography.formations`. Compute the headline from that displayed list and unresolved `reviewIssues`:

```ts
const unresolvedIssues = formations.flatMap((formation) =>
  (formation.reviewIssues ?? []).filter((issue) => issue.status === "open"),
);
const summary = `${formations.length} 个队形，${unresolvedIssues.length} 处需要复核`;
```

Render grouped issue cards with dancer number, reason text, time range, accept/correct actions. When `pendingApplication` is true, render one primary `使用这些队形` button wired to `onApplyAnalysis`; preview cards remain read-only until that action succeeds. After application, render the existing `FormationTimeline`. Add `onFormationPress?: (formationId: string) => void` to `FormationTimeline`; when supplied, its normal card press dispatches selection and calls the prop. Keep long-press multi-select, delete, and copy behavior unchanged.

- [ ] **Step 7: Compose `GuidedProjectEditor`**

Use existing context state plus the two extracted hooks:

```tsx
const phase = deriveGuidedProjectPhase({
  hasVideo: choreo.videoStatus === "loaded" && choreo.videoInfo !== null,
  analysisStatus: analysis.status,
  hasAnalysis: choreo.autoAnalysis !== null,
});

const openFormation = (formationId: string) => {
  choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
  router.push({ pathname: "/formation/[formationId]", params: { formationId } });
};
```

Keep the four-click calibration draft local to `GuidedProjectEditor` and commit only the completed calibration into context:

```ts
const [calibrationMode, setCalibrationMode] = useState(false);
const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);

const handleCalibrationPoint = (point: StagePoint) => {
  const nextPoints = [...calibrationPoints, point];
  if (nextPoints.length < 4) {
    setCalibrationPoints(nextPoints);
    return;
  }

  choreoDispatch({
    type: "APPLY_EDIT_PATCH",
    payload: {
      calibration: {
        calibrated: true,
        corners: [nextPoints[0], nextPoints[1], nextPoints[2], nextPoints[3]],
        targetRect: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        sourceSize: {
          width: choreo.videoInfo?.width ?? 1920,
          height: choreo.videoInfo?.height ?? 1080,
        },
      },
    },
  });
  setCalibrationMode(false);
  setCalibrationPoints([]);
};
```

For manual creation, create exactly one empty `Formation` at `editor.currentTime`, dispatch `ADD_FORMATION` and selection, then call `openFormation`. The name is `队形 ${existingCount + 1}` and `isManuallyEdited` is true.

Render `SafeAreaView`, a compact header with project title and `ProjectOverflowMenu`, `WorkflowProgress`, and exactly one phase component:

```tsx
{phase === "video" ? (
  <VideoStep
    analysisError={analysis.error}
    calibrationMode={calibrationMode}
    calibrationPoints={calibrationPoints}
    onStartAnalysis={() => {
      if (choreo.videoInfo) void analysis.run(choreo.videoInfo);
    }}
    onCreateManually={createManualFormation}
    onRelinkVideo={() => void relinkVideo()}
    onToggleCalibration={() => {
      setCalibrationMode((value) => !value);
      setCalibrationPoints([]);
    }}
    onClearCalibration={() => {
      choreoDispatch({ type: "CLEAR_CALIBRATION" });
      setCalibrationMode(false);
      setCalibrationPoints([]);
    }}
    onCalibrationPoint={handleCalibrationPoint}
  />
) : null}
{phase === "analysis" ? (
  <AnalysisStep
    engineLabel={analysis.engineLabel}
    sampledFrames={choreo.autoAnalysis?.frames.length ?? 0}
    detectedSlots={choreo.autoAnalysis?.expectedPeople ?? 0}
    onCancel={analysis.cancel}
  />
) : null}
{phase === "review" ? (
  <ReviewStep
    pendingApplication={choreo.autoAnalysis?.applicationStatus === "preview"}
    onApplyAnalysis={analysis.apply}
    onOpenFormation={openFormation}
    onCreateFormation={createManualFormation}
    onResolveIssue={(formationId, issueId, dancerId) => {
      choreoDispatch({
        type: "RESOLVE_FORMATION_REVIEW_ISSUE",
        payload: { formationId, issueId, dancerId },
      });
    }}
  />
) : null}
```

Implement `relinkVideo` with `useVideoPicker`: leave the current video and formations untouched unless the picker returns `success`, then dispatch `SET_VIDEO_INFO`, `SET_VIDEO_STATUS: "loaded"`, and clear `SET_VIDEO_ERROR`.

- [ ] **Step 8: Run guided-flow and existing boundary checks**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:product-boundary
npm.cmd run typecheck
```

Expected: all exit 0.

- [ ] **Step 9: Commit phase surfaces**

```powershell
git add package.json src/components/workflow src/screens/GuidedProjectEditor.tsx src/components/FormationTimeline.tsx tests/guidedWorkflowBoundary.test.mjs
git commit -m "feat: add guided project workflow surfaces"
```

## Task 4: Add the dedicated full-screen formation route

**Files:**

- Create: `app/formation/[formationId].tsx`
- Create: `src/screens/FormationEditorScreen.tsx`
- Modify: `app/_layout.tsx`
- Modify: `src/components/FormationEditor.tsx`
- Modify: `src/components/VideoPanel.tsx`
- Modify: `src/components/video/PlayerControls.tsx`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`

- [ ] **Step 1: Add failing dedicated-route assertions**

Extend `tests/guidedWorkflowBoundary.test.mjs`:

```js
test("dedicated formation route contains only formation editing concerns", () => {
  assert.equal(existsSync("app/formation/[formationId].tsx"), true);
  const source = readFileSync("src/screens/FormationEditorScreen.tsx", "utf8");
  assert.match(source, /<FormationEditor/);
  assert.match(source, /variant="compact"/);
  assert.match(source, /previousFormation/);
  assert.match(source, /nextFormation/);
  assert.doesNotMatch(source, /ProjectOverflowMenu|AnalysisStep|ReviewStep|identityBreaks/);
});
```

- [ ] **Step 2: Run the test and observe the missing route**

```powershell
npm.cmd run test:guided-workflow
```

Expected: route and screen assertions fail.

- [ ] **Step 3: Make existing components route-composable**

Add props to `FormationEditor`:

```ts
interface FormationEditorProps {
  showToolbar?: boolean;
  showFooter?: boolean;
}

export default function FormationEditor({
  showToolbar = true,
  showFooter = true,
}: FormationEditorProps) {
```

Guard only the current internal toolbar and footer. Keep stage gestures, dancer controls, depth controls, selection, rename, and empty state unchanged.

Add to `VideoPanel`:

```ts
interface VideoPanelProps {
  variant?: "full" | "compact";
}
```

For `compact`, cap the video area at 96 pt and replace full `PlayerControls` with a 44 pt play/pause button, current time, and duration. Keep the same editor playback state and `VideoPlayer`; do not create another player instance in the screen. Add `compact?: boolean` to `PlayerControls` only if reusing it produces less code than the inline compact row.

- [ ] **Step 4: Implement route validation and selection**

Create `app/formation/[formationId].tsx`:

```tsx
import FormationEditorScreen from "../../src/screens/FormationEditorScreen";

export default function FormationRoute() {
  return <FormationEditorScreen />;
}
```

In `FormationEditorScreen`, read `formationId` with `useLocalSearchParams`, find it in `choreo.choreography.formations`, and synchronize selection in an effect. If the ID is absent, show a centered `队形不存在` state with a 44 pt `返回复核` action calling `router.replace("/editor")`.

- [ ] **Step 5: Compose the full-screen editor**

Use the existing `Header` with current formation name, `canUndo`, `canRedo`, `undo`, `redo`, and `projectActions.save`. Below it render:

1. A pressable `视频参考` disclosure with `accessibilityState={{ expanded: videoExpanded }}`.
2. `VideoPanel variant="compact"` only while expanded. The default is collapsed after the first render so the stage remains primary.
3. `FormationEditor showToolbar={false} showFooter={false}` with `flex: 1`.
4. A bottom previous/next bar with 44 pt targets. Selecting either dispatches the new ID and calls `router.replace` with the neighboring route.

Derive neighbors from the current formation array order:

```ts
const currentIndex = formations.findIndex((item) => item.formationId === formationId);
const previousFormation = currentIndex > 0 ? formations[currentIndex - 1] : null;
const nextFormation = currentIndex >= 0 && currentIndex < formations.length - 1
  ? formations[currentIndex + 1]
  : null;
```

Add `<Stack.Screen name="formation/[formationId]" options={{ headerShown: false }} />` in `app/_layout.tsx`.

- [ ] **Step 6: Run route, playback, edit-history, and type checks**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
```

Expected: all exit 0.

- [ ] **Step 7: Commit the dedicated editor route**

```powershell
git add app/_layout.tsx app/formation/[formationId].tsx src/screens/FormationEditorScreen.tsx src/components/FormationEditor.tsx src/components/VideoPanel.tsx src/components/video/PlayerControls.tsx tests/guidedWorkflowBoundary.test.mjs
git commit -m "feat: open formations in a dedicated editor"
```

## Task 5: Cut `/editor` over and remove the monolithic active path

**Files:**

- Modify: `app/editor.tsx`
- Modify: `src/screens/GuidedProjectEditor.tsx`
- Delete: `src/screens/StudioEditor.tsx`
- Modify: `tests/guidedWorkflowBoundary.test.mjs`
- Modify: `scripts/check-product-boundary.mjs`
- Modify: `tests/activeProductBoundary.test.mjs`

- [ ] **Step 1: Add failing cutover assertions**

Extend `tests/guidedWorkflowBoundary.test.mjs`:

```js
test("editor route uses the guided controller", () => {
  const route = readFileSync("app/editor.tsx", "utf8");
  assert.match(route, /GuidedProjectEditor/);
  assert.doesNotMatch(route, /StudioEditor/);
});

test("the active flow has no vertical monolith", () => {
  assert.equal(existsSync("src/screens/StudioEditor.tsx"), false);
  const guided = readFileSync("src/screens/GuidedProjectEditor.tsx", "utf8");
  assert.doesNotMatch(guided, /ProjectJourney|FormationReviewBanner|<FormationEditor/);
});
```

- [ ] **Step 2: Run tests and confirm the old route is still active**

```powershell
npm.cmd run test:guided-workflow
```

Expected: `app/editor.tsx` still imports `StudioEditor` and the old file remains.

- [ ] **Step 3: Switch the route**

Change `app/editor.tsx` to import and render `GuidedProjectEditor`, retaining the current flex container.

- [ ] **Step 4: Prove feature parity before deleting the monolith**

Check the guided controller and its hooks expose each behavior formerly owned by `StudioEditor`:

- save, `.dance` export, `.dance` import, and video relink;
- iOS expected-people prompt, run, cancel, retry, preview, and explicit apply;
- calibration entry/completion when native analysis needs stage mapping;
- manual formation creation;
- review confirmation and issue resolution;
- formation deletion, copy, and opening;
- current-time synchronization into manual formation `videoTime`.

If any item in this list is absent, stop the cutover and complete the owning task before deleting `StudioEditor`. Do not carry old `CorrectionPanel`, path-editing `Timeline`, `BottomToolbar`, or `StageBoard` into the guided project route; those are a separate legacy dancer-path workflow and are outside the approved iOS formation flow.

- [ ] **Step 5: Delete only the retired screen**

Delete `src/screens/StudioEditor.tsx`. Remove imports made unreachable by this deletion only when `rg` confirms no other consumer. Do not delete shared components or services.

- [ ] **Step 6: Update product-boundary checks for the nested route**

Keep the existing allowed top-level routes. Add a focused assertion that `app/formation/[formationId].tsx` is the only route below `app/formation/` and that it renders `FormationEditorScreen`. Do not broaden the allowed route pattern to arbitrary nested screens.

- [ ] **Step 7: Run the complete cutover gate**

```powershell
npm.cmd run test:guided-workflow
npm.cmd run test:product-boundary
npm.cmd run test:video-playback
npm.cmd run test:recognition-evaluation
npm.cmd run test:ios-native-check
npm.cmd run test:metro-hermes
npm.cmd run typecheck
git diff --check
```

Expected: every command exits 0 and no active route imports `StudioEditor`.

- [ ] **Step 8: Commit the cutover**

```powershell
git add app/editor.tsx src/screens/GuidedProjectEditor.tsx tests/guidedWorkflowBoundary.test.mjs scripts/check-product-boundary.mjs tests/activeProductBoundary.test.mjs
git add -u src/screens/StudioEditor.tsx
git commit -m "refactor: replace the mobile editor with guided workflow"
```

## Task 6: Visual verification and signed iPhone acceptance

**Files:**

- Modify only files already named in this plan when visual verification exposes a scoped defect.

- [ ] **Step 1: Start a clean local web render for layout inspection**

```powershell
npm.cmd run web -- --clear
```

At a 390 x 844 viewport capture Video, Analysis with a deterministic fixture, Review with four formations/two issues, and the dedicated formation route. Verify there is no horizontal scrolling, clipped primary action, overlapping safe-area content, or stage editor below unrelated cards.

- [ ] **Step 2: Inspect accessibility source boundaries**

```powershell
rg -n "<Pressable|accessibilityLabel|accessibilityState|fontSize" src/components/workflow src/screens/GuidedProjectEditor.tsx src/screens/FormationEditorScreen.tsx
```

Verify every icon-only pressable has a label, disabled/expanded state is exposed, primary controls are at least 44 pt, primary text is at least 13 pt, and secondary text is at least 11 pt.

- [ ] **Step 3: Re-run the automated release gate**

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

Expected: all checks exit 0; only scoped commits plus pre-existing untracked user files appear.

- [ ] **Step 4: Build a signed non-simulator preview after automated checks pass**

```powershell
npx.cmd --yes eas-cli build --platform ios --profile preview --non-interactive
```

Record the EAS build ID, source commit, profile, `simulator=false`, and finished status. Do not describe a finished cloud build as installed-device acceptance.

- [ ] **Step 5: Complete physical-iPhone acceptance**

On the installed build:

- Import an iPhone MOV/HEVC or HDR clip and verify visible video, audio, seek, rate, save, force-quit, and reopen.
- Verify Video shows only video readiness and its two next actions.
- Verify Analysis owns the screen while running and cancel/retry work.
- Verify Review summarizes formations and bounded issue intervals without raw track IDs.
- Tap `手动创建队形` and a generated formation card; both must navigate immediately to `/formation/[formationId]`.
- Verify the stage board occupies the main editor area, project/analysis panels are absent, compact video expands/collapses, and previous/next formation navigation preserves edits.
- Verify Dynamic Type, VoiceOver labels/order, interruption recovery, and relink behavior.

Only after these items pass may the guided iOS workflow be reported as accepted on a physical iPhone.
