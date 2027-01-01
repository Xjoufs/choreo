import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

test("empty video state shows only the approved import prompt", () => {
  const source = read("src/components/video/MockVideoPlayer.tsx");

  assert.match(source, />请导入视频<\/Text>/);
  assert.doesNotMatch(source, /No Video Loaded|Tap "New"|Mock playback active/);
  assert.doesNotMatch(source, /Feather|placeholderIcon|playingIndicator/);
});

test("video controls render for real sources unless the caller hides them", () => {
  const source = read("src/components/VideoPanel.tsx");

  assert.match(
    source,
    /const hasRealVideoSource = Boolean\([\s\S]*?videoInfo\?\.uri[\s\S]*?!videoInfo\.uri\.startsWith\("mock:\/\/"\)[\s\S]*?\)/,
  );
  assert.match(
    source,
    /\{hasRealVideoSource && !hideControls \? \(\s*variant === "compact" \? \([\s\S]*?<PlayerControls[\s\S]*?\) : null\}/,
  );
});

const require = createRequire(import.meta.url);

test("workspace tools scroll separately from the fixed stage without surrendering dancer drags", () => {
  assert.match(read("src/screens/FormationEditorScreen.tsx"), /<FormationEditor workspace/);
  assert.match(read("src/components/FormationEditor.tsx"), /<ScrollView testID="formation-main-toolbar" horizontal=\{!toolRail\} style=\{toolRail \? workspaceStyles\.toolsRail : workspaceStyles\.tools\}/);
  // 拖舞者时不让出触摸；只有笔在用时认定（或还没认清）是手掌的那一下才让出去，好让笔点得到旁边的按钮。
  assert.match(read("src/components/FormationEditor.tsx"), /onPanResponderTerminationRequest:\s*\(\) => rejectedRef\.current \|\| pendingStartRef\.current !== null/);
});

/** 2026-11-25：界面文字接上了翻译入口（tx("中文")）。看结构的断言仍按原来的写法匹配，所以先把 tx 包装去掉。 */
const untx = (source) => source
  .replace(/>\{tx\("([^"]*)"\)\}</g, ">$1<")
  .replace(/=\{tx\("([^"]*)"\)\}/g, '="$1"')
  .replace(/\btx\("([^"]*)"\)/g, '"$1"');
function read(path) {
  return untx(readFileSync(path, "utf8"));
}

function renderVideoStep(videoInfo, videoStatus, windowSize = { width: 390, height: 844 }, extraProps = {}, formations = [], videoError = null) {
  const ts = require("typescript");
  const filename = "src/components/workflow/VideoStep.tsx";
  const output = ts.transpileModule(read(filename), {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const module = { exports: {} };
  const element = (type, props) => ({ type, props: props ?? {} });
  const stubs = {
    "../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "../../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "@expo/vector-icons": { Feather: "Feather" },
    react: { useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}] },
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView", SafeAreaProvider: "SafeAreaProvider", useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) },
    "react-native": {
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      Text: "Text",
      View: "View",
      useWindowDimensions: () => windowSize,
    },
    "../../constants/theme": {
      STUDIO_COLORS: {},
      STUDIO_RADIUS: {},
      STUDIO_SPACE: {},
    },
    "../../state/useChoreography": {
      useChoreography: () => ({
        state: { calibration: null, videoError, videoInfo, videoStatus, choreography: { formations } },
      }),
    },
    "../VideoPanel": { __esModule: true, default: "VideoPanel" },
    "../../text/dancerNames": { dancerNames: () => new Map() },
    "../motion/PressableScale": { __esModule: true, default: "Pressable" },
    "./AnchorNamingPanel": { __esModule: true, default: "AnchorNamingPanel" },
    "./expectedPeople": { bestVideoText: () => "效果最好的视频" },
  };
  vm.runInNewContext(output, {
    exports: module.exports,
    module,
    require: (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      throw new Error(`Unexpected VideoStep dependency: ${specifier}`);
    },
  }, { filename });
  return module.exports.default({
    analysisError: null,
    calibrationMode: false,
    calibrationPoints: [],
    onCalibrationPoint: () => {},
    onClearCalibration: () => {},
    onCreateManually: () => {},
    onRelinkVideo: () => {},
    onStartAnalysis: () => {},
    onToggleCalibration: () => {},
    ...extraProps,
  });
}

function findByAccessibilityLabel(node, label) {
  if (!node || typeof node !== "object") return [];
  const matches = node.props?.accessibilityLabel === label ? [node] : [];
  const children = Array.isArray(node.props?.children)
    ? node.props.children
    : [node.props?.children];
  return matches.concat(children.flatMap((child) => findByAccessibilityLabel(child, label)));
}

function renderVideoPanel(videoInfo, videoStatus) {
  const ts = require("typescript");
  const filename = "src/components/VideoPanel.tsx";
  const output = ts.transpileModule(read(filename), {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const module = { exports: {} };
  const element = (type, props) => {
    if (typeof type === "function") return type(props ?? {});
    return { type, props: props ?? {} };
  };
  const VideoPlayer = ({ uri }) => element("VideoPlayer", {
    children: uri?.startsWith("mock://")
      ? element("Text", { children: "请导入视频" })
      : null,
  });
  const stubs = {
    "../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "../../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "@expo/vector-icons": { Feather: "Feather" },
    react: {
      useCallback: (callback) => callback,
      useEffect: () => {},
      useMemo: (factory) => factory(),
      useRef: (value) => ({ current: value }),
      useState: (value) => [typeof value === "function" ? value() : value, () => {}],
    },
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native": {
      Pressable: "Pressable",
      StyleSheet: { absoluteFill: {}, create: (styles) => styles },
      Text: "Text",
      View: "View",
      useWindowDimensions: () => ({ height: 844, width: 390 }),
    },
    "expo-router": { useIsFocused: () => true },
    "../state/useChoreography": {
      useChoreography: () => ({
        dispatch: () => {},
        state: { videoError: { message: "video error" }, videoInfo, videoStatus },
      }),
    },
    "../state/useEditor": {
      useEditor: () => ({
        dispatch: () => {},
        state: { currentTime: 0, isPlaying: false, playbackSpeed: 1 },
      }),
    },
    "../i18n/LanguageContext": {
    },
    "../types": { MOCK_VIDEO_INFO: { duration: 120 } },
    "../utils/formatTime": { formatTime: (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}` },
    "./video/PlayerControls": { __esModule: true, default: "PlayerControls" },
    "./video/CompactScrubber": { __esModule: true, default: "CompactScrubber" },
    "./video/VideoPlayer": { __esModule: true, default: VideoPlayer },
    "./video/videoPlaybackState": { createRetryRequest: (id, uri) => ({ id, uri }) },
    // 「对准舞者」只在编辑页给了识别帧时才起作用；这里看的是提示、角标和控制栏。
    "./video/videoFocus": { dancerFocusRegion: () => null, focusTransform: () => null },
    "./workflow/ReviewPersonOverlay": { __esModule: true, default: () => null },
  };
  vm.runInNewContext(output, {
    exports: module.exports,
    module,
    require: (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      throw new Error(`Unexpected VideoPanel dependency: ${specifier}`);
    },
  }, { filename });
  return module.exports.default({});
}

function flattenRenderedTree(node) {
  if (!node || typeof node !== "object") return [];
  const children = Array.isArray(node.props?.children)
    ? node.props.children
    : [node.props?.children];
  return [node].concat(children.flatMap(flattenRenderedTree));
}

function renderedText(node) {
  return flattenRenderedTree(node)
    .filter((item) => item.type === "Text")
    .map((item) => item.props.children)
    .filter((value) => typeof value === "string");
}

test("mock VideoPanel renders only the approved import prompt", () => {
  const tree = renderVideoPanel(
    { duration: 120, height: 1080, uri: "mock://demo", width: 1920 },
    "loaded",
  );

  assert.deepEqual(renderedText(tree), ["请导入视频"]);
  assert.equal(flattenRenderedTree(tree).some((item) => item.type === "PlayerControls"), false);
});

test("real VideoPanel sources keep the controls in every playback state and are never labelled a sample", () => {
  for (const videoStatus of ["loaded", "loading", "error"]) {
    const tree = renderVideoPanel(
      { duration: 120, height: 1080, uri: "file:///clip.mp4", width: 1920 },
      videoStatus,
    );
    const text = renderedText(tree);

    // 2026-11-28（设计稿 L-02）：真实视频不再在画面角上显示机器生成的文件名。
    assert.equal(text.includes("clip.mp4"), false);
    // 2026-12-24（盲审第三轮 2.6）：以前真实视频一进入加载或出错，角上就冒出「示例视频」，用户以为视频被换掉了。
    // 示例作品没有视频，这个标签没有说得对的时候，整个去掉。
    assert.equal(text.includes("示例视频"), false);
    assert.equal(flattenRenderedTree(tree).some((item) => item.type === "PlayerControls"), true);
  }
});

test("importing or reopening a project with a missing video shows one reason and keeps both recovery choices", () => {
  for (const [windowSize, message] of [
    [{ width: 390, height: 844 }, "项目视频需要重新选。"],
    [{ width: 1194, height: 834 }, "此项目未包含视频文件，请重新选视频。"],
  ]) {
    const actions = [];
    const tree = renderVideoStep(null, "error", windowSize, {
      onRelinkVideo: () => actions.push("relink"),
      onCreateManually: () => actions.push("manual"),
    }, [], { code: "VIDEO_MISSING", message });
    const nodes = flattenRenderedTree(tree);
    assert.equal(nodes.some(n => n.type === "VideoPanel"), false, "no empty player with a second error banner");
    const alerts = nodes.filter(n => n.props?.accessibilityRole === "alert");
    assert.equal(alerts.length, 1);
    assert.deepEqual(renderedText(alerts[0]), [message, "重新选"]);
    for (const label of ["重新选视频", "我自己摆队形"]) {
      const buttons = findByAccessibilityLabel(tree, label);
      assert.equal(buttons.length, 1);
      assert.ok(!buttons[0].props.disabled);
      buttons[0].props.onPress();
    }
    assert.deepEqual(actions, ["relink", "manual"]);
    const start = findByAccessibilityLabel(tree, "开始识别")[0];
    assert.equal(start.props.disabled, true);
    assert.equal(start.props.accessibilityState.disabled, true);
  }
});

test("a real source keeps its player for loading, retry and recovery", () => {
  const video = { duration: 48, uri: "file:///dance.mp4" };
  const onRelinkVideo = () => {};
  for (const status of ["loading", "error", "loaded"]) {
    const tree = renderVideoStep(video, status, undefined, { onRelinkVideo });
    const panels = flattenRenderedTree(tree).filter(n => n.type === "VideoPanel");
    assert.equal(panels.length, 1);
    assert.equal(panels[0].props.onRelinkVideo, onRelinkVideo);
    assert.equal(findByAccessibilityLabel(tree, "开始识别")[0].props.disabled, status !== "loaded");
  }
});

test("mock video keeps real-video recovery actions reachable", () => {
  const tree = renderVideoStep(
    { duration: 120, height: 1080, uri: "mock://demo", width: 1920 },
    "loaded",
  );

  assert.equal(findByAccessibilityLabel(tree, "选择视频").length, 1);
  assert.equal(findByAccessibilityLabel(tree, "我自己摆队形").length, 1);
  assert.equal(
    findByAccessibilityLabel(tree, "开始识别")[0]?.props.accessibilityState.disabled,
    true,
  );
});

// 2026-12-24 盲审第二轮：横屏 iPad 上「开始识别」排在视频下面，被屏幕底边切掉一半，「我自己摆队形」完全看不到。
test("the start button is pinned below the scrolling content; a wide screen puts the other ways beside it", () => {
  const video = { duration: 48, height: 1080, uri: "file:///dance.mp4", width: 1920 };
  const part = (tree, pick) => flattenRenderedTree(tree).find(pick);
  const labelsIn = (node) => ["开始识别", "我自己摆队形", "返回队形"].filter((label) => findByAccessibilityLabel(node, label).length === 1);

  const phone = renderVideoStep(video, "loaded", { width: 390, height: 844 }, { onReviewFormations: () => {} });
  assert.deepEqual(labelsIn(part(phone, (node) => node.props?.testID === "video-step-actions")), ["开始识别"], "a phone pins one row: the main button");
  assert.deepEqual(labelsIn(part(phone, (node) => node.type === "ScrollView")), ["我自己摆队形", "返回队形"], "the other ways stay in the content above");

  const tablet = renderVideoStep(video, "loaded", { width: 1194, height: 834 }, { onReviewFormations: () => {} });
  assert.deepEqual(labelsIn(part(tablet, (node) => node.props?.testID === "video-step-actions")), ["开始识别", "我自己摆队形", "返回队形"]);
  assert.deepEqual(labelsIn(part(tablet, (node) => node.type === "ScrollView")), [], "nothing is left to scroll to");
});

// 盲审第十轮 4.24：已经有 7 个队形，按钮还叫「我自己摆队形」，点下去打开的却是现有的队形。
test("with formations in the project the by-hand button says it edits them", () => {
  const video = { duration: 48, height: 1080, uri: "file:///dance.mp4", width: 1920 };
  const tree = renderVideoStep(video, "loaded", undefined, { onReviewFormations: () => {} }, [{ formationId: "a" }]);
  assert.equal(findByAccessibilityLabel(tree, "我自己摆队形").length, 0);
  assert.equal(findByAccessibilityLabel(tree, "改队形").length, 1);
});

function loadAnalysisStepExports() {
  const filename = ".tmp-tests/build/src/components/workflow/AnalysisStep.js";
  const module = { exports: {} };
  const stubs = {
    "../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "../../i18n/tx": { txMark: (text) => text, tx: (text, ...values) => text.replace(/\{(\d+)\}/g, (whole, index) => values[Number(index)] === undefined ? whole : String(values[Number(index)])) },
    "@expo/vector-icons": { Feather: () => null },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "react-native": {
      ActivityIndicator: () => null,
      Pressable: () => null,
      ScrollView: () => null,
      StyleSheet: { create: (styles) => styles },
      Text: () => null,
      View: () => null,
    },
    "../../constants/theme": {
      STUDIO_COLORS: {},
      STUDIO_RADIUS: {},
      STUDIO_SPACE: {},
      STUDIO_TOUCH: {},
      STUDIO_TYPE: {},
    },
    "../../text/displayNames": { displayProjectTitle: (title) => title || "未命名编舞" },
    "../../utils/formatTime": { formatTime: (seconds) => String(seconds) },
    "../../utils/confirm": { confirmAsync: async () => false },
    "../../state/useChoreography": {
      useChoreography: () => ({ state: { videoInfo: null } }),
    },
    "./expectedPeople": { bestVideoText: () => "效果最好的视频" },
  };
  vm.runInNewContext(read(filename), {
    exports: module.exports,
    module,
    require: (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      throw new Error(`Unexpected AnalysisStep dependency: ${specifier}`);
    },
  }, { filename });
  return module.exports;
}

function loadFormationEditHistoryExports() {
  const ts = require("typescript");
  const filename = "src/state/formationEditHistory.ts";
  const output = ts.transpileModule(read(filename), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    exports: module.exports,
    module,
    require: (specifier) => {
      throw new Error(`Unexpected formation history dependency: ${specifier}`);
    },
  }, { filename });
  return module.exports;
}

test("guided project screen composes exactly one phase-specific surface", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");

  assert.match(source, /deriveGuidedProjectPhase/);
  assert.equal(source.match(/<VideoStep\b/g)?.length, 1);
  assert.equal(source.match(/<AnalysisStep\b/g)?.length, 1);
  assert.equal(source.match(/<ReviewStep\b/g)?.length, 1);
  assert.match(source, /phase === "video"[\s\S]*?<VideoStep/);
  assert.match(source, /phase === "analysis"[\s\S]*?<AnalysisStep/);
  assert.match(source, /phase === "review"[\s\S]*?<ReviewStep/);
  assert.doesNotMatch(source, /<FormationEditor\b/);
});

test("workflow step components and project menu exist", () => {
  for (const name of [
    "VideoStep",
    "AnalysisStep",
    "ReviewStep",
    "WorkflowProgress",
    "ProjectOverflowMenu",
  ]) {
    assert.equal(existsSync(`src/components/workflow/${name}.tsx`), true);
  }
});

test("workflow progress and project menu expose accessible compact controls", () => {
  const progress = read("src/components/workflow/WorkflowProgress.tsx");
  const menu = read("src/components/workflow/ProjectOverflowMenu.tsx");

  assert.match(progress, /accessibilityRole="progressbar"/);
  assert.match(progress, /accessibilityValue=/);
  assert.match(menu, /name="more-horizontal"/);
  // 2026-11-28（设计稿 L-05）：分享 / 打开文件进行中，"…"按钮本身转圈并且不能再点。
  assert.match(menu, /accessibilityState=\{\{ expanded, busy, disabled: busy \}\}/);
  assert.match(menu, /minWidth:\s*44/);
  assert.match(menu, /minHeight:\s*44/);
});

test("review counts and confirms formations by their plain needsReview flag, never raw tracks", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");

  assert.doesNotMatch(source, /identityBreaks\.map/);
  assert.doesNotMatch(source, /未绑定轨迹/);
  // 2026-11-19：复核问题子系统（reviewIssues / 「这个人是谁」的候选）已删，只剩队形上的待确认标记。
  assert.equal(existsSync("src/components/workflow/reviewPresentation.ts"), false);
  assert.equal(existsSync("src/state/formationReview.ts"), false);
  assert.doesNotMatch(source, /reviewIssues|onResolveIssue|diagnosticSummary/);
  // 2026-12-24：数法挪到 src/utils/reviewPending.ts（只剩过渡待确认的卡也一起数），规则没变：只看 needsReview。
  assert.match(source, /const pendingWork = pendingReviewWork\(formations, transitions\);\s+const pendingCount = pendingWork\.formations;/);
  assert.match(read("src/utils/reviewPending.ts"), /if \(formation\.needsReview === true\) pending \+= 1;/);
  assert.match(source, /const formationPending = formation\.needsReview === true;/);
});

test("review is video first and keeps one continuous read-only sequence", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");
  // 2026-11-14：复核改成一屏的工作台，从上到下是视频 → 播放条 → 编号对照 → 队形图 → 操作，整页不再上下滚动。
  const video = source.indexOf("<VideoPanel");
  const transport = source.indexOf("<ReviewTransport");
  // 2026-12-23：队形图单独定义（手机上和编号小图左右并排），这里看它放进页面的位置。
  const sequence = source.indexOf("besideStage ? correctionBar(stageView)");
  // 2026-11-24：操作按钮这一排单独定义（手机上可滚时固定在底部），这里看它放进页面的位置。
  const actions = source.indexOf("{pinActions ? null : actions}");
  assert.match(source, /\{pinActions \? <View style=\{styles\.pinnedActions\}>\{actions\}<\/View> : null\}/);

  assert.ok(video >= 0 && transport > video && sequence > transport && actions > sequence);
  assert.doesNotMatch(source, /<ScrollView style=\{styles\.scroll\}/, "the page itself must not scroll vertically");
  assert.match(source, /<ScrollView horizontal/, "only the row of shortcuts scrolls, sideways");
  assert.match(source, /<View style=\{\[styles\.column, sideBySide && styles\.columnWide, tight && styles\.columnTight\]\}>/);
  assert.match(source, /<ScrollView scrollEnabled=\{tight\} bounces=\{tight\} contentContainerStyle=\{tight \? styles\.tightContent : styles\.fillContent\}>\{body\}<\/ScrollView>/,
    "the page may scroll only when the screen is too short to hold everything");
  assert.match(source, /column:\s*\{[\s\S]*?maxWidth:\s*960/);
  assert.match(source, /<VideoPanel\s+reviewLabels=\{reviewLabels\}\s+reviewFrames=\{labelSource\?\.frames\}\s+onRelinkVideo=\{onRelinkVideo\}/);
  assert.match(source, /换成新的/);
  assert.match(source, /onPress=\{onApplyAnalysis\}/);
  // 盲审第十轮 3.17 / 4.20：详情在底部弹层里打开，不再在页面中间展开（那样会把「正确」推到底栏下面）。
  assert.match(source, /accessibilityLabel="识别详情"[\s\S]*?onPress=\{\(\) => setDetailsOpen\(true\)\}/);
  assert.match(source, /<BottomSheet visible=\{detailsOpen\}/);
  assert.doesNotMatch(source, /PreviewFormation|previewDisclosure|toggleExpandedPreviewFormation/);
  assert.doesNotMatch(source, /低置信度|漏检|issueCount/);
});

test("formation confirmation also accepts its inbound transition", () => {
  const review = read("src/components/workflow/ReviewStep.tsx");
  const guided = read("src/screens/GuidedProjectEditor.tsx");

  assert.match(review, /onConfirmFormationReview:\s*\(formationId: string\) => void/);
  assert.match(review, /onConfirmTransitionReview:\s*\(transitionId: string\) => void/);
  assert.match(review, /const confirmCurrentFormation/);
  assert.match(review, /onConfirmFormationReview\(selectedFormation\.formationId\)/);
  // 过渡不再单独成卡（2026-11-12）：按 toFormationId 找到走向这个队形的那段过渡，在队形卡上一并确认。
  assert.match(review, /transition\.toFormationId === selectedFormation\.formationId && transition\.needsReview/);
  assert.match(review, /if \(inboundTransition\) \{\s*onConfirmTransitionReview\(inboundTransition\.transitionId\);/);
  assert.match(review, /队形正确/);
  assert.match(review, /编辑这个队形/);
  assert.doesNotMatch(review, /TransitionGroups|确认过渡/);
  assert.match(guided, /type: "CONFIRM_FORMATION_REVIEW"/);
  assert.match(guided, /type: "CONFIRM_TRANSITION_REVIEW"/);
  assert.match(guided, /onRelinkVideo=\{\(\) => void relinkVideo\(\)\}/);
});

test("selecting a transition keeps the video on the transition time", () => {
  const review = read("src/components/workflow/ReviewStep.tsx");
  const helperStart = review.indexOf("function formationForItem");
  const helperEnd = review.indexOf("const styles = StyleSheet.create", helperStart);
  const helper = review.slice(helperStart, helperEnd);

  assert.match(helper, /if \(item\.type === "transition"\) return null;/);
  assert.match(review, /item=\{selectedItem\}/);
});

test("using preview analysis goes straight to the replacement step", () => {
  const guided = read("src/screens/GuidedProjectEditor.tsx");

  // 没有「还有几个人没确认」的额外一问：编号问题直接在复核页对调。
  assert.match(guided, /onApplyAnalysis=\{analysis\.apply\}/);
  assert.doesNotMatch(guided, /applyReviewedAnalysis|unresolvedIdentityCount/);
});

test("analysis progress does not present a fabricated completion percentage", () => {
  const source = read("src/components/workflow/AnalysisStep.tsx");

  assert.match(source, /accessibilityRole="progressbar"/);
  assert.doesNotMatch(source, /width:\s*"\d+%"/);
});

test("analysis page shows three phases instead of placeholder metrics", () => {
  const { analysisPhases, describeAnalysisProgress, interruptionCopy } = loadAnalysisStepExports();
  assert.equal(analysisPhases("detecting").map((phase) => phase.state).join(","), "active,todo,todo");
  assert.equal(analysisPhases("preparing").map((phase) => phase.state).join(","), "done,active,todo");
  assert.equal(analysisPhases("identifying").map((phase) => phase.state).join(","), "done,done,active");
  // 2026-12-24：人找完了、在等用户回答（没有阶段）时，这一页还在后面：第 1 段是完成的，不画回「逐帧找人」。
  assert.equal(analysisPhases(null, true).map((phase) => phase.state).join(","), "done,active,todo");
  assert.equal(analysisPhases(null).map((phase) => phase.state).join(","), "active,todo,todo");
  assert.equal(describeAnalysisProgress("detecting", null), "正在逐帧找人…");
  assert.equal(describeAnalysisProgress("detecting", 0.426), "正在逐帧找人 43%");
  // 2026-12-24：「取消识别」前的那一问连同它的说明挪到页面（它还要管人数卡什么时候出、过期的回答怎么算），
  // 说明里不再写百分比；见 cancelRecognitionQuestion.test.mjs。
  assert.doesNotMatch(interruptionCopy({ stage: "detecting", hasDetectionCache: false }).message, /编号/);
  assert.match(interruptionCopy({ stage: "preparing", hasDetectionCache: true }).message, /编号没有保留/);
  assert.equal(interruptionCopy({ stage: "preparing", hasDetectionCache: true }).restartLabel, "重新点名");
  assert.doesNotMatch(read("src/components/workflow/AnalysisStep.tsx"), /iPhone|分析完成后显示|最多 3 次/);
  const guided = read("src/screens/GuidedProjectEditor.tsx");
  assert.doesNotMatch(guided, /autoAnalysis\?\.frames\.length/);
  assert.doesNotMatch(guided, /autoAnalysis\?\.expectedPeople/);
});

test("manual creation delegates the single selection and navigation sequence", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const openStart = source.indexOf("const openFormation");
  const createStart = source.indexOf("const createManualFormation");
  const createEnd = source.indexOf("const relinkVideo", createStart);
  const open = source.slice(openStart, createStart);
  const creation = source.slice(createStart, createEnd);

  assert.ok(openStart >= 0 && createStart > openStart && createEnd > createStart);
  assert.ok(open.indexOf("SET_SELECTED_FORMATION_ID") < open.indexOf("router.push"));
  // 放在哪、叫什么只在 planAddedFormation 里定（tests/addFormation.test.ts 管它的行为）；这一页不自己拼队形。
  assert.match(creation, /planAddedFormation\(/);
  assert.doesNotMatch(creation, /isManuallyEdited|dancers:/);
  assert.doesNotMatch(creation, /SET_SELECTED_FORMATION_ID/);
  assert.ok(creation.indexOf("ADD_FORMATION") < creation.indexOf("openFormation(plan.formation.formationId)"));
});

test("dedicated formation route is thin and registered without a native header", () => {
  assert.equal(existsSync("app/formation/[formationId].tsx"), true);
  const route = read("app/formation/[formationId].tsx");
  const layout = read("app/_layout.tsx");

  assert.match(route, /import FormationEditorScreen from/);
  assert.match(route, /return <FormationEditorScreen\s*\/>/);
  assert.doesNotMatch(
    route,
    /useChoreography|components\/FormationEditor|VideoPanel|ProjectOverflowMenu/,
  );
  assert.match(
    layout,
    /<Stack\.Screen\s+name="formation\/\[formationId\]"\s+options=\{\{ headerShown: false(?:, [^}]*)? \}\}\s*\/>/,
  );
});

test("formation screen validates an array route param before selecting in an effect", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");
  const effectStart = source.indexOf("useEffect(");
  const invalidStart = source.indexOf("if (!currentFormation) return <SafeAreaView");
  const invalidContent = source.indexOf("队形不存在", invalidStart);
  const invalidEnd = source.indexOf("\n  const formationStrip", invalidContent);
  const effect = source.slice(effectStart, invalidStart);
  const invalidState = source.slice(invalidStart, invalidEnd);

  assert.match(source, /Array\.isArray\(params\.formationId\)/);
  assert.match(source, /formations\.findIndex\(item => item\.formationId === formationId/);
  assert.ok(effectStart >= 0 && invalidStart > effectStart);
  assert.match(effect, /if\s*\(\s*!currentFormation/);
  assert.match(effect, /selectedFormationId === currentFormation\.formationId/);
  assert.match(effect, /SET_SELECTED_FORMATION_ID/);
  assert.doesNotMatch(source.slice(0, effectStart), /SET_SELECTED_FORMATION_ID/);
  assert.match(invalidState, /队形不存在/);
  assert.match(invalidState, /onPress=\{goBack\}/);
  assert.doesNotMatch(invalidState, /<FormationEditor|<VideoPanel/);
});

test("dedicated workspace keeps the stage primary and navigates a continuous formation strip", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");

  assert.match(source, /useState\(!session\.videoCollapsed\)/);
  // 项目自动保存：没有手动保存按钮，失败时状态行本身可点重试。
  assert.doesNotMatch(source, /accessibilityLabel="保存项目"/);
  assert.match(source, /accessibilityLabel="未能保存到本机，点此重试"[\s\S]*?projectActions\.save\(\)/);
  assert.match(source, /accessibilityState=\{\{ expanded: videoExpanded \}\}/);
  assert.doesNotMatch(source, /<Modal/);
  assert.match(source, /const showVideo = videoExpanded && hasVideo;/);
  assert.match(source, /const videoPanel = <VideoPanel variant="compact" fillHeight=\{[^}]*\} onRelinkVideo=\{returnToVideoRelink\}/);
  // 2026-11-22：横屏大屏时视频在左侧卡片里（sideVideo），其余排法仍是上面的视频条；同一个节点，只换样式。
  assert.match(source, /showVideo \? <View style=\{side \? styles\.sideVideo : styles\.video\}>\{videoPanel\}<\/View> : null/);
  assert.match(source, /<FormationEditor workspace showToolbar=\{false\} showFooter=\{false\} formationStrip=\{side \? null : formationStrip\}/);
  // 横屏大屏时左栏是竖向列表，短横屏则是横向的队形条。两种并排方式都不在舞台下重复放一条。
  assert.match(source, /const formationStrip = side && !compactSplit \? null : <ScrollView[^>]*horizontal/);
  assert.match(source, /const formationList = compactSplit \? formationStrip : side \? <View testID="formation-side-list"/);
  assert.match(source, /formations\.map/);
  // 2026-12-24：换队形原地换（只改页面参数），不再 replace 换一页：整页连视频一起重建，每切一次闪两帧。
  assert.match(source, /router\.setParams\(\{ formationId: targetId \}\)/);
  assert.doesNotMatch(source, /router\.replace\(/);
  assert.doesNotMatch(
    source,
    // FormationTimeline 指的是那个时间线组件；取队形起止用的函数 buildFormationTimeline（src/cv）不算
    //（2026-12-25 起这一页要写每个队形「从几秒到几秒」）。
    /ProjectOverflowMenu|AnalysisStep|ReviewStep|identityBreaks|unassignedTracks|\bFormationTimeline\b/,
  );
});

test("formation editor defaults preserve existing chrome and guard only its wrappers", () => {
  const source = read("src/components/FormationEditor.tsx");

  assert.match(source, /showToolbar\?: boolean/);
  assert.match(source, /showFooter\?: boolean/);
  assert.match(source, /showToolbar = true/);
  assert.match(source, /showFooter = true/);
  assert.equal(source.match(/showToolbar\s*&&/g)?.length, 1);
  assert.equal(source.match(/showFooter\s*&&/g)?.length, 1);
  assert.match(source, /showToolbar\s*&&\s*\(\s*<View style=\{styles\.toolbar\}>/);
  assert.match(source, /showFooter\s*&&\s*\(\s*<View style=\{styles\.footer\}>/);
  assert.match(source, /style=\{\[\s*styles\.stageWrapper/);
  assert.match(source, /style=\{styles\.depthControls\}/);
});

test("compact video reuses one player and replaces the full control surface", () => {
  const source = read("src/components/VideoPanel.tsx");
  const controlsStart = source.indexOf("{/* Controls */}");
  const controlsEnd = source.indexOf("</View>\n  );", controlsStart);
  const controls = source.slice(controlsStart, controlsEnd);

  assert.match(source, /variant\?: "full" \| "compact"/);
  assert.match(source, /variant = "full"/);
  assert.equal(source.match(/<VideoPlayer\b/g)?.length, 1);
  assert.match(source, /const videoDisplayHeight = fillHeight && fillHeight > 0 \? fillHeight\s*: variant === "compact" \? Math\.min\(videoHeight, 96\) : videoHeight/);
  assert.match(source, /height: videoDisplayHeight/);
  assert.match(controls, /variant === "compact"/);
  assert.match(controls, /accessibilityLabel=\{editor\.isPlaying \? "暂停视频" : "播放视频"\}/);
  assert.match(controls, /styles\.compactPlayButton/);
  assert.match(controls, /<PlayerControls/);
  assert.match(source, /compactPlayButton:\s*\{[\s\S]*?width:\s*44[\s\S]*?height:\s*44/);
});

// 2026-12-23 审查 G-3：真机上 locationX 是相对「手指最先碰到的最里层视图」算的。把手接触摸时，按住它一拖视频就跳回开头。
test("the prep-page progress bar reads touches from the track, never from the knob, and keeps the drag when the page could scroll", () => {
  const source = read("src/components/video/PlayerControls.tsx");
  const at = source.indexOf("视频进度");
  assert.ok(at > 0);
  const track = source.slice(at);
  assert.match(track, /<View pointerEvents="none" style=\{styles\.progressBar\}>/);
  assert.match(track, /pointerEvents="none"\s+style=\{\[\s*styles\.progressThumb/);
  assert.match(source, /onPanResponderTerminationRequest: \(\) => false/);
});

test("formation stage scales to the viewport within its margins", () => {
  const source = read("src/components/FormationEditor.tsx");

  assert.match(source, /import \{ getFormationStageSize[^}]*\} from "\.\/formationStageSizing";/);
  assert.match(source, /const \{ width: windowWidth, height: windowHeight, fontScale = 1 \} = useWindowDimensions\(\)/);
  assert.match(source, /const stageSize = getFormationStageSize\(windowWidth, windowHeight\);/);
  assert.match(source, /style=\{\[\s*styles\.stageWrapper,\s*\{ width: stageSize, height: stageSize \}\s*\]\}/);
  assert.doesNotMatch(source, /maxWidth:\s*400/);
  assert.doesNotMatch(source, /maxHeight:\s*400/);
});

test("viewer and editor share a dark stage with one explicit dancer palette", () => {
  const viewer = read("src/components/FormationViewerStage.tsx");
  const editor = read("src/components/FormationEditor.tsx");
  const marker = read("src/components/DancerMarker.tsx");
  const backdrop = read("src/components/FormationStageBackdrop.tsx");

  assert.match(viewer, /<FormationStageBackdrop plain=\{compact\} frontGap=\{frontGap\}[^>]*\/>/);
  assert.match(editor, /<FormationStageBackdrop workspace grid=\{!gridHidden\}\s*\/>/);
  assert.doesNotMatch(viewer, /DANCER_COLORS|getDancerColor|#fbfcfc/i);
  assert.match(marker, /dancerDisplayColor\(dancer\)/);
  // 地面只画线；「舞台后方 / 观众」用普通文字写在舞台上（12 号字起），颜色只从 STAGE_COLORS 取。
  assert.doesNotMatch(backdrop, /SvgText|#[0-9a-fA-F]{6}/);
  assert.match(backdrop, /STAGE_COLORS\.floor/);
  assert.match(viewer, /舞台后方/);
  assert.match(viewer, /观众/);
});

test("dancer tap selects before optional name or color editing", () => {
  const source = read("src/components/FormationEditor.tsx");
  const releaseStart = source.indexOf("onPanResponderRelease");
  const terminateStart = source.indexOf("onPanResponderTerminate", releaseStart);
  const release = source.slice(releaseStart, terminateStart);

  assert.ok(releaseStart >= 0 && terminateStart > releaseStart);
  assert.doesNotMatch(release, /setEditingDancerId/);
  assert.match(source, /DANCER_COLOR_PALETTE\.map/);
  assert.match(source, /accessibilityLabel=\{tx\("设置舞者颜色/);
  assert.match(source, /onPress=\{\(\) => setDancerColor\(selectedDancer\.id, color\)\}/);
  assert.match(source, /minHeight:\s*44/);
  assert.match(source, /onPress=\{\(\) => beginRename\(selectedDancer\)\}/);
});

test("formation review shows one formation at a time in the space it is given, without accordion state", () => {
  const source = read("src/components/workflow/FormationReviewSequence.tsx");

  // 2026-11-14：不再是横向翻页的大卡片（要上下滚才看得到），改为占满分到的那块地方、左右箭头换队形。
  assert.doesNotMatch(source, /FlatList|snapToInterval|onMomentumScrollEnd/);
  assert.match(source, /onLayout=\{handleLayout\}/);
  assert.match(source, /Math\.min\(box\.width, box\.height\)/);
  assert.match(source, /accessibilityLabel="上一个队形或过渡"/);
  assert.match(source, /accessibilityLabel="下一个队形或过渡"/);
  assert.match(source, /<FormationViewerStage\s+dancers=\{item\.formation\.dancers\}/);
  assert.match(source, /navButton:\s*\{[\s\S]*?width:\s*44,[\s\S]*?height:\s*44/);
  assert.doesNotMatch(source, /expanded|chevron-down|chevron-up|Disclosure/);
});

test("native formation taps use page coordinates and the measured stage ref", () => {
  const editor = read("src/components/FormationEditor.tsx");
  const hook = read("src/hooks/useFormationEditor.ts");

  assert.match(editor, /stageRef\.current[\s\S]{0,180}measureInWindow/);
  assert.match(hook, /nativePagePointToNormalizedStage\(\s*evtPageX,\s*evtPageY/);
  assert.doesNotMatch(hook, /screenToStage\(evtClientX, evtClientY/);
  assert.match(
    editor,
    /!drag\.dancer && !drag\.hasMoved[\s\S]{0,250}current\.addDancer\(pt\.x, pt\.y\)/,
  );
});

test("invalid recovery and formation pills expose accessible 44 point targets", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");

  assert.match(source, /accessibilityLabel="返回"/);
  assert.match(source, /accessibilityLabel=\{tx\("切换到队形/);
  assert.match(source, /accessibilityState=\{\{ selected: formation\.formationId === formationId \}\}/);
  assert.match(source, /button:\s*\{[\s\S]*?minWidth:\s*44[\s\S]*?minHeight:\s*44/);
  assert.match(source, /pill:\s*\{[\s\S]*?minHeight:\s*44/);
});

test("formation history snapshots retain the owner used by route-local undo and redo", () => {
  const { takeFormationEditSnapshot, applyFormationEditSnapshot } =
    loadFormationEditHistoryExports();
  const stateFor = (selectedFormationId) => ({
    choreography: { formations: [] },
    selectedFormationId,
    autoAnalysis: null,
    formationTransitions: [],
  });
  const snapshotA = takeFormationEditSnapshot(stateFor("A"));
  const snapshotB = takeFormationEditSnapshot(stateFor("B"));

  assert.equal(snapshotA.selectedFormationId === "B", false);
  assert.equal(snapshotB.selectedFormationId === "B", true);
  assert.equal(
    applyFormationEditSnapshot(stateFor("B"), snapshotA).selectedFormationId,
    "A",
  );
});

test("formation screen gates both history availability and dispatch by route ownership", () => {
  const hook = read("src/hooks/useFormationEditor.ts");
  const editor = read("src/components/FormationEditor.tsx");
  assert.match(hook, /canUndoHere: state\.formationEditHistoryPast\.at\(-1\)\?\.selectedFormationId === selectedFormationId/);
  assert.match(hook, /canRedoHere: state\.formationEditHistoryFuture\[0\]\?\.selectedFormationId === selectedFormationId/);
  assert.match(editor, /onUndo \? canUndo : editor\.canUndoHere/);
  assert.match(editor, /onRedo \? canRedo : editor\.canRedoHere/);
  const screen = read("src/screens/FormationEditorScreen.tsx");
  // 撤销 / 重做后停在哪由 formationHistoryStep 定：撤销回到做那一步时所在的队形，重做不看快照里记的选中（2026-12-23 盲审 3.3）。
  assert.match(screen, /formationHistoryStep\(direction, formations, snapshot, formationId\)/);
  assert.match(read("src/state/formationEditHistory.ts"), /direction === "undo"\s+\? find\(after, snapshot\.selectedFormationId\)\s+: restored\.length === 1/);
  assert.match(screen, /onUndo=\{\(\) => stepHistory\("undo"\)\} onRedo=\{\(\) => stepHistory\("redo"\)\}/);
  assert.match(screen, /if \(timeTyped && !named\) \{ setProblem\(null\); return; \}\s+restoreHistory\(direction\);/);
  assert.match(editor, /disabled=\{!enabled\} \{\.\.\.historyPress\} onPress=\{\(\) => \{ if \(enabled\)/);
});

test("collapsing or leaving the formation route stops shared playback first", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");
  const disclosureStart = source.indexOf("const handleVideoDisclosure");
  const relinkStart = source.indexOf("const returnToVideoRelink");
  const disclosure = source.slice(disclosureStart, source.indexOf("const addFormation", disclosureStart));
  const relink = source.slice(relinkStart, source.indexOf("const navigateToFormation", relinkStart));

  assert.match(source, /useEditorDispatch\(\)/);
  assert.ok(disclosureStart >= 0 && relinkStart >= 0);
  assert.match(disclosure, /if \(videoExpanded\)/);
  assert.ok(disclosure.indexOf('type: "SET_PLAYING", payload: false') < disclosure.indexOf("setVideoExpanded(!videoExpanded)"));
  assert.ok(relink.indexOf('type: "SET_PLAYING", payload: false') < relink.indexOf('router.dismissTo("/editor")'));
  assert.match(source, /useEffect\(\(\) => \(\) => \{ editorDispatch\(\{ type: "SET_PLAYING", payload: false \}\); \}, \[editorDispatch\]\)/);
});

test("compact video moves both playback and missing-video recovery outside the capped area", () => {
  const panel = read("src/components/VideoPanel.tsx");
  const screen = read("src/screens/FormationEditorScreen.tsx");
  const compactRecovery = panel.indexOf("style={styles.compactRecovery}");
  const cappedAreaEnd = panel.indexOf(
    '{variant === "full" || videoStatus === "loading" ? statusBanner : null}',
  );
  const controlsStart = panel.indexOf("{/* Controls */}");

  assert.match(panel, /const compactRecoveryMessage =\s*playbackError\?\.message \?\?/);
  assert.match(panel, /videoStatus === "error"\s*\? choreo\.videoError\?\.message/);
  assert.match(panel, /variant === "full" && playbackError \?/);
  assert.match(panel, /onRelinkVideo \? \([\s\S]*?onPress=\{onRelinkVideo\}/);
  assert.ok(cappedAreaEnd >= 0 && compactRecovery > cappedAreaEnd && controlsStart > compactRecovery);
  assert.match(panel, /variant === "compact" && compactRecoveryMessage \?/);
  assert.match(panel, /onPress=\{handleRetryPlayback\}/);
  assert.match(panel, /返回项目重新选/);
  assert.match(screen, /<VideoPanel variant="compact" fillHeight=\{[^}]*\} onRelinkVideo=\{returnToVideoRelink\}[^\n]*\/>/);
});

test("editor route uses the guided controller and retires the vertical monolith", () => {
  const route = read("app/editor.tsx");
  const guided = read("src/screens/GuidedProjectEditor.tsx");

  assert.match(route, /GuidedProjectEditor/);
  assert.doesNotMatch(route, /StudioEditor/);
  assert.equal(existsSync("src/screens/StudioEditor.tsx"), false);
  assert.doesNotMatch(
    guided,
    /ProjectJourney|FormationReviewBanner|<FormationEditor|CorrectionPanel|<Timeline|BottomToolbar|StageBoard/,
  );
});

// 主人 2026-12-25：识别一做完就存项目。退出再打开、或者找完人后取消，回到这一页时要看得出那几分钟没有白等。
test("a video whose people were already found offers to go on with the dancer count instead of starting over", () => {
  const video = { duration: 48, height: 1080, uri: "file:///dance.mp4", width: 1920 };
  const text = (tree) => flattenRenderedTree(tree).filter((node) => node.type === "Text").map((node) => node.props.children).flat(Infinity).filter((value) => typeof value === "string").join("|");
  const fresh = renderVideoStep(video, "loaded");
  assert.equal(findByAccessibilityLabel(fresh, "开始识别").length, 1);
  assert.match(text(fresh), /准备舞蹈视频/);
  const scanned = renderVideoStep(video, "loaded", undefined, { scanDone: true });
  assert.equal(findByAccessibilityLabel(scanned, "接着填人数").length, 1);
  assert.equal(findByAccessibilityLabel(scanned, "开始识别").length, 0);
  assert.match(text(scanned), /已经逐帧找完人了，不用再等/);
  assert.doesNotMatch(text(scanned), /准备舞蹈视频|再开始识别队形/);
  // 上次的结果被系统清掉了：首页写着「点开接着做」，这里得说为什么又要从头找。
  const lost = renderVideoStep(video, "loaded", undefined, { scanLost: true });
  assert.match(text(lost), /已经不在这台设备上了，要重新逐帧找一遍/);
  assert.equal(findByAccessibilityLabel(lost, "开始识别").length, 1);
  // 已经有识别结果的作品是另一回事：重新识别。
  assert.equal(findByAccessibilityLabel(renderVideoStep(video, "loaded", undefined, { scanDone: true, recognisedBefore: true }), "重新识别").length, 1);

  // 点名点到一半的：接着点，或者从头点（盲审第七轮 1.4）。识别过的作品重新识别到一半也一样。
  const savedNaming = { rounds: 2, people: 5, finished: false };
  for (const recognisedBefore of [false, true]) {
    const half = renderVideoStep(video, "loaded", undefined, { scanDone: true, savedNaming, onRestartNaming() {}, recognisedBefore });
    assert.equal(findByAccessibilityLabel(half, "接着点名").length, 1);
    assert.equal(findByAccessibilityLabel(half, "重新点名").length, 1);
    assert.equal(findByAccessibilityLabel(half, "接着填人数").length + findByAccessibilityLabel(half, "重新识别").length, 0);
    assert.match(text(half), /上次按 5 位舞者点完了 2 次，编号都留着。从下一次接着点就行/);
  }
  const wiped = renderVideoStep(video, "loaded", undefined, { scanLost: true, savedNaming, onRestartNaming() {} });
  assert.equal(findByAccessibilityLabel(wiped, "接着点名").length, 1);
  assert.match(text(wiped), /编号都留着。只是找人的结果已经不在这台设备上了，要先重新逐帧找一遍/);
  const settled = renderVideoStep(video, "loaded", undefined, { scanDone: true, savedNaming: { ...savedNaming, finished: true }, onRestartNaming() {} });
  assert.equal(findByAccessibilityLabel(settled, "接着识别").length, 1, "he said these rounds were enough: nothing left to mark");
  assert.match(text(settled), /不用再点，接着就出结果/);
});
