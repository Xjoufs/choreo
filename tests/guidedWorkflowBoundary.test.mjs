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

test("video controls render whenever a real video source exists", () => {
  const source = read("src/components/VideoPanel.tsx");

  assert.match(
    source,
    /const hasRealVideoSource = Boolean\([\s\S]*?videoInfo\?\.uri[\s\S]*?!videoInfo\.uri\.startsWith\("mock:\/\/"\)[\s\S]*?\)/,
  );
  assert.match(
    source,
    /\{hasRealVideoSource \? \(\s*variant === "compact" \? \([\s\S]*?<PlayerControls[\s\S]*?\) : null\}/,
  );
});

const require = createRequire(import.meta.url);

function read(path) {
  return readFileSync(path, "utf8");
}

function renderVideoStep(videoInfo, videoStatus) {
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
    "@expo/vector-icons": { Feather: "Feather" },
    "react/jsx-runtime": { jsx: element, jsxs: element },
    "react-native": {
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (styles) => styles },
      Text: "Text",
      View: "View",
    },
    "../../constants/theme": {
      STUDIO_COLORS: {},
      STUDIO_RADIUS: {},
      STUDIO_SPACE: {},
    },
    "../../state/useChoreography": {
      useChoreography: () => ({
        state: { calibration: null, videoError: null, videoInfo, videoStatus },
      }),
    },
    "../VideoPanel": { __esModule: true, default: "VideoPanel" },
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
      useTranslation: () => ({ t: (_section, key) => key === "mock_video" ? "示例视频" : key }),
    },
    "../types": { MOCK_VIDEO_INFO: { duration: 120 } },
    "./video/PlayerControls": { __esModule: true, default: "PlayerControls" },
    "./video/VideoPlayer": { __esModule: true, default: VideoPlayer },
    "./video/videoPlaybackState": { createRetryRequest: (id, uri) => ({ id, uri }) },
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

test("real VideoPanel sources retain the chip and controls in every playback state", () => {
  for (const videoStatus of ["loaded", "loading", "error"]) {
    const tree = renderVideoPanel(
      { duration: 120, height: 1080, uri: "file:///clip.mp4", width: 1920 },
      videoStatus,
    );
    const text = renderedText(tree);

    assert.equal(
      text.includes(videoStatus === "loaded" ? "clip.mp4" : "示例视频"),
      true,
    );
    assert.equal(flattenRenderedTree(tree).some((item) => item.type === "PlayerControls"), true);
  }
});

test("mock video keeps real-video recovery actions reachable", () => {
  const tree = renderVideoStep(
    { duration: 120, height: 1080, uri: "mock://demo", width: 1920 },
    "loaded",
  );

  assert.equal(findByAccessibilityLabel(tree, "选择视频").length, 1);
  assert.equal(findByAccessibilityLabel(tree, "手动创建队形").length, 1);
  assert.equal(
    findByAccessibilityLabel(tree, "开始分析")[0]?.props.accessibilityState.disabled,
    true,
  );
});

function loadAnalysisStepExports() {
  const filename = ".tmp-tests/guided-workflow/src/components/workflow/AnalysisStep.js";
  const module = { exports: {} };
  const stubs = {
    "@expo/vector-icons": { Feather: () => null },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "react-native": {
      ActivityIndicator: () => null,
      Pressable: () => null,
      StyleSheet: { create: (styles) => styles },
      Text: () => null,
      View: () => null,
    },
    "../../constants/theme": {
      STUDIO_COLORS: {},
      STUDIO_RADIUS: {},
      STUDIO_SPACE: {},
    },
    "../../state/useChoreography": {
      useChoreography: () => ({ state: { videoInfo: null } }),
    },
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
  assert.match(menu, /accessibilityState=\{\{ expanded \}\}/);
  assert.match(menu, /minWidth:\s*44/);
  assert.match(menu, /minHeight:\s*44/);
});

test("review primary UI is bounded to review issues rather than raw tracks", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");
  const presentation = read("src/components/workflow/reviewPresentation.ts");

  assert.doesNotMatch(source, /identityBreaks\.map/);
  assert.doesNotMatch(source, /unassignedTracks\.map/);
  assert.doesNotMatch(source, /未绑定轨迹/);
  assert.match(source, /buildFormationReviewPresentation/);
  assert.match(source, /affectedFormationCount/);
  assert.match(source, /diagnosticSummary/);
  assert.match(source, /buildIdentityResolutionSteps/);
  assert.doesNotMatch(source, /issues\.map\(\(issue\)/);
  assert.match(presentation, /reviewIssues/);
  assert.match(presentation, /issue\.status === "open"/);
});

test("review is video first and keeps one continuous read-only sequence", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");
  const video = source.indexOf("<VideoPanel");
  const question = source.indexOf("<CurrentReviewQuestion");
  const sequence = source.indexOf("<FormationReviewSequence");

  assert.ok(video >= 0 && question > video && sequence > question);
  assert.match(source, /<View style=\{styles\.column\}>/);
  assert.match(source, /column:\s*\{[\s\S]*?maxWidth:\s*960/);
  assert.match(source, /<VideoPanel\s+reviewLabels=\{reviewLabels\}\s+onRelinkVideo=\{onRelinkVideo\}/);
  assert.match(source, /这里有一段没看清/);
  assert.match(source, /播放视频看看这个队形是否正确。/);
  assert.match(source, /画面中标记为/);
  assert.match(source, /使用这些队形/);
  assert.match(source, /onPress=\{onApplyAnalysis\}/);
  assert.match(source, /accessibilityLabel="识别详情"[\s\S]*?accessibilityState=\{\{ expanded: detailsExpanded \}\}/);
  assert.doesNotMatch(source, /PreviewFormation|previewDisclosure|toggleExpandedPreviewFormation/);
  assert.doesNotMatch(source, /低置信度|漏检|issueCount|FormationTimeline/);
});

test("formation confirmation also accepts its inbound transition", () => {
  const review = read("src/components/workflow/ReviewStep.tsx");
  const presentation = read("src/components/workflow/reviewPresentation.ts");
  const guided = read("src/screens/GuidedProjectEditor.tsx");

  assert.match(review, /onConfirmFormationReview:\s*\(formationId: string\) => void/);
  assert.match(review, /onConfirmTransitionReview:\s*\(transitionId: string\) => void/);
  assert.match(review, /state\.autoAnalysis\?\.applicationStatus === "preview"/);
  assert.match(review, /previewAnalysis\.formations[\s\S]*?state\.choreography\.formations/);
  assert.match(review, /previewAnalysis\.formationTransitions[\s\S]*?state\.formationTransitions/);
  assert.match(presentation, /formation\.needsReview/);
  assert.match(review, /const confirmCurrentFormation/);
  assert.match(review, /onConfirmFormationReview\(selectedFormation\.formationId\)/);
  assert.match(review, /inboundTransition\?\.transition\.needsReview/);
  assert.match(review, /onConfirmTransitionReview\(inboundTransition\.transition\.transitionId\)/);
  assert.match(review, /队形正确/);
  assert.match(review, /打开编辑/);
  assert.doesNotMatch(review, /TransitionGroups|确认过渡/);
  assert.match(guided, /type: "CONFIRM_FORMATION_REVIEW"/);
  assert.match(guided, /type: "CONFIRM_TRANSITION_REVIEW"/);
  assert.match(guided, /onRelinkVideo=\{\(\) => void relinkVideo\(\)\}/);
});

test("selecting a transition keeps the video on the transition time", () => {
  const review = read("src/components/workflow/ReviewStep.tsx");
  const helperStart = review.indexOf("function formationForItem");
  const helperEnd = review.indexOf("function formatRange", helperStart);
  const helper = review.slice(helperStart, helperEnd);

  assert.match(helper, /if \(item\.type === "transition"\) return null;/);
  assert.match(review, /正在查看两个队形之间的移动/);
  assert.match(review, /item=\{selectedItem\}/);
});

test("review acceptance resolves non-identity issues without a dancer payload", () => {
  const { resolveReviewIssue } = require(
    "../.tmp-tests/guided-workflow/src/state/formationReview.js",
  );

  for (const reason of ["low-confidence", "missing-dancer"]) {
    const item = {
      dancers: [{ id: 1, name: "1", x: 20, y: 30 }],
      needsReview: true,
      reviewIssues: [{
        issueId: `issue-${reason}`,
        dancerId: 1,
        startTime: 1,
        endTime: 2,
        reason,
        confidence: 0.3,
        sourceTrackIds: [],
        status: "open",
      }],
    };
    const resolved = resolveReviewIssue(item, { issueId: `issue-${reason}` });
    assert.equal(resolved.reviewIssues[0].status, "resolved");
    assert.equal(resolved.needsReview, false);
    assert.deepEqual(resolved.dancers, item.dancers);
  }
});

test("identity correction passes only a valid candidate dancer payload", () => {
  const { resolveReviewIssue } = require(
    "../.tmp-tests/guided-workflow/src/state/formationReview.js",
  );
  const item = {
    dancers: [
      { id: 1, name: "1", x: 20, y: 30 },
      { id: 2, name: "2", x: 80, y: 70 },
    ],
    needsReview: true,
    isManuallyEdited: false,
    reviewIssues: [{
      issueId: "identity-issue",
      dancerId: 1,
      startTime: 1,
      endTime: 2,
      reason: "identity-ambiguous",
      confidence: 0.4,
      candidateDancerIds: [1, 2],
      sourceTrackIds: [],
      status: "open",
    }],
  };

  const corrected = resolveReviewIssue(item, {
    issueId: "identity-issue",
    dancerId: 2,
  });
  assert.equal(corrected.reviewIssues[0].status, "resolved");
  assert.deepEqual(
    corrected.dancers.map(({ id, x, y }) => ({ id, x, y })),
    [{ id: 1, x: 80, y: 70 }, { id: 2, x: 20, y: 30 }],
  );
});

test("review buttons keep acceptance payload-free and candidates explicit", () => {
  const source = read("src/components/workflow/ReviewStep.tsx");

  assert.match(source, /accessibilityLabel=\{`就是舞者 \$\{decision\.dancerId\}`\}[\s\S]*?onPress=\{\(\) => onResolve\(\)\}/);
  assert.match(source, /accessibilityLabel=\{`改为舞者 \$\{candidate\}`\}[\s\S]*?onPress=\{\(\) => onResolve\(candidate\)\}/);
});

test("using preview analysis confirms unresolved identities once", () => {
  const guided = read("src/screens/GuidedProjectEditor.tsx");
  const handlerStart = guided.indexOf("const applyReviewedAnalysis");
  const handlerEnd = guided.indexOf("const handleCalibrationPoint", handlerStart);
  const handler = guided.slice(handlerStart, handlerEnd);

  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  assert.match(handler, /还有 \$\{unresolvedIdentityCount\} 个人没有确认/);
  assert.match(handler, /仍使用当前编号吗？/);
  assert.match(handler, /返回检查/);
  assert.match(handler, /仍然使用/);
  assert.equal((handler.match(/analysis\.apply/g) ?? []).length, 2);
  assert.match(handler, /onPress: analysis\.apply/);
});

test("analysis progress does not present a fabricated completion percentage", () => {
  const source = read("src/components/workflow/AnalysisStep.tsx");

  assert.match(source, /accessibilityRole="progressbar"/);
  assert.doesNotMatch(source, /width:\s*"\d+%"/);
});

test("running analysis metrics never reuse a stored analysis result", () => {
  const { deriveRunningAnalysisMetrics } = loadAnalysisStepExports();
  const metrics = deriveRunningAnalysisMetrics({
    sampledFrames: 240,
    expectedPeople: 8,
  });

  assert.deepEqual(
    { ...metrics },
    {
      sampledFrames: "分析完成后显示",
      detectedSlots: "分析完成后显示",
    },
  );
  const guided = read("src/screens/GuidedProjectEditor.tsx");
  assert.doesNotMatch(guided, /autoAnalysis\?\.frames\.length/);
  assert.doesNotMatch(guided, /autoAnalysis\?\.expectedPeople/);
});

test("video relink commits only a successful picker result", () => {
  const source = read("src/screens/GuidedProjectEditor.tsx");
  const relinkStart = source.indexOf("const relinkVideo");
  const relinkEnd = source.indexOf("const handleCalibrationPoint", relinkStart);
  const relink = source.slice(relinkStart, relinkEnd);

  assert.ok(relinkStart >= 0 && relinkEnd > relinkStart);
  assert.match(relink, /const result = await pickVideo\(\);\s*if \(result\.status !== "success"\) return;/);
  const beforeSuccessGuard = relink.slice(0, relink.indexOf("if (result.status"));
  assert.doesNotMatch(beforeSuccessGuard, /choreoDispatch/);
  assert.ok(relink.indexOf("result.status") < relink.indexOf("REPLACE_VIDEO"));
  assert.ok(relink.indexOf("analysis.cancel") < relink.indexOf("REPLACE_VIDEO"));
  assert.ok(relink.indexOf("SET_PLAYING") < relink.indexOf("REPLACE_VIDEO"));
  assert.ok(relink.indexOf("SET_CURRENT_TIME") < relink.indexOf("REPLACE_VIDEO"));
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
  assert.match(creation, /isManuallyEdited:\s*true/);
  assert.doesNotMatch(creation, /SET_SELECTED_FORMATION_ID/);
  assert.ok(creation.indexOf("ADD_FORMATION") < creation.indexOf("openFormation"));
});

test("formation timeline navigates only from normal card press", () => {
  const source = read("src/components/FormationTimeline.tsx");
  const handlerStart = source.indexOf("const handleCardPress");
  const handlerEnd = source.indexOf("const handleLongPress", handlerStart);
  const handler = source.slice(handlerStart, handlerEnd);
  const multiSelectBranch = handler.slice(0, handler.indexOf("} else {"));

  assert.match(source, /onFormationPress\?:\s*\(formationId: string\) => void/);
  assert.doesNotMatch(multiSelectBranch, /onFormationPress/);
  assert.match(handler, /else \{[\s\S]*?SET_SELECTED_FORMATION_ID[\s\S]*?onFormationPress\?\.\(formationId\)/);
  assert.doesNotMatch(source, /handleLongPress[\s\S]{0,350}onFormationPress/);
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
    /<Stack\.Screen\s+name="formation\/\[formationId\]"\s+options=\{\{ headerShown: false \}\}\s*\/>/,
  );
});

test("formation screen validates an array route param before selecting in an effect", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");
  const effectStart = source.indexOf("useEffect(");
  const invalidStart = source.indexOf("if (!currentFormation)");
  const invalidContent = source.indexOf("队形不存在", invalidStart);
  const invalidEnd = source.indexOf("\n  const canUndo", invalidContent);
  const effect = source.slice(effectStart, invalidStart);
  const invalidState = source.slice(invalidStart, invalidEnd);

  assert.match(source, /Array\.isArray\(params\.formationId\)/);
  assert.match(source, /formations\.find\(\s*\(item\) => item\.formationId === formationId/);
  assert.ok(effectStart >= 0 && invalidStart > effectStart);
  assert.match(effect, /if\s*\(\s*!currentFormation/);
  assert.match(effect, /selectedFormationId === currentFormation\.formationId/);
  assert.match(effect, /SET_SELECTED_FORMATION_ID/);
  assert.doesNotMatch(source.slice(0, effectStart), /SET_SELECTED_FORMATION_ID/);
  assert.match(invalidState, /队形不存在/);
  assert.match(invalidState, /router\.replace\("\/editor"\)/);
  assert.doesNotMatch(invalidState, /<FormationEditor|<VideoPanel/);
});

test("dedicated formation screen keeps the stage primary and navigates adjacent formations", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");

  assert.match(source, /useState\(false\)/);
  assert.match(source, /<Header[\s\S]*?canUndo=[\s\S]*?canRedo=[\s\S]*?onUndo=[\s\S]*?onRedo=[\s\S]*?onSave=[\s\S]*?saveStatus=/);
  assert.match(source, /accessibilityState=\{\{ expanded: videoExpanded \}\}/);
  assert.match(source, /videoExpanded\s*\?\s*\(\s*<VideoPanel variant="compact" onRelinkVideo=\{returnToVideoRelink\}\s*\/>\s*\)\s*:\s*null/);
  assert.match(source, /<FormationEditor showToolbar=\{false\} showFooter=\{false\}\s*\/>/);
  assert.match(source, /const previousFormation/);
  assert.match(source, /const nextFormation/);
  assert.match(source, /router\.replace\(\{\s*pathname:\s*"\/formation\/\[formationId\]"/);
  assert.doesNotMatch(
    source,
    /ProjectOverflowMenu|AnalysisStep|ReviewStep|identityBreaks|unassignedTracks|FormationTimeline/,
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
  assert.match(source, /const videoDisplayHeight = variant === "compact" \? Math\.min\(videoHeight, 96\) : videoHeight/);
  assert.match(source, /height: videoDisplayHeight/);
  assert.match(controls, /variant === "compact"/);
  assert.match(controls, /accessibilityLabel=\{editor\.isPlaying \? "暂停视频" : "播放视频"\}/);
  assert.match(controls, /styles\.compactPlayButton/);
  assert.match(controls, /<PlayerControls/);
  assert.match(source, /compactPlayButton:\s*\{[\s\S]*?width:\s*44[\s\S]*?height:\s*44/);
});

test("formation stage scales to the viewport within its margins", () => {
  const source = read("src/components/FormationEditor.tsx");

  assert.match(source, /import \{ getFormationStageSize \} from "\.\/formationStageSizing";/);
  assert.match(source, /const \{ width: windowWidth, height: windowHeight \} = useWindowDimensions\(\)/);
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

  assert.match(viewer, /<FormationStageBackdrop\s*\/>/);
  assert.match(editor, /<FormationStageBackdrop\s*\/>/);
  assert.doesNotMatch(viewer, /DANCER_COLORS|getDancerColor|#fbfcfc/i);
  assert.match(marker, /dancerDisplayColor\(dancer\)/);
  assert.match(backdrop, /舞台后方/);
  assert.match(backdrop, /舞台前方/);
  assert.match(backdrop, /fill="#0D0E15"/);
});

test("dancer tap selects before optional name or color editing", () => {
  const source = read("src/components/FormationEditor.tsx");
  const releaseStart = source.indexOf("onPanResponderRelease");
  const terminateStart = source.indexOf("onPanResponderTerminate", releaseStart);
  const release = source.slice(releaseStart, terminateStart);

  assert.ok(releaseStart >= 0 && terminateStart > releaseStart);
  assert.doesNotMatch(release, /setEditingDancerId/);
  assert.match(source, /const DANCER_COLOR_PALETTE = \[/);
  assert.match(source, /accessibilityLabel=\{`设置舞者颜色/);
  assert.match(source, /onPress=\{\(\) => setDancerColor\(selectedDancer\.id, color\)\}/);
  assert.match(source, /minHeight:\s*44/);
  assert.match(source, /onPress=\{\(\) => beginRename\(selectedDancer\)\}/);
});

test("formation review is one horizontal sequence without accordion state", () => {
  const source = read("src/components/workflow/FormationReviewSequence.tsx");

  assert.match(source, /horizontal/);
  assert.match(source, /snapToInterval/);
  assert.match(source, /accessibilityLabel="上一个队形或过渡"/);
  assert.match(source, /accessibilityLabel="下一个队形或过渡"/);
  assert.match(source, /<FormationViewerStage\s+dancers=\{item\.formation\.dancers\}/);
  assert.match(source, /onMomentumScrollEnd/);
  assert.match(source, /Platform\.OS !== "web"/);
  assert.match(source, /onScroll=\{handleWebScroll\}/);
  assert.match(source, /railItem:\s*\{[\s\S]*?minHeight:\s*44/);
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
    /else if \(pt\)[\s\S]{0,220}!nearest && selectedFormationId[\s\S]{0,100}addDancer\(pt\.x, pt\.y\)/,
  );
});

test("invalid recovery and adjacent navigation controls expose 44 point accessibility boundaries", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");

  assert.match(source, /accessibilityLabel="返回复核"/);
  assert.match(source, /accessibilityLabel="上一个队形"/);
  assert.match(source, /accessibilityLabel="下一个队形"/);
  assert.match(source, /accessibilityState=\{\{ disabled: !previousFormation \}\}/);
  assert.match(source, /accessibilityState=\{\{ disabled: !nextFormation \}\}/);
  assert.match(source, /navigationButton:\s*\{[\s\S]*?minWidth:\s*44[\s\S]*?minHeight:\s*44/);
  assert.match(source, /returnButton:\s*\{[\s\S]*?minHeight:\s*44/);
});

test("formation history snapshots retain the owner used by route-local undo and redo", () => {
  const { takeFormationEditSnapshot, applyFormationEditSnapshot } =
    loadFormationEditHistoryExports();
  const stateFor = (selectedFormationId) => ({
    choreography: { formations: [], formationMarkers: [] },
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
  const source = read("src/screens/FormationEditorScreen.tsx");
  const undoStart = source.indexOf("const handleUndo");
  const redoStart = source.indexOf("const handleRedo", undoStart);
  const navigationStart = source.indexOf("const navigateToFormation", redoStart);
  const undo = source.slice(undoStart, redoStart);
  const redo = source.slice(redoStart, navigationStart);

  assert.match(
    source,
    /const canUndo =\s*choreo\.formationEditHistoryPast\.at\(-1\)\?\.selectedFormationId ===\s*currentFormation\.formationId/,
  );
  assert.match(
    source,
    /const canRedo =\s*choreo\.formationEditHistoryFuture\[0\]\?\.selectedFormationId ===\s*currentFormation\.formationId/,
  );
  assert.ok(undoStart >= 0 && redoStart > undoStart && navigationStart > redoStart);
  assert.ok(undo.indexOf("if (!canUndo) return") < undo.indexOf("UNDO_FORMATION_EDIT"));
  assert.ok(redo.indexOf("if (!canRedo) return") < redo.indexOf("REDO_FORMATION_EDIT"));
  assert.match(source, /canUndo=\{canUndo\}/);
  assert.match(source, /canRedo=\{canRedo\}/);
  assert.match(source, /onUndo=\{handleUndo\}/);
  assert.match(source, /onRedo=\{handleRedo\}/);
});

test("collapsing or leaving the formation route stops shared playback first", () => {
  const source = read("src/screens/FormationEditorScreen.tsx");
  const disclosureStart = source.indexOf("const handleVideoDisclosure");
  const relinkStart = source.indexOf("const returnToVideoRelink", disclosureStart);
  const undoStart = source.indexOf("const handleUndo", relinkStart);
  const disclosure = source.slice(disclosureStart, relinkStart);
  const relink = source.slice(relinkStart, undoStart);
  const cleanup = source.match(
    /useEffect\(\(\) => \{\s*return \(\) => \{([\s\S]*?)\};\s*\}, \[editorDispatch\]\);/,
  );

  assert.match(source, /useEditor\(\)/);
  assert.ok(disclosureStart >= 0 && relinkStart > disclosureStart && undoStart > relinkStart);
  assert.match(disclosure, /if \(videoExpanded\)/);
  assert.ok(disclosure.indexOf('type: "SET_PLAYING", payload: false') < disclosure.indexOf("setVideoExpanded(false)"));
  assert.doesNotMatch(disclosure.slice(disclosure.indexOf("setVideoExpanded(true)")), /SET_PLAYING/);
  assert.ok(relink.indexOf('type: "SET_PLAYING", payload: false') < relink.indexOf('router.replace("/editor")'));
  assert.ok(cleanup);
  assert.match(cleanup[1], /editorDispatch\(\{ type: "SET_PLAYING", payload: false \}\)/);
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
  assert.match(panel, /返回项目重新关联/);
  assert.match(screen, /<VideoPanel variant="compact" onRelinkVideo=\{returnToVideoRelink\}\s*\/>/);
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
