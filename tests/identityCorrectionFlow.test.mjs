// 改号（对调、补点名）从点下去到写回结果的整条流程：跑真实的 useAutoFormationAnalysis 和 reducer，
// 识别结果由合成检测经真实的 buildAnchoredAnalysisRun 生成。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const VIDEO = { uri: "file:///dance.mov", duration: 24, width: 1000, height: 500 };
/** 三段站定（0–6、8–14、16–24 秒），中间走位；两个人从左到右是 1、2 号。 */
const SPOTS = [[200, 500], [300, 850], [450, 650]];

function detectionOf() {
  const frames = [];
  for (let step = 0; step < 240; step += 1) {
    const t = step / 10;
    const at = t <= 6 ? 0 : t < 8 ? (t - 6) / 2 : t <= 14 ? 1 : t < 16 ? 1 + (t - 14) / 2 : 2;
    const from = Math.min(SPOTS.length - 1, Math.floor(at));
    const to = Math.min(SPOTS.length - 1, from + 1);
    frames.push({ timestamp: t, detections: SPOTS[0].map((_, i) => {
      const x = SPOTS[from][i] + (SPOTS[to][i] - SPOTS[from][i]) * (at - from);
      return { bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null };
    }) });
  }
  return { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 24, imageSize: { width: 1000, height: 500 }, frames };
}

/** 打开一个项目；build 拿到合成的识别结果，返回要恢复的项目内容。 */
function open(build, options = {}) {
  const detection = detectionOf();
  const native = {
    extractVideoFrame: async ({ time }) => ({ uri: `file:///frame-${time}.jpg`, timestamp: time, imageSize: { width: 1000, height: 500 } }),
    detectVideo: async () => { throw new Error("not used"); },
    getDetectionProgress: () => null, cancelDetection() {}, setIdleTimerDisabled() {},
  };
  const h = harness(undefined, { platform: "ios", stubs: {
    "expo-modules-core": { requireNativeModule: () => native },
    detectionCache: { __esModule: true, detectionCacheKey: (uri) => uri, saveDetectionCache() {}, loadDetectionCache: async () => detection },
    ...options.stubs,
  } });
  const labels = detection.frames.flatMap((_, pos) => [0, 1].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" })));
  const click = { pts: 1, points: [{ dancer: 1, x: 0.2, y: 0.5 }, { dancer: 2, x: 0.5, y: 0.5 }] };
  const run = h.load("src/cv/identityAnalysis.ts").buildAnchoredAnalysisRun({
    sampleFps: 10, detection, inputUri: VIDEO.uri, expectedPeople: 2, labels, anchorTimes: [1], usableClicks: [2], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair", colourCues: false,
    referenceTime: 1, targetPoints: click.points.map(({ x, y }) => ({ x, y })), calibration: null, clicks: [click],
  });
  assert.equal(run.formations.length, 3, "fixture: three held formations");
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: { projectId: "p", videoInfo: VIDEO, videoStatus: "loaded",
    calibration: null, selectedFormationId: null, analysisPreview: null, reviewSource: "current", ...build(run) } });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const api = () => h.render(hook);
  api();
  return { h, api, run };
}
/** 识别结果已经是作品里的队形。 */
const adopted = (run) => ({ formations: run.formations, formationTransitions: run.formationTransitions,
  autoAnalysis: { ...run, applicationStatus: "applied" } });
const placesOf = (formation) => formation.dancers.map((d) => [d.id, Math.round(d.x)]);

test("在「现在的」里对调，等着看的新识别结果和选中的队形都还在，撤销回到原样", () => {
  const { h, api, run } = open((built) => ({ ...adopted(built),
    analysisPreview: { ...built, processedAt: "2026-12-23T10:00:00Z", applicationStatus: "preview" } }));
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: run.formations[2].formationId });
  const waiting = h.state.analysisPreview;
  const before = h.state;
  assert.equal(api().swapDancersFrom(7, 1, 2), true);
  assert.notDeepEqual(placesOf(h.state.choreography.formations[1]), placesOf(before.choreography.formations[1]), "the swap itself happened");
  assert.equal(h.state.analysisPreview, waiting, "the new recognition is still waiting");
  assert.equal(h.state.reviewSource, "current");
  assert.equal(h.state.selectedFormationId, run.formations[2].formationId);
  assert.equal(api().canUndoSwap, true);
  assert.equal(api().undoSwap(), true);
  assert.equal(h.state.choreography.formations, before.choreography.formations);
  assert.equal(h.state.autoAnalysis, before.autoAnalysis);
  assert.equal(h.state.analysisPreview, waiting);
});
