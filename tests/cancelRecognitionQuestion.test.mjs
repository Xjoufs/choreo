// 「放弃这次识别？」不能比它问的那次识别活得久（2026-12 盲审 2.9）：
// 问的时候识别还在跑。跑完弹「几位舞者？」时两个框叠在一起；连点两下「取消识别」会排出第二个一样的框，
// 第一个答完它还盖在上面；框里的「已完成 17%」开着的时候就过期了。
// 系统框在 iPhone 上没法从代码里收掉，所以这里守的是：一次只问一个、人数卡等它答完、过期的回答不动任何东西。
// 跑真实的页面、「正在识别」页、确认框排队和 reducer；能跑真实识别 hook 的地方也用真的。
import assert from "node:assert/strict";
import test from "node:test";
import { fakeDetectionNative } from "./support/fakeDetectionNative.mjs";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const VIDEO = { uri: "file:///dance.mov", duration: 45 };
// confirmAsync 在确认框关掉后隔一拍（setTimeout 0）才交还结果。
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);

/** 页面和「正在识别」页都是真的。realHook：识别 hook 也用真的（配假的原生检测）；否则用 analysis 给的替身。 */
function openProject({ native, state, analysis, projectActions } = {}) {
  const holder = {};
  const base = harness().state;
  const h = harness(state ?? { ...base, videoStatus: "loaded", videoInfo: VIDEO }, {
    platform: "ios",
    analysis,
    projectActions: { confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {}, ...projectActions },
    stubs: {
      AnalysisStep: { __esModule: true, get default() { return holder.AnalysisStep; } },
      ...(native ? {
        "expo-modules-core": { requireNativeModule: () => native },
        useAutoFormationAnalysis: { get useAutoFormationAnalysis() { return holder.hook; } },
      } : {}),
    },
  });
  holder.AnalysisStep = h.load("src/components/workflow/AnalysisStep.tsx").default;
  if (native) holder.hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const look = () => h.render(screen);
  const until = async (probe, what) => {
    for (let i = 0; i < 600; i += 1) {
      const value = probe(look());
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`never happened: ${what}`);
  };
  /** 眼下开着的「放弃这次识别？」和它的两个按钮。 */
  const questions = () => h.alerts.filter((alert) => alert[0] === "放弃这次识别？" || alert[0] === "现在离开？");
  const answer = async (question, text) => {
    question[2].find((button) => button.text === text).onPress();
    await settle();
  };
  return { h, look, until, questions, answer };
}

/** 开始识别，停在逐帧找人（检测挂着）。测试结束时把挂着的检测放掉，hook 读进度的定时器才会停。 */
async function startDetecting(t, native, state) {
  t.after(() => native.release?.());
  const page = openProject({ native, state });
  find(page.look(), (node) => node.type === "VideoStep").props.onStartAnalysis();
  await page.until((tree) => labelled(tree, "取消识别"), "the recognition page");
  return page;
}

test("问「放弃这次识别？」时识别跑完了：人数卡等这个问题答完才出，点「继续识别」后接着问人数", async (t) => {
  const native = fakeDetectionNative({ hold: true });
  const page = await startDetecting(t, native);
  labelled(page.look(), "取消识别").props.onPress();
  assert.equal(page.questions().length, 1);
  native.release();
  await page.until(() => waitingForCount(page), "the count to be asked");
  const behind = page.look();
  assert.equal(labelled(behind, "开始点名"), null, "the dancer-count sheet must not open on top of the question");
  assert.equal(page.h.alerts.length, 1, "one question on screen, nothing stacked on it");

  await page.answer(page.questions()[0], "继续识别");
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet after the answer");
  assert.ok(page.h.state.activeAnalysisRequestId, "the recognition carries on");
  assert.equal(native.cancelCalls, 0);
  labelled(page.look(), "取消").props.onPress();
});

/** 逐帧找人跑完、hook 在等人数了：「正在识别」页不再写「正在逐帧找人」，或者人数卡已经出来。 */
function waitingForCount(page) {
  const tree = page.look();
  return Boolean(find(tree, (node) => node.props?.accessibilityRole === "progressbar" && ["识别进行中", "逐帧找人已经做完，等你填有几位舞者。"].includes(node.props?.accessibilityLabel))) ||
    Boolean(labelled(tree, "开始点名"));
}

// 主人 2026-12-25（盲审第五轮 2.8）：识别完弹出「几位舞者？」时点「取消」，刚等完的识别整个作废、被送回第 1 步，没有一句说明。
// 取消只把卡片收起：这次识别还等着，「正在识别」页上能再打开接着填；真要放弃，走「取消识别」。
test("「几位舞者？」点取消：只收起卡片，识别留着；再打开填上人数就接着点名", async (t) => {
  const native = fakeDetectionNative();
  const page = await startDetecting(t, native);
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet");
  const request = page.h.state.activeAnalysisRequestId;
  assert.ok(request);
  assert.equal(labelled(page.look(), "填舞者人数"), null, "卡片开着的时候后面不用再放一个入口");
  // 盲审第六轮 4.19：卡片后面的页面还写着「正在识别」「识别进行中」「请留在这个页面」，其实什么都没在跑，只是在等用户。
  const texts = (tree) => { const out = []; find(tree, (node) => { if (typeof node.props?.children === "string") out.push(node.props.children); return false; }); return out; };
  const behind = texts(page.look());
  assert.ok(behind.includes("等你填舞者人数"), behind.join(" | "));
  assert.ok(!behind.some((line) => /正在识别|识别进行中|请留在这个页面/.test(line)), behind.join(" | "));
  assert.equal(find(page.look(), (node) => node.type === "ActivityIndicator"), null, "没有东西在跑，不转圈");
  // 进度那一条的读屏名字里不带「舞者人数」四个字：人数框就叫「舞者人数」，两样东西不叫一个名（走查工具按名字找框时也会找到两个）。
  assert.equal(find(page.look(), (node) => node.props?.accessibilityRole === "progressbar").props.accessibilityLabel, "逐帧找人已经做完，等你填有几位舞者。");

  labelled(page.look(), "取消").props.onPress();
  const closed = page.look();
  assert.equal(labelled(closed, "开始点名"), null, "卡片收起了");
  assert.equal(page.h.state.activeAnalysisRequestId, request, "这次识别没有被放弃");
  assert.equal(find(closed, (node) => node.type === "VideoStep"), null, "没有被送回视频页");
  assert.equal(native.cancelCalls, 0);
  assert.ok(find(closed, (node) => typeof node.props?.children === "string" && /逐帧找人已经做完/.test(node.props.children)), "页面上说清楚停在哪");
  assert.ok(texts(closed).includes("等你填舞者人数") && !texts(closed).some((line) => /正在识别|请留在这个页面/.test(line)), texts(closed).join(" | "));

  labelled(closed, "填舞者人数").props.onPress();
  await page.until((tree) => labelled(tree, "开始点名"), "the sheet again");
  labelled(page.look(), "开始点名").props.onPress();
  await page.until((tree) => !labelled(tree, "开始点名") && !labelled(tree, "填舞者人数"), "the run to move on to naming");
  assert.equal(page.h.state.activeAnalysisRequestId, request, "接着同一次识别往下走，没有重新逐帧找人");

  // 收尾：放弃这次识别。
  page.h.dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: request });
});

test("「几位舞者？」收起以后点「取消识别」：问的那句说清逐帧找人的结果还留着；放弃后回到视频页", async (t) => {
  const native = fakeDetectionNative();
  const page = await startDetecting(t, native);
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet");
  labelled(page.look(), "取消").props.onPress();
  labelled(page.look(), "取消识别").props.onPress();
  const [question] = page.questions();
  assert.ok(question);
  assert.doesNotMatch(question[1], /从头再来/, "逐帧找人已经做完，不是从头再来");
  assert.match(question[1], /不用重新等/);
  await page.answer(question, "放弃识别");
  const after = page.look();
  assert.equal(page.h.state.activeAnalysisRequestId, null);
  assert.ok(find(after, (node) => node.type === "VideoStep"), "back on the video page");
  assert.equal(labelled(after, "开始点名"), null);
});

test("问的时候识别跑完了，点「放弃识别」：这一次识别被放弃，一下就够，人数卡不再出来", async (t) => {
  const native = fakeDetectionNative({ hold: true });
  const page = await startDetecting(t, native);
  labelled(page.look(), "取消识别").props.onPress();
  native.release();
  await page.until(() => waitingForCount(page), "the count to be asked");
  await page.answer(page.questions()[0], "放弃识别");
  const after = page.look();
  assert.equal(page.h.state.activeAnalysisRequestId, null, "the recognition the question was about is abandoned");
  assert.equal(labelled(after, "开始点名"), null, "no dancer-count sheet for an abandoned recognition");
  assert.ok(find(after, (node) => node.type === "VideoStep"), "back on the video page");
  assert.equal(page.h.alerts.length, 1, "no second question to tap away");
});

test("连点两下「取消识别」只问一次：答完第一个，后面没有第二个一样的框", async (t) => {
  const native = fakeDetectionNative({ hold: true });
  const page = await startDetecting(t, native);
  labelled(page.look(), "取消识别").props.onPress();
  labelled(page.look(), "取消识别").props.onPress();
  assert.equal(page.questions().length, 1, "the same question is not queued behind itself");
  await page.answer(page.questions()[0], "放弃识别");
  page.look();
  await settle();
  assert.equal(page.questions().length, 1, "nothing pops up after the answer");
  assert.equal(page.h.state.activeAnalysisRequestId, null);
  assert.ok(native.cancelCalls >= 1, "the native detection is told to stop");
});

test("框里不写会过期的百分比", async (t) => {
  const native = fakeDetectionNative({ hold: true });
  const page = await startDetecting(t, native);
  // 进度每半秒读一次：等页面上出现百分比再点取消。
  await page.until((tree) => find(tree, (node) => node.props?.accessibilityRole === "progressbar" && /\d+%/.test(node.props.accessibilityLabel ?? "")), "a percentage on the page");
  labelled(page.look(), "取消识别").props.onPress();
  const [question] = page.questions();
  assert.doesNotMatch(question[1], /\d/, "the box stays open while detection runs on, so a number in it is stale at once");
  assert.match(question[1], /从头再来/, "it still says what cancelling costs");
  await page.answer(question, "放弃识别");
});

/** 识别 hook 的替身：只记 cancel 被叫了几次。作品里记着正在跑的那次识别的请求号。 */
function runningPage(stage, analysis = {}) {
  const calls = { cancel: 0 };
  const base = harness().state;
  const page = openProject({
    state: { ...base, videoStatus: "loaded", videoInfo: VIDEO, activeAnalysisRequestId: "run-1" },
    analysis: { status: "running", stage, progress: null, cancel() { calls.cancel += 1; }, ...analysis },
  });
  return { ...page, calls };
}

test("问的时候识别出了结果：回答「放弃识别」什么都不动，结果还在", async () => {
  const page = runningPage("identifying");
  labelled(page.look(), "取消识别").props.onPress();
  const [question] = page.questions();
  assert.ok(question);
  assert.match(question[1], /已经点好的编号不会保留/, "after naming, the box says what is lost");
  // 识别做完：结果写进作品（第一次识别直接成为作品），请求号清掉。
  const run = { engine: "coreml", platform: "ios", model: "m", sampleFps: 2, expectedPeople: 1, processedAt: "2026-12-24T00:00:00Z",
    applicationStatus: "preview", targetPoints: [], targetCoverage: { totalFrameCount: 1, usableFrameCount: 1 }, frames: [], segments: [],
    formations: [{ formationId: "auto-1", name: "队形 1", videoTime: 1, dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isAIGenerated: true }],
    formationTransitions: [] };
  page.h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: run, ticket: { sourceRevision: page.h.state.sourceRevision, requestId: "run-1" } });
  page.h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: run, sourceRevision: page.h.state.sourceRevision, expectedPreview: run });
  page.h.controllers.status = "success";
  page.look();
  const before = page.h.state;
  await page.answer(question, "放弃识别");
  page.look();
  assert.equal(page.calls.cancel, 0, "the recognition it asked about is over: the late answer must not cancel anything");
  assert.equal(page.h.state, before, "nothing in the project changes");
  assert.equal(page.h.state.choreography.formations.length, 1, "the result is still there");
});

// 主人 2026-12-25（盲审第七轮 1.4）：点完的每一次都存着，问的时候就不能再说「不会保留」。
test("点完过几次点名：取消识别、离开时都说会留着；复核页补的那一次没有存，照旧说不会", async () => {
  const cancelling = runningPage("checking", { savedNamings: 2 });
  labelled(cancelling.look(), "取消识别").props.onPress();
  assert.equal(cancelling.questions()[0][1], "已经点完的 2 次点名会留着，回到视频页可以接着做。");

  const leaving = runningPage("checking", { savedNamings: 2 });
  void labelled(leaving.look(), "返回首页").props.onPress();
  assert.equal(leaving.questions()[0][0], "现在离开？", "not 「放弃」: the text below says the rounds are kept");
  assert.ok(leaving.questions()[0][2].some((button) => button.text === "离开"));
  assert.equal(leaving.questions()[0][1], "现在离开会中止识别。已经点完的 2 次点名会留着，下次打开可以接着做。");

  // 停在点名页：正在点的这一次不留，说出来；这一次还没点就不问，直接走（盲审第七轮 1.4）。
  const naming = { anchorNaming: { points: [] }, hasDetectionCache: true, savedNamings: 2, namingIndex: 3 };
  const marking = runningPage("preparing", { ...naming, namingHistoryLength: 1 });
  void labelled(marking.look(), "返回首页").props.onPress();
  assert.equal(marking.questions()[0][1], "前面点完的 2 次点名会留着，下次打开接着点；这一次点的不留。");
  const untouched = runningPage("preparing", { ...naming, namingHistoryLength: 0 });
  void labelled(untouched.look(), "返回首页").props.onPress();
  await settle();
  assert.deepEqual(untouched.questions(), []);

  // 回上一个时刻（盲审第十轮 1.10）：回来看一眼、别的也没点到一半，走了什么都不丢；改了，或者后面那次点到一半，才问。
  const stepped = (page, history) => runningPage("preparing", { hasDetectionCache: true, savedNamings: 2, namingIndex: 1, namingHistoryLength: history,
    anchorNaming: { points: [{ x: .1, y: .5 }], ...page } });
  const looking = stepped({ allSaved: true }, 0);
  void labelled(looking.look(), "返回首页").props.onPress();
  await settle();
  assert.deepEqual(looking.questions(), []);
  for (const [page, history] of [[{ allSaved: true }, 1], [{ allSaved: false, autoNumbered: true }, 0]]) {
    const changed = stepped(page, history);
    void labelled(changed.look(), "返回首页").props.onPress();
    assert.equal(changed.questions()[0][1], "点完的 2 次点名会留着，下次打开接着点；刚改的、点到一半的不留。");
  }

  const none = runningPage("preparing");
  void labelled(none.look(), "返回首页").props.onPress();
  assert.match(none.questions()[0][1], /已经点好的编号不会保留/);
});

test("问的时候换成了另一次识别：过期的「放弃识别」不会取消新的这一次", async () => {
  const page = runningPage("preparing");
  labelled(page.look(), "取消识别").props.onPress();
  const [question] = page.questions();
  page.h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { sourceRevision: page.h.state.sourceRevision, requestId: "run-2" } });
  page.look();
  await page.answer(question, "放弃识别");
  assert.equal(page.calls.cancel, 0);
  assert.equal(page.h.state.activeAnalysisRequestId, "run-2");
});

test("识别还是问的那一次：回答「放弃识别」就取消，回答「继续识别」不动", async () => {
  for (const [text, cancelled] of [["继续识别", 0], ["放弃识别", 1]]) {
    const page = runningPage("detecting");
    labelled(page.look(), "取消识别").props.onPress();
    await page.answer(page.questions()[0], text);
    assert.equal(page.calls.cancel, cancelled, text);
  }
});

test("确认框：正在显示的同一个问题不再排第二个，一次回答交给所有在等的人；答完以后再问是新的一次", async () => {
  const h = harness();
  const { confirmAsync } = h.load("src/utils/confirm.ts");
  const options = { title: "放弃这次识别？", message: "正在逐帧找人", confirmText: "放弃识别", cancelText: "继续识别" };
  const first = confirmAsync(options);
  const second = confirmAsync({ ...options });
  const other = confirmAsync({ ...options, message: "别的问题" });
  assert.equal(h.alerts.length, 1, "the question on screen absorbs the identical one");
  h.alerts[0][2][1].onPress();
  // 没合并的话第二个要等它自己的框被点：这里不干等。
  const answers = await Promise.race([Promise.all([first, second]), new Promise((resolve) => setTimeout(() => resolve("the second is still waiting for its own box"), 50))]);
  assert.deepEqual(answers, [true, true]);
  await settle();
  assert.equal(h.alerts.length, 2, "a different question waits its turn");
  assert.equal(h.alerts[1][1], "别的问题");
  h.alerts[1][2][0].onPress();
  assert.equal(await other, false);
  const again = confirmAsync(options);
  assert.equal(h.alerts.length, 3, "after it was answered, asking again shows it again");
  h.alerts[2][2][0].onPress();
  assert.equal(await again, false);
});

test("左上角返回问「放弃这次识别？」时识别跑完了：人数卡同样等这个问题答完", async (t) => {
  const native = fakeDetectionNative({ hold: true });
  const page = await startDetecting(t, native);
  void labelled(page.look(), "返回首页").props.onPress();
  await page.until(() => page.questions().length === 1, "the leave question");
  native.release();
  await page.until(() => waitingForCount(page), "the count to be asked");
  assert.equal(labelled(page.look(), "开始点名"), null, "the dancer-count sheet must not open on top of the question");
  await page.answer(page.questions()[0], "继续识别");
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet after the answer");
  assert.deepEqual(page.h.routes, [], "staying means staying");
  labelled(page.look(), "取消").props.onPress();
});

// ---- 主人 2026-12-25：识别一做完就存项目 ----
// 找人的结果跟着作品留下来了，离开时的话也要跟着改：不丢东西就不问，问的时候只说真会丢的。

test("停在「几位舞者？」时离开：没有东西会丢，不问，直接回首页；作品带着「找完人了」的记号", async (t) => {
  const native = fakeDetectionNative();
  const page = await startDetecting(t, native);
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet");
  labelled(page.look(), "取消").props.onPress();
  labelled(page.look(), "返回首页").props.onPress();
  await settle();
  assert.deepEqual(page.questions(), [], "nothing is lost, so nothing is asked");
  assert.deepEqual(page.h.routes, ["/"]);
  assert.equal(page.h.state.videoInfo.scanned, true, "this is what gets the work saved and resumed");
  assert.equal(page.h.state.activeAnalysisRequestId, null, "the recognition does not go on behind the home page");
});

test("找完人后取消识别：视频页的按钮是「接着填人数」，点了直接问人数，不重新找人；框里说的按钮名和它一致", async (t) => {
  const native = fakeDetectionNative();
  const page = await startDetecting(t, native);
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet");
  labelled(page.look(), "取消").props.onPress();
  labelled(page.look(), "取消识别").props.onPress();
  assert.match(page.questions()[0][1], /再点「接着填人数」/);
  await page.answer(page.questions()[0], "放弃识别");
  const video = find(page.look(), (node) => node.type === "VideoStep");
  assert.equal(video.props.scanDone, true);
  assert.equal(video.props.recognisedBefore, false);
  const scans = native.detectCalls;
  video.props.onStartAnalysis();
  await page.until((tree) => labelled(tree, "开始点名"), "the dancer-count sheet, at once");
  assert.equal(scans, 1);
  assert.equal(native.detectCalls, scans, "people are not searched for again");
  labelled(page.look(), "取消").props.onPress();
});

/** 停在某一处的识别（hook 用替身），点左上角返回，拿到问的那句话；没问就是 null。 */
async function leaveQuestion(analysis, extra = {}) {
  const base = harness().state;
  const page = openProject({
    state: { ...base, videoStatus: "loaded", videoInfo: VIDEO, activeAnalysisRequestId: "run-1", ...extra },
    analysis: { status: "running", progress: null, cancel() {}, ...analysis },
  });
  void labelled(page.look(), "返回首页").props.onPress();
  await settle();
  return page.questions()[0]?.[1] ?? null;
}

test("离开时问的那句话只说真会丢的东西", async () => {
  assert.match(await leaveQuestion({ stage: "detecting", hasDetectionCache: false }), /没做完就离开，这个作品不会留下，下次要重新选视频、从头找；做完了再离开，结果会留着/, "still searching a video that was only just picked: nothing is in the library yet");
  assert.doesNotMatch(await leaveQuestion({ stage: "detecting", hasDetectionCache: false }), /编号/, "no numbers have been marked yet");
  assert.match(await leaveQuestion({ stage: "identifying", hasDetectionCache: true }), /编号不会保留.*找人的结果留着/, "numbered: the numbers go, the people found stay");
  // 重新识别一个已经有结果的作品：这一次找人的结果留不住，照实说，并且说清现在的队形没事。
  const run = { engine: "coreml", platform: "ios", model: "m", sampleFps: 2, expectedPeople: 1, processedAt: "2026-12-24T00:00:00Z",
    applicationStatus: "applied", targetPoints: [], targetCoverage: { totalFrameCount: 1, usableFrameCount: 1 }, frames: [], segments: [], formations: [], formationTransitions: [] };
  const again = await leaveQuestion({ stage: null, hasDetectionCache: true, peopleRequest: { initial: null, max: 20, submit() {}, cancel() {} } }, { autoAnalysis: run });
  assert.match(again, /这次找人的结果不会保留.*队形不受影响/);
  assert.match(await leaveQuestion({ stage: "identifying", hasDetectionCache: true }, { autoAnalysis: run }), /会中止识别/);
});

test("重新打开没做完的作品，本机那份找人的结果已经没了：页面说清为什么要从头找；普通的新作品不说", async () => {
  const base = harness().state;
  const opened = (videoInfo) => openProject({ native: fakeDetectionNative(), state: { ...base, videoStatus: "loaded", videoInfo } });
  const lost = opened({ ...VIDEO, scanned: true });
  const step = await lost.until((tree) => find(tree, (node) => node.type === "VideoStep" && node.props.scanLost === true), "the page to know the scan is gone");
  assert.equal(step.props.scanDone, false);
  const fresh = opened(VIDEO);
  fresh.look(); await settle();
  assert.equal(find(fresh.look(), (node) => node.type === "VideoStep").props.scanLost, false);
});

// 第八轮推送前的复查：离开和取消时说的话，只写真的。
const RESULT = { engine: "coreml", platform: "ios", model: "m", sampleFps: 2, expectedPeople: 1, processedAt: "2026-12-24T00:00:00Z", applicationStatus: "applied",
  targetPoints: [], targetCoverage: { totalFrameCount: 1, usableFrameCount: 1 }, frames: [], segments: [], formations: [], formationTransitions: [] };
const made = (id, videoTime) => ({ formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x: 50, y: 50 }], isAIGenerated: true, isManuallyEdited: false });
function recognised(analysis, extra = {}, projectActions = {}) {
  const base = harness().state;
  const page = openProject({ state: { ...base, videoStatus: "loaded", videoInfo: { ...VIDEO, scanned: true }, autoAnalysis: RESULT,
    choreography: { ...base.choreography, formations: [made("a", 2), made("b", 8)] }, ...extra },
  analysis: { status: "idle", stage: null, progress: null, cancel() {}, ...analysis }, projectActions });
  return page;
}

test("重新识别一个已经有结果的作品，取消时不说「结果会留着」：退出作品就没了", () => {
  const page = recognised({ status: "running", stage: "detecting", hasDetectionCache: false }, { activeAnalysisRequestId: "run-1" });
  labelled(page.look(), "取消识别").props.onPress();
  assert.match(page.questions()[0][1], /做完了再取消，留在这一页重新识别不用再等/);
  assert.doesNotMatch(page.questions()[0][1], /会留着/);
});

test("补点名：一个人都没点就离开不问；点过的说清原来的编号没事；正在重新认人时离开、去别的页都先问", async () => {
  const repair = { hasDetectionCache: true, anchorNaming: { expectedPeople: 1, anchorIndex: 0, anchorCount: 1, time: 1, imageUri: null, imageSize: { width: 1920, height: 1080 },
    boxes: [], points: [undefined], activeDancer: 1, problems: [], hints: [], reference: null, canChangeAnchor: false, explicit: false, canUndo: false, repair: true } };
  const untouched = recognised({ ...repair, namingHistoryLength: 0 });
  void labelled(untouched.look(), "返回首页").props.onPress(); await settle();
  assert.deepEqual(untouched.questions(), []);
  const marked = recognised({ ...repair, namingHistoryLength: 2 });
  void labelled(marked.look(), "返回首页").props.onPress(); await settle();
  assert.deepEqual(marked.questions()[0].slice(0, 2), ["现在离开？", "这次补点的不会保留，原来的编号和队形不受影响。"]);

  // 标一次镜子线会清空撤销的那几步，点过的人还在；只动了镜子线也算动过。
  for (const kept of [{ points: [{ x: 0.5, y: 0.5 }] }, { repairMirror: { side: "left", x: 0.2 } }]) {
    const mirrored = recognised({ ...repair, anchorNaming: { ...repair.anchorNaming, ...kept }, namingHistoryLength: 0 });
    void labelled(mirrored.look(), "返回首页").props.onPress(); await settle();
    assert.equal(mirrored.questions().length, 1, `${Object.keys(kept)}: leaving loses it`);
  }

  const working = recognised({ repairing: true, rerecognising: true, busyText: "正在按补点重新认人…", hasDetectionCache: true });
  void labelled(working.look(), "返回首页").props.onPress(); await settle();
  // 框开着时可能正好算完，结果已经写进去了：话要写成算完前后都对的。
  assert.match(working.questions()[0][1], /没算完就离开，这一次不算进去/);
  await working.answer(working.questions()[0], "留下");
  let moved = 0;
  const watch = (page) => find(page.look(), (node) => node.type === "ReviewStep").props.onOpenSync("sync", { beforeOpen: () => { moved += 1; } });
  watch(working); await settle();
  assert.equal(working.questions().length, 2, "opening the watch page drops it just the same");
  assert.deepEqual([working.h.routes, moved], [[], 0], "nothing is touched while the question is open");
  await working.answer(working.questions()[1], "离开");
  assert.deepEqual(working.h.routes, [{ pathname: "/formation-sync", params: { tab: "sync" } }]);
  assert.equal(moved, 1);

  // 对调正在算、补点名的画面还在准备：离开什么都不丢，不问（以前在忙就问，还说「这一次不算进去」，对调其实已经算进去了）。
  const swapping = recognised({ repairing: true, rerecognising: false, busyText: "正在按对调重算队形…", hasDetectionCache: true });
  watch(swapping); await settle();
  assert.deepEqual(swapping.questions(), []);
  assert.equal(swapping.h.routes.length, 1);
});

test("地面标了两个角就回到检查编号页：去「跟视频看」不问，角还在", async () => {
  const page = recognised({ hasDetectionCache: true });
  const step = (type) => find(page.look(), (node) => node.type === type);
  step("ReviewStep").props.onPrepareVideo();
  step("VideoStep").props.onToggleCalibration();
  for (const point of [{ x: 100, y: 100 }, { x: 700, y: 100 }]) step("VideoStep").props.onCalibrationPoint(point);
  step("VideoStep").props.onReviewFormations();
  step("ReviewStep").props.onOpenSync("overview", {}); await settle();
  assert.deepEqual(page.questions(), []);
  assert.equal(page.h.routes.length, 1);
  step("ReviewStep").props.onPrepareVideo();
  assert.equal(step("VideoStep").props.calibrationPoints.length, 2);
});

test("预览里点「去改这个队形」：换下来的留着，能换回来，不说找不回来", () => {
  const preview = { ...RESULT, applicationStatus: "preview", formations: [made("n1", 3)] };
  const page = recognised({}, { analysisPreview: preview, reviewSource: "preview" });
  find(page.look(), (node) => node.type === "ReviewStep").props.onEditFormation("n1");
  const [title, message] = page.h.alerts.at(-1);
  assert.equal(title, "先换成新的队形，再编辑");
  assert.match(message, /换下来的会留着，随时能换回来/);
  assert.doesNotMatch(message, /找不回来/);
});

test("预览里点「编辑」，问的框开着时结果又算过一遍：不拿旧的那份去换，也不打开现在作品里同号的队形", () => {
  const preview = { ...RESULT, applicationStatus: "preview", formations: [made("a", 3)] };
  const page = recognised({}, { analysisPreview: preview, reviewSource: "preview" });
  find(page.look(), (node) => node.type === "ReviewStep").props.onEditFormation("a");
  const question = page.h.alerts.at(-1);
  page.h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...preview, formations: [made("a", 4)] } });
  page.look();
  question[2].find((button) => button.text === "换成新的并编辑").onPress();
  assert.equal(page.h.alerts.at(-1)[0], "队形刚更新过");
  assert.deepEqual(page.h.routes, []);
  assert.equal(page.h.state.choreography.formations.length, 2);
});

test("「···」里打开别的 .dance：正在识别时先问，选「继续识别」就不打开；答应了就先停下识别，再选文件", async () => {
  const imported = [];
  const page = recognised({ status: "running", stage: "detecting", hasDetectionCache: false, cancel: () => imported.push("cancel") }, { activeAnalysisRequestId: "run-1" },
    { importProject: async () => { imported.push(1); return true; } });
  const open = () => find(page.look(), (node) => node.type === "ProjectOverflowMenu").props.actions.importProject();
  const refused = open(); await settle();
  await page.answer(page.questions()[0], "继续识别");
  assert.equal(await refused, false);
  assert.deepEqual(imported, []);
  const agreed = open(); await settle();
  await page.answer(page.questions()[1], page.questions()[1][2].find((button) => button.text !== "继续识别").text);
  assert.equal(await agreed, true);
  assert.deepEqual(imported, ["cancel", 1], "still running, it would finish behind the file picker and the chosen file would be dropped");
});
