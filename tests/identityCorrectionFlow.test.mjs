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

/** 重开已有结果的作品：第一次补点名才从磁盘读检测，可在读完前切走或替换结果。 */
function pendingRepair() {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const reads = [];
  const frames = [];
  const opened = open((run) => ({ ...adopted(run),
    analysisPreview: { ...run, processedAt: "2026-12-23T10:00:00Z", applicationStatus: "preview" } }), { stubs: {
    detectionCache: { detectionCacheKey: (video) => video.uri, loadDetectionCache: (key) => {
      reads.push(key);
      return reads.length === 1 ? pending : Promise.resolve(detectionOf());
    } },
    "expo-modules-core": { requireNativeModule: () => ({
      detectVideo() { assert.fail("no new scan"); },
      async extractVideoFrame({ uri, time }) { frames.push(uri); return { uri: "file:///frame.jpg", timestamp: time }; },
    }) },
  } });
  return { ...opened, reads, frames, reading: () => until(() => reads.length, "the detection cache read"),
    release: (result = detectionOf()) => release(result) };
}

async function finishRepair(api, task) {
  let outcome;
  task.then((result) => { outcome = result; });
  await until(() => api().anchorNaming || outcome, "the naming prompt or cancellation");
  if (api().anchorNaming) nameEveryone(api);
  return task;
}

test("补点名等缓存时已换成新的：旧的点名不能覆盖刚采用的结果", async () => {
  const { h, api, reading, release, frames } = pendingRepair();
  const task = api().addNamingAt(10);
  await reading();
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  api().apply();
  h.alerts.at(-1)[2].find((button) => button.style === "destructive").onPress();
  const adopted = h.state;
  assert.equal(adopted.autoAnalysis.processedAt, "2026-12-23T10:00:00Z");
  api();
  release();
  const outcome = await finishRepair(api, task);
  assert.equal(h.state.autoAnalysis.processedAt, adopted.autoAnalysis.processedAt);
  assert.equal(h.state, adopted, "不改已采用的队形、编号和撤销历史");
  assert.deepEqual(outcome, { kind: "cancelled" });
  assert.deepEqual(frames, [], "不再提取旧结果的点名画面");
  assert.equal(api().hasDetectionCache, false);
});

test("等缓存时离开再返回：原来的补点名和镜子线重算都作废，缓存缺失也不再提示", async () => {
  for (const mode of ["repair", "missing", "mirror"]) {
    const { h, api, reading, release, frames } = pendingRepair();
    const before = h.state;
    const task = mode === "mirror" ? api().setMirrorExclusion(null) : api().addNamingAt(10);
    await reading();
    h.blur();
    h.focus();
    release(mode === "missing" ? null : detectionOf());
    if (mode === "mirror") assert.equal(await task, null);
    else assert.deepEqual(await finishRepair(api, task), { kind: "cancelled" });
    assert.equal(h.state, before);
    assert.deepEqual(frames, []);
    assert.equal(api().hasDetectionCache, false);
    assert.equal(api().repairing, false);
  }
});

test("补点名刚按下就取消：画出忙碌提示后不再去读缓存", async () => {
  const { api, reads, release } = pendingRepair();
  const task = api().addNamingAt(10);
  api().cancel();
  release(null);
  assert.deepEqual(await task, { kind: "cancelled" });
  assert.deepEqual(reads, []);
});

test("同一视频打开另一作品：迟到的补点名不能冲掉新作品已读回的扫描", async () => {
  const { h, api, reading, release, reads, frames } = pendingRepair();
  const task = api().addNamingAt(10);
  await reading();
  h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
    projectId: "other", videoInfo: { ...VIDEO, scanned: true }, videoStatus: "loaded",
    calibration: null, selectedFormationId: null, formations: [], formationTransitions: [], autoAnalysis: null,
  } });
  await until(() => api().hasDetectionCache, "the new project's own scan");
  assert.deepEqual(reads, [VIDEO.uri, VIDEO.uri]);
  release();
  assert.deepEqual(await task, { kind: "cancelled" });
  assert.equal(api().hasDetectionCache, true);
  assert.deepEqual(frames, []);
});

test("补点名等缓存时确认、手摆，确认点名后只切页签：保留手摆位置，只更新原目标", async () => {
  const { h, api, reading, release } = pendingRepair();
  const preview = h.state.analysisPreview;
  const card = h.state.choreography.formations[1];
  const dancers = card.dancers.map((d) => ({ ...d, y: d.y + 7 }));
  const task = api().addNamingAt(10);
  await reading();
  h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: card.formationId });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: card.formationId, dancers } });
  api();
  release();
  await until(() => api().anchorNaming, "the naming prompt after an unrelated edit");
  nameEveryone(api);
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  api();
  assert.equal((await task).kind, "done");
  assert.equal(h.state.autoAnalysis.identity.clicks.length, 2);
  assert.equal(h.state.analysisPreview, preview);
  const kept = h.state.choreography.formations.find((f) => f.formationId === card.formationId);
  assert.deepEqual(kept.dancers.map((d) => [d.id, d.x, d.y]), dancers.map((d) => [d.id, d.x, d.y]));
});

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

// 用三段真实计算出的站定段。先删中间一段，再对调编号，允许这次对调把它重新认出来。
async function recoveredPiece(source, from = 7, end) {
  const { h, api } = open((built) => ({ ...adopted(built), reviewSource: source,
    analysisPreview: { ...built, applicationStatus: "preview", processedAt: "2026-12-23T10:00:00Z" } }));
  const shown = () => source === "current" ? h.state.autoAnalysis : h.state.analysisPreview;
  const id = shown().formations[1].formationId;
  if (source === "preview") {
    const { withoutFormation } = h.load("src/cv/runCorrections.ts");
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: withoutFormation(shown(), id) });
  } else h.dispatch({ type: "DELETE_FORMATION", payload: id });
  assert.equal(shown().formations.length, 2);
  assert.equal(api().swapDancersFrom(from, 1, 2, end), true);
  await idle(api);
  assert.equal(api().lastSwap.applied, true);
  return { h, api, shown };
}

function reopenPiece(h) {
  const { serializeProjectRecord, importProjectJSON } = h.load("src/services/projectStorage.ts");
  const file = importProjectJSON(serializeProjectRecord(h.state, h.editor).json);
  assert.ok(file);
  // 合成视频由 open 按同一 URI 提供，作品数据从本机存档格式恢复。
  return open(() => ({ formations: file.formations, formationTransitions: file.formationTransitions,
    autoAnalysis: file.autoAnalysis, analysisPreview: file.analysisPreview, reviewSource: file.reviewSource }));
}

function adoptShownPreview({ h, api }) {
  api().apply();
  h.alerts.at(-1)[2].find((button) => button.style === "destructive").onPress();
  assert.equal(h.state.analysisPreview, null);
  assert.equal(h.state.reviewSource, "current");
  api();
}

async function nameAsShown(api, swapped, time = 10) {
  const task = api().addNamingAt(time);
  const prompt = await until(() => api().anchorNaming, "the naming prompt after a swap");
  const boxes = [...prompt.boxes].sort((a, b) => a.x1 - b.x1);
  if (swapped) boxes.reverse();
  for (const box of boxes) api().placeNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
  api().confirmNamings();
  const outcome = await task;
  assert.equal(outcome.kind, "done");
  assert.equal(outcome.withdrawnSwaps?.length ?? 0, 0, "这次点名不撤销之前的对调");
}

const inMiddle = (f) => f.videoTime >= 7.9 && f.videoTime <= 14.1;

for (const source of ["current", "preview"]) {
  test("对调后重新认出的卡，点过「正确」再重开补点名仍在 " + source, async () => {
    const { h, api, shown } = await recoveredPiece(source);
    // 换回去会让它待确认，界面才有「队形正确」可按。
    assert.equal(api().swapDancersFrom(7, 1, 2), true);
    await idle(api);
    const visible = (state) => source === "current" ? state.choreography.formations : state.analysisPreview.formations;
    const card = visible(h.state).find(inMiddle);
    assert.ok(card?.needsReview);
    const other = source === "current" ? h.state.analysisPreview : h.state.autoAnalysis;
    h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target: { source, processedAt: shown().processedAt }, payload: card.formationId });
    assert.equal(visible(h.state).find(inMiddle)?.confirmed, true);
    assert.equal(source === "current" ? h.state.analysisPreview : h.state.autoAnalysis, other);
    const reopened = reopenPiece(h);
    await nameAsShown(reopened.api, false);
    const run = source === "current" ? reopened.h.state.autoAnalysis : reopened.h.state.analysisPreview;
    assert.equal(visible(reopened.h.state).find(inMiddle)?.confirmed, true);
    assert.equal(run.segments.length, 3);
  });
}

test("交换后重开并采用预览，撤销重做后补点名保留刚采用的卡", async () => {
  const pending = await recoveredPiece("preview");
  const p = reopenPiece(pending.h);
  const oldPreview = p.h.state.analysisPreview;
  const removed = oldPreview.identity.removedSpans;
  assert.deepEqual(removed, [{ start: 7.9, end: 14.1 }]);
  adoptShownPreview(p);
  p.h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(p.h.state.analysisPreview.identity.removedSpans, removed);
  p.h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(oldPreview.identity.removedSpans, removed);
  const { h, api } = reopenPiece(p.h);
  await nameAsShown(api, true);
  assert.deepEqual(h.state.choreography.formations.map((f) => f.videoTime), [0.3, 8.5, 16.5]);
  assert.equal(h.state.autoAnalysis.segments.length, 3);
  const card = h.state.choreography.formations.find(inMiddle);
  h.dispatch({ type: "DELETE_FORMATION", payload: card.formationId });
  await nameAsShown(api, true);
  assert.equal(h.state.choreography.formations.some(inMiddle), false, "后来亲手删掉的仍按删除处理");
});

test("部分对调只恢复中间一段，左右未重生的旧时段仍受保护", async () => {
  const p = await recoveredPiece("preview", 9, 12);
  adoptShownPreview(p);
  const { h, api } = reopenPiece(p.h);
  const removed = h.state.autoAnalysis.identity.removedSpans ?? [];
  const excluded = (time) => removed.some((s) => time >= s.start - 0.02 && time <= s.end + 0.02);
  for (const time of [7.9, 8.5, 8.9, 12, 14.1]) assert.ok(excluded(time), String(time));
  await nameAsShown(api, true);
  const mid = h.state.choreography.formations.find(inMiddle);
  assert.equal(mid?.videoTime, 9.5);
  assert.ok(h.state.autoAnalysis.segments.some((s) => s.linkedFormationId === mid.formationId &&
    s.startTime === 9 && s.endTime === 11.9));
});

test("只重算没接受，或只是分析里有段而没有对应卡，保存重开不擦掉删除", async () => {
  const unaccepted = await recoveredPiece("preview");
  const first = reopenPiece(unaccepted.h);
  assert.ok(first.h.state.analysisPreview.formations.some(inMiddle));
  assert.deepEqual(first.h.state.analysisPreview.identity.removedSpans, [{ start: 7.9, end: 14.1 }]);
  const ghost = await recoveredPiece("preview", 10, 11);
  assert.equal(ghost.shown().formations.some(inMiddle), false);
  assert.ok(ghost.shown().segments.some((s) => s.representativeTime === 8.5));
  adoptShownPreview(ghost);
  assert.deepEqual(ghost.h.state.autoAnalysis.identity.removedSpans, [{ start: 7.9, end: 14.1 }]);
});

// 删除的是「存此刻」，只有与新采用的站定段代表冲突的单点记录才会失效。
for (const time of [8.5, 8.6]) {
  test("旧的「存此刻」删除在 " + time + "，采用代表为 8.5 的新站定段后补点名仍保留三张卡", async () => {
    const { h, api } = open((built) => ({ ...adopted(built), reviewSource: "preview",
      analysisPreview: { ...built, applicationStatus: "preview", processedAt: "2026-12-23T10:00:00Z" } }));
    const preview = () => h.state.analysisPreview;
    const put = (payload) => h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload });
    const { withoutFormation, planMomentSave, withMomentInserted } = h.load("src/cv/runCorrections.ts");
    put(withoutFormation(preview(), preview().formations[1].formationId));
    const plan = planMomentSave(preview(), preview().formations, null, time, 0.5);
    assert.equal(plan.kind, "insert");
    const inserted = withMomentInserted(preview(), plan);
    put(inserted.run);
    put(withoutFormation(preview(), inserted.formationId));
    assert.equal(api().swapDancersFrom(7, 1, 2), true);
    await idle(api);
    const restored = reopenPiece(h);
    const pending = restored.h.state.analysisPreview;
    const point = { start: time, end: time };
    assert.deepEqual(pending.identity.removedSpans, [{ start: 7.9, end: 14.1 }, point]);
    assert.equal(pending.formations[1].videoTime, 8.5);
    assert.ok(pending.segments.some((s) => s.representativeTime === 8.5 && s.startTime < s.endTime));
    adoptShownPreview(restored);
    const reopened = reopenPiece(restored.h);
    await nameAsShown(reopened.api, true);
    assert.deepEqual(reopened.h.state.choreography.formations.map((f) => f.videoTime), [0.3, 8.5, 16.5]);
    assert.deepEqual(reopened.h.state.autoAnalysis.identity.removedSpans ?? [], time === 8.5 ? [] : [point]);
    assert.equal(reopened.h.state.choreography.formations.some((f) => f.formationId === inserted.formationId), false);
  });
}
// 三张卡，原作品与等待采用的预览独立。点名按原编号从左向右 1、2。
function scopedPiece(source, change = (card) => card) {
  return open((built) => {
    const run = { ...built, formations: built.formations.map((f, i) => i === 1 ? change(f) : f) };
    return { ...adopted(run), reviewSource: source,
      analysisPreview: { ...run, applicationStatus: "preview", processedAt: "2026-12-23T11:00:00Z" } };
  });
}
const viewedRun = (h) => h.state.reviewSource === "preview" ? h.state.analysisPreview : h.state.autoAnalysis;
const viewedCards = (h) => h.state.reviewSource === "preview" ? h.state.analysisPreview.formations : h.state.choreography.formations;

for (const source of ["current", "preview", "adopt"]) {
  test("只改这个队形后重开、补点名保留换过的站位，逐帧编号按新点名算 " + source, async () => {
    const p = scopedPiece(source === "adopt" ? "preview" : source, card => ({
      ...card, needsReview: false, reviewReasons: undefined, confirmed: true,
    }));
    const { h, api } = p;
    const before = viewedCards(h);
    const id = before[1].formationId;
    const other = source === "current" ? h.state.analysisPreview : h.state.autoAnalysis;
    assert.equal(api().swapDancersInFormation(id, 1, 2), true);
    const edited = viewedCards(h)[1];
    assert.equal(edited.confirmed, true, "眼前单卡对调保留本人确认");
    assert.notDeepEqual(placesOf(edited), placesOf(before[1]));
    assert.deepEqual(placesOf(viewedCards(h)[0]), placesOf(before[0]));
    assert.deepEqual(placesOf(viewedCards(h)[2]), placesOf(before[2]));
    assert.equal(viewedRun(h).identity.scopedSwaps.length, 1);
    assert.equal(source === "current" ? h.state.analysisPreview : h.state.autoAnalysis, other);
    if (source === "adopt") {
      adoptShownPreview(p);
      assert.equal(h.state.replacedWork.autoAnalysis, other);
      assert.equal(api().canUndoSwap, false);
    }
    const reopened = reopenPiece(h);
    assert.deepEqual(placesOf(viewedCards(reopened.h)[1]), placesOf(edited));
    assert.equal(viewedRun(reopened.h).identity.scopedSwaps.length, 1);
    await nameAsShown(reopened.api, false);
    const result = viewedCards(reopened.h);
    assert.equal(result.length, 3);
    assert.equal(result[1].formationId, id);
    assert.deepEqual(placesOf(result[1]), placesOf(edited));
    assert.equal(result[1].isManuallyEdited, true);
    assert.equal(result[1].needsReview, true);
    assert.notEqual(result[1].confirmed, true, "补点名改变视频编号后请人复核手动站位");
    assert.equal(viewedRun(reopened.h).identity.scopedSwaps?.length ?? 0, 0);
    assert.equal(reopened.api().undoSwap(), true);
    assert.deepEqual(placesOf(viewedCards(reopened.h)[1]), placesOf(edited));
    assert.equal(viewedRun(reopened.h).identity.scopedSwaps.length, 1);
  });
}

for (const source of ["current", "preview"]) {
  test("单卡对调可撤销，匿名点不能被当真人换号 " + source, () => {
    const p = scopedPiece(source, (card) => ({ ...card,
      dancers: [...card.dancers, { ...card.dancers[1], id: -7, unidentified: true, x: 10, name: "?" }] }));
    const { h, api } = p;
    const before = h.state;
    const old = viewedRun(h);
    const card = viewedCards(h)[1];
    const unknown = card.dancers.find((d) => d.unidentified).id;
    for (const [a, b] of [[1, unknown], [unknown, 1], [1, 1], [1, 99]]) {
      assert.equal(api().swapDancersInFormation(card.formationId, a, b), false);
      assert.equal(h.state, before);
      assert.equal(api().canUndoSwap, false);
    }
    assert.equal(api().swapDancersInFormation(card.formationId, 1, 2), true);
    assert.equal(viewedCards(h)[1].isManuallyEdited, true);
    assert.deepEqual(viewedCards(h)[1].dancers.find((d) => d.unidentified), card.dancers.find((d) => d.unidentified));
    assert.equal(api().undoSwap(), true);
    assert.equal(viewedRun(h), old);
    assert.equal(viewedCards(h)[1], card);
    assert.equal(api().canUndoSwap, false);
  });
}

for (const path of ["current", "preview", "adopt-first", "swap-first"]) {
  test("重生的一段里只改这个队形，重开补点名后站定范围和手动站位都保留 " + path, async () => {
    const p = await recoveredPiece(path === "current" ? "current" : "preview");
    if (path === "adopt-first") adoptShownPreview(p);
    const { h, api } = p;
    const before = viewedRun(h);
    const id = viewedCards(h)[1].formationId;
    assert.equal(api().swapDancersInFormation(id, 1, 2), true);
    const positions = placesOf(viewedCards(h)[1]);
    assert.equal(api().undoSwap(), true);
    assert.equal(viewedRun(h), before, "撤销这次单卡交换时旧删除记录原样回来");
    assert.equal(api().swapDancersInFormation(id, 1, 2), true);
    if (path === "swap-first") adoptShownPreview(p);
    const reopened = reopenPiece(h);
    await nameAsShown(reopened.api, true, 19);
    const run = viewedRun(reopened.h);
    const cards = viewedCards(reopened.h);
    const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
    const blocks = buildFormationTimeline(cards, run.segments, VIDEO.duration, run.identity.removedSpans);
    assert.deepEqual(placesOf(cards[1]), positions);
    assert.equal(cards[1].isManuallyEdited, true);
    assert.equal(blocks.length, 3);
    assert.deepEqual([blocks[1].start, blocks[1].end, blocks[1].estimated], [7.9, 14.1, false]);
    assert.ok(!blocks[1].afterDeleted && !blocks[2].afterDeleted);
    assert.deepEqual(run.identity.removedSpans ?? [], []);
  });
}

// 旧预览只更新识别记录，单卡交换没有写手动标记。用当时的底层操作生成同样的存档。
function legacyScopedPiece() {
  const { h, api } = scopedPiece("preview");
  const { swapInFormation } = h.load("src/cv/runCorrections.ts");
  const before = h.state.analysisPreview;
  const swapped = swapInFormation(before, before.formations[1].formationId, 1, 2);
  assert.equal(swapped.formations[1].isManuallyEdited, false);
  assert.equal(swapped.identity.scopedSwaps.length, 1);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: swapped });
  api();
  return { h, api };
}

for (const source of ["preview", "adopted"]) {
  test("旧档缺手改标记的独立单卡交换，补点名后保位并可撤销 " + source, async () => {
    const p = legacyScopedPiece();
    if (source === "adopted") adoptShownPreview(p);
    const { h, api } = reopenPiece(p.h);
    const old = viewedRun(h);
    const card = viewedCards(h)[1];
    const other = source === "preview" ? h.state.autoAnalysis : h.state.analysisPreview;
    assert.equal(card.isManuallyEdited, false, "打开时不改旧稿");
    await nameAsShown(api, false);
    const edited = viewedCards(h)[1];
    assert.deepEqual(placesOf(edited), placesOf(card));
    assert.equal(edited.isManuallyEdited, true);
    assert.equal(edited.needsReview, true);
    assert.equal(viewedRun(h).identity.scopedSwaps?.length ?? 0, 0);
    assert.equal(source === "preview" ? h.state.autoAnalysis : h.state.analysisPreview, other);
    assert.equal(card.isManuallyEdited, false);
    const next = reopenPiece(h);
    assert.deepEqual(placesOf(viewedCards(next.h)[1]), placesOf(card));
    assert.equal(viewedCards(next.h)[1].isManuallyEdited, true);
    assert.equal(api().undoSwap(), true);
    assert.equal(viewedRun(h), old);
    assert.equal(viewedCards(h)[1], card);
  });
}

test("按镜子线重算同样保留旧预览里的独立单卡交换，并请人核对", async () => {
  const { h, api } = reopenPiece(legacyScopedPiece().h);
  const old = h.state.analysisPreview;
  assert.notEqual(await api().setMirrorExclusion(null), null);
  const edited = h.state.analysisPreview.formations[1];
  assert.deepEqual(placesOf(edited), placesOf(old.formations[1]));
  assert.equal(edited.needsReview, true);
  assert.equal(edited.isManuallyEdited, true);
  assert.equal(api().undoSwap(), true);
  assert.equal(h.state.analysisPreview, old);
});

test("旧档单卡交换须闭合、孤立且原卡与站定段能一一对应", () => {
  const { h } = legacyScopedPiece();
  const { withLegacyScopedPlacements } = h.load("src/cv/runCorrections.ts");
  const run = h.state.analysisPreview;
  const [swap] = run.identity.scopedSwaps;
  const cards = run.formations;
  const restored = withLegacyScopedPlacements(run, cards);
  assert.equal(restored[1].isManuallyEdited, true);
  assert.equal(restored[0], cards[0]);
  assert.equal(restored[2], cards[2]);
  assert.equal(cards[1].isManuallyEdited, false);
  const ambiguous = [
    { scopedSwaps: [{ ...swap, endTime: undefined }] },
    { scopedSwaps: [{ ...swap, endTime: swap.endTime - 0.1 }] },
    { scopedSwaps: [swap, { ...swap, a: swap.b, b: swap.a }] },
    { corrections: [{ time: 7, a: 1, b: 2 }] },
    { corrections: [{ time: 2, endTime: swap.time, a: 1, b: 2 }] },
    { corrections: [{ time: swap.endTime, a: 1, b: 2 }] },
    { removedSpans: [{ start: cards[1].videoTime, end: cards[1].videoTime }] },
  ];
  for (const patch of ambiguous) {
    assert.equal(withLegacyScopedPlacements({ ...run, identity: { ...run.identity, ...patch } }, cards), cards);
  }
  const different = cards.map((f, i) => i === 1 ? { ...f, dancers: f.dancers.map(d => ({ ...d, x: d.x + 1 })) } : f);
  assert.equal(withLegacyScopedPlacements(run, different), different);
  assert.equal(withLegacyScopedPlacements({ ...run, segments: [...run.segments, run.segments[1]] }, cards), cards);
});

/** 手改只记在作品卡上，分析保留原站定段。第二张原为 7.9–14.1 秒，移到段外验证不能靠移动后的时刻找旧卡。 */
function editedMiddle({ range, moved = false } = {}) {
  const { h } = open(adopted);
  const card = h.state.choreography.formations[1];
  const formationId = card.formationId;
  h.dispatch({ type: "RENAME_FORMATION", payload: { formationId, name: "彩虹桥" } });
  if (range) h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId, startTime: range[0], endTime: range[1] } });
  if (moved) h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: {
    formationId, dancers: card.dancers.map(d => d.id === 1 ? { ...d, y: d.y + 4 } : d),
  } });
  return reopenPiece(h);
}

for (const [label, options] of [
  ["只改名", {}], ["改名并调整起止", { range: [9, 12] }], ["移到原段之后", { range: [14.5, 15.3] }],
  ["移到原段之前", { range: [6.4, 7.4] }], ["另有亲手拖动的站位", { range: [14.5, 15.3], moved: true }],
]) {
  test("重开再对调，名称与时间独立保留，只有手摆站位不跟着换：" + label, async () => {
    const { h, api } = editedMiddle(options);
    const before = h.state.choreography.formations;
    const card = before[1];
    assert.equal(card.nameEdited, true);
    assert.equal(card.isManuallyEdited, !!options.moved);
    if (options.range) assert.deepEqual([card.startTime, card.endTime], options.range);
    const positions = f => f.dancers.map(d => [d.id, d.x, d.y]);
    assert.equal(api().swapDancersFrom(7, 1, 2), true);
    await idle(api);
    assert.equal(api().lastSwap.applied, true);
    const after = h.state.choreography.formations;
    assert.deepEqual(after.map(f => f.formationId), before.map(f => f.formationId), "不能在原站定段再多造一张");
    const edited = after[1];
    assert.equal(edited.name, "彩虹桥");
    assert.deepEqual([edited.startTime, edited.endTime, edited.videoTime], [card.startTime, card.endTime, card.videoTime]);
    if (options.moved) assert.deepEqual(positions(edited), positions(card));
    else assert.deepEqual(positions(edited), card.dancers.map((d, i, all) => [d.id, all[1 - i].x, all[1 - i].y]));
    assert.equal(edited.needsReview, true);
    assert.equal(!!edited.reviewReasons.find(r => r.kind === "renumbered").updated, !options.moved);
    const reopened = reopenPiece(h).h.state.choreography.formations[1];
    assert.deepEqual(positions(reopened), positions(edited));
    assert.equal(reopened.name, edited.name);
    assert.equal(api().undoSwap(), true);
    assert.deepEqual(h.state.choreography.formations, before);
    h.dispatch({ type: "REDO_FORMATION_EDIT" });
    assert.deepEqual(h.state.choreography.formations, after);
  });
}

test("补点名保持移出原站定段的卡。拆分后重开再算仍优先手定起止，并撤回旧确认", async () => {
  const { h, api } = editedMiddle({ range: [14.5, 15.3] });
  const id = h.state.choreography.formations[1].formationId;
  const check = state => {
    assert.equal(state.choreography.formations.length, 3);
    const card = state.choreography.formations[1];
    assert.deepEqual([card.formationId, card.name, card.startTime, card.endTime, card.videoTime], [id, "彩虹桥", 14.5, 15.3, 14.5]);
    return card;
  };
  await nameAsShown(api, false);
  check(h.state);
  const next = reopenPiece(h);
  next.h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: id });
  assert.equal(check(next.h.state).confirmed, true);
  await nameAsShown(next.api, true);
  assert.equal(next.h.state.autoAnalysis.segments.filter(s => s.startTime < 14.1 && s.endTime > 7.9).length, 2);
  const changed = check(next.h.state);
  assert.equal(changed.needsReview, true);
  assert.equal(changed.confirmed, undefined);
  const again = reopenPiece(next.h);
  await nameAsShown(again.api, true);
  assert.equal(check(again.h.state).needsReview, true);
  assert.equal(next.api().undoSwap(), true);
  assert.equal(check(next.h.state).confirmed, true);
});

test("仅改名遇到拆段，名字跟随原代表时刻所在的新卡，仍用新站位", async () => {
  const { h, api } = editedMiddle();
  const originalTime = h.state.choreography.formations[1].videoTime;
  await nameAsShown(api, true);
  const next = reopenPiece(h).h.state;
  const named = next.choreography.formations.filter(f => f.name === "彩虹桥");
  assert.equal(named.length, 1);
  assert.equal(next.choreography.formations.length, 4);
  const hold = next.autoAnalysis.segments.find(s => s.linkedFormationId === named[0].formationId);
  assert.ok(hold.startTime <= originalTime && hold.endTime >= originalTime);
  assert.ok(named[0].dancers.every(d => d.unidentified), "原来的编号不能因为改名而盖过重算的匿名站位");
  assert.equal(named[0].needsReview, true);
});
