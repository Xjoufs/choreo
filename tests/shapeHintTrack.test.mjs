// D10o 形状队形标记的界面：时间条画虚线标记、轻点命中标记（不抢已有卡的吸附）、检查页的「加为队形」条、升卡后转成待确认卡、撤销后标记回来。
// 用三步向导的宿主执行真实的 ReviewStep / FormationTrack 和 reducer（假 React，钩子按槽位）。
import assert from "node:assert/strict";
import test from "node:test";
import { harness as openHarness } from "./support/guidedWorkflowHarness.mjs";

// D11b：产品里形状提示入口默认关闭（shapeHolds.SHAPE_HINTS_ENABLED）。本文件验证的是入口打开时的界面，
// 每个宿主在自己的模块实例上打开入口；关闭条件由 tests/shapeHints.test.ts 的 D11b 测试和文末用例覆盖。
function harness(...args) {
  const h = openHarness(...args);
  h.load("src/cv/shapeHolds.ts").setShapeHintsEnabledForTests(true);
  return h;
}

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
const all = (node, predicate, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  for (const child of [node.props?.children].flat(Infinity)) all(child, predicate, out);
  return out;
};
const textOf = (node) => [node?.props?.children].flat(Infinity).filter((c) => typeof c === "string" || typeof c === "number").join("");

/* 1920×1080、人高 400：0–2.5 秒站一排（卡 A），6.5–9.9 秒站斜排（卡 B），3.5–5.5 秒四人保持前 2 后 2 整体横移（应出一条标记）。 */
const W = 1920, H = 1080, BODY = 400, FPS = 10;
const ROW4 = [{ x: 600, y: 740 }, { x: 800, y: 740 }, { x: 1000, y: 740 }, { x: 1200, y: 740 }];
const BOXED4 = [{ x: 750, y: 820 }, { x: 1050, y: 820 }, { x: 800, y: 640 }, { x: 1000, y: 640 }];
const DIAG4 = [{ x: 600, y: 600 }, { x: 800, y: 680 }, { x: 1000, y: 760 }, { x: 1200, y: 840 }];
const lerp = (a, b, s) => a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * s, y: p.y + (b[i].y - p.y) * s }));
const shifted = (a, dx) => a.map((p) => ({ x: p.x + dx, y: p.y }));
const middle = (s) => shifted(BOXED4, -150 + 300 * s);

function frameAt(t, layout) {
  const box = (p) => ({ x1: p.x - 60, y1: p.y - BODY, x2: p.x + 60, y2: p.y });
  return {
    timestamp: Math.round(t * 100) / 100, imageSize: { width: W, height: H },
    detectionCandidates: layout.map((p) => ({ confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y } })),
    persons: layout.map((p, i) => ({ targetDancerId: i + 1, trackId: `dancer-${i + 1}`, trackingState: "tracked", identityConfidence: 1,
      confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y }, needsReview: false, boxSource: "own" })),
    needsReview: false, rawDetectionCount: layout.length, detectionCount: layout.length,
  };
}
function frames() {
  const out = [];
  for (let k = 0; k < 100; k += 1) {
    const t = k / FPS;
    const layout = t <= 2.5 ? ROW4 : t < 3.5 ? lerp(ROW4, middle(0), t - 2.5) : t <= 5.5 ? middle((t - 3.5) / 2)
      : t < 6.5 ? lerp(middle(1), DIAG4, t - 5.5) : DIAG4;
    out.push(frameAt(t, layout));
  }
  return out;
}

function project() {
  const base = harness().state;
  const list = frames();
  const card = (id, start, end, rep, layout, n) => {
    const dancers = layout.map((p, i) => ({ id: i + 1, name: String(i + 1), x: p.x / W * 100, y: p.y / H * 100,
      trackId: `dancer-${i + 1}`, trackingState: "tracked", identityConfidence: 1 }));
    return [
      { formationId: id, videoTime: rep, name: `队形 ${n}`, dancers, rawDancers: dancers, isAIGenerated: true, isManuallyEdited: false, needsReview: false },
      { segmentId: `segment-${id}`, linkedFormationId: id, startTime: start, endTime: end, representativeTime: rep, confidence: 0.9,
        lowConfidence: false, needsReview: false, expectedPeople: 4, detectedPeople: 4,
        sourceFrameTimestamps: list.filter((f) => f.timestamp >= start && f.timestamp <= end).map((f) => f.timestamp), dancers, holdSource: "core" },
    ];
  };
  const [fa, sa] = card("auto-a", 0, 2.5, 1.2, ROW4, 1);
  const [fb, sb] = card("auto-b", 6.5, 9.9, 8, DIAG4, 2);
  const transition = { transitionId: "transition-auto-a-auto-b", fromFormationId: "auto-a", toFormationId: "auto-b",
    startTime: 2.5, endTime: 6.5, duration: 4, confidence: 0.9, needsReview: false };
  const run = { engine: "coreml", platform: "ios", model: "pose-960-coreml", sampleFps: FPS, expectedPeople: 4,
    processedAt: "shape-hint-ui", applicationStatus: "applied", targetPoints: [], identity: { tracking: "auto" },
    frames: list, segments: [sa, sb], formations: [fa, fb], formationTransitions: [transition] };
  return { ...base, reviewSource: "current", videoStatus: "loaded",
    videoInfo: { uri: "file:///fixture.mp4", duration: 10, width: W, height: H },
    choreography: { ...base.choreography, formations: [fa, fb] }, formationTransitions: [transition], autoAnalysis: run };
}

function review(h) {
  const component = h.load("src/components/workflow/ReviewStep.tsx").default;
  const props = { pendingApplication: false,
    onConfirmFormationReview: (id) => h.dispatch({ type: "CONFIRM_FORMATION_REVIEW", payload: id }),
    onConfirmTransitionReview: (id) => h.dispatch({ type: "CONFIRM_TRANSITION_REVIEW", payload: id }) };
  return () => h.render(component, props);
}
function press(tree, label) {
  const button = find(tree, (node) => node.props?.accessibilityLabel === label);
  assert.ok(button, `Missing action: ${label}`);
  button.props.onPress();
}

test("检查页：默认不出卡，时间条上有虚线标记；点中后舞台预览标记站位、出「加为队形」条；加上后转成选中的待确认卡，撤销后标记回来", () => {
  const initial = project();
  const h = harness(initial);
  const render = review(h);
  let tree = render();
  const transport = () => find(tree, (node) => node.type === "ReviewTransport");
  const hints = transport().props.shapeHints;
  assert.ok(hints.length >= 1, "空档里有一条标记");
  assert.deepEqual(h.state.choreography.formations.map((f) => f.formationId), ["auto-a", "auto-b"], "默认不出卡");
  assert.equal(find(tree, (node) => node.props?.testID === "review-shape-hint-bar"), null);
  const [hint] = hints;
  assert.ok(hint.startTime > 2.5 && hint.endTime < 6.5);

  transport().props.onSelectShapeHint(hint);
  tree = render();
  assert.equal(transport().props.activeHintId, hint.hintId);
  const bar = find(tree, (node) => node.props?.testID === "review-shape-hint-bar");
  assert.ok(bar, "行内「加为队形」条");
  assert.match(textOf(find(bar, (node) => node.type === "Text")), /可能是队形/);
  const stage = find(tree, (node) => node.props?.testID === "review-shape-hint-stage");
  assert.ok(stage, "舞台预览标记站位");
  assert.equal(h.state.choreography.formations.length, 2, "点标记本身不出卡");

  press(tree, "把这一段加为队形");
  tree = render();
  const card = h.state.choreography.formations.find((f) => f.formationId.startsWith("auto-shape-"));
  assert.ok(card, "确认后升成卡");
  assert.equal(card.needsReview, true);
  assert.equal(h.state.autoAnalysis.segments.find((s) => s.linkedFormationId === card.formationId)?.holdSource, "shape");
  assert.ok(!transport().props.shapeHints.some((m) => m.hintId === hint.hintId), "升过的标记不再画");
  const promoted = find(tree, (node) => node.props?.testID === "review-shape-hint-promoted");
  assert.ok(promoted, "「已添加为队形 · 撤销」");
  assert.match(textOf(find(promoted, (node) => node.type === "Text" && /已添加/.test(textOf(node)))), /已添加为队形 2 · /);
  assert.match(textOf(find(tree, (node) => node.props?.testID === "review-caption-name")), /2\/3/, "选中了新卡");

  press(tree, "撤销刚才添加的队形");
  tree = render();
  assert.deepEqual(h.state.choreography.formations.map((f) => f.formationId), ["auto-a", "auto-b"]);
  assert.deepEqual(h.state.autoAnalysis, initial.autoAnalysis);
  assert.ok(transport().props.shapeHints.some((m) => m.hintId === hint.hintId), "撤销后虚线标记回来");
  assert.ok(find(tree, (node) => node.props?.testID === "review-shape-hint-bar"), "撤销后又停在这条标记上");
});

test("时间条：虚线标记画在卡之下；轻点标记跳到代表时刻并通知，点在已有卡吸附范围里照旧落到卡上，拖动不选标记", () => {
  const h = harness(project());
  const { FormationTrack, FormationLegend, shapeHintAt } = h.load("src/components/FormationMotionStage.tsx");
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const run = h.state.autoAnalysis;
  const timeline = buildFormationTimeline(run.formations, run.segments, 10);
  const hint = { hintId: "shape-hint-4500", startTime: 3.5, endTime: 5.5, representativeTime: 4.5, label: "前 2 后 2", shape: "rows",
    confidence: 0.9, source: "shape", sourceFrameTimestamps: [], positionFrameTimestamps: [], dancers: [] };
  const seeks = [], picked = [];
  const props = { timeline, duration: 10, time: 0, initialWidth: 1000, shapeHints: [hint], activeHintId: hint.hintId,
    onSeek: (t) => seeks.push(t), onSelectShapeHint: (m) => picked.push(m.hintId) };
  const draw = () => h.render(FormationTrack, props);
  let tree = draw();
  const mark = find(tree, (node) => node.props?.testID === "track-shape-hint-shape-hint-4500");
  assert.ok(mark, "画出虚线标记");
  const style = [mark.props.style].flat(Infinity).filter(Boolean);
  assert.ok(style.some((s) => s.borderStyle === "dashed"), "虚线描边");
  assert.ok(style.some((s) => s.borderWidth === 1.5), "选中的加粗");
  const track = () => find(tree, (node) => typeof node.props?.onResponderRelease === "function");
  const tap = (x) => {
    track().props.onResponderGrant({ nativeEvent: { locationX: x, pageY: 0 } });
    tree = draw();
    track().props.onResponderRelease({ nativeEvent: { locationX: x, pageY: 0 } });
    tree = draw();
  };
  tap(450);
  assert.deepEqual(picked, [hint.hintId]);
  assert.equal(seeks[seeks.length - 1], 4.5, "跳到标记的代表时刻");
  tap(255); // 2.55 秒：在卡 A（0–2.5）的吸附范围里
  assert.deepEqual(picked, [hint.hintId], "不抢已有卡的吸附");
  assert.ok(seeks[seeks.length - 1] <= 2.5 + 1e-6);
  // 拖动：不选标记
  track().props.onResponderGrant({ nativeEvent: { locationX: 300, pageY: 0 } });
  tree = draw();
  track().props.onResponderMove({ nativeEvent: { locationX: 450, pageY: 0 } });
  tree = draw();
  track().props.onResponderRelease({ nativeEvent: { locationX: 450, pageY: 0 } });
  assert.deepEqual(picked, [hint.hintId], "拖动不选标记");
  assert.equal(shapeHintAt(timeline, [hint], 4.5, 0.14, 0.04), hint);
  assert.equal(shapeHintAt(timeline, [hint], 2.6, 0.14, 0.04), undefined);
  assert.equal(shapeHintAt(timeline, undefined, 4.5, 0.14, 0.04), undefined);
  // 图例：有标记时多一项。
  const legend = FormationLegend({ timeline, shapeHints: [hint] });
  assert.ok(find(legend, (node) => node.type === "Text" && textOf(node) === "可能是队形（点选添加）"));
  assert.equal(find(FormationLegend({ timeline }), (node) => node.type === "Text" && textOf(node) === "可能是队形（点选添加）"), null);
});

/* ════════════ D10t：审查 review-d10s-1 必须改 5–8（界面） ════════════ */

const isEnabled = (node) => node && node.props?.disabled !== true && node.props?.accessibilityState?.disabled !== true;
const labelsOf = (tree) => all(tree, (node) => node.props?.accessibilityLabel).map((node) => node.props.accessibilityLabel);

test("D10t-5：舞台在预览标记时，「队形正确」不能确认原来选中的另一张卡", () => {
  const p = project();
  p.choreography.formations.forEach((f) => { f.needsReview = true; });
  const h = harness(p);
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  transport.props.onSelectShapeHint(transport.props.shapeHints[0]);
  tree = render();
  assert.ok(find(tree, (node) => node.props?.testID === "review-shape-hint-stage"), "夹具：舞台在预览标记");
  const ok = find(tree, (node) => node.props?.accessibilityLabel === "队形正确");
  if (isEnabled(ok)) ok.props.onPress();
  assert.deepEqual(h.state.choreography.formations.map((f) => [f.formationId, !!f.confirmed, f.needsReview]),
    [["auto-a", false, true], ["auto-b", false, true]], "预览标记时没有任何卡被确认");
});

test("D10t-6：最后一张升卡点了「正确」以后，「撤销刚才添加的队形」不再出现；撤销确认只撤确认，卡还在", () => {
  const p = project();
  p.autoAnalysis.frames = p.autoAnalysis.frames.filter((f) => f.timestamp < 6.4);
  p.autoAnalysis.segments.pop(); p.autoAnalysis.formations.pop(); p.choreography.formations.pop();
  p.formationTransitions = []; p.autoAnalysis.formationTransitions = [];
  const h = harness(p);
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  transport.props.onSelectShapeHint(transport.props.shapeHints[0]);
  tree = render();
  press(tree, "把这一段加为队形");
  tree = render();
  const card = h.state.choreography.formations.find((f) => f.formationId.startsWith("auto-shape-"));
  assert.ok(card, "夹具：升出一张卡");
  press(tree, "队形正确");
  tree = render();
  assert.equal(h.state.choreography.formations.find((f) => f.formationId === card.formationId).confirmed, true, "夹具：确认了新卡");
  const stale = find(tree, (node) => node.props?.accessibilityLabel === "撤销刚才添加的队形");
  if (stale) {
    stale.props.onPress();
    assert.equal(h.state.choreography.formations.some((f) => f.formationId === card.formationId), false, "按钮叫撤销添加，就必须把卡撤掉");
  } else {
    press(tree, "撤销刚才的确认");
    const after = h.state.choreography.formations.find((f) => f.formationId === card.formationId);
    assert.ok(after && !after.confirmed, "撤销确认只撤确认，卡还在");
  }
});

test("D10t-7：零卡的新预览：标记和加卡都用这份预览（不回退到原作品的分析），加卡只改预览", () => {
  const p = project();
  p.analysisPreview = { ...p.autoAnalysis, processedAt: "new", formations: [], segments: [], formationTransitions: [], applicationStatus: "preview" };
  p.autoAnalysis = null; p.choreography.formations = []; p.formationTransitions = []; p.reviewSource = "preview";
  const h = harness(p);
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  assert.ok(transport && transport.props.shapeHints.length >= 1, `零卡预览也画标记：${transport?.props.shapeHints?.length}`);
  transport.props.onSelectShapeHint(transport.props.shapeHints[0]);
  tree = render();
  press(tree, "把这一段加为队形");
  assert.equal(h.state.analysisPreview.formations.length, 1, "加进预览");
  assert.equal(h.state.choreography.formations.length, 0, "作品不动");
});

test("D10t-7：有原作品、新预览零卡且没观测到人：不拿原作品的分析出标记，原作品不会被加卡", () => {
  const p = project();
  const empty = frames().map((f) => ({ ...f, persons: [], detectionCandidates: [], detectionCount: 0, rawDetectionCount: 0 }));
  p.analysisPreview = { ...p.autoAnalysis, processedAt: "new", formations: [], segments: [], formationTransitions: [], frames: empty, applicationStatus: "preview" };
  p.reviewSource = "preview";
  const h = harness(p);
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  assert.equal(transport?.props.shapeHints?.length ?? 0, 0, "新预览里没有标记");
  if (transport?.props.shapeHints?.length) {
    transport.props.onSelectShapeHint(transport.props.shapeHints[0]);
    tree = render();
    const add = find(tree, (node) => node.props?.accessibilityLabel === "把这一段加为队形");
    if (add) add.props.onPress();
  }
  assert.equal(h.state.choreography.formations.length, 2, "原作品不动");
});

test("D10t-8：开着镜像时，标记的舞台预览和视频、正式卡同向（只翻显示，不改标记坐标）", () => {
  const h = harness(project(), { stubs: { useMirrorView: { useMirrorView: () => [true] } } });
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  const hint = transport.props.shapeHints[0];
  const raw = hint.dancers.map((d) => d.x);
  transport.props.onSelectShapeHint(hint);
  tree = render();
  const stage = find(tree, (node) => node.props?.testID === "review-shape-hint-stage");
  const shown = find(stage, (node) => Array.isArray(node.props?.dancers)).props.dancers.map((d) => d.x);
  assert.deepEqual(shown.map((x) => Math.round(x * 1e6) / 1e6), raw.map((x) => Math.round((100 - x) * 1e6) / 1e6));
  assert.deepEqual(hint.dancers.map((d) => d.x), raw, "标记坐标本身不改");
});

/* ════════════ D10u：第 2 轮审查 M3 ════════════ */

test("D10u-M3：旧作品还在、切到零卡新预览时，时间条画的和点中用的都是这份预览的卡（真实 shapeHintAt 点得中），加卡只进预览", () => {
  const p = project();
  p.analysisPreview = { ...p.autoAnalysis, processedAt: "new", formations: [], segments: [], formationTransitions: [], applicationStatus: "preview",
    frames: frames().map((f, i) => (i <= 23 ? frameAt(i / 10, middle(i / 23)) : { ...f, persons: [], detectionCandidates: [], detectionCount: 0, rawDetectionCount: 0 })) };
  p.reviewSource = "preview";
  const h = harness(p);
  const { shapeHintAt } = h.load("src/components/FormationMotionStage.tsx");
  const render = review(h);
  let tree = render();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  const { timeline, shapeHints, onSelectShapeHint } = transport.props;
  assert.equal(shapeHints.length, 1, "新预览里有一条标记");
  const [mark] = shapeHints;
  // 同 FormationTrack：350 像素宽、10 秒、吸附 14 像素、最短 4 像素。
  const hits = Array.from({ length: 101 }, (_, i) => shapeHintAt(timeline, shapeHints, mark.startTime + i * (mark.endTime - mark.startTime) / 100, 14 / 350 * 10, 4 / 350 * 10)).filter(Boolean);
  assert.ok(hits.length > 50, `标记里大部分位置点得中（${hits.length}/101）；时间条上的卡：${JSON.stringify(timeline.map((b) => [b.formationId, b.start, b.end]))}`);
  onSelectShapeHint(hits[0]);
  tree = render();
  press(tree, "把这一段加为队形");
  assert.equal(h.state.analysisPreview.formations.length, 1, "加进新预览");
  assert.deepEqual(h.state.choreography.formations.map((f) => f.formationId), ["auto-a", "auto-b"], "旧作品不动");
});

test("D11b：产品默认关闭形状提示入口——同一份作品的检查页时间条上没有标记、没有「加为队形」条，升卡动作不改作品；打开后同一份输入有标记", () => {
  const initial = project();
  const closed = openHarness(initial);
  assert.equal(closed.load("src/cv/shapeHolds.ts").SHAPE_HINTS_ENABLED, false, "集中常量默认关闭");
  const tree = review(closed)();
  const transport = find(tree, (node) => node.type === "ReviewTransport");
  assert.deepEqual(transport.props.shapeHints, [], "关闭时不画标记");
  assert.equal(find(tree, (node) => node.props?.testID === "review-shape-hint-bar"), null);
  const opened = harness(initial);
  const hints = find(review(opened)(), (node) => node.type === "ReviewTransport").props.shapeHints;
  assert.ok(hints.length >= 1, "打开时同一份输入有标记");
  const before = closed.state;
  closed.dispatch({ type: "PROMOTE_SHAPE_HINT", payload: { hintId: hints[0].hintId } });
  assert.equal(closed.state, before, "关闭时升卡不可用，状态原样");
  assert.deepEqual(closed.state.choreography.formations.map((f) => f.formationId), ["auto-a", "auto-b"]);
});
