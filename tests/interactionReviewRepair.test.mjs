import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());
const ts = require("typescript");
const harnessSource = readFileSync(path.join(sourceRoot, "tests/guidedWorkflowInteractions.test.mjs"), "utf8");
const harnessBody = harnessSource.slice(harnessSource.indexOf("function harness("), harnessSource.indexOf('test("effect harness'));
const harness = new Function("require", "path", "sourceRoot", "ts", "readFileSync", "existsSync", "assert", `${harnessBody}; return harness;`)(require, path, sourceRoot, ts, readFileSync, existsSync, assert);

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

function issue(issueId, dancerId, candidateDancerIds, trackId) {
  return { issueId, dancerId, candidateDancerIds, sourceTrackIds: trackId ? [trackId] : [],
    reason: "identity-ambiguous", status: "open", startTime: 0, endTime: 2, confidence: 0.4 };
}

function project(issues, count = 2) {
  const base = harness().state;
  const formation = { formationId: "f1", name: "F1", videoTime: 1,
    dancers: Array.from({ length: count }, (_, index) => ({ id: index + 1, name: String(index + 1),
      x: 20 + index * 20, y: 50, trackId: `t${index + 1}` })),
    isAIGenerated: true, isManuallyEdited: false, needsReview: true, reviewIssues: issues };
  return { ...base, reviewSource: "current", videoStatus: "loaded",
    videoInfo: { uri: "file:///fixture.mp4", duration: 10, width: 1000, height: 1000 },
    choreography: { ...base.choreography, formations: [formation] },
    autoAnalysis: { engine: "vision-2d", applicationStatus: "applied", sampleFps: 1,
      expectedPeople: count, processedAt: "repair-test", formations: [formation],
      segments: [{ segmentId: "s1", linkedFormationId: "f1", dancers: formation.dancers,
        reviewIssues: issues, needsReview: true }], formationMarkers: [], formationTransitions: [],
      frames: [{ timestamp: 0, imageSize: { width: 1000, height: 1000 }, persons: formation.dancers.map((dancer) => ({
        trackId: dancer.trackId, trackingState: "tracked", identityConfidence: 0.9, confidence: 0.9, needsReview: false,
        bbox: { x1: dancer.x * 10 - 30, y1: 100, x2: dancer.x * 10 + 30, y2: 600 },
        footPoint: { x: dancer.x * 10, y: 600 }, keypoints: [],
      })), identityBreaks: [], needsReview: false }] } };
}

function review(h, target) {
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: target?.source === "preview",
    onResolveIssue: (formationId, issueId, dancerId) => h.dispatch({ type: "RESOLVE_FORMATION_REVIEW_ISSUE", target,
      payload: { formationId, issueId, dancerId } }),
    onConfirmFormationReview: (id) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target, payload: id }),
    onConfirmTransitionReview: (id) => h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", target, payload: id }) };
  const render = () => h.render(component, props);
  render();
  return render;
}

function press(tree, label) {
  const button = find(tree, (node) => node.props?.accessibilityLabel === label);
  assert.ok(button, `Missing action: ${label}`);
  button.props.onPress();
}

function assignments(item) {
  return item.dancers.map(({ id, trackId }) => ({ id, trackId }));
}

test("F03 reciprocal answers follow source tracks rather than undoing the first swap", () => {
  const h = harness(project([issue("i1", 1, [1, 2], "t1"), issue("i2", 2, [1, 2], "t2")]));
  const render = review(h);
  press(render(), "改为舞者 2");
  const afterFirst = h.state.choreography.formations[0];
  console.log("RECIPROCAL_AFTER_FIRST", JSON.stringify({ assignments: assignments(afterFirst), issues: afterFirst.reviewIssues }));
  assert.equal(afterFirst.reviewIssues[1].dancerId, 1);
  const tree = render();
  const labels = find(tree, (node) => node.type === "VideoPanel").props.reviewLabels;
  assert.deepEqual(labels.map(({ dancerId, trackId }) => ({ dancerId, trackId })), [{ dancerId: 1, trackId: "t2" }, { dancerId: 2, trackId: "t1" }]);
  press(tree, "就是舞者 1");
  const final = h.state.choreography.formations[0];
  assert.deepEqual(assignments(final), assignments(afterFirst));
  assert.equal(final.needsReview, false);
  assert.ok(final.reviewIssues.every((entry) => entry.status === "resolved"));
});

test("F03 later independent correction and undo/redo keep all linked issue ownership", () => {
  const original = project([issue("i1", 1, [1, 2], "t1"), issue("i2", 2, [1, 2, 3], "t2")], 3);
  const h = harness(original);
  const resolve = (issueId, dancerId) => h.dispatch({ type: "RESOLVE_FORMATION_REVIEW_ISSUE", payload: { formationId: "f1", issueId, dancerId } });
  resolve("i1", 2);
  resolve("i2", 3);
  const expected = [{ id: 1, trackId: "t3" }, { id: 2, trackId: "t1" }, { id: 3, trackId: "t2" }];
  console.log("LATER_CORRECTION", JSON.stringify(assignments(h.state.choreography.formations[0])));
  for (const item of [h.state.choreography.formations[0], h.state.autoAnalysis.formations[0], h.state.autoAnalysis.segments[0]]) {
    assert.deepEqual(assignments(item), expected);
    assert.equal(item.reviewIssues[1].dancerId, 3);
  }
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].reviewIssues[1].dancerId, 1);
  assert.equal(h.state.choreography.formations[0].reviewIssues[1].status, "open");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.choreography.formations, original.choreography.formations);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(assignments(h.state.choreography.formations[0]), expected);
});

test("F12 each merged union choice applies before closing its matching evidence", () => {
  for (const selected of [3, 2]) {
    const h = harness(project([issue("early", 1, [1, 2], "t1"),
      { ...issue("late", 1, [1, 3], "t1"), startTime: 4, endTime: 5 }], 3));
    const render = review(h);
    press(render(), `改为舞者 ${selected}`);
    const final = h.state.choreography.formations[0];
    console.log("MERGED_CANDIDATE", JSON.stringify({ selected, assignments: assignments(final), issues: final.reviewIssues }));
    assert.equal(final.dancers.find((dancer) => dancer.id === selected).trackId, "t1");
    assert.ok(final.reviewIssues.every((entry) => entry.status === "resolved" && entry.dancerId === selected));
    assert.equal(final.needsReview, false);
  }
});

test("F12 unsupported merged choices produce no steps and cannot close evidence", () => {
  const h = harness(project([issue("early", 1, [1, 2], "t1"), issue("late", 1, [1, 3], "t1")], 3));
  const { buildIdentityResolutionSteps } = h.load("src/components/workflow/reviewPresentation.ts");
  const formation = h.state.choreography.formations[0];
  const steps = buildIdentityResolutionSteps(["early", "late"], 99, formation.reviewIssues);
  console.log("INVALID_MERGED_STEPS", JSON.stringify(steps));
  assert.deepEqual(steps, []);
  h.dispatch({ type: "RESOLVE_FORMATION_REVIEW_ISSUE", payload: { formationId: "f1", issueId: "early", dancerId: 3 } });
  assert.equal(h.state.choreography.formations[0], formation);
});

test("F03 stable source ownership prevents unrelated tracks sharing one stale issue slot from merging", () => {
  const h = harness(project([issue("t1-question", 1, [1, 2], "t1"), issue("t2-question", 1, [1, 3], "t2")], 3));
  const { buildFormationReviewPresentation } = h.load("src/components/workflow/reviewPresentation.ts");
  const decisions = buildFormationReviewPresentation(h.state.choreography.formations).groups[0].identityDecisions;
  console.log("TRACK_BOUND_DECISIONS", JSON.stringify(decisions));
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions.map(({ dancerId, issueIds }) => ({ dancerId, issueIds })), [
    { dancerId: 1, issueIds: ["t1-question"] }, { dancerId: 2, issueIds: ["t2-question"] },
  ]);
});

test("F03 preview correction and its undo never alter the current formation", () => {
  const initial = project([issue("i1", 1, [1, 2], "t1"), issue("i2", 2, [1, 2], "t2")]);
  const current = initial.choreography.formations[0];
  initial.analysisPreview = structuredClone({ ...initial.autoAnalysis, applicationStatus: "preview", processedAt: "preview-run" });
  initial.reviewSource = "preview";
  const h = harness(initial);
  const render = review(h, { source: "preview", processedAt: "preview-run" });
  press(render(), "改为舞者 2");
  assert.equal(h.state.choreography.formations[0], current);
  assert.equal(h.state.analysisPreview.formations[0].reviewIssues[1].dancerId, 1);
  press(render(), "就是舞者 1");
  assert.equal(h.state.choreography.formations[0], current);
  assert.deepEqual(assignments(h.state.analysisPreview.formations[0]), [{ id: 1, trackId: "t2" }, { id: 2, trackId: "t1" }]);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.analysisPreview, initial.analysisPreview);
  assert.equal(h.state.choreography.formations[0], current);
});

test("F03 stale issue label overrides cannot replace a known current track assignment", () => {
  const h = harness(project([]));
  const { buildReviewVideoLabels } = h.load("src/components/workflow/reviewVideoOverlay.ts");
  const labels = buildReviewVideoLabels({ currentTime: 0, sampleFps: 1,
    dancers: h.state.choreography.formations[0].dancers,
    frames: h.state.autoAnalysis.frames, reviewTrackLabels: new Map([["t1", 2], ["t2", 2]]) });
  assert.deepEqual(labels.map(({ dancerId, trackId }) => ({ dancerId, trackId })), [
    { dancerId: 1, trackId: "t1" }, { dancerId: 2, trackId: "t2" },
  ]);
});

test("F09 lost and zero-confidence evidence never produces a normal video position label", () => {
  const h = harness(project([]));
  const { buildReviewVideoLabels } = h.load("src/components/workflow/reviewVideoOverlay.ts");
  const frame = h.state.autoAnalysis.frames[0];
  const person = frame.persons[0];
  for (const override of [{ trackingState: "lost" }, { confidence: 0 }, { identityConfidence: 0 }, { confidence: Number.NaN }]) {
    const labels = buildReviewVideoLabels({ currentTime: 0, sampleFps: 1,
      dancers: h.state.choreography.formations[0].dancers,
      frames: [{ ...frame, persons: [{ ...person, ...override }] }], reviewTrackLabels: new Map([["t1", 1]]) });
    console.log("UNRELIABLE_LABELS", JSON.stringify({ override, labels }));
    assert.deepEqual(labels, []);
  }
  for (const trackingState of ["new", "tracked", "reacquired"]) {
    const labels = buildReviewVideoLabels({ currentTime: 0, sampleFps: 1, dancers: h.state.choreography.formations[0].dancers,
      frames: [{ ...frame, persons: [{ ...person, trackingState }] }] });
    assert.equal(labels.length, 1);
  }
});

test("F13 needsReview without details exposes a real confirmation and undo", () => {
  const h = harness(project([]));
  const render = review(h);
  const tree = render();
  assert.equal(find(tree, (node) => node.type === "Text" && node.props.children === "已确认"), null);
  assert.ok(find(tree, (node) => node.type === "Text" && node.props.children === "待确认"));
  press(tree, "队形正确");
  assert.equal(h.state.choreography.formations[0].needsReview, false);
  assert.equal(h.state.autoAnalysis.segments[0].needsReview, false);
  assert.ok(find(render(), (node) => node.type === "Text" && node.props.children === "已确认"));
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].needsReview, true);
});

test("F13 missing video cannot falsely confirm a review-needed formation", () => {
  const state = project([]);
  state.videoStatus = "error";
  state.videoInfo = null;
  const h = harness(state);
  const tree = review(h)();
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "队形正确"), null);
  assert.equal(h.state.choreography.formations[0].needsReview, true);
});
