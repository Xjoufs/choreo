# Stable Dancer Identity and Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace permanent native-track-to-dancer mapping with stable dancer slots, collapse repeated frame diagnostics into actionable review intervals, and prevent four-person analyses from exposing hundreds of unbound tracks.

**Architecture:** Native `track-N` values remain diagnostic fragments. A new pure TypeScript layer maps frame detections to stable dancer slots `1...expectedPeople` by globally minimizing continuity cost across each frame. It may alias a replacement fragment to an existing slot and only promotes a persistent unmatched detection or ambiguous assignment into a `FormationReviewIssue`. Raw identity breaks stay available for diagnostics and legacy files, while product UI and counts use grouped review issues.

**Tech Stack:** TypeScript, existing offline native pose bridge, Swift MediaPipe/Vision module, React context reducer, Node test runner, static iOS source checks.

## Global Constraints

- A stable dancer ID is a product identity; a native track ID is evidence and may expire.
- Keep `expectedPeople` in the supported range 1 through 8.
- Do not change `NativePoseIdentityTracker.maximumMissingFrames` without physical-device evidence.
- Do not introduce a second recognition engine or a server dependency.
- Manual formation edits remain authoritative and are never overwritten implicitly.
- Keep legacy `identityBreaks`, `unassignedTracks`, and `REBIND_FORMATION_TRACK` readable during migration.
- Do not show native track IDs in primary product copy. Diagnostics may retain them behind disclosure.

---

## Task 1: Introduce actionable review-issue types and grouping

**Files:**

- Create: `src/cv/formationReviewIssues.ts`
- Create: `tests/formationReviewIssues.test.ts`
- Modify: `src/types/formation.ts`
- Modify: `src/types/nativePose.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the failing interval-grouping tests**

Create `tests/formationReviewIssues.test.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { groupFormationReviewObservations } from "../src/cv/formationReviewIssues";

test("groups repeated low-confidence samples into one interval", () => {
  const issues = groupFormationReviewObservations([
    observation(1.0, 1, "low-confidence", 0.41, "track-a"),
    observation(1.5, 1, "low-confidence", 0.46, "track-a"),
    observation(2.0, 1, "low-confidence", 0.44, "track-b"),
  ], 2);

  assert.equal(issues.length, 1);
  assert.equal(issues[0].startTime, 1);
  assert.equal(issues[0].endTime, 2);
  assert.deepEqual(issues[0].sourceTrackIds, ["track-a", "track-b"]);
});

test("separates intervals when the sample gap is too large", () => {
  const issues = groupFormationReviewObservations([
    observation(1, 2, "missing-dancer", 0, "track-old"),
    observation(4, 2, "missing-dancer", 0, "track-old"),
  ], 1);

  assert.equal(issues.length, 2);
});

function observation(
  timestamp: number,
  dancerId: number,
  reason: "low-confidence" | "missing-dancer",
  confidence: number,
  sourceTrackId: string,
) {
  return { timestamp, dancerId, reason, confidence, sourceTrackId } as const;
}
```

Add `tests/formationReviewIssues.test.ts` and `src/cv/formationReviewIssues.ts` to the existing `test:recognition-evaluation` compile list and run its compiled test after `autoFormationAnalysis.test.js`.

- [ ] **Step 2: Run the recognition test to confirm the grouping API is absent**

```powershell
npm.cmd run test:recognition-evaluation
```

Expected: TypeScript fails because `groupFormationReviewObservations` does not exist.

- [ ] **Step 3: Add the public review model**

Add to `src/types/formation.ts`:

```ts
export type FormationReviewReason =
  | "missing-dancer"
  | "identity-ambiguous"
  | "low-confidence"
  | "extra-detection"
  | "legacy";

export interface FormationReviewIssue {
  issueId: string;
  dancerId?: number;
  startTime: number;
  endTime: number;
  reason: FormationReviewReason;
  confidence: number;
  candidateDancerIds?: number[];
  sourceTrackIds: string[];
  status: "open" | "resolved";
}
```

Extend the existing merged `Formation` interface:

```ts
reviewIssues?: FormationReviewIssue[];
```

Import the type into `src/types/nativePose.ts` and extend `AutoFormationSegment`:

```ts
reviewIssues: FormationReviewIssue[];
```

Define the internal observation contract in `src/cv/formationReviewIssues.ts`:

```ts
import type {
  FormationReviewIssue,
  FormationReviewReason,
} from "../types/formation";

export interface FormationReviewObservation {
  timestamp: number;
  dancerId?: number;
  reason: FormationReviewReason;
  confidence: number;
  candidateDancerIds?: number[];
  sourceTrackId: string;
}
```

- [ ] **Step 4: Implement deterministic interval grouping**

Use a maximum gap of `1.5 / sampleFps` seconds, group by stable dancer and reason, and derive deterministic IDs:

```ts
export function groupFormationReviewObservations(
  observations: FormationReviewObservation[],
  sampleFps: number,
): FormationReviewIssue[] {
  const maxGap = 1.5 / Math.max(sampleFps, 0.1);
  const sorted = [...observations].sort((a, b) => a.timestamp - b.timestamp);
  const groups: FormationReviewObservation[][] = [];

  for (const observation of sorted) {
    const key = `${observation.dancerId ?? "unknown"}:${observation.reason}`;
    let current: FormationReviewObservation[] | undefined;
    for (let index = groups.length - 1; index >= 0; index -= 1) {
      const group = groups[index];
      const last = group[group.length - 1];
      const lastKey = `${last.dancerId ?? "unknown"}:${last.reason}`;
      if (lastKey === key && observation.timestamp - last.timestamp <= maxGap) {
        current = group;
        break;
      }
    }
    if (current) current.push(observation);
    else groups.push([observation]);
  }

  return groups.map((group) => {
    const first = group[0];
    const last = group[group.length - 1];
    return {
      issueId: `review-${first.dancerId ?? "unknown"}-${first.reason}-${round2(first.timestamp).toFixed(2)}`,
      dancerId: first.dancerId,
      startTime: round2(first.timestamp),
      endTime: round2(last.timestamp),
      reason: first.reason,
      confidence: round3(
        group.reduce((sum, item) => sum + item.confidence, 0) / group.length,
      ),
      candidateDancerIds: uniqueNumbers(group.flatMap((item) => item.candidateDancerIds ?? [])),
      sourceTrackIds: [...new Set(group.map((item) => item.sourceTrackId))],
      status: "open",
    };
  });
}
```

Keep `round2`, `round3`, and `uniqueNumbers` private and deterministic. Omit `candidateDancerIds` when the resulting list is empty.

- [ ] **Step 5: Run grouping and type checks**

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
```

Expected: both exit 0 after all construction sites supply `reviewIssues: []`.

- [ ] **Step 6: Commit the review contract**

```powershell
git add package.json src/types/formation.ts src/types/nativePose.ts src/cv/formationReviewIssues.ts tests/formationReviewIssues.test.ts
git commit -m "test: define grouped formation review issues"
```

## Task 2: Build stable dancer-slot assignment

**Files:**

- Create: `src/cv/stableDancerSlots.ts`
- Create: `tests/stableDancerSlots.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write failing slot-continuity tests**

Create `tests/stableDancerSlots.test.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { buildStableDancerFrames } from "../src/cv/stableDancerSlots";

test("a nearby replacement fragment continues the same dancer slot", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-old", 40, 80)]),
    stableFrame(1, [detection("track-new", 43, 80)]),
  ], 1, 1);

  assert.equal(frames[1].slots[0].dancerId, 1);
  assert.equal(frames[1].slots[0].detection?.trackId, "track-new");
  assert.equal(frames[1].unassignedDetections.length, 0);
});

test("native track continuity survives crossing positions", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-a", 20, 80), detection("track-b", 80, 80)]),
    stableFrame(1, [detection("track-a", 65, 70), detection("track-b", 35, 70)]),
  ], 2, 1);

  assert.equal(frames[1].slots[0].detection?.trackId, "track-a");
  assert.equal(frames[1].slots[1].detection?.trackId, "track-b");
});

test("one-frame extra detection stays diagnostic", () => {
  const frames = buildStableDancerFrames([
    stableFrame(0, [detection("track-a", 30, 80), detection("extra", 90, 20)]),
    stableFrame(1, [detection("track-a", 31, 80)]),
  ], 1, 1);

  assert.equal(frames.flatMap((frame) => frame.reviewObservations).length, 0);
});

function stableFrame(timestamp: number, detections: ReturnType<typeof detection>[]) {
  return { timestamp, detections };
}

function detection(trackId: string, x: number, y: number) {
  return {
    trackId,
    x,
    y,
    bbox: {
      x1: (x - 3) / 100,
      y1: (y - 18) / 100,
      x2: (x + 3) / 100,
      y2: y / 100,
    },
    confidence: 0.95,
    identityConfidence: 0.95,
    trackingState: "tracked" as const,
    needsReview: false,
  };
}
```

Add this source and test to `test:recognition-evaluation`.

- [ ] **Step 2: Run tests and confirm the new assignment API is absent**

```powershell
npm.cmd run test:recognition-evaluation
```

Expected: compile failure for `stableDancerSlots.ts`.

- [ ] **Step 3: Define a pure stable-slot boundary**

Create `src/cv/stableDancerSlots.ts` with these exported contracts:

```ts
import type { FormationReviewObservation } from "./formationReviewIssues";
import type { NativePoseBBox, NativePoseTrackingState } from "../types/nativePose";

export interface StableDancerDetection {
  trackId: string;
  x: number;
  y: number;
  bbox: NativePoseBBox;
  confidence: number;
  identityConfidence: number;
  trackingState: NativePoseTrackingState;
  needsReview: boolean;
}

export interface StableDancerInputFrame {
  timestamp: number;
  detections: StableDancerDetection[];
}

export interface StableDancerSlotSample {
  dancerId: number;
  detection?: StableDancerDetection;
  trackingState: NativePoseTrackingState;
  identityConfidence: number;
}

export interface StableDancerOutputFrame {
  timestamp: number;
  slots: StableDancerSlotSample[];
  unassignedDetections: StableDancerDetection[];
  reviewObservations: FormationReviewObservation[];
}
```

- [ ] **Step 4: Implement bounded global assignment**

Use these constants and scoring rules:

```ts
const MIN_DETECTION_CONFIDENCE = 0.2;
const MAX_STAGE_DISTANCE = 35;
const AMBIGUITY_MARGIN = 0.08;
const PERSISTENT_EXTRA_SAMPLES = 2;

function assignmentCost(slot: SlotState, detection: StableDancerDetection): number {
  const predicted = predictPosition(slot);
  const stageDistance = distance(predicted, detection) / 100;
  if (slot.trackId !== detection.trackId && stageDistance > MAX_STAGE_DISTANCE / 100) {
    return Number.POSITIVE_INFINITY;
  }

  const sameTrackBonus = slot.trackId === detection.trackId ? -0.45 : 0;
  const bboxCost = slot.bbox ? 1 - intersectionOverUnion(slot.bbox, detection.bbox) : 1;
  const confidenceCost = (1 - detection.identityConfidence) * 0.15;
  return stageDistance * 0.65 + bboxCost * 0.2 + confidenceCost + sameTrackBonus;
}
```

For each frame:

1. Drop `lost` detections and detections below `MIN_DETECTION_CONFIDENCE`.
2. Sort candidates by `confidence * identityConfidence` descending and retain at most `expectedPeople + 1`.
3. On the first usable frame, initialize slots left-to-right by `x`.
4. On later frames, enumerate slot/detection pairings with a bitmask dynamic program. Minimize total `assignmentCost`, allow a slot to be unmatched with cost `0.6`, and assign at most one detection per slot.
5. Preserve the slot's last two positions so `predictPosition` can use constant-velocity extrapolation.
6. Mark an assignment `identity-ambiguous` only when the difference between its best and second-best finite candidate costs is below `AMBIGUITY_MARGIN`.
7. Emit `low-confidence` for an assigned detection when `identityConfidence < 0.55` or `needsReview` is true.
8. Carry an unmatched slot at its last position with `trackingState: "lost"` and emit `missing-dancer`.
9. Track unmatched detections by nearest-stage continuation. Emit `extra-detection` only after the candidate persists for `PERSISTENT_EXTRA_SAMPLES`; a one-frame candidate remains diagnostic.

Expose a single entry point:

```ts
export function buildStableDancerFrames(
  frames: StableDancerInputFrame[],
  expectedPeople: number,
  sampleFps: number,
): StableDancerOutputFrame[] {
  if (!Number.isInteger(expectedPeople) || expectedPeople < 1 || expectedPeople > 8) {
    throw new Error("Stable dancer assignment supports 1 through 8 dancers.");
  }

  return assignFrames([...frames].sort((a, b) => a.timestamp - b.timestamp), expectedPeople, sampleFps);
}
```

`assignFrames` is private and owns slot history and provisional extras. The public result contains no mutable state that survives between analysis runs.

- [ ] **Step 5: Run the stable-slot tests and inspect boundary cases**

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
```

Expected: replacement-fragment, crossing, and transient-extra tests exit 0.

- [ ] **Step 6: Commit the assignment layer**

```powershell
git add package.json src/cv/stableDancerSlots.ts tests/stableDancerSlots.test.ts
git commit -m "feat: assign native fragments to stable dancer slots"
```

## Task 3: Integrate stable slots into formation generation

**Files:**

- Modify: `src/cv/autoFormationAnalysis.ts`
- Modify: `tests/autoFormationAnalysis.test.ts`

- [ ] **Step 1: Replace the obsolete replacement-track expectation**

Change the existing `replacementTrack` assertions in `tests/autoFormationAnalysis.test.ts`:

```ts
assertEqual(
  replacementTrack.formations[0].dancers[0].trackId,
  "track-new",
  "a replacement fragment continues the stable dancer slot",
);
assertEqual(
  replacementTrack.formations[0].unassignedTracks?.length ?? 0,
  0,
  "a clear replacement fragment is not exposed for manual binding",
);
```

Add a repeated-low-confidence run whose ten raw frames produce exactly one open review interval, and a 36-frame/four-person fragmentation run:

```ts
assertEqual(
  fragmented.formations.every((formation) => (formation.unassignedTracks?.length ?? 0) <= 1),
  true,
  "four-person fragment churn does not create an unbounded unassigned list",
);
assertEqual(
  fragmented.formations.flatMap((formation) => formation.reviewIssues ?? []).length < 12,
  true,
  "review intervals remain bounded by actionable periods",
);
```

- [ ] **Step 2: Run the regression and observe the old permanent map fail**

```powershell
npm.cmd run test:recognition-evaluation
```

Expected: the replacement fragment is still unassigned and the new grouped-review assertions fail.

- [ ] **Step 3: Convert native persons to stable-slot input**

In `src/cv/autoFormationAnalysis.ts`, remove `dancerIdByTrackId` and `firstOpenTrackDancerId`. Convert each frame's candidates to `StableDancerInputFrame`, preserving a normalized bounding box:

```ts
const stableFrames = buildStableDancerFrames(
  sortedFrames.map((frame) => ({
    timestamp: frame.timestamp,
    detections: frame.persons
      .map((person) => nativePersonToStableDetection(person, frame, calibration))
      .filter((item): item is StableDancerDetection => item !== null),
  })),
  expectedPeople,
  sampleFps,
);
```

Pass `sampleFps` into `buildTrackedFrames`; it is already available on `BuildAutoFormationAnalysisOptions`.

`nativePersonToStableDetection` keeps the existing foot/bbox/keypoint fallback for stage position and normalizes the source bounding box by image width and height:

```ts
bbox: {
  x1: person.bbox.x1 / frame.imageSize.width,
  y1: person.bbox.y1 / frame.imageSize.height,
  x2: person.bbox.x2 / frame.imageSize.width,
  y2: person.bbox.y2 / frame.imageSize.height,
}
```

- [ ] **Step 4: Build tracked frames and segments from stable slots**

For each output slot, use the assigned detection's current point or the prior dancer's point when lost. Store the frame's `reviewObservations` on the internal `TrackedFrame`. When `groupToSegment` receives a stable-frame group, group only the observations within that group:

```ts
const reviewIssues = groupFormationReviewObservations(
  group.flatMap((frame) => frame.reviewObservations),
  sampleFps,
);
```

Pass `sampleFps` through `buildStableSegments` and `groupToSegment`. This makes each issue belong to one generated segment and avoids duplicate counts across adjacent formations. Set `needsReview` from unresolved `reviewIssues`, low-confidence layout fallback, or under-detection. Continue to copy raw `identityBreaks` into diagnostic fields. `unassignedTracks` is populated only by currently persistent unmatched detections, not every historical fragment.

Copy `reviewIssues` from every segment to its generated `Formation`. When merging similar segments, merge and deduplicate issues by `issueId` and expand their time intervals.

- [ ] **Step 5: Run analysis and project persistence tests**

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run typecheck
```

Expected: all existing segmentation tests still pass; the replaced product expectation now passes.

- [ ] **Step 6: Commit formation integration**

```powershell
git add src/cv/autoFormationAnalysis.ts tests/autoFormationAnalysis.test.ts
git commit -m "fix: keep dancer identity stable across track fragments"
```

## Task 4: Bound native detector surplus without altering tracker tolerance

**Files:**

- Modify: `modules/choreo-pose/ios/MediaPipePoseDetector.swift`
- Modify: `modules/choreo-pose/ios/ChoreoPoseModule.swift`
- Modify: `scripts/check-ios-native.mjs`
- Modify: `tests/checkIosNative.test.mjs`

- [ ] **Step 1: Add failing static checks for the detector cap**

In `tests/checkIosNative.test.mjs`, assert the checker rejects fixtures that request `expectedPeople + 2` and fixtures that take an unsorted `prefix(8)`. In `scripts/check-ios-native.mjs`, require source anchors equivalent to:

```js
assert.match(mediaPipeSource, /expectedPeople\s*\+\s*1/);
assert.match(moduleSource, /sorted\s*\{[^}]*confidence/);
assert.match(moduleSource, /prefix\(min\(expectedPeople\s*\+\s*1,\s*8\)\)/);
```

- [ ] **Step 2: Run the iOS checker and observe failure**

```powershell
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
```

Expected: both identify the current `+ 2` / `prefix(8)` source behavior.

- [ ] **Step 3: Limit MediaPipe request count**

In `MediaPipePoseDetector.swift`, replace the current surplus with:

```swift
options.numPoses = max(1, min(expectedPeople + 1, 8))
```

In `ChoreoPoseModule.swift`, sort observations by confidence before the cap:

```swift
let acceptedObservations = observations
  .sorted { $0.confidence > $1.confidence }
  .prefix(min(expectedPeople + 1, 8))
```

Use the actual local observation element's confidence access path. Do not change `maximumMissingFrames = 2` in this task.

- [ ] **Step 4: Run native structural checks**

```powershell
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
git diff --check
```

Expected: all exit 0. Record that Swift compilation and runtime are still unverified on Windows.

- [ ] **Step 5: Commit the native cap**

```powershell
git add modules/choreo-pose/ios/MediaPipePoseDetector.swift modules/choreo-pose/ios/ChoreoPoseModule.swift scripts/check-ios-native.mjs tests/checkIosNative.test.mjs
git commit -m "fix: bound native pose surplus detections"
```

## Task 5: Migrate persistence and review actions

**Files:**

- Modify: `src/services/projectStorage.ts`
- Modify: `src/state/ChoreographyContext.tsx`
- Create: `src/state/formationReview.ts`
- Modify: `src/screens/StudioEditor.tsx`
- Modify: `src/components/FormationTimeline.tsx`
- Modify: `tests/projectAutoAnalysis.test.ts`
- Create: `tests/formationReviewReducer.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Add failing legacy normalization and reducer tests**

Extend `tests/projectAutoAnalysis.test.ts` with a legacy project containing one segment and one formation whose `identityBreaks` contains ten repeated low-confidence/reacquired observations and whose `unassignedTracks` contains replacement fragments. Import it, then assert the migrated interval is bounded while raw data remains present:

```ts
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.reviewIssues.length ?? 0,
  1,
  "legacy diagnostics normalize into one review issue",
);
assertEqual(
  legacyDiagnostics?.autoAnalysis?.segments[0]?.identityBreaks.length ?? 0,
  10,
  "legacy raw identity diagnostics remain available",
);
```

Create `tests/formationReviewReducer.test.ts` against a pure helper exported from `src/state/formationReview.ts`:

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { resolveFormationReviewIssue } from "../src/state/formationReview";
import type { Formation } from "../src/types/formation";

const formationWithTwoOpenIssues: Formation = {
  formationId: "f-1",
  name: "Formation 1",
  videoTime: 2,
  dancers: [
    { id: 1, name: "1", x: 30, y: 80 },
    { id: 2, name: "2", x: 70, y: 80 },
  ],
  isAIGenerated: true,
  isManuallyEdited: false,
  needsReview: true,
  reviewIssues: [
    {
      issueId: "review-1",
      dancerId: 1,
      startTime: 1,
      endTime: 2,
      reason: "identity-ambiguous",
      confidence: 0.48,
      candidateDancerIds: [1, 2],
      sourceTrackIds: ["track-a"],
      status: "open",
    },
    {
      issueId: "review-2",
      dancerId: 2,
      startTime: 2,
      endTime: 3,
      reason: "low-confidence",
      confidence: 0.42,
      sourceTrackIds: ["track-b"],
      status: "open",
    },
  ],
};

test("resolves only the targeted review issue", () => {
  const formations = [formationWithTwoOpenIssues];
  const resolved = resolveFormationReviewIssue(formations, {
    formationId: "f-1",
    issueId: "review-1",
    dancerId: 2,
  });

  assert.equal(resolved[0].reviewIssues?.[0].status, "resolved");
  assert.deepEqual(resolved[0].reviewIssues?.[0].candidateDancerIds, [2]);
  assert.equal(resolved[0].reviewIssues?.[1].status, "open");
  assert.equal(resolved[0].dancers.find((dancer) => dancer.id === 1)?.x, 70);
  assert.equal(resolved[0].dancers.find((dancer) => dancer.id === 2)?.x, 30);
  assert.equal(resolved[0].isManuallyEdited, true);
  assert.equal(resolved[0].needsReview, true);
});
```

- [ ] **Step 2: Run tests and observe missing migration/action**

```powershell
npm.cmd run test:recognition-evaluation
```

Expected: normalization and reducer action assertions fail.

- [ ] **Step 3: Normalize legacy diagnostic fields**

In `normalizePersistedAutoAnalysis`, retain current raw arrays and add:

```ts
reviewIssues: Array.isArray(segment.reviewIssues)
  ? segment.reviewIssues
  : legacyReviewIssuesForSegment(segment),
```

`legacyReviewIssuesForSegment` produces at most one open `legacy` issue per segment, spans the segment start/end time, collects unique track IDs, and uses `segment.confidence`. Apply the same normalization to persisted `formations` so Review UI has one model regardless of file age.

- [ ] **Step 4: Add a focused issue-resolution action**

Add this reducer action:

```ts
| {
    type: "RESOLVE_FORMATION_REVIEW_ISSUE";
    payload: { formationId: string; issueId: string; dancerId?: number };
  }
```

Implement `resolveFormationReviewIssue(formations, payload)` in `src/state/formationReview.ts`. It maps only the targeted formation and issue. If `dancerId` is supplied for an ambiguous issue and differs from the issue's current `dancerId`, swap the two dancers' position/tracking fields while preserving their stable `id` and `name`, mark the formation manually edited, and store the selected ID as the issue's single `candidateDancerIds` value. Then set the issue to `resolved` and recompute `formation.needsReview` from remaining open issues. Export the same helper for the linked segment update:

```ts
export function swapDancerSlotAssignments(
  dancers: FormationDancer[],
  firstId: number,
  secondId: number,
): FormationDancer[] {
  const first = dancers.find((dancer) => dancer.id === firstId);
  const second = dancers.find((dancer) => dancer.id === secondId);
  if (!first || !second) return dancers;

  const assignment = (dancer: FormationDancer) => ({
    x: dancer.x,
    y: dancer.y,
    depthLayer: dancer.depthLayer,
    depthUncertain: dancer.depthUncertain,
    trackId: dancer.trackId,
    trackingState: dancer.trackingState,
    identityConfidence: dancer.identityConfidence,
  });
  const firstAssignment = assignment(first);
  const secondAssignment = assignment(second);

  return dancers.map((dancer) => {
    if (dancer.id === firstId) return { ...dancer, ...secondAssignment };
    if (dancer.id === secondId) return { ...dancer, ...firstAssignment };
    return dancer;
  });
}
```

The reducer branch must update both `state.choreography.formations` and `state.autoAnalysis.formations`. It also maps the linked auto-analysis segment, resolves the same `issueId`, recomputes `segment.needsReview`, and marks the linked formation marker `done` only when no open issue remains. Wrap the state change with `withFormationEditHistory`. Update `CONFIRM_FORMATION_REVIEW` to mark all review issues for that formation resolved so the legacy confirmation action cannot leave contradictory open intervals. Keep `REBIND_FORMATION_TRACK` for imported legacy data.

- [ ] **Step 5: Stop primary UI from rendering raw event rows**

In the transitional review surface inside `StudioEditor`, replace raw `identityBreaks.map` and `unassignedTracks.map` with open `reviewIssues`. Use stable dancer number, formatted time range, and localized reason text. Keep raw diagnostics in one collapsed disclosure labeled `技术诊断`; do not mount its row list until expanded.

In `FormationTimeline`, replace `identityBreaks.length` status copy with:

```ts
const unresolvedCount = formation.reviewIssues?.filter((issue) => issue.status === "open").length ?? 0;
```

- [ ] **Step 6: Run migration, reducer, UI, and type checks**

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run test:product-boundary
npm.cmd run typecheck
git diff --check
```

Expected: all exit 0; no primary source string renders `未绑定轨迹 track-`.

- [ ] **Step 7: Commit migration and review actions**

```powershell
git add package.json src/services/projectStorage.ts src/state/ChoreographyContext.tsx src/state/formationReview.ts src/screens/StudioEditor.tsx src/components/FormationTimeline.tsx tests/projectAutoAnalysis.test.ts tests/formationReviewReducer.test.ts
git commit -m "feat: migrate diagnostics into actionable review intervals"
```

## Task 6: Run the identity-quality gate

**Files:**

- Modify only if a check exposes a defect in files already listed by this plan.

- [ ] **Step 1: Run the complete automated gate**

```powershell
npm.cmd run test:recognition-evaluation
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npm.cmd run test:product-boundary
npm.cmd run typecheck
git diff --check
```

Expected: every command exits 0.

- [ ] **Step 2: Inspect product strings and changed files**

```powershell
rg -n "未绑定轨迹|track-[0-9]|identityBreaks\.length" src app
git status --short
```

Expected: track fragments appear only in diagnostics, migration, or developer-facing code; existing unrelated untracked files are untouched.

- [ ] **Step 3: Record the device/video acceptance still required**

On the signed iPhone preview, analyze a fixed-camera four-person clip and verify:

- Stable dancer numbers persist through short occlusion and track reacquisition.
- A genuine ambiguous crossing creates one bounded review interval instead of one row per sampled frame.
- The normal review screen exposes no raw `track-N` identifiers.
- The total issue count represents unresolved intervals and cannot climb with every frame of the same incident.
- Resolving one issue does not move manually edited dancers or replace accepted formations.

Do not claim these runtime items from TypeScript tests or Swift source anchors.
