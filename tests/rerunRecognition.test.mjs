// 已有队形的项目再识别一次（2026-12 盲审 2.8）：「视频与识别」页上的按钮写着「开始识别」，一点就重跑，没有任何说明。
// 这里先把「重跑到底动了什么」钉住，再守页面上的说法：
// - 项目里现在的队形（确认过的、手改的站位、舞者名字）、上一次的识别结果、能撤销的步数都不动；新结果放在「新识别的」里，
//   要用户自己点「换成新的」才替换。所以平时不用拦，按钮写「重新识别」、旁边一句话说清楚就够。
// - 会被悄悄顶掉的只有上一次「还没换上」的新识别结果，连同在它上面确认过的东西：只在这时先问一句。
// 前两条跑真实的页面、真实的 useAutoFormationAnalysis 和 reducer，原生检测用替身。
import assert from "node:assert/strict";
import test from "node:test";
import { LANES, fakeDetectionNative } from "./support/fakeDetectionNative.mjs";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const VIDEO = { uri: "file:///dance.mov", duration: 45 };
const QUESTION = "丢掉还没换上的识别结果？";
// confirmAsync 在确认框关掉后隔一拍（setTimeout 0）才交还结果。
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);
function renderedText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join(" ");
  return renderedText(node.props?.children);
}

/** 真实的页面。native：识别 hook 也用真的（配假的原生检测）；否则用 analysis 给的替身。 */
function openProject({ native, state, analysis, editor } = {}) {
  const holder = {};
  const base = harness().state;
  const h = harness(state ?? { ...base, videoStatus: "loaded", videoInfo: VIDEO }, {
    platform: "ios", analysis, editor,
    projectActions: { confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {} },
    stubs: native ? {
      "expo-modules-core": { requireNativeModule: () => native },
      useAutoFormationAnalysis: { get useAutoFormationAnalysis() { return holder.hook; } },
    } : {},
  });
  if (native) holder.hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const look = () => {
    const tree = h.render(screen);
    return { tree, video: find(tree, (node) => node.type === "VideoStep"), review: find(tree, (node) => node.type === "ReviewStep") };
  };
  const until = async (probe, what) => {
    for (let i = 0; i < 600; i += 1) {
      const value = probe(look());
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`never happened: ${what}`);
  };
  /** 到「视频与识别」页（已有队形的项目从检查页过去）。 */
  const videoPage = () => {
    const now = look();
    if (now.video) return now.video;
    now.review.props.onPrepareVideo();
    return look().video;
  };
  const questions = () => h.alerts.filter((alert) => alert[0] === QUESTION);
  const answer = async (question, text) => {
    question[2].find((button) => button.text === text).onPress();
    await settle();
  };
  return { h, look, until, videoPage, questions, answer };
}

/** 填好的人数直接用。问「丢掉还没换上的识别结果？」就答要。 */
async function startNaming(page) {
  const asked = page.questions().length;
  page.videoPage().props.onStartAnalysis();
  await settle();
  if (page.questions().length > asked) await page.answer(page.questions().at(-1), "重新识别");
  await page.until((now) => labelled(now.tree, "开始点名"), "the dancer-count sheet");
  // 卡片露出来的那一次渲染里数字还没填进去：按钮要取下一次渲染的。
  labelled(page.look().tree, "开始点名").props.onPress();
}

async function nameOnce(page, index) {
  const video = await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === index && now.video, `naming ${index + 1}`);
  if (!video.props.anchorNaming.autoNumbered) {
    for (const x of LANES) page.look().video.props.onPlaceNaming({ x: x / 1920, y: 500 / 1080 });
  }
  page.look().video.props.onConfirmNamings();
}

async function recogniseOnce(page, done) {
  await startNaming(page);
  for (const index of [0, 1, 2]) await nameOnce(page, index);
  await page.until(() => done(page.h.state), "the result");
  return page.h.state;
}

/** 项目里属于用户的东西：现在的队形（含确认、手改、名字）、过渡、上一次识别的结果、还能撤销几步。 */
const kept = (state) => JSON.parse(JSON.stringify({
  formations: state.choreography.formations, transitions: state.formationTransitions,
  autoAnalysis: state.autoAnalysis, undoSteps: state.formationEditHistoryPast.length,
}));

test("重新识别不动项目里已有的东西：确认过的队形、手改的站位、舞者名字、上一次的结果都在，新结果放在一边等用户换", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  const first = await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  assert.equal(first.analysisPreview, null, "a first recognition is the project itself");
  // 用户在结果上做的事：确认一个队形、给 1 号起名、把 1 号拖到别处。
  const formation = first.choreography.formations[0];
  page.h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: formation.formationId });
  page.h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "小林" } });
  const moved = page.h.state.choreography.formations[0].dancers.map((dancer) => dancer.id === 1 ? { ...dancer, x: 12.5, y: 34.5 } : dancer);
  page.h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: formation.formationId, dancers: moved } });
  const mine = kept(page.h.state);
  const one = mine.formations[0].dancers.find((dancer) => dancer.id === 1);
  assert.deepEqual([one.name, one.x, one.y, mine.formations[0].needsReview], ["小林", 12.5, 34.5, false]);
  assert.ok(mine.undoSteps >= 3);

  // 点下去那一刻：只是多了一次在跑的识别。
  const alerts = page.h.alerts.length;
  page.videoPage().props.onStartAnalysis();
  await page.until(() => page.h.state.activeAnalysisRequestId !== null, "the second run to start");
  assert.equal(page.questions().length, 0, "nothing can be lost here, so nothing is asked");
  assert.deepEqual(kept(page.h.state), mine, "starting again changes nothing in the project");
  // 中途取消：原样。
  await page.until((now) => labelled(now.tree, "开始点名"), "the dancer-count sheet");
  // 卡片上的「取消」只收起卡片（主人 2026-12-25），这一次识别还等着；放弃要点「取消识别」。
  labelled(page.look().tree, "取消").props.onPress();
  assert.ok(page.h.state.activeAnalysisRequestId, "closing the sheet keeps the run waiting");
  assert.deepEqual(kept(page.h.state), mine, "closing the sheet changes nothing in the project");
  find(page.look().tree, (node) => node.type === "AnalysisStep").props.onCancel();
  page.h.alerts.at(-1)[2].find((button) => button.text === "放弃识别").onPress();
  await page.until(() => page.h.state.activeAnalysisRequestId === null, "the run to be cancelled");
  assert.deepEqual(kept(page.h.state), mine, "cancelling the second run changes nothing in the project");
  assert.equal(page.h.state.analysisPreview, null);

  // 这一次跑完。
  const after = await recogniseOnce(page, (state) => state.analysisPreview !== null);
  assert.deepEqual(kept(after), mine, "the finished second run left the formations, names, hand edits, earlier result and undo steps alone");
  assert.equal(after.analysisPreview.applicationStatus, "preview", "the new result waits aside");
  assert.equal(after.reviewSource, "preview");
  assert.ok(after.analysisPreview.formations.length > 0);
  const told = page.h.alerts.slice(alerts).find((alert) => alert[0] === "识别完成，请检查编号");
  assert.match(told[1], /原队形尚未替换。/);
  // 换不换由用户说了算：检查页上点「换成新的」还要再答一次。
  page.look().review.props.onApplyAnalysis();
  const replace = page.h.alerts.at(-1);
  assert.equal(replace[0], "替换现有队形？");
  assert.deepEqual(kept(page.h.state), mine, "asking is not replacing");
  const { h } = page;
  const fresh = h.state.analysisPreview;
  const preview = structuredClone(fresh);
  await page.answer(replace, "保留现在的");
  assert.deepEqual(kept(h.state), mine);
  assert.equal(h.state.analysisPreview, fresh);
  // 比较两份时又改过姓名和颜色，采用时取最新的，站位仍由新结果决定。
  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "阿林" } });
  h.dispatch({ type: "SET_DANCER_COLOR", payload: { dancerId: 1, color: "#8FD3FF" } });
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  const original = kept(h.state);
  page.look().review.props.onApplyAnalysis();
  const ask = h.alerts.at(-1);
  await page.answer(ask, "换成新的");
  const applied = h.state.autoAnalysis;
  assert.equal(applied.formations[0].dancers.find((d) => d.id === 1).name, "阿林");
  assert.deepEqual(h.state.choreography.formations, applied.formations);
  const named = (people) => people.map((d) => d.id === 1 ? { ...d, name: "阿林", color: "#8FD3FF" } : d);
  for (const [index, item] of applied.formations.entries()) {
    assert.deepEqual(item.dancers, named(preview.formations[index].dancers));
    if (item.rawDancers) assert.deepEqual(item.rawDancers, named(preview.formations[index].rawDancers));
  }
  for (const [index, segment] of applied.segments.entries()) assert.deepEqual(segment.dancers, named(preview.segments[index].dancers));
  assert.deepEqual(fresh, preview);
  assert.match(ask[1], /对应.*姓名和颜色/);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(kept(h.state), original);
  assert.equal(h.state.analysisPreview, fresh);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.autoAnalysis, applied);
  assert.equal(h.state.analysisPreview, null);
});

// 主人 2026-12-25（盲审第六轮 2.2）：新识别的结果不和现在的队形合并，整份换掉；所以问的时候说清楚换掉几个、
// 里面有几个是人自己排的或改过的，换完能换回来。以前只有一句「会替换当前项目中的队形」，换完没有退路。
test("换成新的：问的时候说清换掉几个、其中自己排的和改过的各几个；换完当场能换回原样", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  const first = await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  // 改一个识别出来的队形，再自己排一个。
  const target = first.choreography.formations[0];
  page.h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: target.formationId,
    dancers: target.dancers.map((dancer) => dancer.id === 1 ? { ...dancer, x: 12.5, y: 34.5 } : dancer) } });
  page.h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "mine", name: "我排的", videoTime: 44,
    dancers: target.dancers.map((dancer) => ({ ...dancer })), isAIGenerated: false, isManuallyEdited: true } });
  const total = page.h.state.choreography.formations.length;
  const fresh = (await recogniseOnce(page, (state) => state.analysisPreview !== null)).analysisPreview;
  const before = kept(page.h.state);

  page.look().review.props.onApplyAnalysis();
  const ask = page.h.alerts.at(-1);
  assert.equal(ask[0], "替换现有队形？");
  assert.equal(ask[1], `现在的 ${total} 个队形会全部换成新识别的 ${fresh.formations.length} 个。其中有你自己排的 1 个、改过的 1 个。之前去掉的人可能会重新出现。换下来的会留着，随时能换回来。`);
  ask[2].find((button) => button.text === "换成新的").onPress();
  assert.deepEqual(page.h.state.choreography.formations.map((formation) => formation.formationId),
    fresh.formations.map((formation) => formation.formationId), "整份换成新识别的，不合并");
  assert.equal(page.h.state.choreography.formations.some((formation) => formation.formationId === "mine"), false);
  assert.equal(page.h.state.analysisPreview, null);

  const done = page.h.alerts.at(-1);
  assert.equal(done[0], `已换成新识别的 ${fresh.formations.length} 个队形`);
  assert.equal(done[1], `先看看新的。原来的 ${total} 个队形留着，点右上角「···」随时能换回来。`);
  // 弹窗是在页面重新画过以后才被点到的。
  page.look();
  done[2].find((button) => button.text === "换回原来的").onPress();
  assert.deepEqual(kept(page.h.state), before, "原来的队形（自己排的、改过的）、过渡和上一次的识别结果都回来了");
  assert.equal(page.h.state.analysisPreview, fresh, "新识别的那一份还等在一边，可以再看再定");
  // 盲审第八轮 2.11：换回来以后标题还是「新识别的结果」，第一眼以为没换回来。
  assert.equal(page.h.state.reviewSource, "current", "看到的就是换回来的那一份");
  assert.equal(page.look().review.props.pendingApplication, false);
  const back = page.h.alerts.at(-1);
  assert.equal(back[0], `已换回之前的 ${total} 个队形`);
  assert.equal(back[1], `新识别的 ${fresh.formations.length} 个还在「新识别的」里，想换随时能换。`);

  assert.equal(page.h.state.replacedWork ?? null, null, "撤销回去了就没有换下来的那一份");
});

// 盲审第七轮 3.3 / 4.8：撤销只在换完那个弹窗里有，弹窗正好盖住新队形；点了「好」去看新的，自己排的 5 个就再也找不回来。
test("换成新的、点「好」看过、改过以后，照样能从「···」换回原来的；换回去的时候新的那一份（连同改过的）也留着", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  const first = await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  page.h.dispatch({ type: "ADD_FORMATION", payload: { formationId: "mine", name: "我排的", videoTime: 44,
    dancers: first.choreography.formations[0].dancers.map((dancer) => ({ ...dancer })), isAIGenerated: false, isManuallyEdited: true } });
  const before = kept(page.h.state);
  const menu = () => page.look().tree && find(page.look().tree, (node) => node.type === "ProjectOverflowMenu").props;
  assert.equal(menu().replacedCount, 0, "还没换过，菜单里没有这一项");
  const fresh = (await recogniseOnce(page, (state) => state.analysisPreview !== null)).analysisPreview;
  page.look().review.props.onApplyAnalysis();
  page.h.alerts.at(-1)[2].find((button) => button.text === "换成新的").onPress();
  // 点「好」（什么都不做），接着改一个新的队形。
  page.h.dispatch({ type: "RENAME_FORMATION", payload: { formationId: fresh.formations[0].formationId, name: "开场" } });
  const edited = kept(page.h.state);
  assert.equal(menu().replacedCount, before.formations.length);
  menu().onBringBackReplaced();
  assert.deepEqual([kept(page.h.state).formations, kept(page.h.state).transitions], [before.formations, before.transitions], "自己排的、改过的都回来了");
  assert.match(page.h.alerts.at(-1)[0], new RegExp(`已换回之前的 ${before.formations.length} 个队形`));
  assert.equal(menu().replacedCount, edited.formations.length);
  menu().onBringBackReplaced();
  assert.deepEqual(kept(page.h.state).formations, edited.formations, "再换回去：新的那一份连同改过的名字都在");

  // 上次换下来的还留着时又换一次：只留最近一份，问的时候说清楚。
  await recogniseOnce(page, (state) => state.analysisPreview !== null);
  page.look().review.props.onApplyAnalysis();
  assert.match(page.h.alerts.at(-1)[1], new RegExp(`随时能换回来。只留最近一份：上次换下来的 ${before.formations.length} 个就不留了。$`));
});

// 没有人自己排的、改过的队形时，不多说那半句。
test("换成新的：没动过的队形不报手动编辑数，仍说明移除人员的处理规则", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  const first = await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  const fresh = (await recogniseOnce(page, (state) => state.analysisPreview !== null)).analysisPreview;
  page.look().review.props.onApplyAnalysis();
  assert.equal(page.h.alerts.at(-1)[1],
    `现在的 ${first.choreography.formations.length} 个队形会全部换成新识别的 ${fresh.formations.length} 个。之前去掉的人可能会重新出现。换下来的会留着，随时能换回来。`);
});

test("上一次还没换上的新识别结果，下一次识别出结果时会被替换，在它上面确认过的找不回来", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  const waiting = (await recogniseOnce(page, (state) => state.analysisPreview !== null)).analysisPreview;
  // 在「新识别的」那一份上确认一个队形。
  const target = { source: "preview", processedAt: waiting.processedAt };
  const reviewed = waiting.formations.find((formation) => formation.needsReview) ?? waiting.formations[0];
  page.h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: reviewed.formationId, target });
  const worked = page.h.state.analysisPreview;
  assert.notEqual(worked, waiting, "the confirmation is stored in the waiting result");
  assert.ok(page.h.state.formationEditHistoryPast.some((step) => step.previewOnly), "and can be undone while that result is there");
  const mine = kept(page.h.state);

  const after = await recogniseOnce(page, (state) => state.analysisPreview !== null && state.analysisPreview !== worked &&
    state.activeAnalysisRequestId === null);
  assert.notEqual(after.analysisPreview.processedAt, worked.processedAt, "the waiting result was replaced by the newer one");
  assert.equal(after.formationEditHistoryPast.some((step) => step.previewOnly), false, "the steps done on it cannot be undone back");
  assert.equal([...after.formationEditHistoryPast, ...after.formationEditHistoryFuture].some((step) => step.analysisPreview === worked), false,
    "nothing in the undo history still holds it");
  assert.deepEqual({ ...kept(after), undoSteps: 0 }, { ...mine, undoSteps: 0 }, "the project's own formations are still untouched");
});

test("重新识别中途取消后，改动或撤销上次的预览都能接着点名，直到本次结果写入才清掉", async () => {
  const page = openProject({ native: fakeDetectionNative(), state: projectWith({ formations: 1 }) });
  const { h } = page;
  const waiting = (await recogniseOnce(page, (state) => state.analysisPreview !== null)).analysisPreview;
  const id = waiting.formations[0].formationId;
  const original = h.state.choreography.formations;
  await startNaming(page);
  const ticket = { requestId: h.state.activeAnalysisRequestId, sourceRevision: h.state.sourceRevision };
  await nameOnce(page, 0);
  await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === 1, "second naming");
  page.look().video.props.onPlaceNaming({ x: LANES[0] / 1920, y: 500 / 1080 });
  page.look().video.props.onCancelTargets();
  assert.match(h.alerts.at(-1)[1], /前面点完的 1 次会留着/);
  await page.answer(h.alerts.at(-1), "放弃点名");
  const review = await page.until((now) => now.review, "back to the previous preview");
  const saved = h.state.unfinishedNaming;
  assert.equal(saved.clicks.length, 1);
  assert.equal(h.state.analysisPreview, waiting);

  assert.equal(review.props.onSwapDancersInFormation(id, 1, 2), true);
  assert.notEqual(h.state.analysisPreview, waiting);
  assert.equal(h.state.unfinishedNaming, saved, "对调旧预览的两人，保留本次已点完的编号");
  assert.equal(page.look().review.props.onUndoSwap(), true);
  assert.equal(h.state.unfinishedNaming, saved);
  page.look().review.props.onRejectFormation(id);
  await page.answer(h.alerts.at(-1), "删掉这个队形");
  page.look();
  assert.equal(h.state.analysisPreview.formations.length, waiting.formations.length - 1);
  assert.equal(h.state.unfinishedNaming, saved);
  await page.answer(h.alerts.at(-1), "撤销");
  assert.equal(h.state.analysisPreview, waiting);
  assert.equal(h.state.unfinishedNaming, saved);

  const video = page.videoPage();
  assert.equal(video.props.savedNaming.rounds, 1);
  video.props.onStartAnalysis();
  await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === 1, "resume at the second naming");
  const resumed = h.state;
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...waiting }, ticket });
  assert.equal(h.state, resumed, "被取消的请求迟到也不动草稿");
  await nameOnce(page, 1);
  await nameOnce(page, 2);
  await page.until(() => h.state.analysisPreview !== waiting && h.state.activeAnalysisRequestId === null, "new preview");
  assert.deepEqual(h.state.analysisPreview.identity.clicks[0], saved.clicks[0]);
  assert.equal(h.state.unfinishedNaming, null);
  assert.equal(h.state.choreography.formations, original);
});

function manualFormation(id, time) {
  return { formationId: id, name: `Manual ${id}`, videoTime: time, dancers: [{ id: 1, name: "One", x: 20, y: 80 }],
    isAIGenerated: false, isManuallyEdited: true };
}
/** 一份还没换上的新识别结果（ids 为空：没识别出队形）。 */
function waitingResult(ids) {
  const formation = (id, time) => ({ formationId: id, name: `队形 ${id.slice(-1)} · 一排`, videoTime: time, needsReview: true,
    dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isAIGenerated: true, isManuallyEdited: false });
  return {
    applicationStatus: "preview", processedAt: "2026-12-20T00:00:00.000Z", expectedPeople: 1, frames: [],
    targetCoverage: { totalFrameCount: 30, usableFrameCount: 30 },
    formations: ids.map((id, index) => formation(id, 5 + index * 10)),
    segments: ids.map((id, index) => ({ linkedFormationId: id, startTime: 3 + index * 10, endTime: 8 + index * 10 })),
    formationTransitions: [],
  };
}
function projectWith({ formations = 0, recognised = false, waiting = null } = {}) {
  const base = harness().state;
  return { ...base, videoStatus: "loaded", videoInfo: VIDEO,
    choreography: { ...base.choreography, formations: Array.from({ length: formations }, (_, index) => manualFormation(`manual-${index + 1}`, 2 + index * 10)) },
    // recognised：项目识别过，已经换上的那一份结果。
    autoAnalysis: recognised ? { ...waitingResult([]), applicationStatus: "applied", processedAt: "2026-12-01T00:00:00.000Z" } : null,
    analysisPreview: waiting, reviewSource: waiting ? "preview" : "current" };
}

/** 三个实测框，数组是按位置排列的编号。重跑后同一个人可以被点成不同的号。 */
function recognisedRoster(order = [1, 2, 3], uri = VIDEO.uri) {
  const run = waitingResult(["auto-form-1", "auto-form-2"]);
  run.expectedPeople = order.length;
  run.identity = { method: "anchored-offline-colour-v1", detectionSource: "native" };
  run.nativeDiagnostics = { inputUri: uri, source: "native" };
  run.frames = [0, 1, 2].map(timestamp => ({ timestamp, imageSize: { width: 800, height: 500 }, needsReview: false,
    persons: order.map((targetDancerId, i) => ({
      targetDancerId, trackingState: "tracked", confidence: 0.95, identityConfidence: 1, needsReview: false,
      bbox: { x1: 30 + i * 200, y1: 10, x2: 120 + i * 200, y2: 400 },
    })),
  }));
  for (const [index, card] of run.formations.entries()) {
    card.dancers = order.map((id, i) => ({ id, name: String(id), x: 20 + i * 25, y: 50 + index }));
    card.rawDancers = card.dancers.map(d => ({ ...d, x: d.x + 1 }));
    run.segments[index].dancers = card.dancers;
  }
  return run;
}

function readyRoster() {
  const h = harness(projectWith());
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: recognisedRoster() });
  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "林" } });
  h.dispatch({ type: "SET_DANCER_COLOR", payload: { dancerId: 1, color: "#336699" } });
  const { refitWithVacancies } = h.load("src/cv/vacatedSpots.ts");
  h.dispatch({ type: "REFIT_FORMATIONS", payload: refitWithVacancies(h.state.choreography.formations, "auto-form-1", "all", { kind: "remove", ids: [3] }) });
  return h;
}

test("同片改号按可靠的身份对应带回姓名颜色和整舞删除，不改预览和旧稿，撤销重做一致", () => {
  const h = readyRoster();
  const before = kept(h.state);
  const fresh = recognisedRoster([2, 3, 1]);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: fresh });
  const preview = structuredClone(fresh);
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fresh, expectedPreview: fresh, replaceExisting: true });
  const after = h.state;
  assert.deepEqual(fresh, preview);
  assert.deepEqual(after.replacedWork.formations, before.formations);
  for (const [index, f] of after.choreography.formations.entries()) {
    assert.deepEqual(f.dancers.map(d => [d.id, d.name, d.color, d.x]), [[2, "林", "#336699", 20], [3, "3", undefined, 45]]);
    for (const people of [f.rawDancers, after.autoAnalysis.formations[index].dancers, after.autoAnalysis.segments[index].dancers]) {
      assert.equal(people.find(d => d.id === 2).name, "林");
      assert.equal(people.find(d => d.id === 2).color, "#336699");
      assert.notEqual(people.find(d => d.id === 1)?.name, "林");
    }
    assert.ok(f.vacated?.before.some(d => d.id === 1));
  }
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(kept(h.state), before);
  assert.equal(h.state.analysisPreview, fresh);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.deepEqual(kept(h.state), kept(after));
});

test("同片单帧、补号和前后矛盾不按编号自动带回姓名或删人", () => {
  for (const mode of ["one", "guess", "conflict", "duplicate", "other-source"]) {
    const h = readyRoster();
    const fresh = recognisedRoster();
    if (mode === "one") fresh.frames.splice(1);
    if (mode === "guess") for (const frame of fresh.frames) for (const p of frame.persons) p.identityConfidence = 0.6;
    if (mode === "conflict") {
      fresh.frames[2].persons[0].targetDancerId = 3;
      fresh.frames[2].persons[2].targetDancerId = 1;
    }
    if (mode === "duplicate") for (const frame of fresh.frames) frame.persons[2].bbox = frame.persons[0].bbox;
    if (mode === "other-source") fresh.nativeDiagnostics.inputUri = "file:///different.mov";
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: fresh });
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fresh, expectedPreview: fresh, replaceExisting: true });
    assert.deepEqual(h.state.choreography.formations, fresh.formations, mode);
  }
});

test("重新关联或纯手工转识别，只有明确按同号沿用才传姓名颜色和删人", async () => {
  for (const manual of [false, true]) for (const explicit of [false, true]) {
    const h = readyRoster();
    const uri = "file:///new.mov";
    h.dispatch({ type: "RELINK_VIDEO", payload: { ...VIDEO, uri } });
    if (manual) h.dispatch({ type: "REPLACE_VIDEO", payload: { ...VIDEO, uri } });
    const fresh = recognisedRoster([1, 2, 3], uri);
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: fresh });
    const page = openProject({ native: fakeDetectionNative(), state: h.state });
    page.look().review.props.onApplyAnalysis();
    const ask = page.h.alerts.at(-1);
    assert.match(ask[1], /默认不沿用.*按同号沿用/);
    assert.doesNotMatch(ask[1], /new\.mov|dance\.mov/);
    await page.answer(ask, explicit ? "按同号沿用" : "换成新的");
    const people = page.h.state.choreography.formations[0].dancers;
    assert.equal(people[0].name, explicit ? "林" : "1");
    assert.equal(people[0].color, explicit ? "#336699" : undefined);
    assert.equal(people.some(d => d.id === 3), !explicit);
  }
});

test("同片只从部分队形删人不扩大为整舞删除，不覆盖新预览独立的姓名颜色", () => {
  const h = readyRoster();
  const first = h.state.choreography.formations[0];
  h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: [{
    formationId: first.formationId, dancers: first.dancers.filter(d => d.id !== 2),
  }] } });
  const fresh = recognisedRoster();
  fresh.formations[0].dancers[0].name = "预览甲";
  fresh.formations[0].dancers[0].color = "#75BBAE";
  fresh.formations[1].dancers[0].name = "预览乙";
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: fresh });
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fresh, expectedPreview: fresh, replaceExisting: true });
  const cards = h.state.choreography.formations;
  assert.deepEqual(cards.map(f => f.dancers[0].name), ["预览甲", "预览乙"]);
  assert.equal(cards[0].dancers[0].color, "#75BBAE");
  for (const f of cards) assert.deepEqual(f.dancers.map(d => d.id), [1, 2]);
});

test("纯手工转识别必须明确指定同号，撤销带回原来的手工队形", async () => {
  for (const explicit of [false, true]) {
    const state = projectWith({ formations: 1, waiting: recognisedRoster() });
    const page = openProject({ state });
    page.look().review.props.onEditFormation("auto-form-1");
    const ask = page.h.alerts.at(-1);
    assert.match(ask[1], /默认不沿用.*按同号沿用/);
    await page.answer(ask, explicit ? "按同号沿用" : "换成新的并编辑");
    assert.equal(page.h.state.choreography.formations[0].dancers[0].name, explicit ? "One" : "1");
    page.h.dispatch({type: "UNDO_FORMATION_EDIT"});
    assert.deepEqual(page.h.state.choreography.formations, state.choreography.formations);
  }
});

test("指定同号的弹框过期后不采用新改的名单，不打开别的作品", async () => {
  for (const edit of [false, true]) {
    const state = projectWith({ formations: 1, waiting: recognisedRoster() });
    const page = openProject({ state, native: fakeDetectionNative() });
    if (edit) page.look().review.props.onEditFormation("auto-form-1");
    else page.look().review.props.onApplyAnalysis();
    const ask = page.h.alerts.at(-1);
    page.h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "换人" } });
    page.look();
    const changed = page.h.state;
    await page.answer(ask, "按同号沿用");
    assert.equal(page.h.state, changed);
    assert.equal(page.h.routes.length, 0);
  }
});

test("预览点编辑也不按同号猜人，用户可明确指定同号沿用", async () => {
  const fresh = waitingResult(["auto-form-1"]);
  fresh.segments[0].dancers = fresh.formations[0].dancers;
  const page = openProject({ state: projectWith({ formations: 1, recognised: true, waiting: fresh }) });
  page.h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "小林" } });
  page.look().review.props.onEditFormation(fresh.formations[0].formationId);
  const ask = page.h.alerts.at(-1);
  assert.equal(ask[0], "先换成新的队形，再编辑");
  assert.match(ask[1], /默认不沿用.*按同号沿用/);
  assert.equal(fresh.formations[0].dancers[0].name, "1");
  await page.answer(ask, "按同号沿用");
  assert.equal(page.h.state.choreography.formations[0].dancers[0].name, "小林");
});

test("采用旧档时同号不等于同人，指定同号只沿用有效名字且不写入问号", () => {
  for (const mode of ["unknown", "explicit", "changed"]) {
    const state = projectWith({ formations: 2, recognised: true });
    const person = { id: 1, name: "1", x: 50, y: 50 };
    state.choreography.formations[0].dancers = [person, { ...person, id: 2, name: "旧占位", unidentified: true }];
    state.choreography.formations[1].dancers = [{ ...person, name: " 小夏 " }];
    const h = harness(state);
    if (mode === "changed") h.dispatch({ type: "REPLACE_VIDEO", payload: { ...VIDEO, uri: "file:///other.mov" } });
    const fresh = waitingResult(["auto-form-1", "auto-form-2"]);
    for (const [index, item] of fresh.formations.entries()) {
      item.dancers.push({ ...person, id: 2, name: "2" }, { ...person, id: -1, name: "?", unidentified: true });
      item.rawDancers = item.dancers;
      fresh.segments[index].dancers = item.dancers;
    }
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: fresh });
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, expectedPreview: h.state.analysisPreview, replaceExisting: true, carryByNumber: mode === "explicit" });
    for (const f of h.state.choreography.formations) {
      for (const people of [f.dancers, f.rawDancers]) assert.deepEqual(people.map(d => d.name), [mode === "explicit" ? "小夏" : "1", "2", "?"]);
    }
  }
});

test("有还没换上的结果时点「重新识别」：先问清楚会丢什么；「先不识别」什么都不发生，连点只问一次，答「重新识别」才开始", async () => {
  const runs = [];
  const state = projectWith({ formations: 2, waiting: waitingResult(["auto-form-1", "auto-form-2"]) });
  const page = openProject({ state, analysis: { run: async (...args) => { runs.push(args); } } });
  // 连点两下落在同一个按钮上。
  const button = page.videoPage();
  button.props.onStartAnalysis();
  button.props.onStartAnalysis();
  await settle();
  assert.equal(runs.length, 0, "the run must not start before the answer");
  assert.equal(page.questions().length, 1, "two taps ask once");
  const [, message, buttons] = page.questions()[0];
  assert.match(message, /上一次新识别的结果还没换上/);
  assert.match(message, /重新识别出结果后会替换它/);
  assert.match(message, /找不回来/);
  assert.match(message, /现在的 2 个队形不受影响/);
  assert.deepEqual(buttons.map((button) => button.text), ["先不识别", "重新识别"]);

  await page.answer(page.questions()[0], "先不识别");
  assert.equal(runs.length, 0);
  assert.equal(page.h.state.analysisPreview, state.analysisPreview, "the waiting result is still there");
  assert.ok(page.look().video, "still on the 视频与识别 page");

  page.look().video.props.onStartAnalysis();
  await settle();
  assert.equal(page.questions().length, 2, "it asks again the next time");
  await page.answer(page.questions()[1], "重新识别");
  assert.equal(runs.length, 1, "one run after one yes");
  assert.equal(runs[0][0], VIDEO);
});

test("检查页「上次识别未完成」旁的「重新识别」也走同一句问话", async () => {
  let retries = 0;
  let observed = null;
  const state = projectWith({ formations: 1, waiting: waitingResult(["auto-form-1"]) });
  const page = openProject({ state, editor: { isPlaying: true, currentTime: 13 },
    analysis: { error: "识别被打断了", retry: async () => { retries += 1; observed = { ...page.h.editor }; } } });
  page.look().review.props.onRetryAnalysis();
  await settle();
  assert.equal(retries, 0);
  assert.equal(page.questions().length, 1);
  assert.match(page.questions()[0][1], /现在的 1 个队形不受影响/);
  await page.answer(page.questions()[0], "重新识别");
  assert.equal(retries, 1);
  assert.deepEqual([observed.isPlaying, observed.currentTime], [false, 0], "the retry still pauses and rewinds first");
});

test("没有东西会丢时不问：新项目、自己摆的队形、识别过但没有等着换的结果、上一次没识别出队形，点了直接开始", async () => {
  for (const [what, state] of [
    ["a new project", projectWith()],
    ["formations made by hand", projectWith({ formations: 2 })],
    ["a recognised project with no waiting result", projectWith({ formations: 2, recognised: true })],
    ["a waiting result without formations", projectWith({ formations: 2, recognised: true, waiting: waitingResult([]) })],
  ]) {
    const runs = [];
    const page = openProject({ state, analysis: { run: async (...args) => { runs.push(args); } } });
    page.videoPage().props.onStartAnalysis();
    await settle();
    assert.equal(page.h.alerts.length, 0, `${what}: no question`);
    assert.equal(runs.length, 1, `${what}: starts at once`);
  }
});

/** 页面交给视频页的两样东西，和真的视频页拿到以后画出来的按钮与文字。 */
function videoPageOf(state) {
  const { recognisedBefore, existingWorkNote: note } = openProject({ state }).videoPage().props;
  // 另开一个 harness 画真的视频页：同一个 harness 里换组件画，hook 的格子会串。
  const h = harness(state);
  const tree = h.render(h.load("src/components/workflow/VideoStep.tsx").default, {
    analysisError: null, calibrationMode: false, calibrationPoints: [], onStartAnalysis() {}, onCreateManually() {}, onRelinkVideo() {},
    onToggleCalibration() {}, onClearCalibration() {}, onCalibrationPoint() {}, recognisedBefore, existingWorkNote: note,
  });
  return { note, text: renderedText(tree), start: labelled(tree, "开始识别"), again: labelled(tree, "重新识别") };
}

test("识别过的项目，视频页的按钮写「重新识别」；已有队形时旁边说清它们会怎样；新项目还是「开始识别」", () => {
  const aside = "现在的 2 个队形不会动。新识别的结果先放在一边，对比后点「换成新的」才会替换。";
  const fresh = videoPageOf(projectWith());
  assert.equal(fresh.note, undefined);
  assert.ok(fresh.start && !fresh.again, "a new project starts recognition");
  assert.doesNotMatch(fresh.text, /现在的|重新识别/);

  const finished = videoPageOf(projectWith({ formations: 2, recognised: true }));
  assert.equal(finished.note, aside);
  assert.ok(finished.again && !finished.start, "a project that was recognised before recognises again");
  assert.equal(renderedText(finished.again).trim(), "重新识别");
  assert.ok(finished.text.includes(finished.note), "the sentence is on the page");

  // 自己摆的队形、没识别过：这是第一次识别，按钮不说「重新」，但队形会怎样照样要说。
  const manual = videoPageOf(projectWith({ formations: 2 }));
  assert.equal(manual.note, aside);
  assert.ok(manual.start && !manual.again && manual.text.includes(manual.note));

  const pending = videoPageOf(projectWith({ formations: 2, recognised: true, waiting: waitingResult(["auto-form-1"]) }));
  assert.equal(pending.note, "现在的 2 个队形不会动。上一次新识别的结果还没换上，重新识别出结果后会替换它。");
  assert.ok(pending.again && pending.text.includes(pending.note));

  // 上一次没识别出队形（项目里也没有队形）：再识别出来的队形直接就是作品，见下一条。
  const empty = videoPageOf(projectWith({ waiting: waitingResult([]) }));
  assert.equal(empty.note, "项目里还没有队形，识别出的队形会直接用上。");
  assert.ok(empty.again && !empty.start);
});

test("项目里没有队形时，识别出的队形直接用上（和页面上那句话说的一样）", () => {
  const h = harness(projectWith({ waiting: waitingResult([]) }));
  h.load("src/screens/GuidedProjectEditor.tsx");
  const result = waitingResult(["auto-form-1", "auto-form-2"]);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: result });
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: h.state.analysisPreview, expectedPreview: h.state.analysisPreview });
  assert.equal(h.state.choreography.formations.length, 2);
  assert.equal(h.state.analysisPreview, null);
  assert.equal(h.state.autoAnalysis.applicationStatus, "applied");
});

// 盲审第十轮 1.18：转完圈直接换了页，没说识别成功了。自动打开的一览带着 done，那一页说一句「识别好了」（formationSyncScreen.test.mjs）；
// 再识别一次停在检查编号页等着换，不打开一览，也就没有这一句。
test("第一次识别完自动打开一览，并告诉那一页是刚识别完的；再识别一次不会再打开它", async () => {
  const page = openProject({ native: fakeDetectionNative() });
  await recogniseOnce(page, (state) => state.choreography.formations.length > 0);
  page.look();
  const opened = [{ pathname: "/formation-sync", params: { tab: "overview", entry: "auto", done: "1" } }];
  assert.deepEqual(page.h.routes, opened);
  await recogniseOnce(page, (state) => state.analysisPreview !== null);
  page.look();
  assert.deepEqual(page.h.routes, opened);
});

// 2026-12-24 盲审第三轮 1.8：点名点到一半，点「换一个时刻」，已经点好的人直接没了，不问也回不去。
test("点名页换一个时刻：这一刻点过人就先问一句，留下则一个都不丢；还没点过直接换", async () => {
  const changed = [];
  const naming = (extra) => ({ expectedPeople: 4, anchorIndex: 1, anchorCount: 3, time: 20, imageUri: null, imageSize: { width: 1920, height: 1080 },
    boxes: [], points: [undefined, undefined, undefined, undefined], activeDancer: 1, problems: [null, null, null, null], hints: [],
    canChangeAnchor: true, reference: null, ...extra });
  const analysis = { status: "idle", anchorNaming: naming({ canUndo: false }), changeAnchor: () => changed.push("changed") };
  const page = openProject({ analysis });
  const asked = () => page.h.alerts.filter((alert) => alert[0] === "换一个时刻？");

  // 还没点过人：不问，直接换。
  page.look().video.props.onChangeAnchor();
  await settle();
  assert.deepEqual([asked().length, changed.length], [0, 1]);

  // 点了 2 个人以后：先问。答「留在这一刻」就什么都不动。
  page.h.controllers.anchorNaming = naming({ points: [{ x: 0.2, y: 0.5 }, { x: 0.4, y: 0.5 }, undefined, undefined], canUndo: true });
  page.look().video.props.onChangeAnchor();
  await settle();
  assert.equal(asked().length, 1, "asks before dropping the marks");
  assert.match(asked()[0][1], /已经点好的人不会带到新的时刻/);
  assert.equal(changed.length, 1, "nothing happens until the question is answered");
  asked()[0][2].find((button) => button.text === "留在这一刻").onPress();
  await settle();
  assert.equal(changed.length, 1, "staying keeps the moment and the marks");

  // 再点一次，答「换一个时刻」才换。
  page.look().video.props.onChangeAnchor();
  await settle();
  asked().at(-1)[2].find((button) => button.text === "换一个时刻").onPress();
  await settle();
  assert.equal(changed.length, 2);

  // 回上一个时刻看到的那一页（盲审第十轮 1.10）：没有能撤销的一步，点过的人一样会没，照样先问；
  // 是第一次的话，后面照着它点过的几次也要重来，说出来。
  page.h.controllers.anchorNaming = naming({ points: Array(4).fill({ x: 0.2, y: 0.5 }), canUndo: false });
  page.look().video.props.onChangeAnchor();
  await settle();
  assert.equal(asked().length, 3);
  asked()[2][2].find((button) => button.text === "留在这一刻").onPress();
  await settle();
  page.h.controllers.anchorNaming = naming({ anchorIndex: 0, autoNumbered: true, points: Array(4).fill({ x: 0.2, y: 0.5 }), canUndo: false, leadsLater: true });
  page.look().video.props.onChangeAnchor();
  await settle();
  assert.match(asked()[3][1], /后面点过的几次是照着这一张认人的，也要重新点/);
  assert.equal(changed.length, 2, "nothing changes until the question is answered");

  // 补点名（检查页上的那一种）没有这个按钮，照旧。
  page.h.controllers.anchorNaming = naming({ repair: { time: 20 }, canUndo: true });
  const repair = page.look();
  assert.equal(find(repair.tree, (node) => node.props?.onChangeAnchor)?.props.onChangeAnchor, undefined);
});

