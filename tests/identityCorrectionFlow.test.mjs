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
/** 等到 read 有值；改号要先让忙碌状态画出来再算，所以都是等结果。 */
async function until(read, label) {
  for (let i = 0; i < 1000; i += 1) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
}
const idle = (api) => until(() => !api().repairing, "the correction to finish");
const placesOf = (formation) => formation.dancers.map((d) => [d.id, Math.round(d.x)]);

test("在「现在的」里对调，等着看的新识别结果和选中的队形都还在，撤销回到原样", async () => {
  const { h, api, run } = open((built) => ({ ...adopted(built),
    analysisPreview: { ...built, processedAt: "2026-12-23T10:00:00Z", applicationStatus: "preview" } }));
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: run.formations[2].formationId });
  const waiting = h.state.analysisPreview;
  const before = h.state;
  assert.equal(api().swapDancersFrom(7, 1, 2), true);
  await idle(api);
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

// 盲审第九轮 4.2：看着「新识别的」时有一个没说明的「撤销」，点了撤掉的是「现在的」那份作品里的换号。
test("只有眼前这一份上做的对调能在这里撤：看着「新识别的」时不给「现在的」那份的撤销，反过来也一样", async () => {
  const { h, api } = open((built) => ({ ...adopted(built),
    analysisPreview: { ...built, processedAt: "2026-12-23T10:00:00Z", applicationStatus: "preview" } }));
  assert.equal(api().swapDancersFrom(7, 1, 2), true);
  await idle(api);
  const swapped = h.state.autoAnalysis;
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  assert.equal(api().canUndoSwap, false);
  assert.equal(api().undoSwap(), false);
  assert.equal(h.state.autoAnalysis, swapped, "the work itself is untouched");
  // 就在这份预览里做的，照旧能撤。
  const waiting = h.state.analysisPreview;
  assert.equal(api().swapDancersFrom(7, 1, 2), true);
  await idle(api);
  assert.equal(api().canUndoSwap, true);
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
  assert.equal(api().canUndoSwap, false);
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  assert.equal(api().undoSwap(), true);
  assert.equal(h.state.analysisPreview, waiting);
  assert.equal(api().canUndoSwap, false, "what is left to undo was made on the other one");
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
  assert.equal(api().canUndoSwap, true, "and it is offered there again");
});

/** 预览里在走位途中（7 秒）存一刻，再把最后一个队形换成 23 秒的站位。 */
function withSavedMoments(h, run) {
  const { planMomentSave, withFormationDancers, withMomentInserted } = h.load("src/cv/runCorrections.ts");
  const plan = planMomentSave(run, run.formations, null, 7, 0.5);
  assert.equal(plan.kind, "insert", "fixture: 7 s belongs to no formation");
  const added = withMomentInserted(run, plan);
  const last = added.run.formations.at(-1);
  const moved = last.dancers.map((d) => ({ ...d, y: d.y + 5 }));
  return { savedId: added.formationId, replacedId: last.formationId, moved, run: withFormationDancers(added.run, last.formationId, moved) };
}

test("预览里存下的此刻和换过站位的队形，之后对调别处仍在", async () => {
  const { h, api, run } = open((built) => ({ formations: [], formationTransitions: [], autoAnalysis: null,
    analysisPreview: { ...built, applicationStatus: "preview" }, reviewSource: "preview" }));
  const saved = withSavedMoments(h, h.state.analysisPreview);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: saved.run });
  h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: run.formations[1].formationId, target: { source: "preview" } });
  const before = h.state.analysisPreview;
  // 只换 3 秒到 5 秒：都在存下的 7 秒之前。
  assert.equal(api().swapDancersFrom(3, 1, 2, 5), true);
  await idle(api);
  const after = h.state.analysisPreview;
  assert.equal(after.applicationStatus, "preview");
  assert.deepEqual(after.identity.corrections, [{ time: 3, a: 1, b: 2, endTime: 5, placed: false }]);
  const kept = after.formations.find((f) => f.formationId === saved.savedId);
  assert.ok(kept, "the saved moment is still there");
  assert.deepEqual(kept.dancers, before.formations.find((f) => f.formationId === saved.savedId).dancers);
  assert.deepEqual(after.formations.find((f) => f.formationId === saved.replacedId)?.dancers.map((d) => d.y), saved.moved.map((d) => d.y));
  assert.equal(after.formations.find((f) => Math.abs(f.videoTime - run.formations[1].videoTime) < 0.05).needsReview, false,
    "a confirmed formation outside the swapped part stays confirmed");
  assert.deepEqual(after.formations.map((f) => /^队形 (\d+)/.exec(f.name)[1]), after.formations.map((_, i) => String(i + 1)), "numbers follow the order");
  // 过渡跟着作品里真正相邻的队形走。
  assert.deepEqual(after.formationTransitions.map((t) => [t.fromFormationId, t.toFormationId]),
    after.formations.slice(1).map((f, i) => [after.formations[i].formationId, f.formationId]));
  assert.equal(api().undoSwap(), true);
  assert.equal(h.state.analysisPreview, before);
});

test("对调先显示正在重算再动手，期间再点什么都不理，算完才放开", async () => {
  const { h, api } = open(adopted);
  const before = h.state;
  const sent = h.actions.length;
  assert.equal(api().swapDancersFrom(3, 1, 2, 5), true);
  assert.equal(api().repairing, true, "busy from the tap itself");
  assert.match(api().busyText, /对调/);
  assert.equal(api().rerecognising, false, "a swap is always written back: leaving loses nothing");
  assert.equal(h.state, before, "nothing is computed before the busy state is on screen");
  assert.equal(api().swapDancersFrom(9, 1, 2), false);
  assert.equal(api().canUndoSwap, false);
  await until(() => h.actions.length > sent, "the swap to be applied");
  // 重算占住主线程时又点的那一下，这时才送到；按钮可能已经换成「此处补点名」。
  assert.deepEqual(await api().addNamingAt(7), { kind: "busy" });
  assert.equal(api().anchorNaming, null, "a late tap must not open the naming page");
  assert.equal(api().lastSwap, null, "the outcome is not known while it is still being computed");
  await idle(api);
  assert.equal(api().busyText, null);
  // 独立复查 2026-12-23：改错条在点下去的那一刻就读结果，读到的总是「0 个手动改过的」，没换成时也写着已对调。
  // 结果要等算完才有，和「不忙了」同时到。
  assert.deepEqual(api().lastSwap, { applied: true, keptManual: 0 });
  assert.equal(h.actions.length, sent + 1, "one swap only");
  assert.equal(h.state.autoAnalysis.identity.corrections.length, 1);
  assert.equal(api().canUndoSwap, true);
  assert.deepEqual(h.alerts, []);
  assert.equal(api().swapDancersFrom(3, 1, 1), false, "nothing to swap is still told at once");
  assert.equal(api().repairing, false);
});

test("对调算完才知道有几个手动改过的队形没动", async () => {
  const { h, api, run } = open(adopted);
  // 手动改过第二个队形（8–14 秒）：对调时它原样保留、标待确认，改错条要说「手动改过的 1 个队形没动」。
  const edited = run.formations[1];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: edited.formationId,
    dancers: edited.dancers.map((d) => ({ ...d, y: d.y + 5 })) } });
  assert.equal(api().swapDancersFrom(7, 1, 2), true);
  assert.equal(api().lastSwap, null, "not known at the tap");
  await idle(api);
  assert.deepEqual(api().lastSwap, { applied: true, keptManual: 1 });
  assert.deepEqual(h.alerts, []);
});

test("对调还没算就改了队形：不套上去，并说清楚", async () => {
  const { h, api, run } = open(adopted);
  api().swapDancersFrom(3, 1, 2, 5);
  h.dispatch({ type: "DELETE_FORMATION", payload: run.formations[2].formationId });
  const edited = h.state;
  api();
  await idle(api);
  assert.equal(h.state, edited);
  assert.match(h.alerts.at(-1).join(" "), /对调没有生效.*改了队形/);
  assert.deepEqual(api().lastSwap, { applied: false, keptManual: 0 }, "the page is told that nothing was swapped");
});

/** 点名页上每个人点一下自己的框，确认。 */
function nameEveryone(api) {
  for (const box of api().anchorNaming.boxes) api().placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
  api().confirmNamings();
}

test("补点名从点下去就显示在忙；准备画面时再点一次不说「旧版本」，点名页照常打开", async () => {
  const { h, api } = open(adopted);
  const { describeAddNaming } = h.load("src/components/workflow/addNamingText.ts");
  const first = api().addNamingAt(10);
  assert.equal(api().repairing, true, "busy from the tap itself");
  assert.match(api().busyText, /准备/);
  assert.equal(api().rerecognising, false, "nobody has been tapped yet");
  const second = await api().addNamingAt(10);
  assert.deepEqual(second, { kind: "busy" });
  assert.equal(describeAddNaming(10, second), null);
  await until(() => api().anchorNaming, "the naming page");
  assert.equal(api().busyText, null, "waiting for the user is not busy");
  nameEveryone(api);
  assert.match(api().busyText, /重新认人/);
  assert.equal(api().rerecognising, true, "leaving now drops what was just tapped");
  const sent = h.actions.length;
  await until(() => h.actions.length > sent, "the result to be written back");
  assert.equal(api().rerecognising, false, "written back: a tap still waiting in line is not asked about");
  assert.equal((await first).kind, "done");
  assert.equal(api().repairing, false);
  assert.equal(h.state.autoAnalysis.identity.clicks.length, 2);
});

test("停在视频放完之后点补点名：说没有画面，不说有人挡住，也不挪回最后几秒去点", async () => {
  const { api } = open(adopted);
  for (const time of [VIDEO.duration + 1, VIDEO.duration + 15]) {
    assert.deepEqual(await api().addNamingAt(time), { kind: "video-over" });
    assert.equal(api().repairing, false);
    assert.equal(api().anchorNaming, null);
  }
});
