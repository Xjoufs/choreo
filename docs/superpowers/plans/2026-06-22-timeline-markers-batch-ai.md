# Timeline Markers Batch AI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Web-first timeline marker workflow where users right-click the video progress bar to mark formation keyframes, then batch-generate AI draft formations for review.

**Architecture:** Add formation markers as persisted project state in `ChoreographyState`, render them on `PlayerControls`, and run Docker recognition sequentially for each marker through a small reusable frame-recognition helper. Confirmed `Formation` records remain the source of truth; marker AI output stays draft/review metadata until the user accepts it.

**Tech Stack:** Expo React Native Web, React state/reducer, TypeScript, existing Docker YOLO Pose adapter, existing `extractFrame()`, existing `videoToStagePoint()`, existing package script `npm.cmd run test:recognition-evaluation`.

---

## File Structure

- Create `src/types/formationMarker.ts`: marker and marker AI summary types.
- Modify `src/types/index.ts`: export marker types.
- Modify `src/types/choreography.ts`: add `formationMarkers` to `Choreography`.
- Modify `src/types/project.ts`: add optional `formationMarkers` to project file schema.
- Modify `src/state/ChoreographyContext.tsx`: marker reducer actions and project restore support.
- Modify `src/services/projectStorage.ts`: serialize/import marker state.
- Create `src/utils/formationMarkers.ts`: pure marker helpers for ids, sorting, coordinate-to-time conversion, duplicate detection, and formation conversion.
- Create `tests/formationMarkers.test.ts`: tests for pure helpers.
- Modify `package.json`: include marker tests in `test:recognition-evaluation`.
- Modify `src/components/video/PlayerControls.tsx`: render marker ticks and handle right-click marker creation without breaking left-click seek.
- Modify `src/components/VideoPanel.tsx`: accept/pass marker props.
- Create `src/cv/markerFrameRecognition.ts`: reusable one-frame Docker recognition runner with dependency injection for tests.
- Create `tests/markerFrameRecognition.test.ts`: tests for success and failure branches.
- Modify `src/screens/StudioEditor.web.tsx`: marker state UI, batch generation button, sequential runner, draft formation creation/update, review status copy.
- Modify `src/components/FormationTimeline.tsx`: show marker/draft status context near formation list.
- Add `agent_workspace/tasks/T-086.md` through `T-089.md`, handoffs, and update `agent_workspace/tasks/TASKS.yaml`, `STATE.md`, `LOG.md`.

---

### Task 1: Marker Types, Reducer State, and Persistence

**Files:**
- Create: `src/types/formationMarker.ts`
- Modify: `src/types/index.ts`
- Modify: `src/types/choreography.ts`
- Modify: `src/types/project.ts`
- Modify: `src/state/ChoreographyContext.tsx`
- Modify: `src/services/projectStorage.ts`

- [ ] **Step 1: Add marker types**

Create `src/types/formationMarker.ts`:

```ts
export type FormationMarkerStatus =
  | "new"
  | "queued"
  | "running"
  | "draft"
  | "done"
  | "error";

export interface MarkerAIRunSummary {
  engine: "docker-yolo-pose" | "mediapipe-web";
  model?: string;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected: number;
  calibrated: boolean;
  error?: string;
}

export interface FormationMarker {
  markerId: string;
  time: number;
  label: string;
  status: FormationMarkerStatus;
  expectedPeople: number;
  linkedFormationId?: string;
  lastRun?: MarkerAIRunSummary;
}
```

Export it from `src/types/index.ts`:

```ts
export type {
  FormationMarker,
  FormationMarkerStatus,
  MarkerAIRunSummary,
} from "./formationMarker";
```

- [ ] **Step 2: Add marker state to choreography types**

Modify `src/types/choreography.ts`:

```ts
import type { FormationMarker } from "./formationMarker";
```

Add to `Choreography`:

```ts
/** Video timeline keyframes for batch AI formation drafting. */
formationMarkers: FormationMarker[];
```

- [ ] **Step 3: Add marker fields to project schema**

Modify `src/types/project.ts`:

```ts
import type { FormationMarker } from "./formationMarker";
```

Add to `DanceProjectFile`:

```ts
/** Timeline markers used to batch-generate formation drafts. */
formationMarkers?: FormationMarker[];
```

- [ ] **Step 4: Add reducer actions**

Modify `src/state/ChoreographyContext.tsx`.

Add `formationMarkers: []` to `initialChoreography`.

Import the marker type:

```ts
import type { FormationMarker } from "../types/formationMarker";
```

Add actions:

```ts
  | { type: "ADD_FORMATION_MARKER"; payload: FormationMarker }
  | { type: "UPDATE_FORMATION_MARKER"; payload: { markerId: string; patch: Partial<FormationMarker> } }
  | { type: "DELETE_FORMATION_MARKER"; payload: string }
  | { type: "SET_FORMATION_MARKERS"; payload: FormationMarker[] }
```

Add reducer cases:

```ts
    case "ADD_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: [
            ...state.choreography.formationMarkers,
            action.payload,
          ].sort((a, b) => a.time - b.time),
        },
      };
    case "UPDATE_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: state.choreography.formationMarkers.map((marker) =>
            marker.markerId === action.payload.markerId
              ? { ...marker, ...action.payload.patch }
              : marker,
          ).sort((a, b) => a.time - b.time),
        },
      };
    case "DELETE_FORMATION_MARKER":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: state.choreography.formationMarkers.filter(
            (marker) => marker.markerId !== action.payload,
          ),
        },
      };
    case "SET_FORMATION_MARKERS":
      return {
        ...state,
        choreography: {
          ...state.choreography,
          formationMarkers: action.payload.sort((a, b) => a.time - b.time),
        },
      };
```

Add `formationMarkers` to `RESTORE_PROJECT_DATA.payload` and restore it:

```ts
formationMarkers: FormationMarker[];
```

```ts
formationMarkers: action.payload.formationMarkers,
```

- [ ] **Step 5: Persist markers**

Modify `src/services/projectStorage.ts`.

In `stateToProjectFile()`, add:

```ts
formationMarkers: choreography.formationMarkers,
```

In `importProjectJSON()`, sanitize:

```ts
if (!Array.isArray(parsed.formationMarkers)) {
  parsed.formationMarkers = [];
}
parsed.formationMarkers = parsed.formationMarkers
  .filter((marker) =>
    marker &&
    typeof marker.markerId === "string" &&
    typeof marker.time === "number" &&
    Number.isFinite(marker.time),
  )
  .map((marker) => ({
    ...marker,
    label: typeof marker.label === "string" ? marker.label : "Marker",
    status: marker.status ?? "new",
    expectedPeople:
      typeof marker.expectedPeople === "number" && marker.expectedPeople > 0
        ? marker.expectedPeople
        : 4,
  }));
```

When dispatching `RESTORE_PROJECT_DATA` elsewhere in the app, pass `formationMarkers: project.formationMarkers ?? []`.

- [ ] **Step 6: Run typecheck**

Run: `npm.cmd run typecheck`

Expected: compile errors only where restore call sites need `formationMarkers`.

- [ ] **Step 7: Fix restore call sites**

Search:

```powershell
rg -n "RESTORE_PROJECT_DATA" src
```

At each dispatch, include:

```ts
formationMarkers: project.formations ? project.formationMarkers ?? [] : [],
```

Run: `npm.cmd run typecheck`

Expected: PASS.

- [ ] **Step 8: Commit Task 1**

```powershell
git add src/types/formationMarker.ts src/types/index.ts src/types/choreography.ts src/types/project.ts src/state/ChoreographyContext.tsx src/services/projectStorage.ts
git commit -m "Add persisted formation marker state"
```

---

### Task 2: Marker Pure Helpers and Tests

**Files:**
- Create: `src/utils/formationMarkers.ts`
- Create: `tests/formationMarkers.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write failing helper tests**

Create `tests/formationMarkers.test.ts`:

```ts
import {
  createFormationMarker,
  getMarkerTimeFromLocation,
  hasNearbyMarker,
  markerCandidatesToFormationDancers,
} from "../src/utils/formationMarkers";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const marker = createFormationMarker({
  time: 12.345,
  expectedPeople: 5,
  index: 2,
});

assertEqual(marker.time, 12.35, "rounded marker time");
assertEqual(marker.label, "F2", "marker label");
assertEqual(marker.status, "new", "marker status");
assertEqual(marker.expectedPeople, 5, "expected people");

assertEqual(getMarkerTimeFromLocation(50, 200, 120), 30, "time from location");
assertEqual(getMarkerTimeFromLocation(-5, 200, 120), 0, "clamped left");
assertEqual(getMarkerTimeFromLocation(300, 200, 120), 120, "clamped right");

assertEqual(
  hasNearbyMarker([{ ...marker, time: 10 }], 10.2, 0.5),
  true,
  "nearby marker",
);
assertEqual(
  hasNearbyMarker([{ ...marker, time: 10 }], 11, 0.5),
  false,
  "not nearby marker",
);

const dancers = markerCandidatesToFormationDancers([
  { stagePoint: { x: 10.111, y: 90.222 } },
  { stagePoint: { x: 20.555, y: 80.444 } },
]);
assertEqual(dancers[0].name, "1", "first dancer name");
assertEqual(dancers[0].x, 10.11, "rounded x");
assertEqual(dancers[1].y, 80.44, "rounded y");
```

Add test script entries in `package.json`:

```json
tests/formationMarkers.test.ts src/utils/formationMarkers.ts
```

and:

```json
node .tmp-tests/tests/formationMarkers.test.js
```

- [ ] **Step 2: Run test and verify failure**

Run: `npm.cmd run test:recognition-evaluation`

Expected: FAIL with missing `src/utils/formationMarkers.ts`.

- [ ] **Step 3: Implement helper**

Create `src/utils/formationMarkers.ts`:

```ts
import type { FormationDancer } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";

export function createFormationMarker(options: {
  time: number;
  expectedPeople: number;
  index: number;
}): FormationMarker {
  return {
    markerId: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    time: round2(options.time),
    label: `F${options.index}`,
    status: "new",
    expectedPeople: options.expectedPeople,
  };
}

export function getMarkerTimeFromLocation(
  locationX: number,
  trackWidth: number,
  duration: number,
): number {
  if (trackWidth <= 0 || duration <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, locationX / trackWidth));
  return round2(ratio * duration);
}

export function hasNearbyMarker(
  markers: ReadonlyArray<Pick<FormationMarker, "time">>,
  time: number,
  thresholdSec = 0.5,
): boolean {
  return markers.some((marker) => Math.abs(marker.time - time) <= thresholdSec);
}

export function markerCandidatesToFormationDancers(
  candidates: ReadonlyArray<{ stagePoint: { x: number; y: number } }>,
): FormationDancer[] {
  return candidates.map((candidate, index) => ({
    id: index + 1,
    name: String(index + 1),
    x: round2(candidate.stagePoint.x),
    y: round2(candidate.stagePoint.y),
  }));
}

export function sortMarkersByTime<T extends Pick<FormationMarker, "time">>(
  markers: ReadonlyArray<T>,
): T[] {
  return [...markers].sort((a, b) => a.time - b.time);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
```

- [ ] **Step 4: Run test and verify pass**

Run: `npm.cmd run test:recognition-evaluation`

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```powershell
git add package.json src/utils/formationMarkers.ts tests/formationMarkers.test.ts
git commit -m "Add formation marker helpers"
```

---

### Task 3: Progress Bar Marker Layer

**Files:**
- Modify: `src/components/video/PlayerControls.tsx`
- Modify: `src/components/VideoPanel.tsx`
- Modify: `src/screens/StudioEditor.web.tsx`

- [ ] **Step 1: Extend PlayerControls props**

Modify `PlayerControlsProps`:

```ts
import type { FormationMarker } from "../../types/formationMarker";
```

```ts
  markers?: FormationMarker[];
  onAddMarker?: (time: number) => void;
  onMarkerPress?: (marker: FormationMarker) => void;
  onDeleteMarker?: (markerId: string) => void;
```

Use defaults in component args:

```ts
  markers = [],
  onAddMarker,
  onMarkerPress,
  onDeleteMarker,
```

- [ ] **Step 2: Add right-click handling**

Add this callback:

```ts
  const handleProgressContextMenu = useCallback(
    (event: unknown) => {
      const webEvent = event as {
        preventDefault?: () => void;
        nativeEvent?: { locationX?: number };
      };
      webEvent.preventDefault?.();
      const locationX = webEvent.nativeEvent?.locationX;
      if (typeof locationX !== "number" || !onAddMarker) return;
      const ratio = Math.max(0, Math.min(1, locationX / progressWidth));
      onAddMarker(ratio * duration);
    },
    [duration, onAddMarker, progressWidth],
  );
```

Attach it to the progress bar:

```tsx
onContextMenu={handleProgressContextMenu as never}
```

- [ ] **Step 3: Render marker ticks**

Inside `styles.progressBar`, after progress thumb, add:

```tsx
{markers.map((marker) => {
  const left = duration > 0 ? Math.max(0, Math.min(100, (marker.time / duration) * 100)) : 0;
  return (
    <Pressable
      key={marker.markerId}
      style={[styles.markerTick, { left: `${left}%` }]}
      onPress={() => onMarkerPress?.(marker)}
      onLongPress={() => onDeleteMarker?.(marker.markerId)}
    >
      <Text style={styles.markerTickText}>{marker.label}</Text>
    </Pressable>
  );
})}
```

Add styles:

```ts
markerTick: {
  position: "absolute",
  top: -10,
  width: 28,
  height: 24,
  marginLeft: -14,
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 6,
  backgroundColor: "#a855f7",
},
markerTickText: {
  color: "#ffffff",
  fontSize: 10,
  fontWeight: "800",
},
```

- [ ] **Step 4: Pass marker props through VideoPanel**

Add props to `VideoPanelProps`:

```ts
  formationMarkers?: FormationMarker[];
  onAddFormationMarker?: (time: number) => void;
  onFormationMarkerPress?: (marker: FormationMarker) => void;
  onDeleteFormationMarker?: (markerId: string) => void;
```

Import type:

```ts
import type { FormationMarker } from "../types/formationMarker";
```

Pass into `PlayerControls`:

```tsx
markers={formationMarkers}
onAddMarker={onAddFormationMarker}
onMarkerPress={onFormationMarkerPress}
onDeleteMarker={onDeleteFormationMarker}
```

- [ ] **Step 5: Wire Web editor marker creation**

In `src/screens/StudioEditor.web.tsx`, import:

```ts
import { createFormationMarker, hasNearbyMarker } from "../utils/formationMarkers";
import type { FormationMarker } from "../types/formationMarker";
```

Add handlers:

```ts
  const handleAddMarker = (time: number) => {
    const markers = choreo.choreography.formationMarkers;
    if (hasNearbyMarker(markers, time)) {
      Alert.alert("标记太接近", "附近已经有一个队形标记，可以拖动或删除原标记。");
      return;
    }
    const marker = createFormationMarker({
      time,
      expectedPeople: dancerCount > 0 ? dancerCount : 4,
      index: markers.length + 1,
    });
    choreoDispatch({ type: "ADD_FORMATION_MARKER", payload: marker });
    setSaveStatus("changed");
  };

  const handleMarkerPress = (marker: FormationMarker) => {
    editorDispatch({ type: "SET_CURRENT_TIME", payload: marker.time });
    if (marker.linkedFormationId) {
      choreoDispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: marker.linkedFormationId,
      });
    }
  };

  const handleDeleteMarker = (markerId: string) => {
    choreoDispatch({ type: "DELETE_FORMATION_MARKER", payload: markerId });
    setSaveStatus("changed");
  };
```

Pass to `VideoPanel`:

```tsx
formationMarkers={choreo.choreography.formationMarkers}
onAddFormationMarker={handleAddMarker}
onFormationMarkerPress={handleMarkerPress}
onDeleteFormationMarker={handleDeleteMarker}
```

- [ ] **Step 6: Verify behavior**

Run: `npm.cmd run typecheck`

Expected: PASS.

Manual browser check:

- left-click progress bar still seeks
- right-click progress bar creates visible marker
- clicking marker seeks to marker time
- long-press marker deletes it

- [ ] **Step 7: Commit Task 3**

```powershell
git add src/components/video/PlayerControls.tsx src/components/VideoPanel.tsx src/screens/StudioEditor.web.tsx
git commit -m "Add progress bar formation markers"
```

---

### Task 4: Reusable Marker Frame Recognition Helper

**Files:**
- Create: `src/cv/markerFrameRecognition.ts`
- Create: `tests/markerFrameRecognition.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write failing tests**

Create `tests/markerFrameRecognition.test.ts`:

```ts
import {
  runDockerRecognitionForMarkerFrame,
} from "../src/cv/markerFrameRecognition";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const success = await runDockerRecognitionForMarkerFrame({
  videoUri: "memory://video",
  time: 12,
  expectedPeople: 2,
  calibration: null,
  extractFrameFn: async () => ({
    imageBase64: "abc",
    width: 1000,
    height: 500,
  }),
  recognizeFn: async () => ({
    engine: "docker-yolo-pose",
    model: "test-pose",
    latencyMs: 12,
    image: { width: 1000, height: 500 },
    persons: [
      { id: 1, score: 0.9, footPoint: { x: 100, y: 400 } },
      { id: 2, score: 0.8, bbox: { x1: 300, y1: 100, x2: 380, y2: 420 } },
    ],
  }),
});

assertEqual(success.status, "success", "success status");
if (success.status !== "success") throw new Error("expected success");
assertEqual(success.candidates.length, 2, "candidate count");
assertEqual(success.summary.rawDetected, 2, "raw detected");
assertEqual(success.summary.acceptedCount, 2, "accepted count");

const failure = await runDockerRecognitionForMarkerFrame({
  videoUri: "memory://video",
  time: 12,
  expectedPeople: 2,
  calibration: null,
  extractFrameFn: async () => {
    throw new Error("frame failed");
  },
  recognizeFn: async () => {
    throw new Error("should not call recognize");
  },
});

assertEqual(failure.status, "error", "failure status");
if (failure.status !== "error") throw new Error("expected error");
assertEqual(failure.error, "frame failed", "failure message");
```

Add test file and source file to `package.json` test script.

- [ ] **Step 2: Run test and verify failure**

Run: `npm.cmd run test:recognition-evaluation`

Expected: FAIL with missing `src/cv/markerFrameRecognition.ts`.

- [ ] **Step 3: Implement helper**

Create `src/cv/markerFrameRecognition.ts`:

```ts
import { extractFrame } from "./frameExtraction";
import {
  dockerPoseResponseToCandidates,
  recognizeFrameWithDocker,
  type DockerPoseResponse,
} from "./dockerRecognitionAdapter";
import type { AICandidate, AICandidateRunSummary } from "./aiCandidateFiltering";
import type { StageCalibration } from "../types";
import { videoToStagePoint } from "../utils/stageCoords";

export interface MarkerFrameRecognitionFrame {
  imageBase64: string;
  width: number;
  height: number;
}

export interface RunMarkerFrameRecognitionOptions {
  videoUri: string;
  time: number;
  expectedPeople: number;
  calibration: StageCalibration | null;
  extractFrameFn?: (
    videoUri: string,
    time: number,
    seekTolerance?: number,
  ) => Promise<MarkerFrameRecognitionFrame>;
  recognizeFn?: (request: {
    imageBase64: string;
    expectedPeople: number;
    timestamp: number;
  }) => Promise<DockerPoseResponse>;
}

export type MarkerFrameRecognitionResult =
  | {
      status: "success";
      candidates: AICandidate[];
      summary: AICandidateRunSummary;
    }
  | {
      status: "error";
      error: string;
      summary: AICandidateRunSummary;
    };

export async function runDockerRecognitionForMarkerFrame(
  options: RunMarkerFrameRecognitionOptions,
): Promise<MarkerFrameRecognitionResult> {
  const extractFrameFn = options.extractFrameFn ?? extractFrame;
  const recognizeFn = options.recognizeFn ?? recognizeFrameWithDocker;

  try {
    const frame = await extractFrameFn(options.videoUri, options.time, 0);
    const response = await recognizeFn({
      imageBase64: frame.imageBase64,
      expectedPeople: options.expectedPeople,
      timestamp: options.time,
    });
    const isCalibrated = options.calibration?.calibrated === true;
    const result = dockerPoseResponseToCandidates(response, {
      expectedPeople: options.expectedPeople,
      imageWidth: frame.width,
      imageHeight: frame.height,
      projectPoint: ({ x, y }) => ({
        stagePoint: videoToStagePoint(
          x,
          y,
          frame.width,
          frame.height,
          options.calibration,
        ),
        calibrated: isCalibrated,
        reason: isCalibrated
          ? "calibrated_homography"
          : "uncalibrated_linear",
      }),
    });

    return {
      status: "success",
      candidates: result.candidates,
      summary: result.summary,
    };
  } catch (err) {
    const error = (err as Error).message ?? String(err);
    return {
      status: "error",
      error,
      summary: {
        engine: "docker-yolo-pose",
        model: "unavailable",
        rawDetected: 0,
        acceptedCount: 0,
        expectedPeople: options.expectedPeople,
        calibrated: options.calibration?.calibrated === true,
        degradedCount: 0,
        fallbackUsed: false,
        error,
        rejected: [],
      },
    };
  }
}
```

- [ ] **Step 4: Run tests**

Run: `npm.cmd run test:recognition-evaluation`

Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```powershell
git add package.json src/cv/markerFrameRecognition.ts tests/markerFrameRecognition.test.ts
git commit -m "Add marker frame recognition helper"
```

---

### Task 5: Batch AI Marker Runner in Web Studio

**Files:**
- Modify: `src/screens/StudioEditor.web.tsx`
- Modify: `src/utils/formationMarkers.ts`

- [ ] **Step 1: Add formation factory helper**

Add to `src/utils/formationMarkers.ts`:

```ts
import type { Formation } from "../types/formation";
```

```ts
export function createDraftFormationFromMarker(options: {
  markerId: string;
  label: string;
  time: number;
  dancers: FormationDancer[];
}): Formation {
  return {
    formationId: `form-${options.markerId}`,
    name: options.label,
    videoTime: options.time,
    dancers: options.dancers,
    isAIGenerated: true,
    isManuallyEdited: false,
  };
}
```

Extend `tests/formationMarkers.test.ts`:

```ts
const draft = createDraftFormationFromMarker({
  markerId: "marker-a",
  label: "F1",
  time: 12,
  dancers,
});
assertEqual(draft.formationId, "form-marker-a", "draft formation id");
assertEqual(draft.isAIGenerated, true, "draft generated flag");
```

- [ ] **Step 2: Add batch state and runner**

In `src/screens/StudioEditor.web.tsx`, import:

```ts
import { runDockerRecognitionForMarkerFrame } from "../cv/markerFrameRecognition";
import {
  createDraftFormationFromMarker,
  markerCandidatesToFormationDancers,
} from "../utils/formationMarkers";
```

Add state:

```ts
const [isBatchRunning, setIsBatchRunning] = useState(false);
```

Add runner:

```ts
  const handleBatchGenerateMarkers = async () => {
    if (!choreo.videoInfo?.uri || isBatchRunning) return;
    const pendingMarkers = choreo.choreography.formationMarkers.filter(
      (marker) => marker.status === "new" || marker.status === "error",
    );
    if (pendingMarkers.length === 0) {
      Alert.alert("没有待生成标记", "请先在进度条右键添加队形标记。");
      return;
    }

    setIsBatchRunning(true);
    try {
      for (const marker of pendingMarkers) {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: { markerId: marker.markerId, patch: { status: "running" } },
        });

        const result = await runDockerRecognitionForMarkerFrame({
          videoUri: choreo.videoInfo.uri,
          time: marker.time,
          expectedPeople: marker.expectedPeople,
          calibration: choreo.calibration,
        });

        if (result.status === "error") {
          choreoDispatch({
            type: "UPDATE_FORMATION_MARKER",
            payload: {
              markerId: marker.markerId,
              patch: {
                status: "error",
                lastRun: {
                  engine: "docker-yolo-pose",
                  model: result.summary.model,
                  rawDetected: result.summary.rawDetected,
                  accepted: result.summary.acceptedCount,
                  degraded: result.summary.degradedCount,
                  rejected: result.summary.rejected.length,
                  calibrated: result.summary.calibrated,
                  error: result.error,
                },
              },
            },
          });
          continue;
        }

        const dancers = markerCandidatesToFormationDancers(result.candidates);
        const formation = createDraftFormationFromMarker({
          markerId: marker.markerId,
          label: marker.label,
          time: marker.time,
          dancers,
        });

        choreoDispatch({ type: "ADD_FORMATION", payload: formation });
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: {
            markerId: marker.markerId,
            patch: {
              status: "draft",
              linkedFormationId: formation.formationId,
              lastRun: {
                engine: result.summary.engine,
                model: result.summary.model,
                rawDetected: result.summary.rawDetected,
                accepted: result.summary.acceptedCount,
                degraded: result.summary.degradedCount,
                rejected: result.summary.rejected.length,
                calibrated: result.summary.calibrated,
                error: result.summary.error,
              },
            },
          },
        });
      }
      setSaveStatus("changed");
    } finally {
      setIsBatchRunning(false);
    }
  };
```

- [ ] **Step 3: Add batch UI**

Near the video panel marker strip or workflow strip, add:

```tsx
<button
  className="toolbar-button primary"
  onClick={handleBatchGenerateMarkers}
  disabled={isBatchRunning}
>
  <Feather name="zap" size={15} color="#ffffff" />
  {isBatchRunning ? "批量生成中" : "批量 AI 生成"}
</button>
```

Render marker summary:

```tsx
<div className="marker-summary">
  {choreo.choreography.formationMarkers.length} 个标记 ·{" "}
  {choreo.choreography.formationMarkers.filter((m) => m.status === "draft").length} 个待确认
</div>
```

Add CSS:

```css
.marker-summary {
  padding: 8px 12px;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 800;
}
button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
```

- [ ] **Step 4: Verify**

Run:

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
```

Expected: both PASS.

- [ ] **Step 5: Commit Task 5**

```powershell
git add src/screens/StudioEditor.web.tsx src/utils/formationMarkers.ts tests/formationMarkers.test.ts
git commit -m "Add batch AI generation for markers"
```

---

### Task 6: Draft Review and Timeline Status

**Files:**
- Modify: `src/screens/StudioEditor.web.tsx`
- Modify: `src/components/FormationTimeline.tsx`

- [ ] **Step 1: Add confirm marker draft handler**

In `StudioEditor.web.tsx`, add:

```ts
  const handleConfirmSelectedMarkerDraft = () => {
    const selectedId = choreo.selectedFormationId;
    if (!selectedId) {
      Alert.alert("请选择队形", "先选择一个 AI 草稿队形，再确认。");
      return;
    }
    const marker = choreo.choreography.formationMarkers.find(
      (item) => item.linkedFormationId === selectedId,
    );
    if (!marker) {
      Alert.alert("不是标记草稿", "当前队形不是由进度条标记生成的草稿。");
      return;
    }
    choreoDispatch({
      type: "UPDATE_FORMATION_MARKER",
      payload: { markerId: marker.markerId, patch: { status: "done" } },
    });
    setSaveStatus("changed");
  };
```

Add button in stage header:

```tsx
<button className="toolbar-button" onClick={handleConfirmSelectedMarkerDraft}>
  <Feather name="check" size={15} color="#1f2428" />
  确认草稿
</button>
```

- [ ] **Step 2: Show marker statuses in FormationTimeline**

In `FormationTimeline`, derive linked marker:

```ts
const markersByFormationId = useMemo(() => {
  const map = new Map<string, FormationMarker>();
  for (const marker of state.choreography.formationMarkers) {
    if (marker.linkedFormationId) {
      map.set(marker.linkedFormationId, marker);
    }
  }
  return map;
}, [state.choreography.formationMarkers]);
```

Import:

```ts
import type { FormationMarker } from "../types/formationMarker";
```

Above each `FormationCard`, wrap with:

```tsx
const marker = markersByFormationId.get(formation.formationId);
return (
  <View key={formation.formationId} style={styles.cardWrap}>
    {marker && (
      <Text style={[
        styles.markerStatus,
        marker.status === "done" && styles.markerStatusDone,
        marker.status === "error" && styles.markerStatusError,
      ]}>
        {marker.label} · {formatMarkerStatus(marker.status)}
      </Text>
    )}
    <FormationCard ... />
  </View>
);
```

Add helper:

```ts
function formatMarkerStatus(status: FormationMarker["status"]): string {
  switch (status) {
    case "draft":
      return "待确认";
    case "done":
      return "已确认";
    case "error":
      return "失败";
    case "running":
      return "生成中";
    case "queued":
      return "排队";
    default:
      return "未生成";
  }
}
```

Add styles:

```ts
cardWrap: {
  marginRight: 8,
},
markerStatus: {
  marginBottom: 4,
  color: "#a855f7",
  fontSize: 11,
  fontWeight: "800",
},
markerStatusDone: {
  color: TEAL_DARK,
},
markerStatusError: {
  color: "#df302c",
},
```

- [ ] **Step 3: Verify**

Run:

```powershell
npm.cmd run typecheck
```

Expected: PASS.

Manual browser check:

- marker-generated formation shows `待确认`
- clicking `确认草稿` moves linked marker to `已确认`
- regular manually-created formation is not affected

- [ ] **Step 4: Commit Task 6**

```powershell
git add src/screens/StudioEditor.web.tsx src/components/FormationTimeline.tsx
git commit -m "Add marker draft review workflow"
```

---

### Task 7: Task Cards and Acceptance Integration

**Files:**
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`
- Create: `agent_workspace/tasks/T-086.md`
- Create: `agent_workspace/tasks/T-087.md`
- Create: `agent_workspace/tasks/T-088.md`
- Create: `agent_workspace/tasks/T-089.md`
- Create: `agent_workspace/handoffs/T-086_worker.yaml`
- Create: `agent_workspace/handoffs/T-087_worker.yaml`
- Create: `agent_workspace/handoffs/T-088_worker.yaml`
- Create: `agent_workspace/handoffs/T-089_worker.yaml`

- [ ] **Step 1: Register T-086 through T-089**

Add entries after T-085 in `agent_workspace/tasks/TASKS.yaml`:

```yaml
  - id: T-086
    title: 进度条队形标记层
    status: done
    priority: 115
    depends_on:
      - T-085
    assigned_to: Worker
    current_node: done
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-086.md
    acceptance:
      - 左键和拖动仍负责视频 seek
      - 右键进度条创建队形 marker
      - marker 可点击 seek、长按删除
      - npm.cmd run typecheck 通过

  - id: T-087
    title: Marker 批量 AI 生成队形
    status: done
    priority: 116
    depends_on:
      - T-086
    assigned_to: Worker
    current_node: done
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-087.md
    acceptance:
      - 批量按 marker 顺序逐帧调用 Docker AI
      - 每个 marker 都有 running draft error 状态
      - 不静默跳过失败 marker
      - npm.cmd run test:recognition-evaluation 通过

  - id: T-088
    title: Marker 草稿确认工作流
    status: done
    priority: 117
    depends_on:
      - T-087
    assigned_to: Worker
    current_node: done
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-088.md
    acceptance:
      - AI 草稿进入待确认状态
      - 用户确认后 marker 变为 done
      - 手动队形不受草稿确认影响
      - npm.cmd run typecheck 通过

  - id: T-089
    title: Marker 验收与回归
    status: done
    priority: 118
    depends_on:
      - T-088
    assigned_to: Tester
    current_node: done
    retry_count: 0
    git_required: true
    target_repo: 'C:\Users\zhou_\Documents\Visualizing Dance Choreography'
    task_card: tasks/T-089.md
    acceptance:
      - 上传视频 -> 右键 3 个 marker -> 批量生成 -> 确认 -> 保存/导出可跑通
      - Docker 不可用路径有明确错误
      - 未校准路径标记为近似映射
      - rtk proxy git diff --check 通过
```

- [ ] **Step 2: Add task cards and handoffs**

Use the existing T-082 through T-085 cards as format. Each task card should include:

```md
# T-086 进度条队形标记层

## 目标

用户可以在 Web 视频进度条上右键创建队形 marker，左键/拖动 seek 不受影响。

## 验收

- 左键 seek 正常。
- 右键创建 marker。
- marker 可点击跳转和长按删除。
- `npm.cmd run typecheck` 通过。
```

Create equivalent concise cards for T-087, T-088, and T-089 using the YAML acceptance text.

Create handoffs using:

```yaml
task_id: "T-086"
node: "worker"
role: "Worker"
status: "success"
summary: >
  Implemented progress bar formation markers with right-click creation and
  normal left-click seek preserved.
files_changed:
  - src/components/video/PlayerControls.tsx
  - src/components/VideoPanel.tsx
  - src/screens/StudioEditor.web.tsx
evidence:
  - "npm.cmd run typecheck passed"
next_node: "done"
needs_human: false
human_question: ""
```

Repeat for T-087 through T-089 with actual files and verification evidence.

- [ ] **Step 3: Update state and log**

Append to `agent_workspace/STATE.md`:

```md
## 2026-06-22 T-086~T-089 Timeline Marker Batch AI

- Web progress bar now supports right-click formation markers.
- Batch AI generation creates reviewable draft formations per marker.
- Marker-generated drafts require user confirmation before becoming accepted choreography.
- The workflow remains Web-first and Docker-first; Native is unchanged.
```

Append to `agent_workspace/LOG.md`:

```md
## 2026-06-22 T-086 ~ T-089 timeline marker batch AI
- Added marker state, persistence, and pure helper tests.
- Added progress-bar marker rendering and right-click creation.
- Added sequential Docker AI batch generation for markers.
- Added marker draft review status in the formation workflow.
- Verification: npm.cmd run test:recognition-evaluation, npm.cmd run typecheck, rtk proxy git diff --check.
```

- [ ] **Step 4: Run final verification**

Run:

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
rtk proxy git diff --check
```

Expected: all PASS. CRLF warnings are acceptable; whitespace errors are not.

- [ ] **Step 5: Commit Task 7**

```powershell
git add agent_workspace/tasks/TASKS.yaml agent_workspace/STATE.md agent_workspace/LOG.md agent_workspace/tasks/T-086.md agent_workspace/tasks/T-087.md agent_workspace/tasks/T-088.md agent_workspace/tasks/T-089.md agent_workspace/handoffs/T-086_worker.yaml agent_workspace/handoffs/T-087_worker.yaml agent_workspace/handoffs/T-088_worker.yaml agent_workspace/handoffs/T-089_worker.yaml
git commit -m "Register marker batch AI tasks"
```

---

## Final Verification and Push

- [ ] Run full verification:

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
rtk proxy git diff --check
rtk proxy git status --branch --short
```

- [ ] Start or verify Expo Web:

```powershell
Start-Process -FilePath npm.cmd -ArgumentList @('run','web','--','--port','8082') -WorkingDirectory 'C:\Users\zhou_\Documents\Visualizing Dance Choreography' -WindowStyle Hidden
```

Then:

```powershell
Invoke-WebRequest -UseBasicParsing http://localhost:8082/editor -TimeoutSec 10
```

Expected: HTTP 200.

- [ ] Push:

```powershell
git push origin codex/recognition-calibration-candidates
```

If GitHub 443 times out, keep local commits and report branch ahead count.

---

## Self-Review

Spec coverage:

- Right-click marker creation: Task 3.
- Left-click/drag seek preserved: Task 3 manual verification.
- Batch AI per marker: Task 4 and Task 5.
- Draft review, not final AI output: Task 6.
- Error handling: Task 4 and Task 5.
- Testing: Task 2, Task 4, and final verification.
- Task cards: Task 7.

Placeholder scan:

- No unresolved blanks or deferred fields.
- No open-ended "add appropriate handling" instructions; error paths are explicitly named.

Type consistency:

- `FormationMarker`, `MarkerAIRunSummary`, marker reducer actions, and project persistence all use the same field names.
- `accepted` in marker summaries maps from existing `AICandidateRunSummary.acceptedCount`.
