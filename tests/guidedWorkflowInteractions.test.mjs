import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";
import { harness as formationEditor, press as pressEditor } from "./support/formationEditorHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");

test("effect harness cleans changed effects before new setup and only once on unmount", () => {
  const h = harness();
  const calls = [];
  const component = ({ version }) => {
    for (const name of ["first", "second"]) h.react.useEffect(() => {
      calls.push(`setup ${name} ${version}`);
      return () => calls.push(`cleanup ${name} ${version}`);
    }, [version]);
  };
  h.render(component, { version: 1 });
  h.render(component, { version: 1 });
  h.render(component, { version: 2 });
  assert.deepEqual(calls, ["setup first 1", "setup second 1", "cleanup first 1", "cleanup second 1", "setup first 2", "setup second 2"]);
  h.unmount();
  h.unmount();
  assert.deepEqual(calls.slice(6), ["cleanup first 2", "cleanup second 2"]);
});

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}

function manualProject() {
  const base = harness().state;
  return {
    ...base,
    choreography: { ...base.choreography, formations: [{
      formationId: "manual-1", name: "Manual", videoTime: 2,
      dancers: [{ id: 1, name: "One", x: 20, y: 80 }],
      isAIGenerated: false, isManuallyEdited: true,
    }] },
  };
}

// 2026-11-24 盲审：编辑页的参考视频只有播放键，提示却让用户「把视频拖到要补队形的时刻」。
test("the small video bar has a scrubber: a tap or a drag along it seeks to that moment", () => {
  const h = harness(manualProject());
  const scrubber = h.load("src/components/video/CompactScrubber.tsx").default;
  const seeks = [];
  const draw = () => h.render(scrubber, { time: 30, duration: 120, onSeek: (time) => seeks.push(time) });
  draw().props.onLayout({ nativeEvent: { layout: { width: 300, height: 24 } } });
  const bar = draw();
  assert.equal(bar.props.onStartShouldSetResponder(), true);
  bar.props.onResponderGrant({ nativeEvent: { locationX: 150 } });
  bar.props.onResponderMove({ nativeEvent: { locationX: 225 } });
  bar.props.onResponderMove({ nativeEvent: { locationX: 900 } });
  assert.deepEqual(seeks, [60, 90, 120], "the end of the bar is the end of the video, not past it");
  assert.equal(bar.props.accessibilityValue.now, 30);
});

// 2026-11-24 盲审：项目菜单开着时点屏幕别处关不掉，下面的按钮还照常响应。
test("the project menu closes when the user taps anywhere outside it, and nothing underneath is pressed", () => {
  const h = harness(manualProject());
  const menu = h.load("src/components/workflow/ProjectOverflowMenu.tsx").default;
  const actions = { saveStatus: "idle", save: async () => true, exportProject: async () => {}, importProject: async () => {} };
  const draw = () => h.render(menu, { actions });
  find(draw(), (node) => node.props?.accessibilityLabel === "项目菜单").props.onPress();
  const open = draw();
  assert.ok(find(open, (node) => node.props?.accessibilityRole === "menuitem"));
  const modal = find(open, (node) => node.type === "Modal");
  assert.ok(modal && modal.props.transparent, "the open menu sits in its own layer that takes every touch");
  const outside = find(modal, (node) => node.props?.accessibilityLabel === "关闭项目菜单");
  assert.ok(outside, "tapping outside is a control of its own");
  outside.props.onPress();
  assert.equal(find(draw(), (node) => node.props?.accessibilityRole === "menuitem"), null);
});

// 2026-11-23 盲审：项目改不了名，手工项目全叫「未命名编舞」。
test("the project title can be renamed from the project page; an empty name is ignored", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const rename = () => find(h.render(screen), (node) => node.props?.accessibilityLabel === "修改作品名称");
  assert.ok(rename(), "the title is a button");
  rename().props.onPress();
  const input = () => find(h.render(screen), (node) => node.props?.accessibilityLabel === "作品名称");
  assert.ok(input(), "tapping it opens a text field");
  input().props.onChangeText("  周五班 齐舞  ");
  input().props.onSubmitEditing();
  assert.equal(h.state.choreography.title, "周五班 齐舞");
  assert.equal(input(), null, "the field closes after saving");
  const before = h.state.choreography.title;
  rename().props.onPress(); input().props.onChangeText("   "); input().props.onBlur();
  assert.equal(h.state.choreography.title, before);
});

// 2026-11-23 盲审：手工 / 示例项目从来没有视频，复核页却满屏「请导入视频」「重新关联原视频」「确认人物身份」。
test("a hand-made project with no video is not asked to import or re-link one, and shows no recognition steps", () => {
  const pageHarness = harness(manualProject());
  const page = pageHarness.render(pageHarness.load("src/screens/GuidedProjectEditor.tsx").default);
  assert.equal(find(page, (node) => node.type === "WorkflowProgress"), null, "视频 → 分析 → 复核 is not this project's path");
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const tree = h.render(step, { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {} });
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "重新选视频"), null);
  assert.equal(find(tree, (node) => node.type === "VideoPanel"), null, "no empty video box");
  const text = renderedText(tree);
  assert.doesNotMatch(text, /重新关联|人物身份|已确认/);
  // 视频丢了的项目照旧提示重新关联。
  const lost = harness({ ...manualProject(), videoStatus: "error", videoMetadata: { duration: 30, format: "mp4" }, videoError: { code: "VIDEO_MISSING", message: "项目视频需要重新选。" } });
  const lostStep = lost.load("src/components/workflow/ReviewStep.tsx").default;
  const lostTree = lost.render(lostStep, { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {} });
  assert.ok(find(lostTree, (node) => node.props?.accessibilityLabel === "重新选视频"));
  // 2026-12-23：三步进度只在走「视频 → 识别」那段路时出现。到了检查页这条路已经走完（识别完先到编排谱，检查是从那里自己点进来的），
  // 不再占一行；手机上这一行的高度留给视频和队形图。
  const lostPage = harness({ ...manualProject(), videoStatus: "error", videoMetadata: { duration: 30, format: "mp4" } });
  assert.equal(find(lostPage.render(lostPage.load("src/screens/GuidedProjectEditor.tsx").default), (node) => node.type === "WorkflowProgress"), null);
});

test("reopened manual project opens its existing formation without a video", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  assert.ok(review, "Existing manual work must show the review sequence");
  review.props.onOpenFormation("manual-1");
  assert.equal(h.state.selectedFormationId, "manual-1");
  assert.deepEqual(h.routes[0], { pathname: "/formation/[formationId]", params: { formationId: "manual-1" } });
});

// 审查 D-01：首页"手工创建 / 示例"只推一次 /editor；向导页挂载后自己进那个队形的编辑页，只进一次。
test("a work created from the home page opens its formation once the guided page mounts", () => {
  const h = harness(manualProject());
  h.load("src/state/pendingFormationOpen.ts").setPendingFormationOpen("manual-1");
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  h.render(screen);
  h.render(screen);
  // entry=auto：这样进的编辑页，返回回作品库（主人 2026-12-25 定：返回回到来的那一页；这一页用户没见过）。
  assert.deepEqual(h.routes, [{ pathname: "/formation/[formationId]", params: { formationId: "manual-1", entry: "auto" } }]);
  assert.equal(h.state.selectedFormationId, "manual-1");
});

// 2026-12-24 盲审第二轮：打开示例会先闪一下检查页（「队形已经准备好」），再进改队形页。
test("the guided page draws nothing of its own while it only hands over, and has its content ready once covered", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(manualProject());
  h.load("src/state/pendingFormationOpen.ts").setPendingFormationOpen("manual-1");
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const first = h.render(screen);
  assert.equal(first.props.testID, "guided-passing-through", "the first frame is an empty page in the app's background");
  assert.ok(!find(first, (node) => node.type === "ReviewStep"), "the checking page is not flashed");
  assert.equal(h.routes.length, 1, "the formation page is pushed straight away");
  assert.equal(h.render(screen).props.testID, "guided-passing-through", "and stays empty while that page slides over it");
  t.mock.timers.tick(500);
  assert.ok(find(h.render(screen), (node) => node.type === "ReviewStep"), "underneath, the checking page is drawn for the way back");

  // 没有要接着打开的页：第一帧就是自己的内容。
  const plain = harness(manualProject());
  const plainScreen = plain.load("src/screens/GuidedProjectEditor.tsx").default;
  assert.ok(find(plain.render(plainScreen), (node) => node.type === "ReviewStep"));
});

// 2026-12-23 盲审：手工项目（没有视频）在检查页点「加队形」，被拦在「请先把视频拖到别的时刻」，加不了第二个队形。
test("adding a formation to a project without a video appends it instead of asking to move a video that is not there", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  find(h.render(screen), (node) => node.type === "ReviewStep").props.onCreateFormation();
  assert.deepEqual(h.alerts, []);
  assert.deepEqual(h.state.choreography.formations.map((formation) => formation.videoTime), [2, 6]);
  const added = h.state.choreography.formations[1];
  assert.equal(added.name, "队形 2");
  assert.deepEqual(added.dancers, [{ id: 1, name: "One", x: 20, y: 80 }]);
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: added.formationId } });
});

test("opening, creating and leaving formations pause before navigation", async () => {
  for (const action of ["onOpenFormation", "onCreateFormation", "home"]) {
    // 有视频的项目：新队形加在视频此刻。
    const project = { ...manualProject(), videoStatus: "loaded", videoInfo: { uri: "file:///video.mov", duration: 60, width: 1280, height: 720 } };
    const h = harness(project, { editor: { isPlaying: true, currentTime: 13 } });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const tree = h.render(screen);
    if (action === "home") await find(tree, (node) => node.props?.accessibilityLabel === "返回首页").props.onPress();
    else find(tree, (node) => node.type === "ReviewStep").props[action](action === "onCreateFormation" ? undefined : "manual-1");
    assert.deepEqual(h.navigationPlayback, [false], action);
    assert.equal(h.editor.isPlaying, false);
    if (action === "onCreateFormation") assert.equal(h.state.choreography.formations.at(-1).videoTime, 13);
  }
});

test("retry selection pauses and seeks to zero before starting analysis", async () => {
  let observed;
  const h = harness(manualProject(), { editor: { isPlaying: true, currentTime: 13 }, analysis: {
    retry: async () => { observed = { ...h.editor }; },
  } });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  await review.props.onRetryAnalysis();
  assert.equal(observed.isPlaying, false);
  assert.equal(observed.currentTime, 0);
});

test("zero-result preview never announces ready and does not replace current formations", () => {
  for (const withExisting of [false, true]) {
    const state = manualProject();
    if (!withExisting) state.choreography.formations = [];
    state.reviewSource = "preview";
    state.analysisPreview = { formations: [], formationTransitions: [], frames: [],
      targetCoverage: { totalFrameCount: 66, usableFrameCount: 1, firstRejectedTime: 0.9843166666666666 } };
    if (process.env.CHOREO_REAL_EXPORT) {
      state.analysisPreview = JSON.parse(readFileSync(process.env.CHOREO_REAL_EXPORT, "utf8")).analysisPreview;
    }
    const originalPreview = JSON.stringify(state.analysisPreview);
    const h = harness(state);
    const screen = h.load("src/components/workflow/ReviewStep.tsx").default;
    const tree = h.render(screen, { pendingApplication: true });
    assert.ok(find(tree, (node) => node.type === "Text" && node.props.children === "未生成可用队形"));
    assert.equal(find(tree, (node) => node.type === "Text" && node.props.children === "队形已经准备好"), null);
    assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "换成新的"), null);
    assert.equal(JSON.stringify(h.state.analysisPreview), originalPreview);
    assert.equal(h.state.choreography.formations.length, withExisting ? 1 : 0);
  }
});

test("reducer rejects stale analysis tickets after a source change or newer request", () => {
  const h = harness(manualProject());
  const ticket = { sourceRevision: h.state.sourceRevision, requestId: "old" };
  h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: ticket });
  h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { ...ticket, requestId: "new" } });
  const before = h.state;
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", ticket, payload: {
    applicationStatus: "preview", formations: manualProject().choreography.formations,
  } });
  assert.equal(h.state, before);
});

test("keeping current work retains a separate preview and allows reopening and undoing application", () => {
  const h = harness(manualProject());
  const preview = { applicationStatus: "preview", processedAt: "preview-1", frames: [], sampleFps: 1,
    formations: [{ ...manualProject().choreography.formations[0], formationId: "preview-1" }],
    formationTransitions: [], segments: [],
  };
  const current = h.state.choreography.formations;
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: preview });
  assert.equal(h.state.autoAnalysis, null);
  assert.equal(h.state.analysisPreview, preview);
  assert.equal(h.state.choreography.formations, current);
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  h.render(hook).apply();
  h.alerts.at(-1)[2].find((button) => button.style === "cancel").onPress();
  assert.equal(h.state.reviewSource, "current");
  assert.equal(h.state.analysisPreview, preview);
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "preview" });
  h.render(hook).apply();
  h.alerts.at(-1)[2].find((button) => button.style === "destructive").onPress();
  assert.equal(h.state.choreography.formations, preview.formations);
  assert.equal(h.state.analysisPreview, null);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations, current);
  assert.equal(h.state.analysisPreview, preview);
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations, preview.formations);
});

test("review switches between editable current formations and the retained preview", () => {
  const state = manualProject();
  state.analysisPreview = { applicationStatus: "preview", formations: [{ ...state.choreography.formations[0], formationId: "pending" }], formationTransitions: [], frames: [], sampleFps: 1 };
  state.reviewSource = "preview";
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
  h.render(component, props);
  let tree = h.render(component, props);
  assert.deepEqual(find(tree, (node) => node.type === "FormationReviewSequence").props.formations.map((f) => f.formationId), ["pending"]);
  find(tree, (node) => node.props?.accessibilityLabel === "现在的").props.onPress();
  h.render(component, props);
  tree = h.render(component, props);
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "编辑这个队形").props.disabled, false);
  assert.deepEqual(find(tree, (node) => node.type === "FormationReviewSequence").props.formations.map((f) => f.formationId), ["manual-1"]);
  find(tree, (node) => node.props?.accessibilityLabel === "新识别的").props.onPress();
  assert.equal(h.state.reviewSource, "preview");
});

function renderedText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join(" ");
  return renderedText(node.props?.children);
}

function luminance(hex) {
  const rgb = hex.replace("#", "").match(/../g).map((channel) => parseInt(channel, 16) / 255);
  const linear = rgb.map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}

test("selected review source uses readable colors and keeps its selected state", () => {
  const state = manualProject();
  state.analysisPreview = { formations: state.choreography.formations, formationTransitions: [], frames: [], sampleFps: 1 };
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
  for (const label of ["现在的", "新识别的"]) {
    let tree = h.render(component, props);
    find(tree, (node) => node.props?.accessibilityLabel === label).props.onPress();
    tree = h.render(component, props);
    const button = find(tree, (node) => node.props?.accessibilityLabel === label);
    assert.equal(button.props.accessibilityState.selected, true);
    assert.equal(button.props["aria-selected"], true);
    const foreground = luminance(button.props.children.props.style.color);
    const background = luminance(button.props.style.backgroundColor);
    assert.ok((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) >= 4.5);
  }
});

test("preview guidance matches available actions with and without current work or video", () => {
  for (const hasCurrent of [true, false]) for (const hasVideo of [true, false]) {
    const state = manualProject();
    const preview = state.choreography.formations.map((f) => ({ ...f, formationId: "preview" }));
    if (!hasCurrent) state.choreography.formations = [];
    state.analysisPreview = { formations: preview, formationTransitions: [], frames: [], sampleFps: 1 };
    state.reviewSource = "preview";
    state.videoStatus = hasVideo ? "loaded" : "none";
    state.videoInfo = hasVideo ? { uri: "file:///video.mov", duration: 10 } : null;
    const h = harness(state);
    const component = h.load("src/components/workflow/ReviewStep.tsx").default;
    const props = { pendingApplication: true, onSelectReviewSource: (source) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload: source }) };
    h.render(component, props);
    const tree = h.render(component, props);
    assert.match(renderedText(tree), /新识别的结果/);
    assert.doesNotMatch(renderedText(tree), /可以继续编辑|进入编辑页微调/);
    assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "编辑这个队形"), null);
    if (hasCurrent) {
      // 2026-11-28（设计稿 M-09）：和"现在的"页签重复的"返回当前队形"按钮删了，用页签切回去。
      assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "返回当前队形"), null);
      find(tree, (node) => node.props?.accessibilityRole === "tab" && node.props?.accessibilityLabel === "现在的").props.onPress();
      assert.equal(h.state.reviewSource, "current");
    } else {
      assert.match(renderedText(tree), /没问题就点「换成新的」/);
      assert.ok(find(tree, (node) => node.props?.accessibilityLabel === "换成新的"), "the button the text points at is on the page");
      assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "返回当前队形"), null);
    }
  }
});

test("undoing a current edit preserves a preview generated afterwards", () => {
  const h = harness(manualProject());
  const formation = h.state.choreography.formations[0];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: formation.formationId,
    dancers: formation.dancers.map((dancer) => ({ ...dancer, x: 30 })) } });
  const preview = { applicationStatus: "preview", processedAt: "latest", formations: [formation], formationTransitions: [], segments: [] };
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: preview });
  h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 20);
  assert.equal(h.state.analysisPreview, preview);
  const newer = { ...preview, processedAt: "newer" };
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: newer });
  h.dispatch({ type: "REDO_FORMATION_EDIT" });
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 30);
  assert.equal(h.state.analysisPreview, newer);
});

test("analysis failure stays visible alongside existing manual work", () => {
  const h = harness(manualProject(), { analysis: { status: "failed", error: "30 frames failed" } });
  const tree = h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  const review = find(tree, (node) => node.type === "ReviewStep");
  assert.ok(review);
  assert.equal(review.props.analysisError, "30 frames failed");
});

test("formation list provides a home action without changing project content", async () => {
  const h = harness(manualProject());
  const before = h.state;
  const tree = h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  await find(tree, (node) => node.props?.accessibilityLabel === "返回首页").props.onPress();
  assert.deepEqual(h.routes, ["/"]);
  assert.equal(h.state, before);
});

test("manual project can return to video preparation and then its formations", () => {
  const h = harness(manualProject());
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = find(h.render(screen), (node) => node.type === "ReviewStep");
  assert.equal(typeof review.props.onPrepareVideo, "function");
  review.props.onPrepareVideo();
  const video = find(h.render(screen), (node) => node.type === "VideoStep");
  assert.ok(video, "Video preparation and calibration stay reachable");
  video.props.onReviewFormations();
  assert.ok(find(h.render(screen), (node) => node.type === "ReviewStep"));
});

test("relink callback distinguishes success from canceled and failed picks", async () => {
  for (const status of ["cancel", "load_failed", "success"]) {
    let canceled = 0;
    const videoInfo = { uri: "file:///original.mov", duration: 30, format: "mov" };
    const h = harness(undefined, {
      pickVideo: async () => ({ status, videoInfo }),
      analysis: { cancel: () => { canceled++; } },
      editor: { currentTime: 7, isPlaying: true },
      projectActions: { cancelPendingProjectChange() {} },
    });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const tree = h.render(screen);
    const step = find(tree, (node) => node.type === "VideoStep");
    step.props.onRelinkVideo();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([h.editor.currentTime, h.editor.isPlaying, canceled], [7, true, 0], "wait for the accepted source");
    h.render(screen);
    assert.equal(canceled, status === "success" ? 1 : 0);
    assert.deepEqual([h.editor.currentTime, h.editor.isPlaying], status === "success" ? [0, false] : [7, true]);
    assert.deepEqual(h.actions.map((action) => action.type), status === "success" ? ["RELINK_VIDEO"] : []);
    h.editor.currentTime = 3;
    h.render(screen);
    assert.equal(h.editor.currentTime, 3, "only reset once");
    assert.equal(canceled, status === "success" ? 1 : 0);
  }
});

test("empty stored preview cannot reach the replacement confirmation", () => {
  const state = manualProject();
  state.analysisPreview = { applicationStatus: "preview", formations: [] };
  const h = harness(state);
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  h.render(hook).apply();
  assert.equal(h.actions.length, 0);
  assert.equal(h.alerts[0][0], "无法换成新识别的结果");
  assert.equal(h.alerts.some((args) => args[2]?.some((button) => button.style === "destructive")), false);
});

test("missing video blocks confirmation while leaving manual editing reachable", () => {
  const state = manualProject();
  const formation = state.choreography.formations[0];
  formation.dancers.push({ id: 2, name: "Two", x: 80, y: 80 });
  formation.needsReview = true;
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  let opened;
  let relinked = false;
  let prepared = false;
  let confirmed = 0;
  const props = { pendingApplication: false, onConfirmFormationReview: () => { confirmed++; }, onOpenFormation: (id) => { opened = id; }, onRelinkVideo: () => { relinked = true; }, onPrepareVideo: () => { prepared = true; } };
  h.render(component, props);
  const tree = h.render(component, props);
  assert.equal(find(tree, (node) => node.props?.accessibilityLabel === "队形正确"), null, "confirmation requires a playable video");
  assert.equal(confirmed, 0);
  const edit = find(tree, (node) => node.props?.accessibilityLabel === "编辑这个队形");
  assert.ok(edit && !edit.props.disabled);
  edit.props.onPress();
  assert.equal(opened, "manual-1");
  const relink = find(tree, (node) => node.props?.accessibilityLabel === "重新选视频");
  assert.ok(relink, "A missing source needs a visible relink action in Review");
  relink.props.onPress();
  assert.equal(relinked, true);
  const prepare = find(tree, (node) => node.props?.accessibilityLabel === "视频与识别");
  assert.ok(prepare);
  prepare.props.onPress();
  assert.equal(prepared, true);
});


// ── 3 次点名 + 离线身份阶段（新版原生模块提供 detectVideo 时走这条路） ──────────────

const LANES = [300, 700, 1100, 1500];

/** 假的原生模块：4 个人各站一道、衣着颜色各不相同，按原生的线格式返回（行数组 + UInt16 描述子 base64）。 */
function fakeDetectionNative({ duration = 45, hold = false, fail = null } = {}) {
  const width = 3 + 3 * 136;
  const words = new Uint16Array(width * LANES.length);
  LANES.forEach((_x, person) => {
    words.set([1, 1, 1], person * width);
    for (let region = 0; region < 3; region++) {
      words[person * width + 3 + region * 136 + 8 + person * 20 + region] = 52428;
      words[person * width + 3 + region * 136 + person] = 13107;
    }
  });
  const frames = [];
  for (let step = 0; step < duration * 10; step++) {
    frames.push({ t: step / 10, d: LANES.map((x, person) =>
      [x - 60, 300, x + 60, 700, 0.9, x, 700, person]) });
  }
  const response = {
    engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10, durationSeconds: duration,
    imageSize: { width: 1920, height: 1080 }, frames,
    descriptors: Buffer.from(new Uint8Array(words.buffer)).toString("base64"), descriptorRowWidth: width,
  };
  // hold：检测挂起，直到测试调用 release()（成功）或 fail(error)；pending 按调用顺序记下每一次检测。
  const native = {
    cancelCalls: 0, extracted: [], detectCalls: 0, pending: [], release: null, fail: null,
    detectVideo: () => {
      native.detectCalls += 1;
      if (fail) return Promise.reject(fail);
      if (!hold) return Promise.resolve(response);
      return new Promise((resolve, reject) => {
        const call = { resolve: () => resolve(response), reject };
        native.pending.push(call);
        native.release = call.resolve;
        native.fail = call.reject;
      });
    },
    extractVideoFrame: async ({ time }) => {
      native.extracted.push(time);
      return { uri: `file:///anchor-${time}.jpg`, timestamp: time, imageSize: { width: 1920, height: 1080 } };
    },
    getDetectionProgress: () => ({ processed: 5, expected: 10, running: true }),
    cancelDetection: () => { native.cancelCalls += 1; },
  };
  return native;
}

async function until(read, label) {
  for (let i = 0; i < 400; i++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function anchoredHarness(native, state = manualProject(), options = {}) {
  const h = harness(state, { ...options, stubs: { "expo-modules-core": { requireNativeModule: () => native } } });
  const hook = h.load("src/hooks/useAutoFormationAnalysis.ts").useAutoFormationAnalysis;
  return { h, hook };
}

async function nameEveryone(h, hook, anchorIndex, order = [0, 1, 2, 3]) {
  const naming = await until(() => {
    const current = h.render(hook).anchorNaming;
    return current?.anchorIndex === anchorIndex ? current : null;
  }, `naming round ${anchorIndex + 1}`);
  const statusWhileNaming = h.render(hook).status;
  // 第一次点名会先按从左到右编好号；这些测试走「清空，自己点」的路。
  if (naming.autoNumbered) h.render(hook).clearNaming();
  for (const lane of order) h.render(hook).placeNaming({ x: LANES[lane] / 1920, y: 500 / 1080 });
  h.render(hook).confirmNamings();
  return { ...naming, statusWhileNaming };
}

test("three namings drive the offline identity stage into a preview that can be corrected", async () => {
  const native = fakeDetectionNative({ duration: 70 });
  const { h, hook } = anchoredHarness(native);
  const pending = h.render(hook).run({ uri: "file:///dance.mov", duration: 70 }, 4);

  const first = await nameEveryone(h, hook, 0);
  assert.equal(first.anchorCount, 3);
  assert.equal(first.expectedPeople, 4);
  assert.equal(first.boxes.length, 4, "the frame's detection boxes are offered as a hint");
  assert.equal(first.imageUri, `file:///anchor-${native.extracted[0]}.jpg`);
  assert.equal(first.reference, null);
  assert.equal(first.statusWhileNaming, "idle", "naming happens on the video step, not behind the analysis spinner");
  assert.equal(h.state.analysisPreview ?? null, null);

  // 第二个时刻不合适：换一个。换完仍是第 2 次点名，时刻不同，且与第一次相隔至少 20 秒。
  const offered = await until(() => {
    const current = h.render(hook).anchorNaming;
    return current?.anchorIndex === 1 ? current : null;
  }, "second moment");
  assert.equal(offered.canChangeAnchor, true);
  h.render(hook).changeAnchor();
  const replaced = await until(() => {
    const current = h.render(hook).anchorNaming;
    return current?.anchorIndex === 1 && current.time !== offered.time ? current : null;
  }, "replacement moment");
  assert.ok(Math.abs(replaced.time - first.time) >= 20);
  assert.deepEqual(replaced.points, [undefined, undefined, undefined, undefined]);

  const second = await nameEveryone(h, hook, 1);
  assert.equal(second.time, replaced.time);
  assert.deepEqual(second.reference.points.map((point) => Math.round(point.x * 1920)), LANES);
  await nameEveryone(h, hook, 2);

  // 2026-12-04：点完名不再出预检卡拦一下，直接推断出结果（「一般 / 差」改在编排谱顶部提示）。
  await pending;
  assert.equal(h.render(hook).identityNotice, null);

  const preview = h.state.analysisPreview;
  assert.ok(preview, "identity result becomes the review preview");
  assert.equal(preview.identity.method, "anchored-offline-colour-v1");
  assert.equal(preview.identity.anchorTimes.length, 3);
  assert.deepEqual(preview.identity.usableClicks, [4, 4, 4]);
  assert.equal(preview.expectedPeople, 4);
  assert.ok(preview.formations.length >= 1);
  assert.equal(preview.targetCoverage.usableFrameCount, preview.targetCoverage.totalFrameCount);
  for (const frame of preview.frames) {
    assert.deepEqual(frame.persons.map((person) => [person.targetDancerId, person.footPoint.x]),
      LANES.map((x, index) => [index + 1, x]), `every dancer keeps the number given by the first naming at ${frame.timestamp}s`);
  }
  assert.equal(h.render(hook).status, "success");
  assert.match(h.alerts.at(-1)[0], /识别完成/);
  assert.equal(native.cancelCalls, 0);

  assert.equal(h.render(hook).swapDancersFrom(10, 1, 2), true);
  await until(() => !h.render(hook).repairing, "the swap to be worked out");
  const corrected = h.state.analysisPreview;
  assert.deepEqual(corrected.identity.corrections, [{ time: 10, a: 1, b: 2, placed: false }]);
  const at = (run, time) => Object.fromEntries(run.frames.find((frame) => frame.timestamp === time)
    .persons.map((person) => [person.targetDancerId, person.footPoint.x]));
  assert.deepEqual(at(corrected, 9), { 1: 300, 2: 700, 3: 1100, 4: 1500 });
  assert.deepEqual(at(corrected, 10), { 1: 700, 2: 300, 3: 1100, 4: 1500 });
  assert.equal(h.render(hook).swapDancersFrom(10, 1, 1), false);
});

// 2026-12-04（.workflow/dec-delivery/20-design.md 1.1、1.4）：第一次识别——先找人，再问人数（已填好），点完名直接成为作品，不弹窗。
test("a first recognition asks the count after detection, prefilled, and becomes the work without an alert", async () => {
  const native = fakeDetectionNative();
  const state = manualProject();
  state.choreography = { ...state.choreography, formations: [] };
  const { h, hook } = anchoredHarness(native, state);
  assert.equal(h.render(hook).completion, null);
  const pending = h.render(hook).run({ uri: "file:///dance.mov", duration: 45 });
  const people = await until(() => h.render(hook).peopleRequest, "people request after detection");
  assert.equal(native.detectCalls, 1, "detection ran before the count was asked");
  assert.equal(people.initial, 4, "the typical detected count is filled in");
  people.submit(4);
  for (const round of [0, 1, 2]) await nameEveryone(h, hook, round);
  await pending;
  const done = h.render(hook).completion;
  assert.ok(done && done.applied && done.formations >= 1, "the page is told it can open the score");
  assert.equal(h.state.analysisPreview ?? null, null, "nothing is left waiting to be adopted");
  assert.equal(h.state.choreography.formations.length, done.formations);
  assert.deepEqual(h.alerts, [], "no dialog stands between the user and the score");
  assert.equal(h.render(hook).identityNotice, null);
});

test("the numbering follows the order of the first naming", async () => {
  const native = fakeDetectionNative();
  const { h, hook } = anchoredHarness(native);
  const pending = h.render(hook).run({ uri: "file:///dance.mov", duration: 45 }, 4);
  const order = [2, 0, 3, 1];
  for (const round of [0, 1, 2]) await nameEveryone(h, hook, round, order);
  await pending;
  const frame = h.state.analysisPreview.frames[7];
  assert.deepEqual(frame.persons.map((person) => person.footPoint.x), order.map((lane) => LANES[lane]));
});

test("cancelling during naming leaves the project untouched", async () => {
  for (const stop of ["cancel-naming", "blur-naming"]) {
    const native = fakeDetectionNative();
    const { h, hook } = anchoredHarness(native);
    const before = JSON.stringify(h.state.choreography);
    const pending = h.render(hook).run({ uri: "file:///dance.mov", duration: 45 }, 4);
    await nameEveryone(h, hook, 0);
    if (stop === "cancel-naming") {
      await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "second round");
      h.render(hook).cancel();
    } else {
      await until(() => h.render(hook).anchorNaming?.anchorIndex === 1, "second round");
      h.blur();
    }
    await pending;
    const controller = h.render(hook);
    assert.equal(controller.anchorNaming, null, stop);
    assert.equal(controller.identityNotice, null, stop);
    assert.equal(h.state.analysisPreview ?? null, null, stop);
    assert.equal(h.state.activeAnalysisRequestId ?? null, null, stop);
    assert.equal(JSON.stringify(h.state.choreography), before, stop);
    assert.equal(h.alerts.length, 0, `${stop} must not announce a result`);
    assert.ok(native.cancelCalls >= 1, `${stop} tells the native side to stop`);
  }
});

test("leaving, replacing the source or a newer request ignores a late detection success or failure", async () => {
  for (const leave of ["blur", "unmount", "restore", "relink", "newer-request"]) {
    for (const fails of [false, true]) {
      const label = `${leave} ${fails ? "failure" : "success"}`;
      const native = fakeDetectionNative({ hold: true });
      const { h, hook } = anchoredHarness(native);
      const pending = h.render(hook).run({ uri: "file:///old.mov", duration: 45 }, 4);
      await until(() => native.release, "native detection to start");
      assert.equal(h.render(hook).status, "running");
      assert.equal(h.render(hook).stage, "detecting");
      if (leave === "restore") {
        h.dispatch({ type: "RESTORE_PROJECT_DATA", payload: {
          videoInfo: { uri: "file:///new.mov" }, videoStatus: "loaded", calibration: null,
          confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, formations: [],
          selectedFormationId: null,
        } });
        h.render(hook);
      } else if (leave === "relink") {
        h.dispatch({ type: "RELINK_VIDEO", payload: { uri: "file:///new.mov" } });
        h.render(hook);
      } else if (leave === "newer-request") {
        h.dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: { sourceRevision: h.state.sourceRevision, requestId: "newer-owner" } });
        h.render(hook);
      } else h[leave]();
      const before = h.state;
      const actionCount = h.actions.length;
      if (fails) native.fail(new Error("late error"));
      else native.release();
      await pending;
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(h.state, before, label);
      assert.equal(h.actions.length, actionCount, label);
      assert.equal(h.state.analysisPreview ?? null, null, label);
      assert.equal(h.state.autoAnalysis, null, label);
      assert.deepEqual(h.alerts, [], `${label} must not alert`);
      assert.equal(native.extracted.length, 0, `${label} must not move on to naming`);
    }
  }
});

test("cancel then retry keeps the new analysis active when the old detection settles", async () => {
  for (const fails of [false, true]) {
    const native = fakeDetectionNative({ hold: true });
    const state = manualProject();
    state.videoInfo = { uri: "file:///current.mov", duration: 45 };
    const { h, hook } = anchoredHarness(native, state);
    const oldRun = h.render(hook).run(state.videoInfo, 4);
    await until(() => native.pending.length === 1, "first detection");
    h.render(hook).cancel();
    const retry = h.render(hook).retry();
    await until(() => native.pending.length === 2, "second detection");
    const active = h.state.activeAnalysisRequestId;
    assert.ok(active);
    const before = h.state;
    if (fails) native.pending[0].reject(new Error("old failure"));
    else native.pending[0].resolve();
    await oldRun;
    assert.equal(h.state, before);
    assert.equal(h.state.activeAnalysisRequestId, active);
    assert.equal(h.render(hook).status, "running");
    assert.deepEqual(h.alerts, []);
    native.pending[1].resolve();
    // 2026-12-04：人数改到找完人以后问，默认填画面里最常见的人数。
    const people = await until(() => h.render(hook).peopleRequest, "people request after detection");
    assert.equal(people.initial, 4, "prefilled with the typical detected count");
    people.submit(4);
    for (const round of [0, 1, 2]) await nameEveryone(h, hook, round);
    await retry;
    assert.ok(h.state.analysisPreview, "the retried run produces the preview");
    assert.equal(h.state.choreography.formations[0].formationId, "manual-1", "existing work is not replaced without asking");
    assert.equal(h.state.activeAnalysisRequestId, null);
    assert.equal(h.render(hook).status, "success");
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0][0], /识别完成/);
  }
});

test("a failed detection keeps existing work, and a cancelled one ignores its late result", async () => {
  const state = manualProject();
  const native = fakeDetectionNative({ fail: new Error("decode failed") });
  const { h, hook } = anchoredHarness(native, state);
  await h.render(hook).run({ uri: "file:///video.mov", duration: 30 }, 4);
  const failed = h.render(hook);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /decode failed/);
  assert.deepEqual(h.state, state);
  assert.equal(h.actions.some((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS"), false);
  // 失败只在页面的红卡里说一次（status + error），不再另弹系统框让人多点一下。
  assert.deepEqual(h.alerts, []);

  const lateNative = fakeDetectionNative({ hold: true });
  const late = anchoredHarness(lateNative, state);
  const run = late.h.render(late.hook).run({ uri: "file:///old.mov", duration: 30 }, 4);
  await until(() => lateNative.release, "native detection to start");
  late.h.render(late.hook).cancel();
  assert.ok(lateNative.cancelCalls >= 1, "cancel tells the native side to stop");
  lateNative.release();
  await run;
  assert.equal(late.h.actions.some((action) => action.type === "SET_AUTO_FORMATION_ANALYSIS"), false);
  assert.equal(late.h.render(late.hook).status, "idle");
  assert.equal(late.h.render(late.hook).anchorNaming, null);
  assert.deepEqual(late.h.alerts, []);
});

test("a stale peopleRequest cannot go on to naming or alert after cancellation or leaving its source", async () => {
  for (const leave of ["cancel", "blur", "unmount", "restore", "relink"]) {
    const native = fakeDetectionNative();
    const { h, hook } = anchoredHarness(native, manualProject(), { platform: "ios" });
    const run = h.render(hook).run({ uri: "file:///old.mov", duration: 30 });
    // 人数在找完人以后问（2026-12-04）。
    const req = await until(() => h.render(hook).peopleRequest, `${leave}: peopleRequest must be open`);
    if (leave === "cancel") h.render(hook).cancel();
    else if (leave === "restore" || leave === "relink") {
      h.dispatch(leave === "restore" ? { type: "RESTORE_PROJECT_DATA", payload: {
        videoInfo: null, videoStatus: "idle", calibration: null, confirmedIds: [],
        correctionPointsMap: {}, correctedPathsMap: {}, formations: [], selectedFormationId: null,
      } } : { type: "RELINK_VIDEO", payload: { uri: "file:///original.mov" } });
      h.render(hook);
    } else h[leave]();
    const before = h.state;
    req.submit(4);
    await run;
    assert.equal(native.detectCalls, 1, leave);
    assert.equal(h.state, before, leave);
    assert.deepEqual(h.alerts, [], `${leave}: stale peopleRequest must not show a new alert`);
  }
  const native = fakeDetectionNative();
  const { h: current, hook } = anchoredHarness(native, manualProject(), { platform: "ios" });
  const run = current.render(hook).run({ uri: "file:///current.mov", duration: 30 });
  const req = await until(() => current.render(hook).peopleRequest, "peopleRequest");
  // 非法值被忽略，卡片保持打开；取消才结束。
  req.submit(0);
  req.submit(16);
  req.submit(2.5);
  assert.ok(current.render(hook).peopleRequest);
  req.cancel();
  await run;
  assert.equal(native.detectCalls, 1);
  assert.deepEqual(current.prompts, []);
  assert.deepEqual(current.alerts, []);
  assert.equal(current.state.activeAnalysisRequestId, null);
});

test("without the video detection module the run stops before asking for a dancer count", async () => {
  for (const platform of ["web", "ios"]) {
    const h = harness(manualProject(), { platform, stubs: {
      "expo-modules-core": { requireNativeModule: () => { throw new Error("Cannot find native module 'ChoreoPose'"); } },
    } });
    const module = h.load("src/hooks/useAutoFormationAnalysis.ts");
    await h.render(module.useAutoFormationAnalysis).run({ uri: "file:///video.mov", duration: 30 });
    const controller = h.render(module.useAutoFormationAnalysis);
    assert.equal(controller.status, "failed", platform);
    assert.equal(controller.error, module.VIDEO_DETECTION_UNAVAILABLE, platform);
    assert.deepEqual(h.prompts, [], `${platform}: no count prompt without a way to detect`);
    assert.deepEqual(h.alerts.map((args) => args[0]), ["自动识别暂不可用"], platform);
    assert.equal(h.state.activeAnalysisRequestId, null, platform);
  }
});

test("a video under 20 seconds asks before naming, and a dancer never named gets more moments before the run stops with a reason", async () => {
  const shortNative = fakeDetectionNative({ duration: 12 });
  const short = anchoredHarness(shortNative);
  const pendingShort = short.h.render(short.hook).run({ uri: "file:///short.mov", duration: 12 }, 4);
  const notice = await until(() => short.h.render(short.hook).identityNotice, "short video card");
  assert.equal(notice.kind, "short-video");
  assert.equal(short.h.render(short.hook).anchorNaming, null, "naming does not start before the user decides");
  short.h.render(short.hook).answerIdentityNotice(false);
  await pendingShort;
  assert.equal(short.h.state.analysisPreview ?? null, null);

  const native = fakeDetectionNative({ duration: 12 });
  const { h, hook } = anchoredHarness(native);
  const pending = h.render(hook).run({ uri: "file:///short.mov", duration: 12 }, 4);
  await until(() => h.render(hook).identityNotice, "short video card");
  h.render(hook).answerIdentityNotice(true);
  const naming = await until(() => h.render(hook).anchorNaming, "single naming round");
  assert.equal(naming.anchorCount, 1);
  h.render(hook).clearNaming();
  for (const lane of [0, 1, 2]) h.render(hook).placeNaming({ x: LANES[lane] / 1920, y: 500 / 1080 });
  h.render(hook).confirmNamings();
  assert.ok(h.render(hook).anchorNaming, "an incomplete round cannot be confirmed");
  h.render(hook).skipNaming();
  h.render(hook).confirmNamings();
  // 以前这里直接报错，点好的三个人白点；现在还有别的时刻就再给一个，没有了才停。
  let asked = 0;
  for (;;) {
    const step = await until(() => {
      const question = h.alerts.splice(0).at(-1);
      if (question) {
        assert.equal(question[0], "4 号还没有点到过");
        asked += 1;
        question[2].find((button) => button.text === "再点一个时刻").onPress();
      }
      const api = h.render(hook);
      return api.error ? "stopped" : api.anchorNaming?.anchorIndex === asked && asked > 0 ? "naming" : null;
    }, "another moment or the reason");
    if (step === "stopped") break;
    for (const lane of [0, 1, 2]) { h.render(hook).selectDancer(lane + 1); h.render(hook).placeNaming({ x: LANES[lane] / 1920, y: 500 / 1080 }); }
    h.render(hook).selectDancer(4);
    h.render(hook).skipNaming();
    h.render(hook).confirmNamings();
  }
  await pending;
  assert.ok(asked > 1, "more than one other moment was offered");
  assert.equal(h.state.analysisPreview ?? null, null);
  assert.equal(h.render(hook).status, "failed");
  assert.match(h.render(hook).error, /4 号.*看不见/);
});

function namingProps(points = []) {
  return {
    expectedPeople: 2, anchorIndex: 0, anchorCount: 3, time: 5, imageUri: "file:///anchor.jpg",
    imageSize: { width: 1920, height: 1080 }, boxes: [{ x1: .1, y1: .2, x2: .2, y2: .8 }], points,
    hints: ["舞者经常互相遮挡"], reference: null,
  };
}

function videoStepProps(extra) {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  return { calls, props: {
    analysisError: null, calibrationMode: false, calibrationPoints: [],
    onStartAnalysis: record("start"), onCreateManually: record("manual"), onRelinkVideo: record("relink"),
    onToggleCalibration() {}, onClearCalibration() {}, onCalibrationPoint() {},
    onPlaceNaming: record("point"), onUndoNaming: record("undo"), onSkipNaming: record("skip"),
    onConfirmNamings: record("confirm"), onCancelTargets: record("cancel"),
    onAnswerIdentityNotice: record("answer"), onSelectDancer: record("dancer"), ...extra,
  } };
}

// 主人 2026-11-30 把标地面改成推荐步骤；2026-12-04 起不再弹卡，只留一行可选入口（.workflow/dec-delivery/20-design.md 1.2）。
test("marking the floor is an optional one-line entry, never a card in front of the start button", () => {
  const state = manualProject();
  state.videoStatus = "loaded";
  state.videoInfo = { uri: "file:///video.mov", duration: 30 };
  state.calibration = null;
  const h = harness(state);
  const step = h.load("src/components/workflow/VideoStep.tsx").default;
  const toggles = [];
  const { props } = videoStepProps({ onToggleCalibration: () => toggles.push(true) });
  const tree = h.render(step, props);
  assert.doesNotMatch(renderedText(tree), /先标一下地面/);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "跳过标地面"), null);
  assert.match(renderedText(tree), /标一下舞台地面，前后排更准（点 4 个角，约 10 秒）。可以不做。/);
  find(tree, (n) => n.props?.accessibilityLabel === "标地面四角").props.onPress();
  assert.equal(toggles.length, 1);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "开始识别"));
  assert.doesNotMatch(renderedText(tree), /校准/);
});

test("the naming status line never says all done while two numbers sit on the same dancer", () => {
  // 2026-12-24 盲审第四轮 1.2：状态行写「已标 6/6 · 都点好了，点“下一个时刻”继续」，下面紧跟着两行「点在了同一个人身上」，
  // 底部按钮是灰的「有 2 处要重点」。三处说的要是同一件事。
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/VideoStep.tsx").default;
  const both = [{ x: .15, y: .5 }, { x: .15, y: .5 }];
  const clash = videoStepProps({ anchorNaming: { ...namingProps(both), activeDancer: null, explicit: false,
    problems: ["和 2 号点在了同一个人身上", "和 1 号点在了同一个人身上"] } });
  let tree = h.render(step, clash.props);
  assert.doesNotMatch(renderedText(tree), /都点好了/);
  assert.match(renderedText(tree), /有 2 处要重点：先点上面带「!」的编号，再在画面上点对的人/);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "下一个时刻").props.disabled, true);
  assert.match(renderedText(find(tree, (n) => n.props?.accessibilityLabel === "下一个时刻")), /有 2 处要重点/, "the button gives the same reason");

  // 选了要重点的编号：说现在重点几号。
  tree = h.render(step, videoStepProps({ anchorNaming: { ...clash.props.anchorNaming, activeDancer: 2, explicit: true } }).props);
  assert.match(renderedText(tree), /现在重点\s*2\s*号/);
  // 没有问题时还是原来那句。
  tree = h.render(step, videoStepProps({ anchorNaming: { ...namingProps([{ x: .15, y: .5 }, { x: .6, y: .5 }]), activeDancer: null, explicit: false } }).props);
  assert.match(renderedText(tree), /都点好了，点“下一个时刻”继续/);
});

test("naming panel turns a tap on the frame into a normalised point and gates the buttons", () => {
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/VideoStep.tsx").default;
  const { calls, props } = videoStepProps({ anchorNaming: namingProps() });
  let tree = h.render(step, props);
  assert.ok(find(tree, (n) => n.type === "Text" && [n.props.children].flat().join("") === "点出每位舞者（第 1/3 次）"));
  assert.ok(find(tree, (n) => n.type === "Text" && [n.props.children].flat().join("") === "提示：舞者经常互相遮挡"));
  assert.equal(find(tree, (n) => n.type === "VideoPanel"), null, "the video player is not shown while naming");
  find(tree, (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width: 400, height: 225 } } });
  tree = h.render(step, props);
  // 2026-11-22：画面可以放大了（见 anchorNamingZoom.test.mjs）。这里看全景下的换算：先回到全景，再按「落下 → 抬起」点。
  find(tree, (n) => n.props?.accessibilityLabel === "看全景")?.props.onPress();
  tree = h.render(step, props);
  const target = find(tree, (n) => n.props?.accessibilityLabel === "在 0:05 的画面上点 1 号舞者");
  // 60：点在人框里；300：离谁都远，不算（2026-12-23，以前照样落一个编号）；500：画框外面。
  for (const locationX of [60, 300, 500]) {
    const touch = { nativeEvent: { locationX, locationY: 90, pageX: locationX, pageY: 90, touches: [{ pageX: locationX, pageY: 90 }] } };
    target.props.onPanResponderGrant(touch);
    target.props.onPanResponderRelease(touch);
  }
  assert.equal(calls.length, 1, "only the tap on a dancer is recorded");
  assert.equal(calls[0][0], "point");
  assert.ok(Math.abs(calls[0][1].x - 0.15) < 1e-9 && Math.abs(calls[0][1].y - 0.4) < 1e-9);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "下一个时刻").props.disabled, true);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "撤销上一位舞者").props.disabled, true);
  find(tree, (n) => n.props?.accessibilityLabel === "1 号这个时刻看不见").props.onPress();
  assert.deepEqual(calls.at(-1), ["skip"]);
  find(tree, (n) => n.props?.accessibilityLabel === "标 2 号").props.onPress();
  assert.deepEqual(calls.at(-1), ["dancer", 2], "any number can be picked first");

  // 先标了 2 号：画面与"看不见"都跟着选中的编号走。
  const second = videoStepProps({ anchorNaming: { ...namingProps([undefined, { x: .15, y: .5 }]), activeDancer: 1 } });
  tree = h.render(step, second.props);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "标 2 号（已点）"));
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "在 0:05 的画面上点 1 号舞者"));
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "下一个时刻").props.disabled, true);

  const full = videoStepProps({ anchorNaming: { ...namingProps([{ x: .15, y: .5 }, null]), anchorIndex: 2, activeDancer: 2 } });
  tree = h.render(step, full.props);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "标 2 号（已标看不见）"));
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "在 0:05 的画面上点 2 号舞者"),
    "a marked number can be selected and marked again");
  const confirm = find(tree, (n) => n.props?.accessibilityLabel === "开始推断编号");
  assert.equal(confirm.props.disabled, false);
  confirm.props.onPress();
  find(tree, (n) => n.props?.accessibilityLabel === "取消点名").props.onPress();
  assert.deepEqual(full.calls, [["confirm"], ["cancel"]]);
});

// 盲审第十轮 1.10：第 2、3 次点名的页面上没有「上一个时刻」，点了下一步才想起刚才点错了，只能取消整个点名。
test("from the second moment on, the bottom bar can go back to the previous one, even with this page half marked", () => {
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/VideoStep.tsx").default;
  const went = [];
  const draw = (naming, extra = {}) => h.render(step, videoStepProps({ anchorNaming: { ...namingProps([{ x: .15, y: .5 }, undefined]), ...naming }, onPreviousNaming: () => went.push(true), ...extra }).props);
  const button = (tree) => find(tree, (n) => n.props?.accessibilityLabel === "上一个时刻" && n.props.onPress);
  assert.equal(button(draw({ anchorIndex: 0 })), null, "nothing before the first moment");
  const second = draw({ anchorIndex: 1 });
  assert.equal(button(second).props.disabled ?? false, false);
  button(second).props.onPress();
  assert.deepEqual(went, [true]);
  assert.ok(find(second, (n) => n.props?.accessibilityLabel === "取消点名"));
  assert.ok(find(second, (n) => n.props?.accessibilityLabel === "下一个时刻"));
  // 回到第一次：后面点过的会跟着换号，说一声。
  assert.match(renderedText(draw({ anchorIndex: 0, leadsLater: true })), /在这里换了谁的编号，后面点过的几次跟着换。/);
  assert.doesNotMatch(renderedText(draw({ anchorIndex: 0 })), /后面点过的几次/);
});

// 2026-12-04：点名后的预检卡取消了（不再拦），只剩「视频太短」这一张。
// 盲审第十轮 4.12：点名页只写编号，起过的名字一个都看不到。补点名时编号不变，名字跟着写；重新点一遍时编号从头编，只列出原来几号是谁供对照。
test("the naming page shows the names the user gave: on the pictures when adding a naming, as a list when naming from scratch", () => {
  const h = harness(manualProject());
  const panel = h.load("src/components/workflow/AnchorNamingPanel.tsx").default;
  const names = new Map([[2, "小雨"], [1, "大伟"]]);
  const reference = { imageUri: "file:///frame.jpg", imageSize: { width: 1280, height: 720 },
    boxes: [{ x1: .1, y1: .2, x2: .2, y2: .8 }, { x1: .5, y1: .2, x2: .6, y2: .8 }], points: [{ x: .15, y: .5 }, { x: .55, y: .5 }] };
  const { props } = videoStepProps({});
  const draw = (naming, extra = {}) => h.render(panel, { ...props, onPoint() {}, onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {}, naming: { ...namingProps(), ...naming }, names, ...extra });
  const former = (tree) => find(tree, (n) => n.props?.testID === "naming-former-names");
  const first = draw({ anchorIndex: 0 });
  assert.equal(renderedText(former(first)), "原来的编号：1 大伟、2 小雨");
  assert.equal(former(draw({ anchorIndex: 0 }, { names: new Map() })), null, "nobody named: no line");
  assert.equal(former(draw({ anchorIndex: 1, reference })), null, "said once, at the start");
  // 重新点的第 2 次：那张小图是「新的 2 号」，不能写上旧 2 号的名字。
  assert.doesNotMatch(renderedText(draw({ anchorIndex: 1, reference })), /小雨/);
  const repair = draw({ anchorIndex: 0, anchorCount: 1, repair: true, reference });
  assert.equal(former(repair), null);
  const crop = find(repair, (n) => /^2 号第一次的样子/.test(n.props?.accessibilityLabel ?? ""));
  assert.match(renderedText(crop), /2[\s\S]*小雨/);
});

test("the short-video card routes each button", () => {
  const h = harness(manualProject());
  const stepModule = h.load("src/components/workflow/VideoStep.tsx");
  const text = (tree) => { const out = []; (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (n.type === "Text") out.push([n.props.children].flat(Infinity).filter((c) => typeof c !== "object").join(""));
    [n.props?.children].flat(Infinity).forEach(walk);
  })(tree); return out.join("|"); };

  const short = videoStepProps({ identityNotice: { kind: "short-video", durationSeconds: 11.4 } });
  const tree = h.render(stepModule.default, short.props);
  assert.match(text(tree), /视频太短/);
  find(tree, (n) => n.props?.accessibilityLabel === "换一段视频").props.onPress();
  find(tree, (n) => n.props?.accessibilityLabel === "仍要识别").props.onPress();
  // 这个作品里已经有队形：点下去是打开它，按钮也这样叫（盲审第十轮 4.24）。
  find(tree, (n) => n.props?.accessibilityLabel === "改队形").props.onPress();
  assert.deepEqual(short.calls, [["answer", false], ["relink"], ["answer", true], ["answer", false], ["manual"]]);
  assert.equal(h.alerts.length, 0, "nothing has been named yet, so leaving needs no confirmation");

  const copy = stepModule.describeIdentityNotice({ kind: "short-video", durationSeconds: 5 });
  assert.equal(copy.declineLabel, "我自己摆队形", "nothing to open yet");
  for (const banned of ["自动识别", "精准", "%"]) {
    assert.equal(`${copy.title}${copy.text}`.includes(banned), false, `copy must not promise "${banned}"`);
  }
});

test("correction bar swaps two chosen numbers from the paused time", () => {
  const h = harness(manualProject(), { editor: { currentTime: 12.34 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const swaps = [];
  const props = { expectedPeople: 4, onSwap: (...args) => { swaps.push(args); return true; } };
  let tree = h.render(bar, props);
  const action = () => find(tree, (n) => n.props?.accessibilityLabel?.includes?.("对调"));
  assert.equal(action().props.disabled, true);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 2 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 3 号").props.onPress();
  tree = h.render(bar, props);
  assert.equal(action().props.accessibilityLabel, "从 12.3 秒到结尾对调 2 号和 3 号");
  action().props.onPress();
  assert.deepEqual(swaps, [[12.34, 2, 3, undefined]]);
  tree = h.render(bar, props);
  assert.equal(action().props.disabled, true, "the selection is cleared after a swap");
});


// 修串号第 3 步（2026-11-30）：对调默认只改到两人下一次被点名或又挤到一起的地方，按钮上事先写出起止；可以延长到结尾。
test("the swap button shows where the swap stops, and the swap can be extended to the end afterwards", () => {
  const h = harness(manualProject(), { editor: { currentTime: 12.34 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const swaps = [];
  const props = { expectedPeople: 4, onSwap: (...args) => { swaps.push(args); return true; },
    endFor: (time, a, b) => (a === 2 && b === 3 ? { time: 20, kind: "crowding" } : null) };
  let tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 2 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 3 号").props.onPress();
  tree = h.render(bar, props);
  const action = find(tree, (n) => n.props?.accessibilityLabel === "从 12.3 秒到 20.0 秒对调 2 号和 3 号");
  assert.ok(action, "the range is on the button before tapping");
  assert.match(renderedText(action), /0:12–0:20/);
  action.props.onPress();
  assert.deepEqual(swaps, [[12.34, 2, 3, 20]]);
  // 对调是后台算的：还没算完时不说「已对调」，也不给「一直改到结尾」。
  tree = h.render(bar, { ...props, busyText: "正在按对调重算队形…" });
  assert.match(renderedText(tree), /正在按对调重算队形…/);
  assert.doesNotMatch(renderedText(tree), /已对调/);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "后面也错？一直改到结尾"), null);
  const first = { ...props, lastSwap: { applied: true, keptManual: 0 } };
  tree = h.render(bar, first);
  assert.match(renderedText(tree), /已对调 2 ↔ 3，0:12–0:20。/);
  assert.match(renderedText(tree), /0:20 他俩又挤到一起，后面请另看。/);
  find(tree, (n) => n.props?.accessibilityLabel === "后面也错？一直改到结尾").props.onPress();
  assert.deepEqual(swaps.at(-1), [20, 2, 3], "extending swaps again from the end point, with no end");
  tree = h.render(bar, first);
  assert.doesNotMatch(renderedText(tree), /已对调|已延到结尾/, "the first result does not stand in for the extension");
  tree = h.render(bar, { ...props, lastSwap: { applied: true, keptManual: 0 } });
  assert.match(renderedText(tree), /2 ↔ 3 的对调已延到结尾/);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "后面也错？一直改到结尾"), null);
});

// 盲审第五轮 1.10 / 4.20：「已撤销上一次修改。」翻到别的队形、确认了几个队形以后还一直挂着。
test("what the last undo said goes away once the page moves to another formation or a formation is confirmed", () => {
  const h = harness(manualProject(), { editor: { currentTime: 12 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const props = { expectedPeople: 4, onSwap: () => true, onUndo: () => true, canUndo: true, resetKey: "f5:0" };
  const view = (extra = {}) => { h.render(bar, { ...props, ...extra }); return h.render(bar, { ...props, ...extra }); };
  find(view(), (n) => n.props?.accessibilityLabel === "撤销上一次对调或补点名").props.onPress();
  assert.match(renderedText(view()), /已撤销上一次修改。/);
  assert.match(renderedText(view()), /已撤销上一次修改。/, "it stays while nothing else happens");
  assert.doesNotMatch(renderedText(view({ resetKey: "f6:0" })), /已撤销上一次修改。/, "another formation: gone");
  find(view({ resetKey: "f6:0" }), (n) => n.props?.accessibilityLabel === "撤销上一次对调或补点名").props.onPress();
  assert.match(renderedText(view({ resetKey: "f6:0" })), /已撤销上一次修改。/);
  assert.doesNotMatch(renderedText(view({ resetKey: "f6:1" })), /已撤销上一次修改。/, "the last formation was confirmed in place: gone too");
});

// 盲审第七轮 1.2：停在队形中间对调，从停着的那一刻切开。给了 startFor 就从它说的那一刻换起，按钮、结果和真正换的是同一段。
test("the swap starts where startFor says, not at the paused moment, and the button says so", () => {
  const h = harness(manualProject(), { editor: { currentTime: 22.4 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const swaps = [];
  const props = { expectedPeople: 4, onSwap: (...args) => { swaps.push(args); return true; },
    startFor: () => 20, endFor: () => ({ time: 27.4, kind: "naming" }) };
  let tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 3 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 4 号").props.onPress();
  tree = h.render(bar, props);
  const action = find(tree, (n) => n.props?.accessibilityLabel === "从 20.0 秒到 27.4 秒对调 3 号和 4 号");
  assert.match(renderedText(action), /0:20–0:27/);
  action.props.onPress();
  assert.deepEqual(swaps, [[20, 3, 4, 27.4]]);
  tree = h.render(bar, { ...props, lastSwap: { applied: true, keptManual: 0 } });
  assert.match(renderedText(tree), /已对调 3 ↔ 4，0:20–0:27。/);
});

// 独立复查 2026-12-23：对调点下去就写「已对调」，可它是后台算的；没换成（算的时候作品变了、出错）时也照写。
test("a swap that did not go through is not reported as done", () => {
  const h = harness(manualProject(), { editor: { currentTime: 12.34 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const earlier = { applied: true, keptManual: 0 };
  const props = { expectedPeople: 4, onSwap: () => true, lastSwap: earlier,
    endFor: () => ({ time: 20, kind: "naming" }) };
  let tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 2 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 3 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "从 12.3 秒到 20.0 秒对调 2 号和 3 号").props.onPress();
  tree = h.render(bar, props);
  assert.doesNotMatch(renderedText(tree), /已对调 2/, "the result of an earlier swap is not this one's");
  // 还在算的时候又点了一个人：结果到了照样要说。
  find(tree, (n) => n.props?.accessibilityLabel === "选择 1 号").props.onPress();
  tree = h.render(bar, { ...props, lastSwap: { applied: false, keptManual: 0 } });
  assert.match(renderedText(tree), /对调没有生效，编号没有变。/);
  assert.doesNotMatch(renderedText(tree), /已对调 2/);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "后面也错？一直改到结尾"), null, "nothing to extend");
});

test("a swap that cannot start says so at once", () => {
  const h = harness(manualProject(), { editor: { currentTime: 12.34 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const props = { expectedPeople: 4, onSwap: () => false };
  let tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 2 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 3 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel?.includes?.("到结尾对调")).props.onPress();
  tree = h.render(bar, props);
  assert.match(renderedText(tree), /没有可对调的识别结果。/);
  assert.equal(find(tree, (n) => n.props?.accessibilityState?.selected === true)?.props.accessibilityLabel, "选择 2 号", "the pick is kept for another try");
});

test("doubtful dancers who bunched up get the reason, with a tappable time that jumps past the crowd", () => {
  const h = harness(manualProject(), { editor: { currentTime: 30 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const seeks = [];
  const props = { expectedPeople: 4, onSwap: () => true, doubtful: [2, 4],
    doubtEvents: [{ time: 12, dancers: [2, 4] }], onSeek: (time) => seeks.push(time) };
  const tree = h.render(bar, props);
  assert.match(renderedText(tree), /2、4 号在\s*0:12\s*挤到一起过，之后编号可能串了/);
  find(tree, (n) => n.props?.accessibilityLabel === "跳到 0:12").props.onPress();
  assert.deepEqual(seeks, [12.5]);
});

// 主人 2026-11-30：手动改过队形以后点对调"并没有对调"。现在对调统一改逐帧编号并重算之后的队形，
// 手动改过的队形保留并标待确认；提示要说视频编号已更新、几个手动队形没动。
test("after manual edits the correction bar says the video numbers changed and how many edited formations were kept", () => {
  const h = harness(manualProject(), { editor: { currentTime: 63 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const props = { expectedPeople: 4, onSwap: () => true };
  let tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 1 号").props.onPress();
  tree = h.render(bar, props);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 2 号").props.onPress();
  tree = h.render(bar, props);
  assert.match(renderedText(tree), /「对调」改这段视频编号并重算这段队形/);
  assert.doesNotMatch(renderedText(tree), /只交换这一刻起已有队形/);
  find(tree, (n) => n.props?.accessibilityLabel?.includes?.("从 63.0 秒到结尾对调")).props.onPress();
  tree = h.render(bar, props);
  assert.doesNotMatch(renderedText(tree), /已对调/, "not before it has been worked out");
  // 几个手动改过的队形没动，要等算完才知道（以前点下去就读，读到的总是 0）。
  tree = h.render(bar, { ...props, lastSwap: { applied: true, keptManual: 2 } });
  assert.match(renderedText(tree), /已对调 1 ↔ 2，1:03 到结尾。视频编号和这段的队形已更新。手动改过的 2 个队形没动，已标待确认。/);
  assert.doesNotMatch(renderedText(tree), /只交换了已有队形里两人的站位/);
});

// 设计稿 R-2：没选人时右边是「此处补点名」，选了人换成对调；点了补点名把结果那句话显示出来。
test("with nobody picked the correction bar offers tapping everyone here, and shows what happened", async () => {
  const h = harness(manualProject(), { editor: { currentTime: 64 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const asked = [];
  const props = { expectedPeople: 4, onSwap: () => true,
    onAddNaming: async (time) => { asked.push(time); return { text: "已按补点重新认人，前后的编号和队形都更新了。", done: true }; } };
  let tree = h.render(bar, props);
  assert.match(renderedText(tree), /编号不对？停在出错处，点两人对调或补点名/);
  find(tree, (n) => n.props?.accessibilityLabel === "此处补点名").props.onPress();
  await new Promise((resolve) => setTimeout(resolve, 0));
  tree = h.render(bar, props);
  assert.deepEqual(asked, [64]);
  assert.match(renderedText(tree), /已按补点重新认人/);
  find(tree, (n) => n.props?.accessibilityLabel === "选择 1 号").props.onPress();
  tree = h.render(bar, props);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "此处补点名"), null, "picking someone switches to swapping");
});

// 审查 C-03：改人数确认后失败（按新人数找不到看得清的画面），卡片退回输入视图，红字原因看得到，还能再改。
test("a failed change of dancer count after confirming goes back to the number field with the reason", () => {
  const h = harness(manualProject());
  const sheet = h.load("src/components/workflow/ExpectedPeopleSheet.tsx").default;
  const submitted = [];
  const props = { visible: true, mode: "change", initial: 4, max: 15, requireConfirm: true, errorText: null, onSubmit: (n) => submitted.push(n), onCancel() {} };
  let tree = h.render(sheet, props);
  find(tree, (n) => n.props?.accessibilityLabel === "舞者人数").props.onChangeText("6");
  tree = h.render(sheet, props);
  find(tree, (n) => n.props?.accessibilityLabel === "改人数").props.onPress();
  tree = h.render(sheet, props);
  assert.match(renderedText(tree), /改成 6 人？/);
  find(tree, (n) => n.props?.accessibilityLabel === "清空并改人数").props.onPress();
  assert.deepEqual(submitted, [6]);
  const failed = { ...props, errorText: "没有找到能看清 6 个人的画面" };
  h.render(sheet, failed);
  tree = h.render(sheet, failed);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "舞者人数"), "the number field is back");
  assert.match(renderedText(tree), /没有找到能看清 6 个人的画面/);
});

// 审查 41-1a 建议 3 当时定的是：找完人、等填人数时离开也要先问，因为找人的结果只在内存里，离开就白做了。
// 2026-12-25 起找人的结果跟着作品存下来（主人：识别一做完就存项目），第一次识别停在这里离开什么都不丢，不再问。
// 留不住的两种照旧要问：已经有结果的作品重新识别（重开后不读回这一份），和点过编号以后。
test("waiting for the dancer count asks before leaving only when the people found would be lost", () => {
  const request = { initial: 5, max: 15, submit() {}, cancel() {} };
  const busy = (extra, analysis) => {
    const h = harness({ ...manualProject(), ...extra }, { analysis: { status: "idle", peopleRequest: null, ...analysis } });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    h.render(screen);
    h.render(screen);
    return h.load("src/state/analysisBusy.ts").isAnalysisBusy();
  };
  const running = { activeAnalysisRequestId: "run-1" };
  const earlier = { engine: "coreml", platform: "ios", model: "m", sampleFps: 2, expectedPeople: 1, processedAt: "2026-12-24T00:00:00Z", applicationStatus: "applied",
    targetPoints: [], targetCoverage: { totalFrameCount: 1, usableFrameCount: 1 }, frames: [], segments: [], formations: [], formationTransitions: [] };
  assert.equal(busy(running, { peopleRequest: request, hasDetectionCache: true }), false, "first recognition: the people found are saved with the work");
  assert.equal(busy({ ...running, autoAnalysis: earlier }, { peopleRequest: request, hasDetectionCache: true }), true, "recognising again: this scan would be lost");
  assert.equal(busy(running, { status: "running", stage: "identifying", hasDetectionCache: true }), true, "numbers were marked");
  assert.equal(busy({}, {}), false, "nothing going on");
});

// 审查 41-1a 建议 4：从人数卡片去标地面再回来（同一次请求收起又露出），改过的人数不能变回默认值；新的一次请求才重填。
test("the dancer count you typed survives hiding the sheet for the same request, and a new request refills it", () => {
  const h = harness(manualProject());
  const sheet = h.load("src/components/workflow/ExpectedPeopleSheet.tsx").default;
  const first = {};
  const props = { visible: true, mode: "start", initial: 5, max: 15, requestKey: first, onSubmit() {}, onCancel() {} };
  const field = (tree) => find(tree, (n) => n.props?.accessibilityLabel === "舞者人数");
  h.render(sheet, props);
  let tree = h.render(sheet, props);
  assert.equal(field(tree).props.value, "5");
  field(tree).props.onChangeText("7");
  h.render(sheet, { ...props, visible: false });
  h.render(sheet, props);
  tree = h.render(sheet, props);
  assert.equal(field(tree).props.value, "7", "back from marking the floor: still what you typed");
  const next = { ...props, requestKey: {} };
  h.render(sheet, next);
  tree = h.render(sheet, next);
  assert.equal(field(tree).props.value, "5", "a new request starts from its own suggestion");
});

// 盲审第十轮 1.9：人数超过建议时说一声，不拦着。
test("more dancers than recommended gets a word about it, and nothing is blocked", () => {
  const h = harness(manualProject());
  const sheet = h.load("src/components/workflow/ExpectedPeopleSheet.tsx").default;
  const submitted = [];
  const props = { visible: true, mode: "start", initial: 5, max: 15, requestKey: {}, onSubmit: (people) => submitted.push(people), onCancel() {} };
  const draw = () => { h.render(sheet, props); return h.render(sheet, props); };
  const advice = () => find(draw(), (n) => n.props?.testID === "people-advice");
  assert.equal(renderedText(advice()), "5 人以内认得最准。");
  const minHeight = [advice().props.style].flat(Infinity).reduce((merged, part) => ({ ...merged, ...part }), {}).minHeight;
  assert.ok(minHeight >= 34, "room for two lines is always kept: + does not slide from under the finger");
  find(draw(), (n) => n.props?.accessibilityLabel === "增加一人").props.onPress();
  assert.match(renderedText(advice()), /^6 人也能识别，只是人越多越容易认错/);
  const start = find(draw(), (n) => n.props?.accessibilityLabel === "开始点名");
  assert.ok(!start.props.disabled);
  start.props.onPress();
  assert.deepEqual(submitted, [6]);
});

// 审查 C-11：一个队形都没切出来时，复核页仍给播放条和「存此刻」，不显示"上次识别未完成"。
test("an analysis that found no held formation still lets you scrub and save a moment", () => {
  const state = manualProject();
  state.choreography.formations = [];
  state.videoStatus = "loaded";
  state.videoInfo = { uri: "file:///video.mov", duration: 10 };
  state.analysisPreview = { formations: [], formationTransitions: [], frames: [], sampleFps: 10, segments: [], identity: { method: "anchored-offline-colour-v1" }, applicationStatus: "preview" };
  state.reviewSource = "preview";
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onSnapshotFormation() {} };
  h.render(component, props);
  const tree = h.render(component, props);
  assert.ok(find(tree, (node) => node.type === "ReviewTransport"), "the scrub bar is there to pick a moment");
  assert.doesNotMatch(renderedText(tree), /上次分析未完成/);
  assert.match(renderedText(tree), /没有找到大家同时站定 1\.5 秒以上的片段/);
});

// 审查 D-01：零队形预览下切到「当前队形」页签，不能出「存此刻」（存不了，会弹错），也不出预览的播放条。
test("switching to the current tab after an empty analysis does not offer saving a moment", () => {
  const state = manualProject();
  state.choreography.formations = [];
  state.videoStatus = "loaded";
  state.videoInfo = { uri: "file:///video.mov", duration: 10 };
  state.analysisPreview = { formations: [], formationTransitions: [], frames: [], sampleFps: 10, segments: [], identity: { method: "anchored-offline-colour-v1" }, applicationStatus: "preview" };
  state.reviewSource = "current";
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onSnapshotFormation() {} };
  h.render(component, props);
  const tree = h.render(component, props);
  assert.equal(find(tree, (node) => node.type === "ReviewTransport"), null);
  assert.doesNotMatch(renderedText(tree), /存此刻/);
});

test("naming can start from any number, re-mark one, and undo in the order marked", async () => {
  const native = fakeDetectionNative({ duration: 12 });
  const { h, hook } = anchoredHarness(native);
  const pending = h.render(hook).run({ uri: "file:///short.mov", duration: 12 }, 4);
  await until(() => h.render(hook).identityNotice, "short video card");
  h.render(hook).answerIdentityNotice(true);
  await until(() => h.render(hook).anchorNaming, "naming");
  h.render(hook).clearNaming();
  const at = (lane) => ({ x: LANES[lane] / 1920, y: 500 / 1080 });
  const state = () => h.render(hook).anchorNaming;
  assert.equal(state().activeDancer, 1);

  h.render(hook).selectDancer(3);
  h.render(hook).placeNaming(at(0));
  assert.deepEqual(state().points.map((p) => p && Math.round(p.x * 1920)), [undefined, undefined, 300, undefined]);
  assert.equal(state().activeDancer, 4, "after marking, the next unmarked number is offered");
  h.render(hook).placeNaming(at(1));
  assert.equal(state().activeDancer, 1, "wraps round to the numbers skipped earlier");
  h.render(hook).placeNaming(at(2));
  h.render(hook).confirmNamings();
  assert.ok(state(), "cannot continue while 2 is unmarked");
  h.render(hook).placeNaming(at(2));
  assert.deepEqual(state().points.map((p) => p && Math.round(p.x * 1920)), [1100, 1100, 300, 700]);

  // 2 号点错了：选回 2 号重点。
  h.render(hook).selectDancer(2);
  h.render(hook).placeNaming(at(3));
  assert.deepEqual(state().points.map((p) => p && Math.round(p.x * 1920)), [1100, 1500, 300, 700]);
  h.render(hook).undoNaming();
  // 2026-11-13：撤销是回到上一步的样子（2 号恢复成重点之前的那个点），不是清空。
  assert.equal(Math.round(state().points[1].x * 1920), 1100, "undo restores what the number had before the last mark");
  assert.equal(state().activeDancer, 2);
  h.render(hook).selectDancer(9);
  assert.equal(state().activeDancer, 2, "a number outside 1..K is ignored");
  h.render(hook).placeNaming(at(3));
  h.render(hook).confirmNamings();
  await pending;
  const frame = h.state.analysisPreview.frames[5];
  assert.deepEqual(Object.fromEntries(frame.persons.map((person) => [person.targetDancerId, person.footPoint.x])),
    { 1: 1100, 2: 1500, 3: 300, 4: 700 });
});

// 2026-11-24 盲审：作品里还没有队形时，预览下点「编辑」不声不响就把识别结果全部采用了。
// 不拦着问（没有东西会丢，2026-11 的决定保留），但进编辑页时要说一声已经采用。
test("adopting on the way into the editor from an empty project leaves a note for the editor to show", () => {
  const preview = {
    applicationStatus: "preview", processedAt: "2026-11-12T00:00:00.000Z", expectedPeople: 1, frames: [],
    formations: [{ formationId: "auto-form-1", name: "队形 1 · 一排", videoTime: 5, dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isAIGenerated: true, isManuallyEdited: false }],
    formationTransitions: [], segments: [],
  };
  const base = manualProject();
  const h = harness({ ...base, choreography: { ...base.choreography, formations: [] }, analysisPreview: preview, reviewSource: "preview" });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const notice = h.load("src/screens/editorEntryNotice.ts");
  assert.equal(notice.takeEditorEntryNotice(), null);
  find(h.render(screen), (node) => node.type === "ReviewStep").props.onEditFormation("auto-form-1");
  assert.equal(h.state.choreography.formations.length, 1);
  assert.match(notice.takeEditorEntryNotice() ?? "", /已换成新识别的队形/);
  assert.equal(notice.takeEditorEntryNotice(), null, "shown once");
});

test("every formation has an edit entry; editing a preview formation adopts the preview first, after asking", () => {
  const preview = {
    applicationStatus: "preview", processedAt: "2026-11-12T00:00:00.000Z", expectedPeople: 1, frames: [],
    formations: [{ formationId: "auto-form-1", name: "队形 1 · 一排", videoTime: 5, dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isAIGenerated: true, isManuallyEdited: false }],
    formationTransitions: [], segments: [],
  };
  const state = { ...manualProject(), analysisPreview: preview, reviewSource: "preview" };
  const h = harness(state);
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = () => find(h.render(screen), (node) => node.type === "ReviewStep");

  review().props.onEditFormation("auto-form-1");
  assert.equal(h.routes.length, 0, "nothing opens before the user answers");
  assert.equal(h.state.analysisPreview, preview);
  const [title, message, buttons] = h.alerts.at(-1);
  assert.equal(title, "先换成新的队形，再编辑");
  assert.match(message, /当前作品里的 1 个队形会被这些队形替换/);
  assert.match(message, /默认不沿用.*按同号沿用/);
  assert.deepEqual(buttons.map((button) => button.text), ["取消", "换成新的并编辑", "按同号沿用"]);

  buttons[1].onPress();
  assert.equal(h.state.analysisPreview, null);
  assert.equal(h.state.reviewSource, "current");
  assert.deepEqual(h.state.choreography.formations.map((formation) => formation.formationId), ["auto-form-1"]);
  assert.equal(h.state.choreography.formations[0].dancers[0].name, "1", "default choice leaves the manual project's name behind");
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "auto-form-1" } });

  // 已经是作品里的队形：直接打开，不再询问。
  const alertsBefore = h.alerts.length;
  review().props.onEditFormation("auto-form-1");
  assert.equal(h.alerts.length, alertsBefore);
  assert.equal(h.routes.length, 2);

  review().props.onOpenSync("overview");
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation-sync", params: { tab: "overview" } });
  assert.equal(h.navigationPlayback.at(-1), false, "playback is paused before leaving the page");
  // 手工作品的「播放队形」：告诉那一页到了就播。
  review().props.onOpenSync("sync", { play: true });
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation-sync", params: { tab: "sync", play: "1" } });
});

test("the review page offers sync playback, the overview and an edit button for the selected formation", () => {
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const calls = [];
  const tree = h.render(step, {
    pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {},
    onOpenSync: (tab) => calls.push(["sync", tab]), onEditFormation: (id) => calls.push(["edit", id]),
  });
  // 手工作品没有视频：去编排谱的入口是底部的「播放队形」，不叫「跟视频看」（见下面那条测试）。
  find(tree, (n) => n.props?.accessibilityLabel === "去编排谱播放队形").props.onPress();
  find(tree, (n) => n.props?.accessibilityLabel === "一览").props.onPress();
  find(tree, (n) => n.props?.accessibilityLabel === "编辑这个队形").props.onPress();
  assert.deepEqual(calls, [["sync", "sync"], ["sync", "overview"], ["edit", "manual-1"]]);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "在视频此刻加一个队形"),
    "with formations present the bottom button says what it really does");
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "我自己摆队形"), null);
});

function previewWith(ids) {
  const formation = (id, time) => ({ formationId: id, name: `队形 ${id.slice(-1)} · 一排`, videoTime: time, needsReview: true,
    dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isAIGenerated: true, isManuallyEdited: false });
  return {
    applicationStatus: "preview", processedAt: "2026-11-12T00:00:00.000Z", expectedPeople: 1, frames: [],
    targetCoverage: { totalFrameCount: 30, usableFrameCount: 30 },
    formations: ids.map((id, index) => formation(id, 5 + index * 10)),
    segments: ids.map((id, index) => ({ linkedFormationId: id, startTime: 3 + index * 10, endTime: 8 + index * 10 })),
    formationTransitions: ids.slice(1).map((id, index) => ({ transitionId: `t-${index}`, fromFormationId: ids[index], toFormationId: id, startTime: 8 + index * 10, endTime: 13 + index * 10, needsReview: true })),
  };
}

test("deleting the formation the review page is on keeps title, stage and video on one formation, and undo comes back to it", () => {
  // 2026-12-24 盲审第四轮 3.1：在编辑页改过队形 3，回检查页把它删掉，标题和队形图跳到最后一个「6/6 · 队形 6」，
  // 视频和时间条却停在 0:08。原因：删掉的正好是作品里「选中的队形」时，reducer 把选中换成最后一个，检查页把它当成
  // 「用户在编辑页换了队形」跟了过去，而且只换了标题、没拨时间。
  const state = manualProject();
  const base = state.choreography.formations[0];
  state.choreography.formations = [5, 15, 25, 35, 45].map((time, index) => ({ ...base, formationId: `f${index + 1}`,
    name: `队形 ${index + 1} · 一排`, videoTime: time, needsReview: index > 0 }));
  state.videoStatus = "loaded";
  state.videoInfo = { uri: "file:///stage.mov", duration: 50 };
  const h = harness(state);
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false };
  const page = () => { h.render(component, props); return h.render(component, props); };
  const selected = () => find(page(), (node) => node.type === "FormationReviewSequence").props.selectedItemId;
  const go = (id) => { const formation = h.state.choreography.formations.find((item) => item.formationId === id);
    find(page(), (node) => node.type === "FormationReviewSequence").props.onSelect({ type: "formation", id, time: formation.videoTime, formation }); };

  assert.equal(selected(), "f2", "the page opens on the first formation that needs review");
  go("f3");
  assert.equal(selected(), "f3");
  assert.equal(h.editor.currentTime, 25);
  // 进编辑页改它（编辑页打开时会把它记成作品里选中的队形），再回来。
  h.dispatch({ type: "SET_SELECTED_FORMATION_ID", payload: "f3" });
  assert.equal(selected(), "f3");

  h.dispatch({ type: "DELETE_FORMATION", payload: "f3" });
  assert.equal(h.state.selectedFormationId, "f5", "the store moves its own selection to the last formation");
  assert.equal(selected(), "f4", "the page lands on the formation that took the deleted one's place, not on the last one");
  assert.equal(h.editor.currentTime, 35, "and the video is on that formation's moment");
  assert.match(renderedText(page()), /3 \/ 4\s+·\s+队形 3 · 一排\s+0:35/, "the title names the same formation and moment");

  // 「撤销」：删掉的队形回来，页面回到它身上，时间也回去。
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(selected(), "f3");
  assert.equal(h.editor.currentTime, 25);

  // 没进过编辑页的队形删掉也一样：停在补上来的那个；删最后一个停在前一个。
  go("f4");
  assert.equal(selected(), "f4");
  h.dispatch({ type: "DELETE_FORMATION", payload: "f4" });
  assert.equal(selected(), "f5");
  assert.equal(h.editor.currentTime, 45);
  h.dispatch({ type: "DELETE_FORMATION", payload: "f5" });
  assert.equal(selected(), "f3");
  assert.equal(h.editor.currentTime, 25);
});

test("a formation can be called wrong: fix it or delete it, and deleting from a preview leaves the project alone", () => {
  const preview = previewWith(["auto-form-1", "auto-form-2", "auto-form-3"]);
  const state = { ...manualProject(), analysisPreview: preview, reviewSource: "preview" };
  const h = harness(state);
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const review = () => find(h.render(screen), (node) => node.type === "ReviewStep");
  const before = JSON.stringify(h.state.choreography.formations);

  review().props.onRejectFormation("auto-form-2");
  const [title, , buttons] = h.alerts.at(-1);
  assert.equal(title, "这个队形不对");
  assert.deepEqual(buttons.map((button) => button.text), ["取消", "去改这个队形", "删掉这个队形"]);
  assert.equal(h.state.analysisPreview.formations.length, 3, "nothing changes until the user picks");

  buttons[2].onPress();
  const after = h.state.analysisPreview;
  assert.deepEqual(after.formations.map((formation) => [formation.formationId, formation.name]),
    [["auto-form-1", "队形 1 · 一排"], ["auto-form-3", "队形 2 · 一排"]], "the rest are renumbered in order");
  assert.deepEqual(after.segments.map((segment) => segment.linkedFormationId), ["auto-form-1", "auto-form-3"]);
  assert.deepEqual(after.formationTransitions, [], "transitions into and out of the removed formation go with it");
  assert.equal(JSON.stringify(h.state.choreography.formations), before, "the saved work is untouched");
  assert.equal(h.state.reviewSource, "preview");

  buttons[1].onPress();
  assert.equal(h.alerts.at(-1)[0], "先换成新的队形，再编辑", "fixing a preview formation goes through the adopt-then-edit question");

  // 已经在作品里的队形：直接从作品里删。
  const current = harness(manualProject());
  const currentScreen = current.load("src/screens/GuidedProjectEditor.tsx").default;
  current.dispatch({ type: "ADD_FORMATION", payload: { formationId: "manual-2", name: "Second", videoTime: 9,
    dancers: [{ id: 1, name: "One", x: 60, y: 40 }], isAIGenerated: false, isManuallyEdited: true } });
  find(current.render(currentScreen), (node) => node.type === "ReviewStep").props.onRejectFormation("manual-2");
  current.alerts.at(-1)[2][2].onPress();
  assert.deepEqual(current.state.choreography.formations.map((formation) => formation.formationId), ["manual-1"]);
  // 2026-11-23 盲审：复核页删掉队形后没有任何撤销入口。删完要给一条撤销的路。
  const [deletedTitle, , deletedButtons] = current.alerts.at(-1);
  assert.match(deletedTitle, /已删掉/);
  current.render(currentScreen);
  deletedButtons.find((button) => button.text === "撤销").onPress();
  assert.deepEqual(current.state.choreography.formations.map((formation) => formation.formationId), ["manual-1", "manual-2"],
    "undo brings the deleted formation back");

  // 第 2 轮收尾：旧项目里存着的自动名「队形 N · 2-1-2」，删掉后的提示也按现在的名字显示「2-1-2（前后错开）」，和复核页标题一致。
  current.dispatch({ type: "ADD_FORMATION", payload: { formationId: "old-212", name: "队形 2 · 2-1-2", videoTime: 15,
    dancers: [{ id: 1, name: "One", x: 50, y: 50 }], isAIGenerated: true, isManuallyEdited: false } });
  find(current.render(currentScreen), (node) => node.type === "ReviewStep").props.onRejectFormation("old-212");
  current.alerts.at(-1)[2][2].onPress();
  // 它排第 3（前面有 manual-1、manual-2）：编号按位置显示（2026-12-23 盲审 2.5），存着的「队形 2」不改写。
  assert.equal(current.alerts.at(-1)[0], "已删掉“队形 3 · 2-1-2（前后错开）”", "an old stored auto name shows with the current 2-1-2 name");
  assert.deepEqual(current.state.choreography.formations.map((formation) => formation.formationId), ["manual-1", "manual-2"]);

  // 作品里只剩一个队形：不给「删掉」，否则项目会被送回「准备舞蹈视频」页，舞者全丢。
  find(current.render(currentScreen), (node) => node.type === "ReviewStep").props.onRejectFormation("manual-1");
  find(current.render(currentScreen), (node) => node.type === "ReviewStep").props.onRejectFormation("manual-2");
  current.alerts.at(-1)[2].find((button) => button.style === "destructive").onPress();
  current.alerts.at(-1)[2].find((button) => button.text !== "撤销")?.onPress?.();
  find(current.render(currentScreen), (node) => node.type === "ReviewStep").props.onRejectFormation("manual-1");
  const [, lastMessage, lastButtons] = current.alerts.at(-1);
  assert.equal(lastButtons.some((button) => button.style === "destructive"), false, "the only formation cannot be deleted");
  assert.match(lastMessage, /唯一/);
  assert.equal(current.state.choreography.formations.length, 1);

  // 预览里删掉的队形同样可以撤销。
  review().props.onRejectFormation("auto-form-3");
  h.alerts.at(-1)[2][2].onPress();
  assert.deepEqual(h.state.analysisPreview.formations.map((formation) => formation.formationId), ["auto-form-1"]);
  review();
  h.alerts.at(-1)[2].find((button) => button.text === "撤销").onPress();
  assert.deepEqual(h.state.analysisPreview.formations.map((formation) => formation.formationId), ["auto-form-1", "auto-form-3"]);
});

test("the review list shows formations only, offers a wrong option, and confirming also settles the move into it", () => {
  const preview = previewWith(["auto-form-1", "auto-form-2"]);
  const state = { ...manualProject(), analysisPreview: preview, reviewSource: "preview",
    videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 30, width: 1280, height: 720 } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const calls = [];
  const props = {
    pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview: (id) => calls.push(["formation", id]), onConfirmTransitionReview: (id) => calls.push(["transition", id]),
    onRelinkVideo() {}, onRejectFormation: (id) => calls.push(["reject", id]),
  };
  let tree = h.render(step, props);
  const sequence = find(tree, (n) => n.type === "FormationReviewSequence");
  assert.deepEqual(sequence.props.transitions, [], "no transition cards between formations");
  sequence.props.onSelect({ type: "formation", id: "auto-form-2", time: 15, formation: preview.formations[1] });
  tree = h.render(step, props);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "过渡正确"), null);
  find(tree, (n) => n.props?.accessibilityLabel === "这个队形不对").props.onPress();
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel === "队形正确"), null,
    "when the move into it is also pending, the button says so");
  find(tree, (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.deepEqual(calls, [["reject", "auto-form-2"], ["formation", "auto-form-2"], ["transition", "t-0"]]);
});

// 2026-12-23 盲审 2.5：中间「存此刻」插了一个队形以后，标题写「3/3 · 队形 2 · 一排」：前面按位置数，后面照存着的名字。
test("the review title numbers an automatic name by the formation's place, so both halves of the title agree", () => {
  const base = manualProject();
  const auto = (id, name, videoTime, extra = {}) => ({ formationId: id, name, videoTime, dancers: [{ id: 1, name: "One", x: 60, y: 40 }], isAIGenerated: true, isManuallyEdited: false, ...extra });
  const state = { ...base, choreography: { ...base.choreography, formations: [
    auto("auto-1", "队形 1 · 一排", 2), auto("snap", "新队形 0:05 · 一排", 5, { isAIGenerated: false }), auto("auto-2", "队形 2 · 一排", 9, { needsReview: true }),
  ] } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {} };
  h.render(step, props);
  const title = find(h.render(step, props), (node) => node.type === "Text" && /^3 \/ ?3|^3\/3/.test(renderedText(node).replace(/ /g, "")));
  assert.ok(title, "the pending third formation is the one shown");
  assert.equal(renderedText(title).replace(/\s+/g, " ").trim(), "3 / 3 · 队形 3 · 一排");

  // 删掉、存此刻替换时弹窗里的名字也是这个数。
  const page = harness(state, { platform: "ios" });
  const screen = page.load("src/screens/GuidedProjectEditor.tsx").default;
  find(page.render(screen), (node) => node.type === "ReviewStep").props.onRejectFormation("auto-2");
  page.alerts.at(-1)[2].find((button) => button.text === "删掉这个队形").onPress();
  assert.equal(page.alerts.at(-1)[0], "已删掉“队形 3 · 一排”");
});

// 2026-12-25 盲审第五轮 4.4：视频停在队形 2 开始前 0.1 秒，标题和队形图已经是队形 2，提示却写「下面仍是队形 1」。
test("the review note is told which formation is drawn below, so it cannot name another one", () => {
  const base = manualProject();
  const auto = (id, name, videoTime, extra = {}) => ({ formationId: id, name, videoTime, dancers: [{ id: 1, name: "One", x: 60, y: 40 }], isAIGenerated: true, isManuallyEdited: false, ...extra });
  const state = { ...base, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 },
    choreography: { ...base.choreography, formations: [auto("a", "队形 1 · 一排", 2), auto("b", "队形 2 · 一排", 9, { needsReview: true })] } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {} };
  h.render(step, props);
  h.editor.currentTime = 8.9;
  const tree = h.render(step, props);
  const text = renderedText(tree).replace(/\s+/g, " ");
  assert.match(text, /2 ?\/ ?2 · 队形 2/, "the page shows formation 2");
  assert.doesNotMatch(text, /下面仍是队形 1/);
  // 视频拖回换位中途、页面还停在队形 2 上（没有跟过去的那一下）：照实写下面是队形 2，不写队形 1。
  h.editor.currentTime = 7;
  assert.doesNotMatch(renderedText(h.render(step, props)), /下面仍是队形 1/);
});

// 2026-11-23 盲审：到最后一个队形时「下一个」消失，「不对」顶到它的位置，连点的最后一下点中「不对」。
// 2026-12-24：三轮盲审都有人在手工作品上卡住（第一轮 1.20、2.19、5.11、6.8，第二轮 4.24，第三轮 1.22、3.13、4.13）：
// 从编辑页返回落在给视频用的检查页，播放键是灰的、不说为什么，按钮叫「跟视频看」「视频与识别」，还有问识别结果的「不对」。
test("a project with no video gets a page without video controls: its way to play is 播放队形", () => {
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const opened = [];
  const tree = h.render(step, {
    pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {}, onPrepareVideo() {},
    onOpenSync: (tab, { beforeOpen, ...options }) => { beforeOpen?.(); opened.push([tab, options]); },
  });
  const labelled = (label) => find(tree, (n) => n.props?.accessibilityLabel === label);
  assert.equal(find(tree, (n) => n.type === "ReviewTransport").props.timelineOnly, true, "no dead play button, no speed button");
  assert.equal(labelled("这个队形不对"), null, "不对 asks about a recognition result; there is none here");
  assert.equal(labelled("跟视频看"), null);
  assert.equal(labelled("视频与识别"), null);
  assert.ok(labelled("导入视频来识别队形"), "the video entry says what it does for this project");
  assert.equal(labelled("下一个队形"), null);
  assert.equal(labelled("已经是最后一个队形"), null);
  labelled("去编排谱播放队形").props.onPress();
  // 盲审第五轮 2.3：按钮写的是「播放队形」，到了那一页就播，不是只换一页、再点一次同名的按钮。
  assert.deepEqual(opened, [["sync", { play: true }]]);
  assert.equal(h.editor.currentTime, 0, "it plays from the start");
});

test("on the last formation the next button stays in its place, switched off, so 不对 never slides under the thumb", () => {
  // 有视频的作品（没有视频的作品没有「不对」，见上一条）。
  const base = { ...manualProject(), videoStatus: "loaded", videoInfo: { uri: "file:///stage.mov", duration: 20 } };
  const state = { ...base, choreography: { ...base.choreography, formations: [...base.choreography.formations, {
    formationId: "manual-2", name: "Second", videoTime: 9, dancers: [{ id: 1, name: "One", x: 60, y: 40 }], isAIGenerated: false, isManuallyEdited: true }] } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onRejectFormation() {} };
  const labels = (tree) => { const out = []; find(tree, (n) => { if (n.props?.accessibilityRole === "button" && n.props.accessibilityLabel) out.push(n.props.accessibilityLabel); return false; }); return out; };
  let tree = h.render(step, props);
  const first = labels(tree);
  assert.ok(first.indexOf("下一个队形") >= 0 && first.indexOf("下一个队形") < first.indexOf("这个队形不对"));
  find(tree, (n) => n.props?.accessibilityLabel === "下一个队形").props.onPress();
  tree = h.render(step, props);
  const last = labels(tree);
  const slot = find(tree, (n) => n.props?.accessibilityLabel === "已经是最后一个队形");
  assert.ok(slot, "the slot is still there and says why it does nothing");
  assert.equal(slot.props.disabled, true);
  assert.equal(last.indexOf("已经是最后一个队形") - last.indexOf("这个队形不对"), first.indexOf("下一个队形") - first.indexOf("这个队形不对"),
    "不对 keeps its position in the row");
});

test("number tags sit above the head, and the reference is one cropped picture per dancer", () => {
  const h = harness(manualProject());
  const panel = h.load("src/components/workflow/AnchorNamingPanel.tsx");
  const boxes = [{ x1: .1, y1: .2, x2: .2, y2: .8 }, { x1: .15, y1: .3, x2: .5, y2: .9 }];
  assert.deepEqual(panel.boxForPoint(boxes, { x: .17, y: .5 }), boxes[0], "overlapping boxes: the smaller one");
  assert.equal(panel.boxForPoint(boxes, { x: .9, y: .9 }), null);
  assert.deepEqual(panel.markerAnchor(boxes, { x: .17, y: .5 }), { x: .15000000000000002, y: .2, above: true });
  assert.deepEqual(panel.markerAnchor(boxes, { x: .9, y: .9 }), { x: .9, y: .9, above: false });
  // 设计稿 M-03 / R-16：离顶边太近的贴到框内；左右夹在画面里，两位数编号不被切。
  assert.equal(panel.markerPlacement({ x: .5, y: .03, above: true }).inside, true);
  assert.equal(panel.markerPlacement({ x: .5, y: .3, above: true }).inside, false);
  assert.equal(panel.markerPlacement({ x: .995, y: .5, above: true }).x, .96);
  assert.equal(panel.markerPlacement({ x: .001, y: .5, above: true }).x, .04);
  // 审查 C-10：放大到右下角那一块时，按看得到的范围判断贴边。
  assert.equal(panel.markerPlacement({ x: .6, y: .52, above: true }, { zoom: 2, cx: .75, cy: .75 }).inside, true);
  assert.equal(panel.markerPlacement({ x: .6, y: .7, above: true }, { zoom: 2, cx: .75, cy: .75 }).inside, false);
  const layout = panel.cropLayout({ x1: .4, y1: .25, x2: .5, y2: .75 }, { width: 1920, height: 1080 }, 120);
  assert.equal(layout.imageHeight, 240, "the person's box fills the crop height");
  assert.equal(Math.round(layout.imageWidth), 427);
  assert.equal(layout.top, -60);
  assert.equal(Math.round(layout.left + 0.45 * layout.imageWidth), Math.round(layout.cropWidth / 2), "centred on the person");
  assert.equal(panel.cropLayout({ x1: .4, y1: .5, x2: .4, y2: .5 }, { width: 1920, height: 1080 }, 120), null);

  const selected = [];
  const tree = h.render(panel.default, {
    naming: { expectedPeople: 2, anchorIndex: 1, anchorCount: 3, time: 40, imageUri: "file:///b.jpg", imageSize: { width: 1920, height: 1080 },
      boxes, points: [undefined, undefined], activeDancer: 2, hints: [], canChangeAnchor: true,
      reference: { imageUri: "file:///a.jpg", imageSize: { width: 1920, height: 1080 }, boxes, points: [{ x: .17, y: .5 }, null] } },
    onPoint() {}, onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {}, onSelectDancer: (dancer) => selected.push(dancer),
  });
  const first = find(tree, (n) => n.props?.accessibilityLabel === "1 号第一次的样子，点一下现在标 1 号");
  assert.ok(first, "each dancer has a labelled crop");
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "2 号第一次的样子（第一次没看见），点一下现在标 2 号"));
  first.props.onPress();
  assert.deepEqual(selected, [1], "tapping a crop selects that number");
});

// ---- 2026-11-14：复核工作台（一屏、少点几下） ----

function reviewWorkbench(ids = ["auto-form-1", "auto-form-2", "auto-form-3"]) {
  const preview = previewWith(ids);
  const state = { ...manualProject(), analysisPreview: preview, reviewSource: "preview",
    videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const target = { source: "preview", processedAt: preview.processedAt };
  const props = {
    pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview: (id) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target, payload: id }),
    onConfirmTransitionReview: (id) => h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", target, payload: id }),
  };
  const render = () => { h.render(step, props); return h.render(step, props); };
  const selected = () => find(render(), (n) => n.type === "FormationReviewSequence").props.selectedItemId;
  return { h, render, selected, preview };
}

// 走查 H-4：检查页垫在编排谱下面时，把全 App 共用的播放时间拨到了第一个待确认的队形，
// 编排谱一打开白线就在 0:08，「一起播放」不从头放。盖着的时候不选、不拨；露出来再选。
test("under another page the review page leaves the playback time alone; once shown it lands on the first one waiting", () => {
  const preview = previewWith(["auto-form-1", "auto-form-2", "auto-form-3"]);
  preview.formations[0].needsReview = false;
  const state = { ...manualProject(), analysisPreview: preview, reviewSource: "preview",
    videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {} };
  const render = (extra) => { h.render(step, { ...props, ...extra }); return h.render(step, { ...props, ...extra }); };
  h.editor.currentTime = 2;
  const covered = render({ inBackground: true });
  assert.equal(h.editor.currentTime, 2, "the time the other page is showing is not touched");
  assert.equal(find(covered, (n) => n.type === "FormationReviewSequence").props.selectedItemId, null, "nothing is picked on the user's behalf yet");
  const shown = render({ inBackground: false });
  assert.equal(find(shown, (n) => n.type === "FormationReviewSequence").props.selectedItemId, "auto-form-2");
  assert.equal(h.editor.currentTime, 15, "and the video goes to that formation");
});

test("confirming a formation moves straight to the next one still waiting, with the video on it", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { h, render, selected } = reviewWorkbench();
  assert.equal(selected(), "auto-form-1");
  find(render(), (n) => n.props?.accessibilityLabel === "队形正确").props.onPress();
  assert.equal(h.state.analysisPreview.formations[0].needsReview, false);
  assert.equal(selected(), "auto-form-2", "no extra tap to reach the next formation");
  assert.equal(h.editor.currentTime, 15, "the video is on the next formation's moment");
  assert.equal(h.editor.isPlaying, false);

  // 手指连点的第二下落在刚跳过来、还没看过的队形上：不算。
  find(render(), (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.equal(selected(), "auto-form-2", "a double tap does not confirm the formation nobody has looked at");
  assert.equal(h.state.analysisPreview.formations[1].needsReview, true);
  assert.match(renderedText(render()), /队形 1.*已确认 撤销/, "what was just confirmed stays readable after the jump");

  t.mock.timers.tick(500);
  find(render(), (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.equal(selected(), "auto-form-3");
  t.mock.timers.tick(500);
  find(render(), (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.equal(selected(), "auto-form-3", "nothing left to confirm: stay where we are");
  assert.equal(find(render(), (n) => n.props?.accessibilityLabel?.endsWith?.("正确")), null);
  assert.match(renderedText(render()), /新识别的结果/);
});

// 2026-12-24 盲审第三轮 1.3、2.8：点首页的卡片，页面进入「正在打开」把入口都停用，松手那一下送不到，
// 回来以后卡片一直是按下的样子（变暗、缩小）。
test("a button switched off while it is held does not stay looking pressed when it comes back", () => {
  const h = harness(manualProject());
  const Button = h.load("src/components/motion/PressableScale.tsx").default;
  const look = (props) => { const node = h.render(Button, { accessibilityLabel: "card", ...props });
    return { node, style: [node.props.style].flat(Infinity).filter(Boolean).reduce((all, part) => ({ ...all, ...part }), {}) }; };
  assert.equal(look({}).style.opacity, 1);
  look({}).node.props.onPressIn({});
  assert.equal(look({}).style.opacity, 0.72, "held: dimmed");
  // 页面忙起来：按钮停用，松手事件不会来。
  look({ disabled: true });
  look({ disabled: true });
  const back = look({ disabled: false });
  assert.equal(back.style.opacity, 1, "enabled again: back to rest, not still pressed");
  assert.deepEqual(back.style.transform, [{ scale: 1 }]);
});

// 2026-12-23 走查：等识别的一分钟里，第 1 段进度条从一开始就是整条蓝的，像已经做完，也看不出在走。
// 盲审第十轮 1.9：什么样的视频效果好只写在视频页最下面，第一次导入直接开始识别，根本看不到。
test("while people are being found the page says what kind of video works best; once found it is about the next step", () => {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 45 } }, { platform: "ios" });
  const step = h.load("src/components/workflow/AnalysisStep.tsx").default;
  const best = (props) => find(h.render(step, { stage: "detecting", progress: 0.2, onCancel() {}, ...props }), (n) => n.props?.testID === "best-video");
  assert.match(renderedText(best({})), /舞者 5 人以内、服装容易区分、手机固定、画面明亮、20 秒以上/);
  assert.ok(best({ stage: null, progress: null }), "from the first moment");
  assert.equal(best({ stage: null, detected: true, awaitingPeople: true }), null);
  assert.equal(best({ stage: "identifying", detected: true }), null);
});

test("while people are being found the first segment fills with the real progress, starting empty", () => {
  const h = harness(manualProject());
  const step = h.load("src/components/workflow/AnalysisStep.tsx").default;
  const fill = (props) => find(h.render(step, { onCancel() {}, ...props }), (n) => n.props?.testID === "detect-progress-fill");
  const width = (node) => [node.props.style].flat(Infinity).filter(Boolean).reduce((all, part) => ({ ...all, ...part }), {}).width;
  assert.equal(width(fill({ stage: "detecting", progress: null })), "0%", "no number yet: empty, not full");
  assert.equal(width(fill({ stage: "detecting", progress: 0.426 })), "43%", "the same number the text shows");
  assert.equal(width(fill({ stage: "detecting", progress: 7 })), "100%", "never past the end");
  assert.equal(fill({ stage: "preparing", progress: 1 }), null, "once people are found the segment is simply done");
  assert.equal(fill({ stage: null, detected: true }), null);
});

// 2026-12-23 走查（两处都记了）：全部检查完，标题还是「队形已经准备好」，主按钮变成灰着的「最后一个」，没有去处。
test("when everything is confirmed the title says so and the main button leads to watching from the start", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const base = manualProject();
  const formation = (id, time) => ({ formationId: id, name: `队形 ${id.slice(-1)} · 一排`, videoTime: time, needsReview: true,
    dancers: [{ id: 1, name: "1", x: 40, y: 50 }], isAIGenerated: true, isManuallyEdited: false });
  const state = { ...base, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 },
    choreography: { ...base.choreography, formations: [formation("auto-form-1", 5), formation("auto-form-2", 15)] } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const opened = [];
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {}, onRejectFormation() {},
    onOpenSync: (tab, options) => { options.beforeOpen(); opened.push([tab, h.editor.currentTime, options.play]); },
    onConfirmFormationReview: (id) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target: { source: "saved" }, payload: id }),
    onConfirmTransitionReview() {} };
  const render = () => { h.render(step, props); return h.render(step, props); };
  const labels = (tree) => { const out = []; find(tree, (n) => { if (n.props?.accessibilityRole === "button" && n.props.accessibilityLabel) out.push(n.props.accessibilityLabel); return false; }); return out; };
  const watch = () => find(render(), (n) => n.props?.accessibilityLabel === "从头跟视频看");

  assert.equal(watch(), null, "not offered while something still waits");
  const before = labels(render());
  find(render(), (n) => n.props?.accessibilityLabel === "队形正确").props.onPress();
  t.mock.timers.tick(500);
  find(render(), (n) => n.props?.accessibilityLabel === "队形正确").props.onPress();
  assert.equal(h.state.choreography.formations.every((item) => item.needsReview !== true), true);

  const done = render();
  assert.match(renderedText(done), /待确认的都看完了/, "the formations nobody was asked about are not called confirmed");
  assert.doesNotMatch(renderedText(done), /队形已经准备好|最后一个/);
  assert.match(renderedText(done), /队形 2.*已确认 撤销/, "the last confirmation can still be taken back");
  const after = labels(done);
  assert.equal(after.indexOf("从头跟视频看") - after.indexOf("这个队形不对"), before.indexOf("队形正确") - before.indexOf("这个队形不对"),
    "the way out sits where 正确 was, so 不对 does not slide under the thumb");

  // 连点的第二下落在刚换上来的「从头看」上：不算，人还在这一页。
  watch().props.onPress();
  assert.deepEqual(opened, [], "a double tap does not carry the user away before the result is seen");
  t.mock.timers.tick(500);
  h.editor.currentTime = 23;
  watch().props.onPress();
  assert.deepEqual(opened, [["sync", 0, true]], "explicitly requests playback at the start");
  h.editor.currentTime = 12;
  find(render(), (n) => n.props?.accessibilityLabel === "跟视频看" && n.props.accessibilityRole === "button").props.onPress();
  assert.deepEqual(opened.at(-1), ["sync", 12, undefined], "the ordinary shortcut stays at the current time and does not request play");
});

// 本来就没有待确认的作品：不说「待确认的都看完了」（没有待确认过什么），但出口一样在。
test("a work with nothing to confirm keeps its plain title and still offers the way to watch", () => {
  const base = manualProject();
  const state = { ...base, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 } };
  const h = harness(state);
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onOpenSync() {}, onConfirmFormationReview() {}, onConfirmTransitionReview() {} };
  h.render(step, props);
  const tree = h.render(step, props);
  assert.match(renderedText(tree), /队形已经准备好/);
  assert.doesNotMatch(renderedText(tree), /都看完了|已确认/);
  assert.ok(find(tree, (n) => n.props?.accessibilityLabel === "从头跟视频看"));
});

test("a confirmation can be taken back from the line under the title, and the page returns to that formation", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { h, render, selected } = reviewWorkbench();
  const undo = () => find(render(), (n) => n.props?.accessibilityLabel === "撤销刚才的确认");
  assert.equal(undo(), null, "nothing to take back yet");
  find(render(), (n) => n.props?.accessibilityLabel === "队形正确").props.onPress();
  assert.equal(selected(), "auto-form-2");
  // 盲审第十轮 1.24：以前只有字那么大（32×16）能点。触区 44 见方，多出来的往下伸，那一行自己还是 16 高，不推舞台。
  const box = [undo().props.style].flat(Infinity).reduce((merged, part) => ({ ...merged, ...part }), {});
  assert.ok(box.height >= 44 && box.minWidth >= 44, `${box.minWidth} × ${box.height}`);
  const row = find(render(), (n) => [n.props?.children].flat(Infinity).some((child) => child?.props?.label === "撤销刚才的确认" || child?.props?.accessibilityLabel === "撤销刚才的确认"));
  const rowStyle = [row.props.style].flat(Infinity).reduce((merged, part) => ({ ...merged, ...part }), {});
  assert.equal(rowStyle.height, 16, "the line itself stays one line high");
  undo().props.onPress();
  assert.equal(h.state.analysisPreview.formations[0].needsReview, true, "waiting for a check again");
  assert.equal(selected(), "auto-form-1", "back on the formation it was about");
  assert.equal(h.editor.currentTime, h.state.analysisPreview.formations[0].videoTime, "and the video is back on its moment");
  assert.equal(undo(), null);
  // 撤销后马上能重新确认，不被防连点挡住。
  find(render(), (n) => n.props?.accessibilityLabel === "队形正确").props.onPress();
  assert.equal(h.state.analysisPreview.formations[0].needsReview, false);

  // 换位也一起确认时是两步改动，撤销要两步都退回。
  t.mock.timers.tick(500);
  const transitionsBefore = h.state.analysisPreview.formationTransitions;
  find(render(), (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.equal(selected(), "auto-form-3");
  undo().props.onPress();
  assert.equal(selected(), "auto-form-2");
  assert.equal(h.state.analysisPreview.formations[1].needsReview, true);
  assert.equal(h.state.analysisPreview.formationTransitions, transitionsBefore);

  // 自己换到别的队形以后，这句话不再跟着。
  find(render(), (n) => n.props?.accessibilityLabel === "队形与过渡正确").props.onPress();
  assert.ok(undo());
  const sequence = find(render(), (n) => n.type === "FormationReviewSequence");
  sequence.props.onSelect({ id: "auto-form-1", type: "formation", time: h.state.analysisPreview.formations[0].videoTime, formation: h.state.analysisPreview.formations[0] });
  assert.equal(undo(), null);
});

// 同一视频重识别时，两份结果很可能用相同的卡片 ID。让自动跳转前后都撞上同一个 ID。
function reviewWithMatchingIds(source, pair = false) {
  const base = manualProject();
  const ids = ["f1", "f2", "f3"];
  const applied = { ...previewWith(ids), applicationStatus: "applied" };
  const preview = previewWith(ids);
  if (pair) for (const run of [applied, preview]) run.formations[0].needsReview = false;
  const h = harness({
    ...base, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 40, width: 1280, height: 720 },
    choreography: { ...base.choreography, formations: applied.formations }, formationTransitions: applied.formationTransitions,
    autoAnalysis: applied, analysisPreview: preview, reviewSource: source,
  });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const read = (label) => {
    const target = { source: h.state.reviewSource, processedAt: preview.processedAt };
    const props = {
      pendingApplication: target.source === "preview", onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
      onSelectReviewSource: (payload) => h.dispatch({ type: "SET_REVIEW_SOURCE", payload }),
      onConfirmFormationReview: (payload) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target, payload }),
      onConfirmTransitionReview: (payload) => h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", target, payload }),
    };
    h.render(step, props);
    return find(h.render(step, props), n => n.props?.accessibilityLabel === label);
  };
  read(pair ? "队形与过渡正确" : "队形正确").props.onPress();
  const undo = () => read("撤销刚才的确认");
  const oldPress = undo().props.onPress;
  return { h, read, undo, oldPress };
}

for (const source of ["current", "preview"]) {
  test(`a confirmation cannot undo a hidden result after leaving ${source}`, () => {
    const { h, read, undo, oldPress } = reviewWithMatchingIds(source, source === "preview");
    read(source === "preview" ? "现在的" : "新识别的").props.onPress();
    const switched = h.state;
    assert.equal(undo(), null);
    oldPress();
    assert.equal(h.state, switched, "delayed press leaves both results unchanged");
    read(source === "preview" ? "新识别的" : "现在的").props.onPress();
    assert.equal(undo(), null, "coming back does not resurrect the old action");
  });
}

test("a confirmation cannot undo a hand edit that reused the same history depth", () => {
  const { h, undo, oldPress } = reviewWithMatchingIds("current");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  const dancer = h.state.choreography.formations[0].dancers[0];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ ...dancer, x: 58 }] } });
  assert.equal(h.state.formationEditHistoryPast.length, 1);
  const visible = undo();
  oldPress();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 58);
  assert.equal(visible, null);
});

test("a confirmation cannot undo twice when two presses arrive before the next render", () => {
  const { h, read, oldPress } = reviewWithMatchingIds("current");
  // 第一次按键应只撤掉确认。旧回调再来一次也不能移走后来加入的站位。
  oldPress();
  const dancer = h.state.choreography.formations[0].dancers[0];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "f1", dancers: [{ ...dancer, x: 58 }] } });
  oldPress();
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 58);
  assert.equal(read("撤销刚才的确认"), null);
});

test("switching to the raw positions keeps the switch on screen so the user can switch back", () => {
  const { h, render } = reviewWorkbench();
  const first = h.state.analysisPreview.formations[0];
  first.rawDancers = first.dancers.map((dancer) => ({ ...dancer, x: dancer.x + 6 }));
  const radio = (label) => find(render(), (n) => n.props?.accessibilityLabel === label);
  assert.ok(radio("显示识别到的原始站位"), "the formation was tidied, so both views are offered");
  radio("显示识别到的原始站位").props.onPress();
  assert.equal(radio("显示识别到的原始站位").props.accessibilityState.selected, true);
  assert.ok(radio("显示标准队形"), "the way back is still there");
  radio("显示标准队形").props.onPress();
  assert.equal(radio("显示标准队形").props.accessibilityState.selected, true);
});

// 盲审第五轮 4.7：播放时页面悄悄换到后面的队形，「正确」确认的是没看过的那个。
// 页面停着的队形还待确认时，把它交给播放条（播到它站定段末尾就停，见 reviewHoldAtEnd.test.mjs）；停下后说一句为什么停。
test("a pending formation is handed to the transport to stop at, and the page says why the video stopped", () => {
  const { h, render, selected } = reviewWorkbench();
  const transport = () => find(render(), (n) => n.type === "ReviewTransport");
  const note = () => find(render(), (n) => n.props?.testID === "review-held-note");
  const id = selected();
  assert.equal(h.state.analysisPreview.formations.find((f) => f.formationId === id).needsReview, true);
  assert.equal(transport().props.holdFormationId, id, "the formation on the page is the one playback must not walk away from");
  assert.equal(note(), null);
  h.editor.isPlaying = false;
  h.editor.currentTime = 8.05;
  transport().props.onHeldAtEnd(id, 8.05);
  assert.match(renderedText(note()), /这个队形播完了，停在这儿等你确认/);
  h.editor.currentTime = 9;
  assert.equal(note(), null, "dragged somewhere else: the sentence no longer applies");
  h.editor.currentTime = 8.05;
  h.editor.isPlaying = true;
  assert.equal(note(), null, "playing again: gone");
  h.editor.isPlaying = false;
  assert.ok(note());
  // 确认以后页面去了下一个待确认的队形：那句话不跟过去，交给播放条的也换成新的这个。
  find(render(), (n) => /正确$/.test(n.props?.accessibilityLabel ?? "") && n.props?.accessibilityRole === "button").props.onPress();
  render();
  assert.notEqual(selected(), id);
  assert.equal(note(), null);
  assert.equal(transport().props.holdFormationId, selected());
});

// 盲审第五轮 4.8：从「过渡待确认」那张卡去「跟视频看一遍」，回来落在视频停着的前一个队形上，要再点一下才能确认。
test("coming back from watching with the video returns to the pending card the user left, not to where the video stopped", () => {
  const { h, render, selected } = reviewWorkbench();
  const opened = [];
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const target = { source: "preview", processedAt: h.state.analysisPreview.processedAt };
  let refuse = false;
  const props = {
    pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview: (id) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", target, payload: id }),
    onConfirmTransitionReview: (id) => h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", target, payload: id }),
    onOpenSync: (tab, options) => { if (!refuse) options.beforeOpen(); opened.push(tab); },
  };
  const view = () => { h.render(step, props); return h.render(step, props); };
  const now = () => find(view(), (n) => n.type === "FormationReviewSequence").props.selectedItemId;
  const transport = () => find(view(), (n) => n.type === "ReviewTransport");
  const left = now();
  assert.equal(left, selected());
  const watch = () => find(view(), (n) => n.props?.accessibilityLabel === "跟视频看" && n.props?.accessibilityRole === "button").props.onPress();
  // 过去之前可能先问一句（正在重新认人）；选了「留下」就还在这一页，照常跟着视频走。
  refuse = true;
  watch();
  transport().props.onPlayheadFormation("auto-form-3");
  assert.equal(now(), "auto-form-3", "stayed: the title and 正确 must not stick to the formation left behind");
  transport().props.onPlayheadFormation(left);
  assert.equal(now(), left);
  refuse = false; opened.length = 0;
  watch();
  assert.deepEqual(opened, ["sync"]);
  // 在那一页把视频播到了第三个队形：这边盖在底下，不跟着换。
  h.editor.currentTime = 24;
  transport().props.onPlayheadFormation("auto-form-3");
  assert.equal(now(), left, "the page underneath does not follow while the user is away");
  h.focus();
  assert.equal(now(), left);
  assert.equal(h.editor.currentTime, h.state.analysisPreview.formations.find((f) => f.formationId === left).videoTime, "the video is back at that formation too");
  assert.equal(h.editor.isPlaying, false);
  // 回来以后照常跟着视频走。
  transport().props.onPlayheadFormation("auto-form-3");
  assert.equal(now(), "auto-form-3");
});

test("the stage follows the video: reaching another formation's time shows that formation without pausing or seeking", () => {
  const { h, render, selected } = reviewWorkbench();
  render();
  h.editor.isPlaying = true;
  h.editor.currentTime = 24;
  find(render(), (n) => n.type === "ReviewTransport").props.onPlayheadFormation("auto-form-3");
  assert.equal(selected(), "auto-form-3");
  assert.equal(h.editor.isPlaying, true, "following the video must not pause it");
  assert.equal(h.editor.currentTime, 24, "nor move it");
  const transport = find(render(), (n) => n.type === "ReviewTransport");
  assert.deepEqual(transport.props.timeline.map((block) => [block.formationId, block.start, block.end]),
    [["auto-form-1", 3, 8], ["auto-form-2", 13, 18], ["auto-form-3", 23, 28]], "the bar shows every formation and the gaps between them");
});

test("the whole review is one screen: video, time bar, who-is-who, stage and actions, with no page-level scrolling", () => {
  const { render } = reviewWorkbench();
  const tree = render();
  assert.equal(tree.type, "View", "the page itself is not a scroll view");
  const seen = [];
  const scrolls = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (typeof node.type === "string") seen.push(node.type);
    if (node.type === "ScrollView") scrolls.push(node);
    [node.props?.children].flat(Infinity).forEach(walk);
  })(tree);
  const order = ["VideoPanel", "ReviewTransport", "FormationReviewSequence"].map((type) => seen.indexOf(type));
  assert.ok(order.every((index) => index >= 0) && order[0] < order[1] && order[1] < order[2], `order ${order}`);
  assert.equal(find(tree, (n) => n.type === "VideoPanel").props.hideControls, true,
    "the page has one transport, not a second one inside the video");
  assert.ok(scrolls.every((node) => node.props.horizontal === true || node.props.scrollEnabled === false), "only sideways strips may scroll");
  const lastAction = seen.lastIndexOf("Pressable");
  assert.ok(lastAction > order[2], "the action row comes after the stage");
});

test("on a landscape iPad the review splits into two columns: video side and stage side, same order, one screen", () => {
  const { render } = reviewWorkbench();
  const layoutTo = (width, height) => find(render(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  const types = (node) => {
    const seen = [];
    (function walk(child) {
      if (!child || typeof child !== "object") return;
      if (typeof child.type === "string") seen.push(child.type);
      [child.props?.children].flat(Infinity).forEach(walk);
    })(node);
    return seen;
  };

  layoutTo(1180, 700);
  let tree = render();
  const split = find(tree, (n) => n.props?.testID === "review-side-by-side");
  assert.ok(split, "a wide, landscape review area goes side by side");
  const [media, stage] = [split.props.children].flat(Infinity).filter((child) => child && typeof child === "object");
  assert.deepEqual(["VideoPanel", "ReviewTransport"].map((type) => types(media).includes(type)), [true, true], "left: video and time bar");
  assert.equal(types(media).includes("FormationReviewSequence"), false);
  assert.ok(types(stage).includes("FormationReviewSequence"), "right: the stage");
  assert.ok(find(stage, (n) => n.props?.accessibilityLabel === "队形正确"), "and the actions under it");
  const videoHeight = find(tree, (n) => n.type === "VideoPanel").props.fillHeight;
  assert.ok(videoHeight > 225 && videoHeight <= 700 * 0.62, `video uses the column width but leaves room below it (${videoHeight})`);
  assert.equal(find(tree, (n) => n.type === "ScrollView" && !n.props.horizontal && n.props.scrollEnabled !== false), null, "still one screen, no page scroll");

  layoutTo(820, 1000);
  assert.equal(find(render(), (n) => n.props?.testID === "review-side-by-side"), null, "a portrait iPad keeps the stacked order");
  layoutTo(390, 700);
  assert.equal(find(render(), (n) => n.props?.testID === "review-side-by-side"), null, "and so does a phone");
});

test("with nothing in the work yet, editing a preview formation adopts it and opens it without asking", () => {
  const preview = previewWith(["auto-form-1", "auto-form-2"]);
  const base = manualProject();
  const state = { ...base, choreography: { ...base.choreography, formations: [] }, analysisPreview: preview, reviewSource: "preview" };
  const h = harness(state);
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  find(h.render(screen), (node) => node.type === "ReviewStep").props.onEditFormation("auto-form-2");
  assert.equal(h.alerts.length, 0, "there is nothing to lose, so no question");
  assert.deepEqual(h.state.choreography.formations.map((formation) => formation.formationId), ["auto-form-1", "auto-form-2"]);
  assert.equal(h.state.reviewSource, "current");
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: "auto-form-2" } });
});

test("a first analysis becomes the work at once; with formations already there it stays a preview", () => {
  for (const hasWork of [false, true]) {
    const base = manualProject();
    const h = harness(hasWork ? base : { ...base, choreography: { ...base.choreography, formations: [] } });
    const run = previewWith(["auto-form-1"]);
    // 识别完成时 hook 连着发这两条。
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: run });
    h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: run, sourceRevision: h.state.sourceRevision, expectedPreview: run });
    if (hasWork) {
      assert.equal(h.state.reviewSource, "preview");
      assert.deepEqual(h.state.choreography.formations.map((formation) => formation.formationId), ["manual-1"], "existing work is never replaced silently");
    } else {
      assert.equal(h.state.analysisPreview, null);
      assert.equal(h.state.autoAnalysis.applicationStatus, "applied");
      assert.deepEqual(h.state.choreography.formations.map((formation) => formation.formationId), ["auto-form-1"]);
    }
  }
  const source = readFileSync(path.resolve(sourceRoot, "src/hooks/useAutoFormationAnalysis.ts"), "utf8");
  assert.match(source, /type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket \}\);[\s\S]{0,400}type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis, sourceRevision: ticket\.sourceRevision, expectedPreview: analysis \}\);/);
});

test("the who-is-who strip shows each number's cropped picture, swaps two tapped people, and explains when swapping is locked", () => {
  const h = harness(manualProject(), { editor: { currentTime: 65 } });
  const bar = h.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  // 2026-11-30 起每人各取最清楚的一刻：小图按人给画面（1 号取自 45 秒，2 号取自 90 秒）。
  const reference = { imageUris: ["file:///anchor-45.jpg", "file:///anchor-90.jpg", null], dancerTimes: [45, 90, null], times: [45, 90],
    imageSize: { width: 1280, height: 720 },
    dancerBoxes: [{ x1: .1, y1: .4, x2: .2, y2: .9 }, { x1: .3, y1: .4, x2: .4, y2: .9 }, null] };
  const swaps = [];
  const props = { expectedPeople: 3, reference, onSwap: (...args) => { swaps.push(args); return true; } };
  let tree = h.render(bar, props);
  const person = (id) => find(tree, (n) => n.props?.accessibilityLabel === `选择 ${id} 号`);
  const picture = (id) => find(person(id), (n) => typeof n.props?.source?.uri === "string" && n.props.source.uri.startsWith("file:///anchor-"));
  assert.ok(picture(1) && picture(2), "numbered dancers show their picture from the naming moment");
  assert.equal(picture(1).props.source.uri, "file:///anchor-45.jpg");
  assert.equal(picture(2).props.source.uri, "file:///anchor-90.jpg", "each dancer uses the frame picked for them");
  assert.equal(picture(3), null, "a dancer not seen at that moment shows the number only");
  assert.match(renderedText(person(3)), /3/);
  person(1).props.onPress();
  tree = h.render(bar, props);
  person(2).props.onPress();
  tree = h.render(bar, props);
  const action = find(tree, (n) => n.props?.accessibilityLabel === "从 65.0 秒到结尾对调 1 号和 2 号");
  assert.match(renderedText(action), /从 1:05 到结尾/);
  action.props.onPress();
  assert.deepEqual(swaps, [[65, 1, 2, undefined]]);

  const locked = { ...props, lockedReason: "已经手动改过队形" };
  tree = h.render(bar, locked);
  person(1).props.onPress();
  tree = h.render(bar, locked);
  assert.equal(find(tree, (n) => n.props?.accessibilityLabel?.includes?.("对调")).props.disabled, true);
  assert.match(renderedText(tree), /已经手动改过队形/, "tapping while locked says why nothing happens");
  assert.ok(picture(1), "the pictures stay as a reference");
});

test("the first naming comes pre-numbered left to right and can be confirmed as is", async () => {
  const native = fakeDetectionNative({ duration: 12 });
  const { h, hook } = anchoredHarness(native);
  const pending = h.render(hook).run({ uri: "file:///short.mov", duration: 12 }, 4);
  await until(() => h.render(hook).identityNotice, "short video card");
  h.render(hook).answerIdentityNotice(true);
  const naming = await until(() => h.render(hook).anchorNaming, "naming");
  assert.equal(naming.autoNumbered, true);
  const xs = naming.points.map((p) => p.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b), "numbers run left to right");
  assert.ok(naming.problems.every((problem) => problem === null));
  h.render(hook).placeNaming({ x: 0.01, y: 0.01 });
  assert.deepEqual(h.render(hook).anchorNaming.points.map((p) => p.x), xs, "a stray tap changes nothing");
  h.render(hook).confirmNamings();
  await pending;
  assert.ok(h.state.analysisPreview, "confirming the pre-filled numbers runs the analysis");
});

// React 只在节点留在树里同一位置时才保留组件（以及里面的视频播放器、缩放和选中）；换位置就会拆掉重建。
function placeOf(node, predicate, trail = "") {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const found = placeOf(node[i], predicate, `${trail}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  const here = `${trail}/${String(node.type)}`;
  return predicate(node) ? here : placeOf(node.props?.children, predicate, here);
}

test("turning the iPad or opening / closing an iPhone Duo keeps the same review video and stage; only a too-short screen scrolls", () => {
  const { render } = reviewWorkbench();
  const layoutTo = (width, height) => find(render(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  const look = () => {
    const tree = render();
    const page = find(tree, (n) => n.type === "ScrollView" && !n.props.horizontal);
    return { places: ["VideoPanel", "FormationReviewSequence"].map((type) => placeOf(tree, (n) => n.type === type)), scrolls: page?.props.scrollEnabled };
  };
  layoutTo(390, 700);
  const phone = look();
  assert.ok(phone.places.every(Boolean), `${phone.places}`);
  // 2026-11-24：手机上一屏放不下「视频 + 看得清的队形图」。五位盲审员都报了队形图只有 185pt、对调后 125pt。
  // 手机带视频时改成整页可滚、队形图给足高度、操作按钮固定在底部；节点还是同一批，视频不重建。
  assert.equal(phone.scrolls, true, "a phone with a video scrolls so the stage can be big enough to read");
  layoutTo(390, 520);
  const closedDuo = look();
  assert.deepEqual(closedDuo.places, phone.places, "a short screen (closed Duo) keeps the same nodes");
  assert.equal(closedDuo.scrolls, true, "and lets the page scroll");
  layoutTo(650, 240);
  const shortWide = look();
  assert.ok(find(render(), (n) => n.props?.testID === "review-side-by-side"), "短横屏不把站位图推到视频下方");
  assert.equal(shortWide.scrolls, true);
  assert.equal(shortWide.places[0], phone.places[0], "横过来仍用原播放器");
  layoutTo(951, 600);
  const openDuo = look();
  assert.ok(find(render(), (n) => n.props?.testID === "review-side-by-side"), "open Duo held sideways: two columns");
  // 2026-12-23：手机上队形图和编号小图左右并排（在对照条里面），从手机排法换到宽屏排法时队形图会换位置重画一次；
  // 它只是一张只读的图，没有要保住的状态。视频播放器必须还是同一个，不能重新载入。
  assert.equal(openDuo.places[0], phone.places[0], "the video player is not rebuilt when the layout changes");
  assert.equal(openDuo.scrolls, false);
  // 平板横竖转（都不是手机排法）：视频和队形图都还在原位。
  layoutTo(834, 1100);
  const tall = look();
  layoutTo(1194, 800);
  const wide = look();
  assert.deepEqual(wide.places, tall.places, "turning the iPad rebuilds neither the video nor the stage");
  assert.deepEqual(wide.places, openDuo.places);
});

// 2026-12-24 盲审第二轮：进检查页先闪一下另一套排版（还不知道屏幕多大时排的那一遍），再跳成正式排版。
test("the review page stays invisible until its area is measured, so the unmeasured arrangement is never seen", () => {
  const { render } = reviewWorkbench();
  const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const root = () => find(render(), (n) => n.props?.onLayout);
  assert.equal(flat(root().props.style).opacity, 0, "nothing to see before the first measurement");
  root().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
  assert.equal(flat(root().props.style).opacity, undefined, "shown as soon as the size is known");
});

// 2026-11-24 盲审（严重，5/5）：手机复核页的队形图小到看不清。
test("on a phone with a video the stage gets a readable height, the page scrolls, and the action row stays pinned below it", () => {
  const { render } = reviewWorkbench();
  const layoutTo = (width, height) => find(render(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const stageHeight = (tree) => {
    let found = null;
    (function walk(node) {
      if (!node || typeof node !== "object" || found !== null) return;
      const children = [node.props?.children].flat(Infinity);
      if (children.some((child) => child?.type === "FormationReviewSequence")) { found = flat(node.props.style).height ?? null; return; }
      children.forEach(walk);
    })(tree);
    return found;
  };
  layoutTo(390, 700);
  const phone = render();
  const page = find(phone, (n) => n.type === "ScrollView" && !n.props.horizontal);
  assert.equal(page.props.scrollEnabled, true);
  // 2026-12-23：以前量的是整块队形区（含标题行、开关、说明），里面的图实际只有 173–195pt，而且在屏幕外面。
  // 现在量图自己：箭头挪到标题行、编号小图并排到右边，图按「和视频同屏放得下」来定边长，最小 180。
  assert.ok(stageHeight(phone) >= 200, `stage height ${stageHeight(phone)}`);
  assert.equal(find(phone, (n) => n.type === "FormationReviewSequence").props.hideArrows, true, "the arrows moved to the title row");
  assert.ok(find(phone, (n) => n.props?.accessibilityLabel === "下一个队形或过渡"), "and are still there");
  layoutTo(375, 562);
  assert.equal(stageHeight(render()), 180, "the smallest phone still gets a stage it can read");
  layoutTo(390, 700);
  assert.equal(find(page, (n) => n.props?.accessibilityLabel === "这个队形不对" || n.props?.accessibilityLabel?.endsWith?.("正确")), null,
    "the action row is not inside the scrolling part");
  assert.ok(find(phone, (n) => n.props?.accessibilityLabel?.endsWith?.("正确")), "it is still on the page, pinned");
  // 竖着的 iPad 放得下：照旧一屏、不滚，按钮跟在队形图下面。
  layoutTo(834, 1050);
  const pad = render();
  const padPage = find(pad, (n) => n.type === "ScrollView" && !n.props.horizontal);
  assert.equal(padPage.props.scrollEnabled, false);
  assert.ok(find(padPage, (n) => n.props?.accessibilityLabel?.endsWith?.("正确")));
});

// 2026-11-25 盲审：在「几号是谁」里选中头像后，视频和队形图里对应的人没有任何变化，要自己对编号。
test("picking people in the who-is-who strip highlights the same numbers on the video and on the stage", () => {
  const h = harness({ ...manualProject(), videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } }, { platform: "ios", stubs: { IdentityCorrectionBar: { __esModule: true, default: "IdentityCorrectionBar" } } });
  const run = fivePeopleRun(h);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, applicationStatus: "preview" } });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onSwapDancers: () => true };
  const draw = () => { h.render(step, props); return h.render(step, props); };
  const sequence = () => find(draw(), (n) => n.type === "FormationReviewSequence");
  const bar = () => find(draw(), (n) => n.type === "IdentityCorrectionBar");
  assert.deepEqual(sequence().props.highlightIds ?? [], []);
  assert.ok(bar(), "the strip is on the page");
  bar().props.onPick([2]);
  assert.deepEqual(sequence().props.highlightIds, [2]);
  const labels = find(draw(), (n) => n.type === "VideoPanel").props.reviewLabels;
  assert.ok(labels.length >= 2, "the video shows number tags");
  assert.deepEqual(labels.filter((label) => label.highlighted).map((label) => label.dancerId), [2], "the video tags get the same numbers");
  bar().props.onPick([2, 4]);
  assert.deepEqual(sequence().props.highlightIds, [2, 4]);
  bar().props.onPick([]);
  assert.deepEqual(sequence().props.highlightIds, []);
});

// 盲审第六轮 3.3：「整支舞都去掉」3 号以后，检查页「几号是谁」还列着 1–5 号的小图，点 3 号对调只得到「这个队形里没有这两个人」。
test("the who-is-who strip drops a dancer who was removed from the whole dance", () => {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } },
    { platform: "ios", stubs: { IdentityCorrectionBar: { __esModule: true, default: "IdentityCorrectionBar" } } });
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fivePeopleRun(h), replaceExisting: true });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onSwapDancers: () => true };
  const bar = () => { h.render(step, props); return find(h.render(step, props), (n) => n.type === "IdentityCorrectionBar"); };
  assert.deepEqual(bar().props.roster, [1, 2, 3, 4, 5]);
  h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: h.state.choreography.formations.map((formation) => ({
    formationId: formation.formationId, dancers: formation.dancers.filter((dancer) => dancer.id !== 3),
  })) } });
  assert.deepEqual(bar().props.roster, [1, 2, 4, 5], "3 is no longer in the dance: no picture to tap");

  // 改错条照给的名单画：没列的人没有小图。
  const strip = harness(manualProject());
  const tree = strip.render(strip.load("src/components/workflow/IdentityCorrectionBar.tsx").default,
    { expectedPeople: 5, roster: [1, 2, 4, 5], onSwap: () => true });
  const person = (id) => find(tree, (n) => n.props?.accessibilityLabel === `选择 ${id} 号`);
  assert.ok(person(1) && person(2) && person(4) && person(5));
  assert.equal(person(3), null);
});

// 「只改这个队形」没换成时以前一律说「这个队形里没有这两个人」，多半只缺一个，看不出是几号。
test("swapping just in this formation says which number is missing from it, and asks for nothing", () => {
  const strip = harness(manualProject());
  const bar = strip.load("src/components/workflow/IdentityCorrectionBar.tsx").default;
  const calls = [];
  let result = true;
  const look = (presentHere) => strip.render(bar, { expectedPeople: 5, onSwap: () => true, presentHere,
    onSwapInFormation: (a, b) => { calls.push([a, b]); return result; } });
  const swapHere = (presentHere, a, b) => {
    for (const id of [a, b]) find(look(presentHere), (n) => n.props?.accessibilityLabel === `选择 ${id} 号`).props.onPress();
    find(look(presentHere), (n) => n.props?.accessibilityLabel === `只在这个队形里对调 ${a} 号和 ${b} 号`).props.onPress();
    return renderedText(look(presentHere));
  };
  const deselect = (presentHere, ...ids) => { for (const id of ids) find(look(presentHere), (n) => n.props?.accessibilityLabel === `选择 ${id} 号`).props.onPress(); };
  assert.match(swapHere([1, 2, 4, 5], 1, 3), /这个队形里没有 3 号，不能只在这里对调。/);
  deselect([1, 2, 4, 5], 1, 3);
  assert.match(swapHere([1, 2], 3, 4), /这个队形里没有 3、4 号/);
  assert.deepEqual(calls, [], "the numbers are not both here: nothing to work out");
  deselect([1, 2], 3, 4);
  assert.match(swapHere([1, 2, 3], 1, 2), /已在这个队形里对调 1 ↔ 2，其余队形不变。/);
  result = false;
  const refused = swapHere([1, 2, 3], 1, 2);
  assert.match(refused, /没有可对调的识别结果。/, "both are here: never blame a missing dancer");
  assert.doesNotMatch(refused, /这个队形里没有/);
});

// 识别没认出来的人在队形里是「?」，不算在：检查页把认出来的编号传给改错条。
test("the review page tells the correction strip who was recognised in the selected formation", () => {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } },
    { platform: "ios", stubs: { IdentityCorrectionBar: { __esModule: true, default: "IdentityCorrectionBar" } } });
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: fivePeopleRun(h), replaceExisting: true });
  h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: h.state.choreography.formations.map((formation) => ({
    formationId: formation.formationId,
    dancers: formation.dancers.filter((dancer) => dancer.id !== 3).map((dancer) => dancer.id === 5 ? { ...dancer, unidentified: true } : dancer),
  })) } });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onSwapDancers: () => true };
  h.render(step, props);
  assert.deepEqual([...find(h.render(step, props), (n) => n.type === "IdentityCorrectionBar").props.presentHere].sort(), [1, 2, 4]);
});

function reviewWithUnknowns({ playable = false, english = false, named = false, confirmed = false, one = false, noFrames = false } = {}) {
  const run = previewWith(["auto-form-1"]);
  const card = run.formations[0], unknown = one ? [2] : [2,4];
  card.dancers = [1,2,3,4,5,6,7].map(id => ({ id: unknown.includes(id) ? -id : id, x: id * 12, y: 40,
    name: unknown.includes(id) ? "?" : named && id === 7 ? "小雨" : String(id),
    unidentified: unknown.includes(id), identityConfidence: unknown.includes(id) ? 0 : id === 7 ? 0.6 : 1 }));
  card.needsReview = !confirmed;
  card.reviewReasons = [{ kind: "identity", dancerIds: [...unknown,7], unidentifiedCount: unknown.length }];
  run.expectedPeople = 7;
  run.identity = { anchorTimes: [0], corrections: [], mergeEvents: [
    { time: 1, dancers: [1,2,6,7] }, { time: 2, dancers: [3,4,5] },
  ] };
  run.frames = noFrames ? [] : [{ timestamp: 5, imageSize: { width: 1280, height: 720 }, persons: [1,3,5,6].map(id =>
    ({ targetDancerId: id, trackId: "dancer-"+id, trackingState: "tracked", identityConfidence: 1, confidence: 1, keypoints: [],
      bbox: { x1: id*140-40, y1: 70, x2: id*140+40, y2: 500 }, footPoint: { x: id*140, y: 500 } })) }];
  run.segments[0].sourceFrameTimestamps = [5];
  const h = harness({ ...manualProject(), analysisPreview: run, reviewSource: "preview",
    videoStatus: playable ? "loaded" : "idle", videoInfo: { uri: playable ? "file:///dance.mov" : "", duration: 8, width: 1280, height: 720 } });
  if (english) h.load("src/i18n/tx.ts").setTxLocale("en");
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { startAt: card.formationId, pendingApplication: true, onSwapDancers: () => true, onAddNamingAt() {} };
  h.render(step, props);
  return h.render(step, props);
}

test("no video: anonymous places and a pending number share a short review hint", () => {
  const zh = renderedText(reviewWithUnknowns());
  assert.match(zh, /7 号的编号待确认，另有 2 人没认出来。重选原视频后可补点名。/);
  assert.match(renderedText(reviewWithUnknowns({ named: true, noFrames: true })), /小雨（7 号）的编号待确认/);
  assert.match(renderedText(reviewWithUnknowns({ english: true, one: true })), /Check No\. 7\. Re-link the video to identify 1 dancer marked/);
  assert.match(renderedText(reviewWithUnknowns({ english: true })), /identify 2 dancers marked/);
  const confirmed = renderedText(reviewWithUnknowns({ confirmed: true }));
  assert.doesNotMatch(confirmed, /7 号的编号待确认/);
  assert.match(confirmed, /2 人没认出来/);
});

test("playable video: keep the candidate badge and only explain crowds involving a doubtful number on this card", () => {
  const tree = reviewWithUnknowns({ playable: true });
  assert.ok(find(tree, n => n.props?.accessibilityLabel === "选择 7 号（编号没把握）"));
  const hint = renderedText(find(tree, n => n.props?.testID === "identity-hint"));
  assert.match(hint, /1、6、7 号在\s*0:01/);
  assert.doesNotMatch(hint, /3、5 号|0:02/);
  assert.match(renderedText(tree), /2 人没认出来/);
  assert.doesNotMatch(renderedText(tree), /7 号的编号待确认/);
});

test("the video shortcut waits for a pending correction and works again after cancellation", () => {
  const { h } = reviewWorkbench();
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  let opened = 0;
  const draw = repairing => {
    const props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {},
      onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onRelinkVideo() {}, onPrepareVideo() { opened++; },
      repairing, busyText: repairing ? "正在准备补点名的画面…" : null };
    h.render(step, props);
    return find(h.render(step, props), n => n.props?.accessibilityLabel === "视频与识别");
  };
  const blocked = draw(true);
  assert.equal(blocked.props.disabled, true);
  assert.equal(blocked.props.accessibilityState.disabled, true);
  blocked.props.onPress?.();
  assert.equal(opened, 0);
  const ready = draw(false);
  assert.ok(!ready.props.disabled);
  ready.props.onPress();
  assert.equal(opened, 1);
});

// 独立复查 2026-12-23：检查页不管在算什么都写「正在按补点重新认人…」，对调时用户看到的是补点名的话；
// 对调算完的结果也没有传到改错条。两样都来自识别流程，页面只管原样往下传。
test("the correction strip is told what is being worked out and how the last swap ended", () => {
  const settled = { applied: true, keptManual: 1 };
  const page = harness(manualProject(), { analysis: { repairing: true, busyText: "正在按对调重算队形…", lastSwap: settled } });
  const review = find(page.render(page.load("src/screens/GuidedProjectEditor.tsx").default), (n) => n.type === "ReviewStep");
  assert.equal(review.props.busyText, "正在按对调重算队形…");
  assert.equal(review.props.lastSwap, settled);

  const h = harness({ ...manualProject(), videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } }, { platform: "ios", stubs: { IdentityCorrectionBar: { __esModule: true, default: "IdentityCorrectionBar" } } });
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...fivePeopleRun(h), applicationStatus: "preview" } });
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onSwapDancers: () => true };
  const bar = (extra) => { h.render(step, { ...props, ...extra }); return find(h.render(step, { ...props, ...extra }), (n) => n.type === "IdentityCorrectionBar"); };
  assert.equal(bar().props.busyText, null, "idle: nothing is being worked out");
  assert.equal(bar().props.lastSwap, null);
  const busy = bar({ repairing: true, busyText: "正在按对调重算队形…", lastSwap: settled });
  assert.equal(busy.props.busyText, "正在按对调重算队形…", "the sentence comes from what is actually running");
  assert.equal(busy.props.lastSwap, settled);
});

// 2026-11-24 盲审（5/5）：手机上快捷按钮排成一行横向溢出，「一览 / 视频与分析 / 详情」在屏幕外，没有可滑的提示。
test("on a phone the review shortcuts wrap onto more rows instead of running off the screen; wide screens keep one row", () => {
  const { h, render } = reviewWorkbench();
  const stepProps = { onOpenSync() {}, onPrepareVideo() {}, onSelectReviewSource() {} };
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const base = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, ...stepProps };
  const draw = () => { h.render(step, base); return h.render(step, base); };
  const layoutTo = (width, height) => find(draw(), (n) => n.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const holderOf = (tree, label) => {
    let holder = null;
    (function walk(node, sideways) {
      if (!node || typeof node !== "object") return;
      if (node.props?.accessibilityLabel === label) { holder = sideways; return; }
      const next = node.type === "ScrollView" && node.props.horizontal ? "scrolls-sideways"
        : flat(node.props?.style).flexWrap === "wrap" ? "wraps" : sideways;
      [node.props?.children].flat(Infinity).forEach((child) => walk(child, next));
    })(tree, "plain");
    return holder;
  };
  layoutTo(390, 700);
  assert.equal(holderOf(draw(), "一览"), "wraps");
  assert.equal(holderOf(draw(), "视频与识别"), "wraps");
  layoutTo(834, 1050);
  assert.equal(holderOf(draw(), "一览"), "scrolls-sideways");
});

// ---- 2026-11-22：复核页「存此刻」——真机上点了没反应 ----

/** 用真的身份流程做一段 5 人的识别结果：0–6 秒一排，6–10 秒走位，10–16 秒 2-1-2。 */
function fivePeopleRun(h) {
  const { buildAnchoredAnalysisRun } = h.load("src/cv/identityAnalysis.ts");
  const XS = [400, 700, 1000, 1300, 1600];
  const lerp = (a, b, k) => a + (b - a) * Math.max(0, Math.min(1, k));
  const frames = [];
  for (let step = 0; step < 160; step++) {
    const t = step / 10;
    frames.push({ timestamp: t, detections: XS.map((x0, i) => {
      const x = lerp(x0, x0 + (i % 2 ? -500 : 500), (t - 6) / 4);
      const bottom = lerp(860, [880, 840, 860, 840, 880][i], (t - 6) / 4);
      return { bbox: { x1: x - 60, y1: bottom - 400, x2: x + 60, y2: bottom }, score: 0.9, footPoint: { x, y: bottom - 12 }, hist: null, valid: null };
    }) });
  }
  const detection = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: 16, imageSize: { width: 1920, height: 1080 }, frames };
  return buildAnchoredAnalysisRun({ sampleFps: 1, detection, inputUri: "file:///dance.mov", expectedPeople: 5,
    labels: frames.flatMap((frame, pos) => frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" }))),
    anchorTimes: [0], usableClicks: [5], consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair", targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null });
}

function appliedReview() {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } },
    { platform: "ios" });
  const run = fivePeopleRun(h);
  h.dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: run, replaceExisting: true });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const selected = [];
  const saveThisMoment = (time) => {
    h.editor.currentTime = time;
    find(h.render(screen), (node) => node.type === "ReviewStep").props.onSnapshotFormation((id) => selected.push(id));
  };
  const pressAlert = (label) => {
    const button = h.alerts.at(-1)[2]?.find((item) => item.text === label);
    assert.ok(button, `alert offers ${label}`);
    button.onPress?.();
  };
  return { h, run, selected, saveThisMoment, pressAlert };
}

function addFromVideo(h, time) {
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  h.editor.currentTime = time;
  const selected = [];
  find(h.render(screen), node => node.type === "ReviewStep").props.onCreateFormation(id => selected.push(id));
  assert.equal(selected.length, 1);
  return h.state.choreography.formations.find(f => f.formationId === selected[0]);
}

test("从视频新增队形沿用实测站位和姓名颜色，保留待确认、整舞删除与撤销", () => {
  const { h } = appliedReview();
  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "青" } });
  h.dispatch({ type: "SET_DANCER_COLORS", payload: { dancerIds: [1], color: "#336699" } });
  h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: h.state.choreography.formations.map(f => ({
    formationId: f.formationId, dancers: f.dancers.filter(d => d.id !== 5),
  })) } });
  const before = h.state.choreography.formations;
  const { planMomentSave } = h.load("src/cv/runCorrections.ts");
  const expected = planMomentSave(h.state.autoAnalysis, before, null, 8, 0.5);
  assert.equal(expected.kind, "insert");
  assert.deepEqual(expected.omitted, [5]);
  const added = addFromVideo(h, 8);
  assert.equal(added.videoTime, 8);
  assert.equal(added.isAIGenerated, true);
  assert.equal(added.needsReview, true);
  assert.notEqual(added.confirmed, true);
  assert.deepEqual(added.dancers, expected.formation.dancers);
  assert.deepEqual(added.rawDancers, expected.formation.rawDancers);
  assert.equal(added.dancers[0].name, "青");
  assert.equal(added.dancers[0].color, "#336699");
  assert.ok(![...added.dancers, ...added.rawDancers].some(d => d.id === 5));
  assert.match(h.alerts.at(-1)?.[1] ?? "", /此刻识别/);
  assert.doesNotMatch(h.alerts.at(-1)[1], /复制自/);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(h.state.choreography.formations, before);
});

test("从视频新增队形在编辑页优先当前可靠测量，旧结果、补号和缺人复制最近卡而非正在编辑的卡", () => {
  const { h } = appliedReview();
  const [first, last] = h.state.choreography.formations;
  const { planMomentSave } = h.load("src/cv/runCorrections.ts");
  const expected = planMomentSave(h.state.autoAnalysis, [first, last], null, 8, 0.5);
  assert.equal(expected.kind, "insert");
  for (const change of ["complete", "missing", "guessed", "held", "old", "preview", "uncertain", "score", "none", "error", "merge", "past-end"]) {
    const run = structuredClone(h.state.autoAnalysis);
    const frame = run.frames.find(frame => frame.timestamp === 8);
    if (change === "missing") frame.persons.pop();
    if (change === "guessed") frame.persons[0].identityConfidence = 0.6;
    if (change === "held") frame.persons[0].trackingState = "lost";
    if (change === "uncertain") frame.persons[0].needsReview = true;
    if (change === "score") frame.persons[0].confidence = 0.01;
    if (change === "preview") run.applicationStatus = "preview";
    if (change === "merge") run.identity.mergeEvents = [{ time: 8, dancers: [1, 2] }];
    const project = {
      ...h.state, selectedFormationId: "f1", autoAnalysis: change === "none" ? null : run,
      videoInfo: { ...h.state.videoInfo, selectedAt: Date.parse(run.processedAt) + (change === "old" ? 1000 : -1000) },
      choreography: { ...h.state.choreography, formations: [{ ...first, formationId: "f1" }, last] },
    };
    if (change === "error") project.videoStatus = "error";
    if (change === "past-end") project.videoInfo.duration = 7;
    const editor = formationEditor({ screen: true, liveEditor: true, extendedRouter: true, project });
    editor.render();
    editor.editorState.currentTime = 8;
    pressEditor(editor, "添加队形");
    const added = editor.state.choreography.formations[1];
    assert.equal(added.videoTime, 8, change);
    const positions = dancers => dancers.map(({ id, x, y }) => [id, x, y]);
    const actual = positions(added.dancers);
    assert.deepEqual(actual, positions(change === "complete" ? expected.formation.dancers : last.dancers), change);
    assert.notEqual(added.confirmed, true);
    const notice = editor.nodes().filter(node => node.props.accessibilityLiveRegion === "polite").map(node => node.props.children).join(" ");
    if (change === "complete") {
      assert.equal(added.needsReview, true);
      assert.match(notice, /此刻识别/);
      assert.doesNotMatch(notice, /复制自/);
    } else {
      assert.equal(added.isAIGenerated, false, change);
      assert.match(notice, /复制自/, change);
      assert.notEqual(added.dancers[0], last.dancers[0]);
    }
  }
});

test("从视频新增队形时不能挤掉手工添加或身份待定的舞者", () => {
  for (const extra of [{ id: 6, name: "小白" }, { id: -1, name: "?", unidentified: true }]) {
    const { h } = appliedReview();
    h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: h.state.choreography.formations.map(f => ({
      formationId: f.formationId, dancers: [...f.dancers, { ...extra, x: 95, y: 80 }],
    })) } });
    const nearest = h.state.choreography.formations[1];
    const added = addFromVideo(h, 8);
    assert.equal(added.isAIGenerated, false);
    const visible = d => [d.unidentified ? "?" : d.id, d.name, d.x, d.y];
    assert.deepEqual(added.dancers.map(visible), nearest.dancers.map(visible));
    if (extra.unidentified) {
      const ids = h.state.choreography.formations.flatMap(f => f.dancers.filter(d => d.unidentified).map(d => d.id));
      assert.equal(new Set(ids).size, 3, "anonymous dancers must receive a different ID on each card");
    }
  }
});

test("从视频新增队形，存此刻失败后明确点复制仍按最近卡复制", () => {
  const { h, saveThisMoment, pressAlert } = appliedReview();
  h.state.autoAnalysis.frames.find(frame => frame.timestamp === 7).persons.pop();
  saveThisMoment(7);
  assert.equal(h.alerts.at(-1)[0], "这一刻存不了");
  const nearest = h.state.choreography.formations[1];
  h.editor.currentTime = 8;
  pressAlert("复制最近的站位手动摆");
  const added = h.state.choreography.formations[1];
  assert.equal(added.videoTime, 8);
  assert.equal(added.isAIGenerated, false);
  assert.deepEqual(added.dancers.map(d => d.x), nearest.dancers.map(d => d.x));
});

test("从视频新增队形不替换已有卡或套用被让到另一时刻的站位，主动存此刻仍询问替换", () => {
  const { h, saveThisMoment } = appliedReview();
  const before = h.state.choreography.formations;
  const added = addFromVideo(h, 3);
  assert.notEqual(added.videoTime, 3);
  assert.equal(added.isAIGenerated, false);
  assert.equal(h.state.choreography.formations.length, 3);
  assert.deepEqual(h.state.choreography.formations[0].dancers, before[0].dancers);
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  saveThisMoment(3);
  assert.equal(h.alerts.at(-1)[0], "用此刻的站位替换这个队形？");
  assert.deepEqual(h.state.choreography.formations, before);
});

test("检查页旧替换确认不能覆盖确认期间新摆的站位", () => {
  const { h, saveThisMoment, pressAlert, selected } = appliedReview();
  const first = h.state.choreography.formations[0];
  saveThisMoment(3);
  const before = h.alerts.length;
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: first.formationId,
    dancers: first.dancers.map(d => ({ ...d, x: 22 })) } });
  h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  const changed = h.state;
  pressAlert("替换");
  assert.equal(h.state.choreography.formations[0].dancers[0].x, 22);
  assert.equal(h.state.revision, changed.revision);
  assert.equal(h.alerts.length, before);
  assert.deepEqual(selected, []);
});

test("检查页旧删除确认不能删掉最后一张或覆盖后来同编号的新预览", () => {
  for (const inPreview of [true, false]) {
    const { h, pressAlert, run } = appliedReview();
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const install = label => h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS",
      payload: { ...run, applicationStatus: "preview", formations: run.formations.map(f => ({ ...f, name: label })) } });
    if (inPreview) install("旧结果");
    find(h.render(screen), node => node.type === "ReviewStep").props.onRejectFormation(run.formations[0].formationId);
    if (inPreview) install("重新识别");
    else h.dispatch({ type: "DELETE_FORMATION", payload: run.formations[1].formationId });
    h.render(screen);
    const before = h.alerts.length;
    pressAlert("删掉这个队形");
    const cards = inPreview ? h.state.analysisPreview.formations : h.state.choreography.formations;
    assert.equal(cards.length, inPreview ? 2 : 1);
    if (inPreview) assert.equal(cards[0].name, "重新识别");
    assert.equal(h.alerts.length, before);
  }
});

test("检查页旧预览的撤销不能把用户从当前作品带回预览", () => {
  for (const remove of [true, false]) {
    const { h, run, saveThisMoment, pressAlert } = appliedReview();
    h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, applicationStatus: "preview" } });
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    if (remove) {
      find(h.render(screen), node => node.type === "ReviewStep").props.onRejectFormation(run.formations[0].formationId);
      pressAlert("删掉这个队形");
    } else {
      saveThisMoment(3);
      pressAlert("替换");
    }
    const editedPreview = h.state.analysisPreview;
    h.dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
    h.render(screen);
    pressAlert("撤销");
    assert.equal(h.state.reviewSource, "current");
    assert.equal(h.state.analysisPreview, editedPreview);
  }
});

test("save-this-moment asks before using a sampled frame too close to a manual card", () => {
  const { h, run, selected, saveThisMoment, pressAlert } = appliedReview();
  const manual = { ...run.formations[0], formationId: "manual", videoTime: 7.65 };
  h.dispatch({ type: "INSERT_FORMATION", payload: manual });
  assert.equal(h.state.choreography.formations.length, 3);
  // 播放头离手动卡 0.55 秒，实际保存的采样帧离它只有 0.35 秒。
  saveThisMoment(8.2);
  assert.deepEqual(selected, []);
  pressAlert("替换");
  assert.deepEqual(selected, ["manual"]);
  assert.equal(h.state.choreography.formations.length, 3);
  assert.equal(h.state.choreography.formations[1].videoTime, 7.65);
});

test("检查页旧撤销不能因历史长度相同而撤销另一笔修改", () => {
  for (const remove of [false, true]) {
    const { h, pressAlert, saveThisMoment, run } = appliedReview();
    const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
    const formationId = run.formations[0].formationId;
    if (remove) {
      find(h.render(screen), node => node.type === "ReviewStep").props.onRejectFormation(formationId);
      pressAlert("删掉这个队形");
    } else {
      saveThisMoment(3);
      pressAlert("替换");
    }
    const staleUndo = h.alerts.at(-1)[2].find(b => b.text === "撤销");
    const depth = h.state.formationEditHistoryPast.length;
    h.dispatch({ type: "UNDO_FORMATION_EDIT" });
    h.dispatch({ type: "RENAME_FORMATION", payload: { formationId, name: "保留这个名字" } });
    assert.equal(h.state.formationEditHistoryPast.length, depth);
    h.render(screen);
    staleUndo.onPress();
    assert.equal(h.state.choreography.formations[0].name, "保留这个名字");
  }
});

test("存此刻遇到同毫秒的队形 ID 仍会插入并选中新卡，保留已有手工卡", (t) => {
  const { h, selected, saveThisMoment } = appliedReview();
  const manual = [20, 24].map((videoTime, i) => ({
    ...h.state.choreography.formations[0], formationId: i ? "form-123-2" : "form-123",
    name: `手工卡${i + 1}`, videoTime, isAIGenerated: false, isManuallyEdited: true,
  }));
  for (const card of manual) h.dispatch({ type: "ADD_FORMATION", payload: card });
  t.mock.method(Date, "now", () => 123);
  saveThisMoment(8.2);
  const cards = h.state.choreography.formations;
  assert.equal(selected.length, 1);
  assert.equal(cards.find(card => card.formationId === selected[0])?.videoTime, 8, "检查页应停在刚存下的那一刻");
  assert.equal(cards.length, 5);
  assert.deepEqual(cards.slice(-2), manual);
});

test("save-this-moment on a moment that already has a formation asks to replace it, instead of doing nothing", () => {
  const { h, run, selected, saveThisMoment, pressAlert } = appliedReview();
  assert.equal(h.state.choreography.formations.length, 2);

  // 走位中的 8.2 秒还没有队形：新建一个，复核页停到它上面。
  saveThisMoment(8.2);
  assert.equal(h.alerts.length, 0);
  assert.equal(h.state.choreography.formations.length, 3);
  const added = h.state.choreography.formations[1];
  assert.equal(added.videoTime, 8);
  assert.deepEqual(selected, [added.formationId], "the review moves to what was just saved");

  // 真机上的情形：视频还停在刚加的那个队形上，再点「存此刻」。以前 reducer 以「同一时刻已有队形」静默拒绝，什么都不发生。
  saveThisMoment(8.2);
  assert.match(h.alerts.at(-1)[0], /用此刻的站位替换这个队形/);
  assert.match(h.alerts.at(-1)[1], /属于「队形 2 · 一排」/, "called what the page calls it: its place and its shape");
  assert.equal(h.state.choreography.formations.length, 3, "nothing changes before the user says so");
  // 没有自己摆过的站位可丢：不吓人，但首选仍是「先不换」。
  assert.doesNotMatch(h.alerts.at(-1)[1], /自己摆过/);
  assert.deepEqual(h.alerts.at(-1)[2].map(({ text, style, isPreferred }) => [text, style, Boolean(isPreferred)]),
    [["先不换", "cancel", true], ["替换", "default", false]]);
  pressAlert("替换");
  assert.equal(h.state.choreography.formations.length, 3, "replacing never adds a formation");
  assert.equal(h.actions.at(-1).type, "REFIT_FORMATIONS", "positions the software worked out: an earlier 正确 no longer counts");
  assert.deepEqual(selected, [added.formationId, added.formationId]);

  // 识别出来的队形站位被改坏了：停在它的站定段里点「存此刻」→ 替换，回到这一刻识别到的位置，名字不变。
  const first = h.state.choreography.formations[0];
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: first.formationId,
    dancers: first.dancers.map((dancer) => ({ ...dancer, name: dancer.id === 3 ? "小雨" : dancer.name, x: 5, y: 5 })) } });
  saveThisMoment(3);
  pressAlert("替换");
  const fixed = h.state.choreography.formations.find((formation) => formation.formationId === first.formationId);
  assert.deepEqual(fixed.dancers.map((dancer) => [dancer.id, dancer.x, dancer.y]),
    run.formations[0].dancers.map((dancer) => [dancer.id, dancer.x, dancer.y]));
  assert.equal(fixed.dancers.find((dancer) => dancer.id === 3).name, "小雨");

  // 取消：什么都不改。
  const before = h.state.choreography.formations;
  saveThisMoment(3);
  pressAlert("先不换");
  assert.equal(h.state.choreography.formations, before);
});

// 队形可以排到视频之后（Winter 2026-12-25）。停在那里点「存此刻」，以前说「不是每个人都认出来了」：根本没有画面。
test("save-this-moment past the end of the video says there is no picture there, and changes nothing", () => {
  const { h, selected, saveThisMoment } = appliedReview();
  const before = h.state.choreography.formations;
  saveThisMoment(18);
  assert.match(h.alerts.at(-1)[1], /视频已放完，这一刻没有画面/);
  assert.doesNotMatch(h.alerts.at(-1)[1], /认出来/);
  assert.equal(h.state.choreography.formations, before);
  assert.deepEqual(selected, []);
});

// 2026-12-25 盲审第五轮 3.7：手动摆好的队形，在检查页点「存此刻 → 替换」后摆的位置没了，
// 页面上没有撤销，进编辑页撤销也是灰的（编辑页只撤这次进来以后的改动）。
test("save-this-moment replace says hand-placed positions go too, and offers an undo right after", () => {
  const { h, saveThisMoment, pressAlert } = appliedReview();
  const first = h.state.choreography.formations[0];
  const placed = first.dancers.map((dancer) => ({ ...dancer, x: 5, y: 5 }));
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: first.formationId, dancers: placed } });
  const positions = () => h.state.choreography.formations.find((formation) => formation.formationId === first.formationId)
    .dancers.map((dancer) => [dancer.id, dancer.x, dancer.y]);

  saveThisMoment(3);
  assert.match(h.alerts.at(-1)[1], /这个队形你自己摆过，摆的位置会没有/, "the question says what is lost");
  // 盲审第十轮 4.8：蓝色的主按钮原来是「替换」，看也没看就点下去，摆的就没了。首选是不丢东西的那个，「替换」是红的。
  assert.deepEqual(h.alerts.at(-1)[2].map(({ text, style, isPreferred }) => [text, style, Boolean(isPreferred)]),
    [["先不换", "cancel", true], ["替换", "destructive", false]]);
  pressAlert("替换");
  assert.notDeepEqual(positions(), placed.map((dancer) => [dancer.id, 5, 5]));
  assert.match(h.alerts.at(-1)[0], /已换成此刻的站位/);
  // 真机上替换完页面会重画一遍，撤销看到的是替换之后的作品。
  const redraw = () => h.render(h.load("src/screens/GuidedProjectEditor.tsx").default);
  redraw();
  pressAlert("撤销");
  assert.deepEqual(positions(), placed.map((dancer) => [dancer.id, 5, 5]), "undo brings the hand-placed positions back");

  // 替换以后又改了别的：这条撤销不再动手（否则撤掉的是后来那一步）。
  saveThisMoment(3);
  pressAlert("替换");
  const stale = h.alerts.at(-1)[2].find((item) => item.text === "撤销");
  const replaced = positions();
  h.dispatch({ type: "RENAME_FORMATION", payload: { formationId: first.formationId, name: "开场" } });
  redraw();
  const depth = h.state.formationEditHistoryPast.length;
  stale.onPress();
  assert.equal(h.state.formationEditHistoryPast.length, depth, "a later edit is not undone by the old offer");
  assert.deepEqual(positions(), replaced);
});

// 盲审第六轮 3.2：改队形页「整支舞都去掉」3 号，回检查页「存此刻 → 替换」，3 号又回到这个队形里，弹窗没说。
test("save-this-moment replace leaves out a dancer removed from the whole dance, and the question says so", () => {
  const { h, saveThisMoment, pressAlert } = appliedReview();
  const members = () => h.state.choreography.formations.map((formation) => formation.dancers.map((dancer) => dancer.id).sort());
  h.dispatch({ type: "REFIT_FORMATIONS", payload: { patches: h.state.choreography.formations.map((formation) => ({
    formationId: formation.formationId, dancers: formation.dancers.filter((dancer) => dancer.id !== 3),
  })) } });
  assert.deepEqual(members(), [[1, 2, 4, 5], [1, 2, 4, 5]]);

  saveThisMoment(3);
  assert.match(h.alerts.at(-1)[1], /你去掉的 3 号不会加回来/);
  assert.match(h.alerts.at(-1)[1], /舞者的名字和颜色不变/, "it is the dancers' names that stay; the formation's shape name may change");
  pressAlert("替换");
  assert.deepEqual(members(), [[1, 2, 4, 5], [1, 2, 4, 5]], "3 stays out");
  // 两个队形之间新存一个：也没有 3 号。
  saveThisMoment(8.2);
  assert.deepEqual(members(), [[1, 2, 4, 5], [1, 2, 4, 5], [1, 2, 4, 5]]);
  assert.doesNotMatch(h.state.choreography.formations[1].name, /\.\d/, "named by the whole second");
});

// 没人被去掉时弹窗里不提这件事。
test("save-this-moment replace does not mention removed dancers when nobody was removed", () => {
  const { h, saveThisMoment } = appliedReview();
  saveThisMoment(3);
  assert.doesNotMatch(h.alerts.at(-1)[1], /不会加回来/);
});

// 2026-12-23 盲审 2.4：给 1 号起名「欧阳娜娜小美」以后，在两个队形之间点「存此刻」，
// 新队形里 1 号圆点下面没有名字（标准队形、原始站位、编辑页都没有），别的队形里都有。
test("save-this-moment in a gap: the new formation's dancers keep the names and colours the user gave them", () => {
  const { h, saveThisMoment } = appliedReview();
  h.dispatch({ type: "RENAME_DANCER", payload: { dancerId: 1, name: "欧阳娜娜小美" } });
  h.dispatch({ type: "SET_DANCER_COLOR", payload: { dancerId: 2, color: "#EB5757" } });
  const others = h.state.choreography.formations[0].dancers.filter((dancer) => dancer.id > 2).map((dancer) => [dancer.id, dancer.name, dancer.color]);
  saveThisMoment(8.2);
  assert.equal(h.state.choreography.formations.length, 3);
  const added = h.state.choreography.formations[1];
  assert.equal(added.videoTime, 8);
  for (const [view, dancers] of [["标准队形", added.dancers], ["原始站位", added.rawDancers ?? added.dancers]]) {
    assert.equal(dancers.find((dancer) => dancer.id === 1).name, "欧阳娜娜小美", `${view}：名字跟着人走`);
    assert.equal(dancers.find((dancer) => dancer.id === 2).color, "#EB5757", `${view}：颜色跟着人走`);
  }
  assert.deepEqual(added.dancers.filter((dancer) => dancer.id > 2).map((dancer) => [dancer.id, dancer.name, dancer.color]), others,
    "没改过的人和别的队形里一样");
});

test("save-this-moment in a preview replaces the preview's formation and leaves the work alone", () => {
  const h = harness({ ...manualProject(), videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } }, { platform: "ios" });
  const run = fivePeopleRun(h);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, applicationStatus: "preview" } });
  assert.equal(h.state.reviewSource, "preview");
  const work = h.state.choreography.formations;
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  const selected = [];
  h.editor.currentTime = 3;
  find(h.render(screen), (node) => node.type === "ReviewStep").props.onSnapshotFormation((id) => selected.push(id));
  h.alerts.at(-1)[2].find((item) => item.text === "替换").onPress();
  assert.equal(h.state.choreography.formations, work, "the work is untouched until the preview is adopted");
  assert.equal(h.state.analysisPreview.formations.length, run.formations.length);
  assert.deepEqual(selected, [run.formations[0].formationId]);
  // 弹窗开着时预览被重算了：按「替换」不再改（不拿旧结果盖新结果）。
  h.editor.currentTime = 3;
  find(h.render(screen), (node) => node.type === "ReviewStep").props.onSnapshotFormation(() => {});
  const stale = h.alerts.at(-1)[2].find((item) => item.text === "替换");
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, applicationStatus: "preview" } });
  const fresh = h.state.analysisPreview;
  h.render(screen);
  stale.onPress();
  assert.equal(h.state.analysisPreview, fresh);
});

test("the review's save-this-moment button hands over a callback that moves the stage to what was saved", () => {
  const h = harness({ ...manualProject(), reviewSource: "preview",
    videoStatus: "loaded", videoInfo: { uri: "file:///dance.mov", duration: 16, width: 1920, height: 1080 } },
  { stubs: { IdentityCorrectionBar: { __esModule: true, default: "IdentityCorrectionBar" },
    useDancerReference: { useDancerReference: () => null } } });
  const run = fivePeopleRun(h);
  h.dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: { ...run, applicationStatus: "preview" } });
  const [first, last] = [run.formations[0].formationId, run.formations.at(-1).formationId];
  const step = h.load("src/components/workflow/ReviewStep.tsx").default;
  let saved = null;
  const props = { pendingApplication: true, onApplyAnalysis() {}, onOpenFormation() {}, onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview() {}, onConfirmTransitionReview() {}, onSnapshotFormation: (select) => { saved = select; } };
  const render = () => { h.render(step, props); return h.render(step, props); };
  const selected = () => find(render(), (n) => n.type === "FormationReviewSequence").props.selectedItemId;
  // 2026-11-30 改（原来一开始选中第一个、存完移到最后一个）：第二个队形是歪的 2-1-2，现在标「形状待确认」，
  // 复核页一开始先选中待确认的它；存完把舞台移到第一个，同样验证回调会移动选择。
  assert.equal(selected(), last);
  // 盲审第十轮 4.8：视频正停在一个队形里，按钮写明会替换它；两个队形之间才叫「存此刻」（见 swapButtonsDock.test.mjs）。
  const button = find(render(), (n) => /^用此刻的站位替换「.+」$/.test(n.props?.accessibilityLabel ?? ""));
  assert.ok(button, "saving this moment is offered");
  button.props.onPress();
  assert.equal(typeof saved, "function");
  saved(first);
  assert.equal(selected(), first);
});
