import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? process.cwd());
const ts = require("typescript");

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

function project(count = 2) {
  const base = harness().state;
  const formation = { formationId: "f1", name: "F1", videoTime: 1,
    dancers: Array.from({ length: count }, (_, index) => ({ id: index + 1, name: String(index + 1),
      x: 20 + index * 20, y: 50, trackId: `t${index + 1}` })),
    isAIGenerated: true, isManuallyEdited: false, needsReview: true };
  return { ...base, reviewSource: "current", videoStatus: "loaded",
    videoInfo: { uri: "file:///fixture.mp4", duration: 10, width: 1000, height: 1000 },
    choreography: { ...base.choreography, formations: [formation] },
    autoAnalysis: { engine: "vision-2d", applicationStatus: "applied", sampleFps: 1,
      expectedPeople: count, processedAt: "repair-test", formations: [formation],
      segments: [{ segmentId: "s1", linkedFormationId: "f1", dancers: formation.dancers,
        needsReview: true }], formationTransitions: [],
      frames: [{ timestamp: 0, imageSize: { width: 1000, height: 1000 }, persons: formation.dancers.map((dancer) => ({
        trackId: dancer.trackId, trackingState: "tracked", identityConfidence: 0.9, confidence: 0.9, needsReview: false,
        bbox: { x1: dancer.x * 10 - 30, y1: 100, x2: dancer.x * 10 + 30, y2: 600 },
        footPoint: { x: dancer.x * 10, y: 600 }, keypoints: [],
      })), needsReview: false }] } };
}

function review(h, target) {
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: target?.source === "preview",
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

test("F03 confirming a preview formation and undoing it never alter the current formation", () => {
  const initial = project();
  const current = initial.choreography.formations[0];
  initial.analysisPreview = structuredClone({ ...initial.autoAnalysis, applicationStatus: "preview", processedAt: "preview-run" });
  initial.reviewSource = "preview";
  const h = harness(initial);
  const render = review(h, { source: "preview", processedAt: "preview-run" });
  press(render(), "队形正确");
  assert.equal(h.state.choreography.formations[0], current);
  assert.equal(h.state.analysisPreview.formations[0].needsReview, false);
  assert.equal(h.state.analysisPreview.segments[0].needsReview, false);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.analysisPreview, initial.analysisPreview);
  assert.equal(h.state.choreography.formations[0], current);
});

test("F09 lost and zero-confidence evidence never produces a normal video position label", () => {
  const h = harness(project());
  const { buildReviewVideoLabels } = h.load("src/components/workflow/reviewVideoOverlay.ts");
  const frame = h.state.autoAnalysis.frames[0];
  const person = frame.persons[0];
  for (const override of [{ trackingState: "lost" }, { confidence: 0 }, { identityConfidence: 0 }, { confidence: Number.NaN }]) {
    const labels = buildReviewVideoLabels({ currentTime: 0, sampleFps: 1,
      dancers: h.state.choreography.formations[0].dancers,
      frames: [{ ...frame, persons: [{ ...person, ...override }] }] });
    console.log("UNRELIABLE_LABELS", JSON.stringify({ override, labels }));
    assert.deepEqual(labels, []);
  }
  for (const trackingState of ["new", "tracked", "reacquired"]) {
    const labels = buildReviewVideoLabels({ currentTime: 0, sampleFps: 1, dancers: h.state.choreography.formations[0].dancers,
      frames: [{ ...frame, persons: [{ ...person, trackingState }] }] });
    assert.equal(labels.length, 1);
  }
});

// 盲审第十轮 4.2：接手的人看到每个队形都是绿色「已确认」，以为前一个人都核对过，其实一次「正确」都没点过。
test("only a formation somebody pressed 正确 on says 已确认; confirming just the way in names the transition", () => {
  const base = project();
  const [formation] = base.choreography.formations;
  const second = { ...formation, formationId: "f2", name: "队形 2 · 一排", videoTime: 5, needsReview: false };
  const way = { transitionId: "t", fromFormationId: formation.formationId, toFormationId: "f2", startTime: 1, endTime: 5, duration: 4, needsReview: true };
  const h = harness({ ...base, choreography: { ...base.choreography, formations: [{ ...formation, needsReview: false }, second] }, formationTransitions: [way] });
  const render = review(h);
  const badge = (text) => find(render(), (node) => node.type === "Text" && node.props.children === text);
  assert.ok(badge("不用确认"), "nobody was asked about it, and nobody looked");
  assert.equal(badge("已确认"), null);
  const { onSelect } = find(render(), (node) => node.type === "FormationReviewSequence").props;
  onSelect({ type: "formation", id: "f2", time: 5, formation: second });
  assert.ok(badge("过渡待确认"));
  press(render(), "过渡正确");
  assert.ok(badge("不用确认"), "only the transition was confirmed");
  assert.ok(badge("走到「队形 2 · 一排」的过渡已确认"));
});

test("F13 needsReview without details exposes a real confirmation and undo", () => {
  const h = harness(project());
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
  const state = project();
  state.videoStatus = "error";
  state.videoInfo = null;
  const h = harness(state);
  const tree = review(h)();
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "队形正确"), null);
  assert.equal(h.state.choreography.formations[0].needsReview, true);
});
