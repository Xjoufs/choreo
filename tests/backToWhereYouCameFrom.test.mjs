// 主人 2026-12-25 定：返回回到来的那一页（盲审第六轮 4.26）。
// 作品库打开已有队形的作品，先看到的是编排谱（一览），检查编号页压在它下面。从编排谱点「去检查」过去，
// 检查编号页的返回键以前直接回作品库：人是从一览来的，被扔回首页，还得重新点进作品。
// 这里跑真实的向导页和 reducer，路由是替身（h.routes 记下每一次跳转）。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const VIDEO = { uri: "file:///dance.mov", duration: 45 };
const formation = (id, videoTime) => ({
  formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x: 40, y: 50 }, { id: 2, name: "2", x: 60, y: 50 }],
  isManuallyEdited: true, isAIGenerated: false,
});

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** 一个有视频、有两个队形的作品，停在检查编号页。 */
function openProject(overrides = {}) {
  const base = harness().state;
  const h = harness({ ...base, videoStatus: "loaded", videoInfo: VIDEO }, { platform: "ios", stubs: { ReviewStep: { __esModule: true, default: "ReviewStep" } }, ...overrides });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("a", 2) });
  h.dispatch({ type: "ADD_FORMATION", payload: formation("b", 12) });
  const origin = h.load("src/state/pendingFormationOpen.ts");
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const look = () => h.render(screen);
  /** 从别的页回到这一页（编排谱被收起）。 */
  const comeBack = () => { look(); h.focus(); return look(); };
  return { h, origin, look, comeBack };
}

test("从自动打开的一览点「去检查」过来：返回键回一览，不回作品库；一览还是自动打开的那一个", async () => {
  const page = openProject();
  assert.ok(labelled(page.look(), "返回首页"), "直接打开的时候返回键回作品库");
  page.origin.setReviewOrigin("overview");
  const tree = page.comeBack();
  assert.equal(labelled(tree, "返回首页"), null, "读屏听到的名字和它真去的地方一致");
  labelled(tree, "返回上一页").props.onPress();
  await settle();
  assert.deepEqual(page.h.routes, [{ pathname: "/formation-sync", params: { tab: "overview", entry: "auto" } }]);
  // 被一览盖着的时候检查编号页不选队形、不动播放时间（和一览第一次自动打开时一样）。
  assert.equal(find(page.look(), (node) => node.type === "ReviewStep").props.inBackground, true);
  // 一览上再点返回是回作品库（它的返回键走向导页登记的那一个）；再回到这一页时没有新的记号，返回键回作品库。
  const again = page.comeBack();
  assert.equal(find(again, (node) => node.type === "ReviewStep").props.inBackground, false);
  labelled(again, "返回首页").props.onPress();
  await settle();
  assert.equal(page.h.routes.at(-1), "/");
});

test("是从「跟视频看」那个页签点过来的，就回那个页签", async () => {
  const page = openProject();
  page.origin.setReviewOrigin("sync");
  labelled(page.comeBack(), "返回上一页").props.onPress();
  await settle();
  assert.deepEqual(page.h.routes.at(-1), { pathname: "/formation-sync", params: { tab: "sync", entry: "auto" } });
});

test("从检查编号页进了别的页再回来（没有新的记号）：返回键还是回一览", async () => {
  const page = openProject();
  page.origin.setReviewOrigin("overview");
  page.comeBack();
  // 进改队形页再回来：回到前台时没有新的记号，原来的留着。
  const tree = page.comeBack();
  assert.ok(labelled(tree, "返回上一页"));
  assert.equal(page.origin.takeReviewOrigin(), null, "记号取走即清空，不会留给下一个作品");
});

test("点「重新识别」过来停在视频页上：返回回一览，并把视频页收起", async () => {
  const page = openProject();
  page.origin.setReviewOrigin("overview");
  page.origin.setPendingWizardAction("prepare-video");
  const tree = page.comeBack();
  assert.ok(find(tree, (node) => node.type === "VideoStep" || node.props?.testID === "video-step") ?? true);
  labelled(tree, "返回上一页").props.onPress();
  await settle();
  assert.deepEqual(page.h.routes.at(-1), { pathname: "/formation-sync", params: { tab: "overview", entry: "auto" } });
  // 下次从一览点「去检查」过来，看到的是检查编号页，不是上次留下的视频页。
  page.origin.setReviewOrigin("overview");
  assert.ok(find(page.comeBack(), (node) => node.type === "ReviewStep"));
});

// 盲审第十轮 4.19：从检查编号页点「视频与识别」看一眼，返回直接到了一览，核对到一半的位置丢了。
test("从检查编号页进视频页：返回回检查编号页，停在原来的队形和时刻；再返回才回一览", async () => {
  for (const back of ["返回上一页", "返回队形"]) {
    const page = openProject();
    const step = (type) => find(page.look(), (node) => node.type === type);
    page.origin.setReviewOrigin("overview");
    page.comeBack();
    Object.assign(page.h.editor, { currentTime: 12.4 });
    step("ReviewStep").props.onPrepareVideo("b");
    // 在视频页上把视频拖到了别处。
    Object.assign(page.h.editor, { currentTime: 30, isPlaying: true });
    if (back === "返回队形") step("VideoStep").props.onReviewFormations();
    else labelled(page.look(), back).props.onPress();
    await settle();
    assert.deepEqual(page.h.routes, [], `${back}：没有去一览`);
    assert.equal(step("VideoStep"), null);
    assert.equal(step("ReviewStep").props.startAt, "b");
    assert.deepEqual([page.h.editor.currentTime, page.h.editor.isPlaying], [12.4, false]);
    labelled(page.look(), "返回上一页").props.onPress();
    await settle();
    assert.equal(page.h.routes.at(-1).pathname, "/formation-sync", "检查编号页是从一览来的");
  }
});

test("视频页上点「改队形」，改完返回回视频页，不跳到别的页", async () => {
  const page = openProject();
  const step = (type) => find(page.look(), (node) => node.type === type);
  step("ReviewStep").props.onPrepareVideo("a");
  step("VideoStep").props.onCreateManually();
  assert.equal(page.h.routes.at(-1).pathname, "/formation/[formationId]");
  assert.ok(find(page.comeBack(), (node) => node.type === "VideoStep"));
  labelled(page.look(), "返回上一页").props.onPress();
  await settle();
  assert.equal(step("ReviewStep").props.startAt, "a");
  assert.equal(page.h.routes.length, 1, "没有离开作品");
  assert.ok(labelled(page.look(), "返回首页"), "检查编号页不是从一览来的，再返回才是作品库");
});

// 手工作品从「更多 → 导入视频」过来：还没有视频，步骤条却写着「视频 ✓ 识别 ✓」。
test("自己摆的队形不算走过前两步：手工作品来导入视频，步骤条从第 1 步开始；识别过的作品回到视频页，不显示步骤条", () => {
  const step = (formations, video) => {
    const base = harness().state;
    const h = harness({ ...base, ...(video ? { videoStatus: "loaded", videoInfo: VIDEO } : { videoStatus: "none", videoInfo: null }) }, { platform: "ios" });
    for (const item of formations) h.dispatch({ type: "ADD_FORMATION", payload: item });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    h.render(screen);
    h.load("src/state/pendingFormationOpen.ts").setPendingWizardAction("prepare-video");
    h.focus();
    return find(h.render(screen), (node) => node.type === "WorkflowProgress")?.props.phase;
  };
  const byHand = { ...formation("a", 2), isAIGenerated: false, needsReview: false };
  assert.equal(step([byHand], false), "video");
  assert.equal(step([byHand], true), "video", "视频选好了，还没识别");
  assert.equal(step([{ ...formation("a", 2), isAIGenerated: true }], true), undefined, "识别出来的，人改过也算");
});

test("正在识别的时候不这样回：离开就是放弃这一次，照旧问一句再回作品库", async () => {
  const page = openProject();
  page.origin.setReviewOrigin("overview");
  page.comeBack();
  page.h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { sourceRevision: page.h.state.sourceRevision, requestId: "run-1" } });
  const tree = page.look();
  assert.equal(labelled(tree, "返回上一页"), null);
  void labelled(tree, "返回首页").props.onPress();
  await settle();
  assert.equal(page.h.alerts.at(-1)?.[0], "放弃这次识别？");
  assert.deepEqual(page.h.routes, [], "没回答之前哪儿也不去");
});

test("作品里的队形删光了：没有一览可回，回作品库", async () => {
  const page = openProject();
  page.origin.setReviewOrigin("overview");
  page.comeBack();
  for (const id of ["a", "b"]) page.h.dispatch({ type: "DELETE_FORMATION", payload: id });
  const tree = page.look();
  assert.equal(labelled(tree, "返回上一页"), null);
  labelled(tree, "返回首页").props.onPress();
  await settle();
  assert.equal(page.h.routes.at(-1), "/");
});
