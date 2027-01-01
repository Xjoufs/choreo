// 真实点名、切段、合并、保存和撤销。仅用合成的检测结果代替原生取帧。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const video = { uri: "file:///sway.mov", width: 1920, height: 1080, duration: 5.4 };
const imageSize = { width: video.width, height: video.height };

/** 全组人原地摆动，随后两端各有一对交换位置。 */
function scan() {
  const ramp = u => Math.max(0, Math.min(1, u));
  const frames = Array.from({ length: 54 }, (_, k) => {
    const sway = 100 * Math.sin(k * Math.PI * 2 / 16);
    const spread = 125 * (ramp((10 - k) / 8) + ramp((k - 41) / 6));
    return { timestamp: k / 10, detections: [1, -1, 0, 1, -1].map((sign, i) => {
      const x = video.width / 2 + 120 * (i - 2 + sign * ramp((k - 34) / 4)) + sway;
      const y = 700 + (i % 2 === 0 ? spread : -spread);
      return { bbox: { x1: x - 60, x2: x + 60, y1: y - 400, y2: y }, footPoint: { x, y }, score: 0.9, hist: null, valid: null };
    }) };
  });
  return { source: "native", engine: "coreml", model: "pose-960-coreml", platform: "ios",
    detectionFps: 10, durationSeconds: video.duration, imageSize, frames };
}

async function until(read) {
  for (let i = 0; i < 1000; i++) {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("等待点名或重建超时");
}

function open(saved) {
  const detection = scan();
  const native = {
    extractVideoFrame: async ({ time }) => ({ uri: "file:///frame.jpg", timestamp: time, imageSize }),
    detectVideo: async () => assert.fail("应复用本机检测"), getDetectionProgress: () => null,
    cancelDetection() {}, setIdleTimerDisabled() {},
  };
  const h = harness(undefined, { platform: "ios", stubs: {
    "expo-modules-core": { requireNativeModule: () => native },
    detectionCache: { __esModule: true, detectionCacheKey: uri => uri, saveDetectionCache() {}, loadDetectionCache: async () => detection },
  } });
  if (!saved) {
    const { prepareIdentityVideo, runIdentity } = h.load("src/cv/identity/index.ts");
    const { toIdentityFrames } = h.load("src/cv/identityFrames.ts");
    const { buildAnchoredAnalysisRun } = h.load("src/cv/identityAnalysis.ts");
    const clicks = [10, 34, 45].map(k => ({ pts: k / 10, points: detection.frames[k].detections.map(({ footPoint: { x, y } }, i) =>
      ({ dancer: i + 1, x: x / video.width, y: (y - 200) / video.height })) }));
    const model = prepareIdentityVideo(toIdentityFrames(detection), imageSize, { hz: 10, colourCues: false, tracking: "auto" });
    const result = runIdentity(model, 5, clicks);
    const run = buildAnchoredAnalysisRun({
      detection, inputUri: video.uri, expectedPeople: 5, tracking: "auto", colourCues: false, calibration: null,
      precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "good", clicks, referenceTime: clicks[0].pts,
      targetPoints: clicks[0].points.map(({ x, y }) => ({ x, y })), labels: result.labels, anchorTimes: result.anchorFrameTimes,
      usableClicks: result.usableClicks, consistencyCuts: result.cuts, excludedDetections: result.excludedDetections,
      mergeEvents: result.mergeEvents, routeEvidence: result.routeEvidence,
    });
    saved = { formations: run.formations, formationTransitions: run.formationTransitions, autoAnalysis: { ...run, applicationStatus: "applied" } };
  }
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: { ...saved, projectId: "test", videoInfo: video,
    videoStatus: "loaded", calibration: null, selectedFormationId: null, analysisPreview: null, reviewSource: "current" } });
  const controller = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const api = () => h.render(controller);
  api();
  const reopen = () => {
    const disk = h.load("src/services/projectStorage.ts");
    const file = disk.importProjectJSON(disk.serializeProjectRecord(h.state, h.editor).json);
    assert(file);
    return open(file);
  };
  const swap = async () => {
    assert.equal(api().swapDancersFrom(1.2, 1, 2, 4), true);
    await until(() => !api().repairing);
  };
  const repeat = async () => {
    const click = h.state.autoAnalysis.identity.clicks.find(c => c.pts === 1);
    const task = api().addNamingAt(click.pts);
    await until(() => api().anchorNaming);
    for (const { x, y } of click.points) api().placeNaming({ x, y });
    api().confirmNamings();
    assert.equal((await task).kind, "done");
  };
  return { h, api, reopen, swap, repeat, cards: () => h.state.choreography.formations };
}

test("同点补点名不丢已改号的站定段，待核、手动确认和换回分别生效", async () => {
  let project = open();
  assert.equal(project.cards().length, 1);
  const original = project.h.state.autoAnalysis.segments[0];
  await project.swap();
  const direct = project.cards()[0];
  assert.equal(direct.videoTime, 2.8);
  assert.equal(direct.needsReview, true);
  for (let n = 0; n < 2; n++) {
    project = project.reopen();
    const frames = project.h.state.autoAnalysis.frames;
    await project.repeat();
    assert.equal(project.cards().length, 1, "重新点名后完整站定段仍应存在");
    const card = project.cards()[0], slot = project.h.state.autoAnalysis.segments[0];
    assert.equal(card.formationId, direct.formationId);
    assert.deepEqual(slot.sourceFrameTimestamps, original.sourceFrameTimestamps);
    assert.deepEqual(slot.positionFrameTimestamps, original.positionFrameTimestamps);
    assert.deepEqual(project.h.state.autoAnalysis.frames.map(f => f.persons), frames.map(f => f.persons));
    assert.deepEqual(card.reviewReasons, direct.reviewReasons);
    assert.equal(card.needsReview, true);
    assert(!card.confirmed);
  }
  const reversed = project.reopen();
  await reversed.swap();
  assert(!reversed.cards()[0].needsReview);
  assert(!reversed.cards()[0].confirmed);
  assert(reversed.api().undoSwap());
  assert.equal(reversed.cards()[0].needsReview, true);
  project.h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: direct.formationId });
  await project.repeat();
  assert.equal(project.cards()[0].confirmed, true);
  assert(!project.cards()[0].needsReview);
});

test("补点名取消不改作品，手摆位置与人工起止不被复验覆盖", async () => {
  const source = open();
  await source.swap();
  const before = source.h.state;
  const task = source.api().addNamingAt(1);
  await until(() => source.api().anchorNaming);
  source.api().cancel();
  assert.equal((await task).kind, "cancelled");
  assert.equal(source.h.state, before);
  const { formationId, dancers } = source.cards()[0];
  const moved = source.reopen();
  const edited = dancers.map(d => d.id === 1 ? { ...d, x: d.x + 2 } : d);
  moved.h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId, dancers: edited } });
  await moved.repeat();
  assert.equal(moved.cards().length, 1);
  assert.deepEqual(moved.cards()[0].dancers, edited);
  const timed = source.reopen();
  timed.h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId, startTime: 1.4, endTime: 3.1 } });
  await timed.repeat();
  assert.deepEqual(timed.cards().map(f => [f.startTime, f.endTime]), [[1.4, 3.1]]);
});

test("实框、关键点、点名或改号记录有变时，不能沿用原自动段", async () => {
  const opened = open();
  await opened.swap();
  const project = opened.reopen();
  const source = project.h.state.autoAnalysis;
  await project.repeat();
  const { frames, identity, sampleFps, expectedPeople } = project.h.state.autoAnalysis;
  const { sameNaming } = project.h.load("src/cv/repeatedNaming.ts");
  const accepts = (f = frames, i = identity) => sameNaming(source, f, i, sampleFps, expectedPeople);
  assert(accepts());
  const changed = patch => frames.map((f, i) => i === 28 ? { ...f, ...patch } : f);
  assert(!accepts(changed({ frameIndex: 29 })));
  assert(!accepts(changed({ detectionCandidates: [] })));
  const persons = frames[28].persons.map((p, i) => i === 0 ? { ...p, keypoints: [{ x: 3, y: 4, score: 0.9 }] } : p);
  assert(!accepts(changed({ persons })));
  assert(!accepts(undefined, { ...identity, corrections: [] }));
  const clicks = identity.clicks.map(c => ({ ...c, points: c.points.map(p => ({ ...p, x: p.x + 1e-6 })) }));
  assert(!accepts(undefined, { ...identity, clicks }));
});
