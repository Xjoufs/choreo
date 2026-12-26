// 盲审第八轮 1.9（「取消识别」的框开着的时候识别做完了，框里的话就不对了）和 1.12（地面的四个角标到一半离开，一声不响没了）。
import assert from "node:assert/strict";
import test from "node:test";
import { fakeDetectionNative } from "./support/fakeDetectionNative.mjs";
import { harness } from "./support/guidedWorkflowHarness.mjs";
const VIDEO = { uri: "file:///dance.mov", duration: 45 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);

function open({ native, formations = [] } = {}) {
  const holder = { guard: null };
  const base = harness().state;
  const h = harness({ ...base, videoStatus: "loaded", videoInfo: VIDEO }, { platform: "ios", stubs: {
    AnalysisStep: { __esModule: true, get default() { return holder.AnalysisStep; } },
    useLeaveGuard: { useLeaveGuard: (options) => { holder.guard = options; return () => {}; }, get leaveQuestion() { return h.load("src/hooks/useLeaveGuard.ts").leaveQuestion; } },
    ...(native ? { "expo-modules-core": { requireNativeModule: () => native },
      useAutoFormationAnalysis: { get useAutoFormationAnalysis() { return holder.hook; } } } : {}),
  } });
  holder.AnalysisStep = h.load("src/components/workflow/AnalysisStep.tsx").default;
  if (native) holder.hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  for (const item of formations) h.dispatch({ type: "ADD_FORMATION", payload: item });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const look = () => h.render(screen);
  const video = () => find(look(), (node) => node.type === "VideoStep");
  const answer = async (text) => { h.alerts.at(-1)[2].find((b) => b.text === text).onPress(); await settle(); };
  return { h, holder, look, video, answer };
}

for (const [button, dearer] of [["返回首页", "从头找"], ["取消识别", "从头再来"]]) {
  test(`1.9 ${button}: the open question is still true after the scan has finished behind it`, async (t) => {
    const native = fakeDetectionNative({ hold: true });
    t.after(() => native.release?.());
    const page = open({ native });
    page.video().props.onStartAnalysis();
    for (let i = 0; i < 400 && !labelled(page.look(), "取消识别"); i += 1) await settle();
    void labelled(page.look(), button).props.onPress();
    await settle();
    const text = page.h.alerts.at(-1)[1];
    assert.doesNotMatch(text, /^(还在|正在)逐帧找人/, "true only until the scan ends");
    assert.match(text, new RegExp(dearer), "what leaving early costs");
    assert.match(text, /做完了.*留着/, "and that a finished scan is kept");
    native.release();
    for (let i = 0; i < 400 && !page.h.state.videoInfo.scanned; i += 1) { page.look(); await settle(); }
    assert.equal(page.h.state.videoInfo.scanned, true);
    await page.answer(button === "返回首页" ? "离开" : "放弃识别");
    page.look();
    assert.equal(page.h.state.activeAnalysisRequestId, null);
    if (button === "返回首页") { assert.deepEqual(page.h.routes, ["/"]); return; }
    assert.equal(page.video().props.scanDone, true, "the scan is kept, as the question said");
  });
}

const corner = (x, y) => ({ x, y });
test("1.12 floor corners half marked: asked before leaving; staying keeps them; none or all four ask nothing", async () => {
  const page = open();
  page.video().props.onToggleCalibration();
  labelled(page.look(), "返回首页").props.onPress(); await settle();
  assert.deepEqual([page.h.alerts, page.h.routes], [[], ["/"]], "nothing marked, nothing asked");
  page.h.routes.length = 0;
  page.video().props.onCalibrationPoint(corner(0.1, 0.3));
  page.video().props.onCalibrationPoint(corner(0.9, 0.3));
  labelled(page.look(), "返回首页").props.onPress(); await settle();
  assert.equal(page.h.alerts.at(-1)?.[0], "现在离开？");
  assert.match(page.h.alerts.at(-1)[1], /标了 2 个/);
  assert.doesNotMatch(page.h.alerts.at(-1)[1], /作品不会留下|重新选视频/);
  assert.match(page.h.alerts.at(-1)[1], /下次要重新标/);
  assert.deepEqual([page.holder.guard.busyMessage, page.holder.guard.busyKind], [page.h.alerts.at(-1)[1], "partial"], "the swipe back asks the same");
  assert.deepEqual(page.h.routes, []);
  await page.answer("留下");
  assert.equal(page.video().props.calibrationPoints.length, 2);
  assert.deepEqual(page.h.routes, []);
  labelled(page.look(), "返回首页").props.onPress(); await settle();
  await page.answer("离开");
  assert.deepEqual(page.h.routes, ["/"]);
  // 标满 4 个：已经存进作品，不问。
  const asked = page.h.alerts.length;
  page.video().props.onCalibrationPoint(corner(0.95, 0.9));
  page.video().props.onCalibrationPoint(corner(0.05, 0.9));
  assert.equal(page.h.state.calibration?.calibrated, true);
  labelled(page.look(), "返回首页").props.onPress(); await settle();
  assert.equal(page.h.alerts.length, asked);
});

test("1.12 the way back to the score asks too", async () => {
  const f = (id, videoTime) => ({ formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isManuallyEdited: true, isAIGenerated: false });
  const page = open({ formations: [f("a", 2), f("b", 12)] });
  const origin = page.h.load("src/state/pendingFormationOpen.ts");
  page.look();
  origin.setReviewOrigin("overview"); origin.setPendingWizardAction("prepare-video");
  page.h.focus();
  page.video().props.onToggleCalibration();
  page.video().props.onCalibrationPoint(corner(0.1, 0.3));
  labelled(page.look(), "返回上一页").props.onPress(); await settle();
  assert.deepEqual(page.h.routes, []);
  await page.answer("离开");
  assert.deepEqual(page.h.routes.at(-1), { pathname: "/formation-sync", params: { tab: "overview", entry: "auto" } });
});

test("1.12 pressing the start button with the floor half marked says the corners will not be used; going back keeps them", async () => {
  const page = open({ formations: [{ formationId: "a", name: "a", videoTime: 2, dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isManuallyEdited: true, isAIGenerated: false }] });
  page.look();
  page.h.load("src/state/pendingFormationOpen.ts").setPendingWizardAction("prepare-video");
  page.h.focus();
  page.video().props.onToggleCalibration();
  for (const x of [0.1, 0.5, 0.9]) page.video().props.onCalibrationPoint(corner(x, 0.3));
  page.video().props.onStartAnalysis(); await settle();
  assert.equal(page.h.alerts.at(-1)?.[0], "地面还没标完");
  assert.match(page.h.alerts.at(-1)[1], /4 个角标了 3 个.*点过的这几个不算/);
  await page.answer("接着标");
  assert.equal(page.video().props.calibrationPoints.length, 3);
  assert.equal(page.h.state.activeAnalysisRequestId, null);
});

test("1.12 marking the floor again: leaving half-way keeps the floor marked before, and the question says so", async () => {
  const page = open();
  page.video().props.onToggleCalibration();
  for (const [x, y] of [[0.1, 0.3], [0.9, 0.3], [0.95, 0.9], [0.05, 0.9]]) page.video().props.onCalibrationPoint(corner(x, y));
  assert.equal(page.h.state.calibration?.calibrated, true);
  page.video().props.onToggleCalibration();
  page.video().props.onCalibrationPoint(corner(0.2, 0.3));
  labelled(page.look(), "返回首页").props.onPress(); await settle();
  assert.match(page.h.alerts.at(-1)[1], /重标的 4 个角点了 1 个.*还用以前标好的地面/);
});
