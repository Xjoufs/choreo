// 步骤条和页面在一次识别里只往前走（2026-12 盲审 2.10 / 3.7 / 4.1）：
// 逐帧找人做完问「几位舞者？」、点名、点名之间的提示都属于第 2 步「识别」，页面不退回「准备舞蹈视频」。
// 这里跑真实的页面、真实的 useAutoFormationAnalysis 和 reducer，原生检测用替身。
import assert from "node:assert/strict";
import test from "node:test";
import { LANES, fakeDetectionNative } from "./support/fakeDetectionNative.mjs";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const VIDEO = { uri: "file:///dance.mov", duration: 45 };

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);

/** 真实的页面套真实的识别 hook。 */
function openProject(native, state) {
  const holder = {};
  const base = harness().state;
  const h = harness(state ?? { ...base, videoStatus: "loaded", videoInfo: VIDEO }, {
    platform: "ios",
    // 每次渲染都给同一组函数，页面的焦点 effect 才不会跟着重跑。
    projectActions: { confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {} },
    stubs: {
      "expo-modules-core": { requireNativeModule: () => native },
      useAutoFormationAnalysis: { get useAutoFormationAnalysis() { return holder.hook; } },
    },
  });
  holder.hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  /** 页面现在的样子：步骤条亮哪一步、主体是哪一页。 */
  const look = () => {
    const tree = h.render(screen);
    const body = ["VideoStep", "AnalysisStep", "ReviewStep"].filter((type) => find(tree, (node) => node.type === type));
    return { tree, step: find(tree, (node) => node.type === "WorkflowProgress")?.props.phase ?? null, body: body.join("+"),
      video: find(tree, (node) => node.type === "VideoStep"), analysis: find(tree, (node) => node.type === "AnalysisStep") };
  };
  const until = async (probe, what) => {
    for (let i = 0; i < 600; i += 1) {
      const value = probe(look());
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`never happened: ${what}`);
  };
  return { h, look, until };
}

/** 把眼前这一次点名点完（第一次是自动编好的，直接确认）。 */
async function nameOnce(page, index) {
  const video = await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === index && now.video, `naming ${index + 1}`);
  if (!video.props.anchorNaming.autoNumbered) {
    for (const x of LANES) page.look().video.props.onPlaceNaming({ x: x / 1920, y: 500 / 1080 });
  }
  const seen = page.look();
  seen.video.props.onConfirmNamings();
  return seen;
}

test("第一次识别：找完人问人数、点名，步骤条一直停在「识别」，页面不变回「准备舞蹈视频」", async () => {
  const native = fakeDetectionNative({ hold: true });
  const page = openProject(native);
  const start = page.look();
  assert.deepEqual([start.step, start.body], ["video", "VideoStep"], "a new project starts on step 1");
  start.video.props.onStartAnalysis();
  const steps = [];
  const note = (now) => { steps.push(now.step); return now; };

  const finding = note(await page.until((now) => now.analysis?.props.stage === "detecting" && now, "frame-by-frame detection"));
  assert.deepEqual([finding.step, finding.body], ["analysis", "AnalysisStep"]);

  native.release();
  // 找完人：弹出「几位舞者？」（人数已填好，按钮写「开始点名」）。
  const asking = note(await page.until((now) => labelled(now.tree, "开始点名") && now, "the dancer-count sheet"));
  assert.equal(asking.step, "analysis", "asking how many dancers is part of step 2");
  assert.equal(asking.body, "AnalysisStep", "the page behind the sheet is still the recognition page, not 准备舞蹈视频 with 开始识别");
  assert.equal(asking.analysis.props.detected, true, "the recognition page knows finding people is done");
  // 以前找人的结果只在内存里，这时离开要先问（审查 41-1a 建议 3）。2026-12-25 起它跟着作品存下来，下次打开接着填人数：
  // 这时离开、或者打开外面发来的 .dance，什么都不丢，不再问。点了编号以后照样要问（见下面点名那几步）。
  assert.equal(page.h.load("src/state/analysisBusy.ts").isAnalysisBusy(), false, "waiting for the count: nothing would be lost");

  // 卡片露出来的那一次渲染里数字还没填进去（effect 在渲染之后才跑）：按钮要取下一次渲染的。
  labelled(page.look().tree, "开始点名").props.onPress();
  for (const index of [0, 1, 2]) {
    const naming = note(await nameOnce(page, index));
    assert.equal(naming.step, "analysis", `naming ${index + 1} is part of step 2`);
    assert.equal(naming.body, "VideoStep", "the naming panel is shown on the video component");
    // 第 1 次是自动编好的，自己一个都没点：走了什么都不丢，不问。自己点过的那一次会丢，要问。
    if (index < 2) assert.equal(page.h.load("src/state/analysisBusy.ts").isAnalysisBusy(), index > 0, `naming ${index + 1}: leaving asks only when marks would be lost`);
  }
  // 点完名直接出结果：第一次识别的结果就是作品，页面到「检查」。
  const done = note(await page.until((now) => page.h.state.choreography.formations.length > 0 && now, "the result"));
  assert.equal(done.body, "ReviewStep");
  assert.equal(page.h.state.activeAnalysisRequestId, null);
  page.look();
  assert.equal(page.h.load("src/state/analysisBusy.ts").isAnalysisBusy(), false, "with the result there, nothing is in progress");
  assert.equal(steps.includes("video"), false, `steps only move forward: ${steps.join(" → ")}`);
});

// 主人 2026-12-25「点名随点随存」（盲审第七轮 1.4）：真实的页面、识别 hook 和 reducer 连起来走一遍。
test("点完一次点名就离开：不问；回到视频页写「接着点名」，点了从第 2 次点起，人数不再问", async () => {
  const native = fakeDetectionNative();
  const page = openProject(native);
  page.look().video.props.onStartAnalysis();
  await page.until((now) => labelled(now.tree, "开始点名"), "the dancer-count sheet");
  labelled(page.look().tree, "开始点名").props.onPress();
  await nameOnce(page, 0);
  await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === 1, "naming 2");
  assert.equal(page.h.load("src/state/analysisBusy.ts").isAnalysisBusy(), false, "round 1 is saved and nothing is marked in round 2");

  // 点了一个人再取消：说清前面的留着、这一次的不留。
  page.look().video.props.onPlaceNaming({ x: LANES[0] / 1920, y: 500 / 1080 });
  await page.look().video.props.onUndoNaming();
  page.look();
  assert.equal(page.h.load("src/state/analysisBusy.ts").isAnalysisBusy(), false, "undone again");
  page.look().video.props.onPlaceNaming({ x: LANES[0] / 1920, y: 500 / 1080 });
  const cancelling = page.look().video.props.onCancelTargets();
  assert.equal(page.h.alerts.at(-1)[1], "前面点完的 1 次会留着，回到视频页可以接着点；这一次点的不留。");
  page.h.alerts.at(-1)[2].find((button) => button.text === "放弃点名").onPress();
  await cancelling;

  const back = await page.until((now) => now.video && !now.video.props.anchorNaming && now, "the video page");
  assert.deepEqual(back.video.props.savedNaming, { rounds: 1, people: LANES.length, finished: false });

  // 「重新点名」先问；反悔了，点过的还在。
  back.video.props.onRestartNaming();
  assert.equal(page.h.alerts.at(-1)[0], "从头点名？");
  assert.match(page.h.alerts.at(-1)[1], /上次点完的 1 次会丢掉/);
  page.h.alerts.at(-1)[2].find((button) => button.text === "先留着").onPress();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(page.h.state.unfinishedNaming.clicks.length, 1);

  const asked = page.h.alerts.length;
  page.look().video.props.onStartAnalysis();
  await page.until((now) => now.video?.props.anchorNaming?.anchorIndex === 1, "naming 2 again");
  assert.equal(page.h.alerts.length, asked, "the button said it: nothing more to answer");
  assert.equal(labelled(page.look().tree, "开始点名"), null, "the count is not asked again");
  assert.equal(native.detectCalls, 1, "and nobody waits for the search again");

  // 这一次什么都没点：取消就回去，不问。
  await page.look().video.props.onCancelTargets();
  await page.until((now) => now.video && !now.video.props.anchorNaming, "back on the video page");
  assert.equal(page.h.alerts.length, asked);

  // 真的从头来：从人数问起。
  page.look().video.props.onRestartNaming();
  page.h.alerts.at(-1)[2].find((button) => button.text === "重新点名").onPress();
  await page.until((now) => labelled(now.tree, "开始点名"), "the count again");
  assert.equal(page.h.state.unfinishedNaming ?? null, null);
});

test("每一次渲染都看：从点「开始识别」到出结果，步骤条没有一刻回到「视频」", async () => {
  const page = openProject(fakeDetectionNative());
  page.look().video.props.onStartAnalysis();
  const seen = [];
  const watch = (now) => { seen.push(`${now.step}/${now.body}`); return now; };
  await page.until((now) => watch(now) && labelled(now.tree, "开始点名"), "the dancer-count sheet");
  labelled(watch(page.look()).tree, "开始点名").props.onPress();
  for (const index of [0, 1, 2]) {
    const video = await page.until((now) => watch(now) && now.video?.props.anchorNaming?.anchorIndex === index && now.video, `naming ${index + 1}`);
    if (!video.props.anchorNaming.autoNumbered) {
      for (const x of LANES) watch(page.look()).video.props.onPlaceNaming({ x: x / 1920, y: 500 / 1080 });
    }
    watch(page.look()).video.props.onConfirmNamings();
  }
  await page.until((now) => watch(now) && page.h.state.choreography.formations.length > 0, "the result");
  const backwards = seen.filter((entry) => entry.startsWith("video/"));
  assert.deepEqual(backwards, [], `the page went back: ${[...new Set(seen)].join(" → ")}`);
  assert.ok(seen.includes("analysis/AnalysisStep") && seen.includes("analysis/VideoStep"), "it passed through waiting and naming");
});

/** 「正在识别」页（这里是替身，只看页面交给它的东西）。 */
const analysisStep = (page) => find(page.look().tree, (node) => node.type === "AnalysisStep");

/** 在「正在识别」页点「取消识别」，并在确认框里点「放弃识别」。 */
async function abandonRecognition(page) {
  analysisStep(page).props.onCancel();
  page.h.alerts.at(-1)[2].find((button) => button.text === "放弃识别").onPress();
  await new Promise((resolve) => setTimeout(resolve, 5));
  return page.until((now) => page.h.state.activeAnalysisRequestId === null && now, "the run to be cancelled");
}

// 主人 2026-12-25（盲审第五轮 2.8）：以前在这张卡上点取消就是取消整次识别。现在只收起卡片，识别留着；放弃要走「取消识别」。
test("在「几位舞者？」上点取消只收起卡片，仍在第 2 步；点「取消识别」放弃后回到第 1 步，可以重新开始", async () => {
  const page = openProject(fakeDetectionNative());
  page.look().video.props.onStartAnalysis();
  const asking = await page.until((now) => labelled(now.tree, "开始点名") && now, "the dancer-count sheet");
  assert.equal(asking.step, "analysis");
  labelled(asking.tree, "取消").props.onPress();
  const closed = page.look();
  assert.deepEqual([closed.step, closed.body], ["analysis", "AnalysisStep"], "closing the sheet does not leave the recognition step");
  assert.ok(page.h.state.activeAnalysisRequestId, "the recognition is still waiting for the count");
  assert.equal(labelled(closed.tree, "开始点名"), null, "the sheet is gone");
  assert.equal(typeof analysisStep(page).props.onAskPeople, "function", "and the page offers to open it again");
  analysisStep(page).props.onAskPeople();
  assert.ok(labelled(page.look().tree, "开始点名"), "the sheet is back");
  assert.equal(analysisStep(page).props.onAskPeople, undefined, "no second entry while the sheet is open");
  labelled(page.look().tree, "取消").props.onPress();
  const after = await abandonRecognition(page);
  assert.deepEqual([after.step, after.body], ["video", "VideoStep"]);
  assert.equal(labelled(after.tree, "开始点名"), null);
});

test("第一次识别时从人数卡去标地面：借视频页标，步骤条仍是「识别」，自己点了回去卡片才回来", async () => {
  const page = openProject(fakeDetectionNative());
  page.look().video.props.onStartAnalysis();
  const asking = await page.until((now) => labelled(now.tree, "标一下舞台地面") && now, "the floor entry in the sheet");
  labelled(asking.tree, "标一下舞台地面").props.onPress();
  const marking = page.look();
  assert.deepEqual([marking.step, marking.body], ["analysis", "VideoStep"]);
  assert.equal(marking.video.props.calibrationMode, true);
  assert.ok(marking.video.props.floorOnly, "the borrowed page is told it only marks the floor");
  assert.equal(labelled(marking.tree, "开始点名"), null, "the sheet steps aside while marking");
  // 标地面这个状态关掉（第 4 个角点完也是这样关的）页面先不走：留在这页看一眼标成什么样（盲审第四轮：
  // 点完第 4 个角立刻跳回人数卡，没看到标的框）。点「标好了」或「不标了」才回人数卡。
  marking.video.props.onToggleCalibration();
  const looking = page.look();
  assert.deepEqual([looking.step, looking.body], ["analysis", "VideoStep"]);
  assert.equal(labelled(looking.tree, "开始点名"), null, "still on the floor page");
  looking.video.props.floorOnly.onCancel();
  const back = page.look();
  assert.deepEqual([back.step, back.body], ["analysis", "AnalysisStep"]);
  assert.ok(labelled(back.tree, "开始点名"), "the sheet is back");
  labelled(back.tree, "取消").props.onPress();
});

test("已有队形的项目重新识别：找完人问人数时不跳到检查页，也不把标地面塞进人数卡", async () => {
  const base = harness().state;
  const state = { ...base, videoStatus: "loaded", videoInfo: VIDEO, choreography: { ...base.choreography, formations: [{
    formationId: "manual-1", name: "Manual", videoTime: 2, dancers: [{ id: 1, name: "One", x: 20, y: 80 }],
    isAIGenerated: true, isManuallyEdited: true,
  }] } };
  const page = openProject(fakeDetectionNative(), state);
  const review = page.look();
  // 检查页上不显示三步进度（2026-12-23 走查：手机上这一行让给视频和队形图），所以这里读不到步骤。
  assert.deepEqual([review.step, review.body], [null, "ReviewStep"]);
  find(review.tree, (node) => node.type === "ReviewStep").props.onPrepareVideo();
  const prepare = page.look();
  assert.equal(prepare.body, "VideoStep");
  // 亮「1 视频」像一个新项目（盲审 2.8），亮「3 检查」又和「准备舞蹈视频」这一页对不上（第七轮 3.35）：开始识别了才显示。
  assert.equal(prepare.step, null, "a recognised project is shown neither at step 1 nor at step 3 on the video page");
  prepare.video.props.onStartAnalysis();
  const asking = await page.until((now) => labelled(now.tree, "开始点名") && now, "the dancer-count sheet");
  assert.deepEqual([asking.step, asking.body], ["analysis", "AnalysisStep"], "not the review page with a sheet on top");
  assert.equal(labelled(asking.tree, "标一下舞台地面"), null, "marking the floor from the sheet is for a first recognition only");
  labelled(asking.tree, "取消").props.onPress();
  assert.deepEqual([page.look().step, page.look().body], ["analysis", "AnalysisStep"], "closing the sheet keeps the recognition waiting");
  const after = await abandonRecognition(page);
  assert.deepEqual([after.step, after.body], [null, "ReviewStep"], "abandoning goes back to the formations that were there");
  assert.equal(page.h.state.choreography.formations[0].formationId, "manual-1");
});

// 点完一轮、核对出「还不够」时弹系统框问要不要再补点：这时没有点名页也没有在算，页面以前会掉回视频页。
test("点完一轮问「建议再补点」时，提示框后面仍是识别这一步", async () => {
  const FRAMES = 10;
  const calls = { final: false };
  const boxes = [{ det: 0, bbox: [100, 100, 200, 400] }, { det: 1, bbox: [400, 100, 500, 400] }];
  /** 身份阶段的替身：10 帧里只有前 4 帧两个人都有编号（覆盖 40%，会建议再补点）。 */
  const identity = {
    __esModule: true,
    ANCHOR_MIN_GAP_S: 20, DEFAULT_TRACKING_MODE: "auto", PRECHECK_MIN_PAIRS: 4,
    prepareIdentityVideo: (_frames, _size, options) => ({ colour: options?.colourCues !== false, frameCount: FRAMES,
      pts: Array.from({ length: FRAMES }, (_, i) => i * 20), frameStart: new Int32Array(FRAMES + 1),
      bbox: new Float32Array(0), detRawIndex: new Int32Array(0), medianHeight: 300 }),
    selectAnchorTimes: () => [5, 30, 60],
    anchorCandidateTimes: () => [5, 30, 60, 90, 120, 150],
    anchorBoxesAt: (_video, time) => ({ pts: time, pos: Math.round(time / 20), boxes }),
    identityPrecheck: () => ({ C: 0, U: 0, X: 0, S: null, comparablePairs: 0 }),
    runIdentityAsync: async (_video, _people, clicks) => ({
      labels: calls.final ? [] : Array.from({ length: 4 }, (_, pos) => [1, 2].map((dancer) => ({ pos, det: dancer - 1, dancer, source: "hard" }))).flat(),
      anchorFrameTimes: clicks.map((click) => click.pts), usableClicks: clicks.map(() => 2), cuts: 0, conflictEvents: [] }),
  };
  const previous = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = "1";
  try {
    const holder = {};
    const base = harness().state;
    const h = harness({ ...base, videoStatus: "loaded", videoInfo: { uri: "file:///stage.mov", duration: 170, width: 1280, height: 720 } }, {
      platform: "ios",
      projectActions: { confirmProjectChange: async () => true, cancelPendingImport() {}, cancelPendingProjectChange() {} },
      stubs: {
        identity,
        "expo-modules-core": { requireNativeModule: () => { throw new Error("Cannot find native module 'ChoreoPose'"); } },
        useAutoFormationAnalysis: { get useAutoFormationAnalysis() { return holder.hook; } },
      },
    });
    holder.hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const look = () => {
      const tree = h.render(screen);
      return { tree, step: find(tree, (node) => node.type === "WorkflowProgress")?.props.phase ?? null,
        video: find(tree, (node) => node.type === "VideoStep"), analysis: find(tree, (node) => node.type === "AnalysisStep") };
    };
    const until = async (probe, what) => {
      for (let i = 0; i < 600; i += 1) {
        const value = probe(look());
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.fail(`never happened: ${what}`);
    };
    look().video.props.onStartAnalysis();
    // 模拟检测要先知道人数：这条路是先问人数再找人。
    const asking = await until((now) => labelled(now.tree, "舞者人数") && now, "the dancer-count sheet");
    assert.equal(asking.step, "analysis", "the count is asked inside step 2 on this path too");
    labelled(asking.tree, "舞者人数").props.onChangeText("2");
    labelled(look().tree, "开始识别").props.onPress();
    for (const index of [0, 1, 2, 3]) {
      const video = await until((now) => now.video?.props.anchorNaming?.anchorIndex === index && now.video, `naming ${index + 1}`);
      if (!video.props.anchorNaming.autoNumbered) {
        for (const box of video.props.anchorNaming.boxes) look().video.props.onPlaceNaming({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });
      }
      look().video.props.onConfirmNamings();
    }
    await until(() => h.alerts.find((item) => /建议再补点 2 次/.test(item[0])), "the suggestion to tap more");
    const behind = look();
    assert.equal(behind.step, "analysis", "the question belongs to step 2");
    assert.ok(behind.analysis && !behind.video, "behind the question is the recognition page, not 准备舞蹈视频");
    calls.final = true;
    h.alerts.find((item) => /建议再补点 2 次/.test(item[0]))[2][0].onPress();
    await until(() => h.state.activeAnalysisRequestId === null, "the run to end");
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
    else process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE = previous;
  }
});
