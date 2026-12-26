// 盲审第九轮 3.7、4.9、1.10 / 4.14 / 4.15：检查页跟着镜像、「我自己摆队形」不多出队形、标题和主按钮的字写全。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
}
function text(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props?.children);
}
const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
const byTestID = (tree, id) => find(tree, (node) => node.props?.testID === id);
const labelled = (tree, label) => find(tree, (node) => node.props?.accessibilityLabel === label);

const VIDEO = { uri: "file:///dance.mov", duration: 45, width: 1920, height: 1080 };
const SHAPES = ["V 字形", "方阵", "三角形"];
const formation = (id, videoTime, extra = {}) => ({
  formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x: 20, y: 50 }, { id: 2, name: "2", x: 65, y: 30 }],
  isManuallyEdited: false, isAIGenerated: true, needsReview: true, ...extra,
});

/** 检查编号页：三个队形，按给的宽高排好。 */
function reviewPage({ mirrored = false, width = 393, height = 699, extra = {}, names = SHAPES.map((shape, i) => `队形 ${i + 1} · ${shape}`) } = {}) {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: VIDEO }, {
    platform: "ios", stubs: { useMirrorView: { useMirrorView: () => [mirrored, () => {}] } } });
  names.forEach((name, i) => h.dispatch({ type: "ADD_FORMATION", payload: formation(`f${i}`, 2 + i * 10, { name, ...extra }) }));
  const Step = h.load("src/components/workflow/ReviewStep.tsx").default;
  const calls = [];
  const props = { pendingApplication: false, onApplyAnalysis() {}, onOpenFormation: (id) => calls.push(["edit", id]), onCreateFormation() {}, onRelinkVideo() {},
    onConfirmFormationReview: (id) => calls.push(["confirm", id]), onConfirmTransitionReview() {} };
  const draw = () => { h.render(Step, props); h.render(Step, props); return h.render(Step, props); };
  find(draw(), (node) => node.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width, height } } });
  return { h, draw, calls };
}

// 3.7
test("the check page follows the project's mirror: video and stage flip together, what is confirmed stays as recorded", () => {
  for (const mirrored of [true, false]) {
    const { h, draw, calls } = reviewPage({ mirrored });
    const tree = draw();
    assert.equal(find(tree, (node) => node.type === "VideoPanel").props.mirrored, mirrored);
    const stage = find(tree, (node) => node.type === "FormationReviewSequence");
    assert.equal(stage.props.mirrored, mirrored);
    // 翻不翻由画的那一层管，交给它的和存着的都是原来的站位。
    assert.deepEqual(stage.props.formations[0].dancers.map((dancer) => dancer.x), [20, 65]);
    find(tree, (node) => /正确$/.test(node.props?.accessibilityLabel ?? "")).props.onPress();
    assert.deepEqual(calls, [["confirm", "f0"]]);
    assert.deepEqual(h.state.choreography.formations[0].dancers.map((dancer) => dancer.x), [20, 65]);
  }
});

test("a mirrored stage is drawn the other way round with its badge, and hands back the formation as recorded", () => {
  const stubs = { FormationViewerStage: { __esModule: true, default: "FormationViewerStage" } };
  const formations = [formation("a", 2), formation("b", 12)];
  const seen = (mirrored) => {
    const h = harness(undefined, { platform: "ios", stubs });
    const Sequence = h.load("src/components/workflow/FormationReviewSequence.tsx").default;
    const picked = [], unidentified = [];
    const props = { formations, transitions: [], selectedItemId: "a", onSelect: (item) => picked.push(item), onPressUnidentified: (item) => unidentified.push(item), mirrored };
    const draw = () => h.render(Sequence, props);
    find(draw(), (node) => node.props?.onLayout).props.onLayout({ nativeEvent: { layout: { width: 300, height: 320 } } });
    const tree = draw();
    const stage = find(tree, (node) => node.type === "FormationViewerStage");
    stage.props.onPressUnidentified();
    labelled(tree, "下一个队形或过渡").props.onPress();
    return { tree, xs: stage.props.dancers.map((dancer) => [dancer.id, dancer.x, dancer.y]), picked, unidentified };
  };
  const plain = seen(false), flipped = seen(true);
  assert.deepEqual(plain.xs, [[1, 20, 50], [2, 65, 30]]);
  assert.deepEqual(flipped.xs, [[1, 80, 50], [2, 35, 30]], "left and right change places, front and back do not");
  assert.equal(byTestID(plain.tree, "review-mirror-badge"), null);
  assert.equal(text(byTestID(flipped.tree, "review-mirror-badge")), "镜像");
  for (const { picked, unidentified } of [plain, flipped]) {
    assert.equal(picked[0].formation.formationId, "b");
    assert.deepEqual(picked[0].formation.dancers, formations[1].dancers, "never the flipped copy");
    assert.equal(unidentified[0], formations[0]);
  }
  assert.deepEqual(formations[0].dancers.map((dancer) => dancer.x), [20, 65], "the stored formation is not touched");
});

// 4.14
test("the caption gives the formation's name the room: the legend sits elsewhere, narrow captions drop the repeated number", () => {
  const ring = { dancers: [{ id: 1, name: "1", x: 20, y: 50, depthUncertain: true }, { id: 2, name: "2", x: 65, y: 30 }], needsReview: true };
  const caption = (width, height) => {
    const tree = reviewPage({ width, height, extra: ring }).draw();
    return { tree, name: byTestID(tree, "review-caption-name") };
  };
  const phone = caption(393, 699), wide = caption(834, 1000), side = caption(1180, 700);
  assert.equal(text(phone.name), "1/3 · V 字形", "the number is already said by 1/3");
  assert.equal(text(wide.name), "1/3 · 队形 1 · V 字形");
  assert.equal(text(side.name), "1/3 · V 字形", "video beside the stage: that column is as narrow as a phone");
  for (const { name, tree } of [phone, wide, side]) {
    assert.ok(name.props.numberOfLines !== 1, "a long name wraps before it is cut");
    // 盲审第十轮 1.5：图例写在舞台框里（stageLabels.test.mjs），名字下面不再为它另占一行，高度留给舞台。
    assert.doesNotMatch(text(tree), /虚线圈＝/, "the legend is not in the caption at all");
    assert.ok(find(tree, (node) => node.type === "FormationReviewSequence").props.formations[0].dancers[0].depthUncertain, "the stage is told who is ringed");
  }
  // 用户自己起的名字、没有形状的「队形 2」不缩短。
  const own = reviewPage({ names: ["副歌 A", "队形 2"] });
  assert.equal(text(byTestID(own.draw(), "review-caption-name")), "1/2 · 副歌 A");
  labelled(own.draw(), "下一个队形或过渡").props.onPress();
  assert.equal(text(byTestID(own.draw(), "review-caption-name")), "2/2 · 队形 2");
});

// 盲审第十轮 1.5：小屏上标题那一行让给视频和站位图，还剩几个写在队形名下面那一行里，一个数都没少。
test("a small phone drops the title row for the stage and keeps the count under the formation's name", () => {
  const small = reviewPage({ width: 375, height: 587 }), large = reviewPage({ width: 393, height: 699 });
  assert.equal(text(byTestID(small.draw(), "review-progress")), "还剩 3 个");
  assert.doesNotMatch(text(small.draw()), /3 个队形需要你确认/);
  assert.equal(byTestID(large.draw(), "review-progress"), null, "said once: the title row is there");
  assert.match(text(large.draw()), /3 个队形需要你确认/);
});

// 1.10 / 4.15
test("the main button's words are never cut to one line, and it keeps its width when the words change", () => {
  const { draw } = reviewPage();
  const main = find(draw(), (node) => /正确$/.test(node.props?.accessibilityLabel ?? ""));
  const words = find(main, (node) => node.type === "Text");
  assert.equal(words.props.numberOfLines, 2);
  const box = flat(typeof main.props.style === "function" ? main.props.style({ pressed: false }) : main.props.style);
  // 四个按钮在 320 点宽的屏上：主按钮至少放得下最长的一个英文词（Transition，14 号粗体约 75 点，加图标和边距）。
  assert.ok(box.flexBasis >= 100, `basis ${box.flexBasis}`);
  assert.ok(box.minHeight >= 44);
});

// 4.9
function videoPage(formations, currentTime) {
  const h = harness({ ...harness().state, videoStatus: "loaded", videoInfo: VIDEO }, { platform: "ios", editor: { currentTime }, stubs: { ReviewStep: { __esModule: true, default: "ReviewStep" } } });
  for (const item of formations) h.dispatch({ type: "ADD_FORMATION", payload: item });
  const screen = h.load("src/screens/GuidedProjectEditor.tsx").default;
  h.render(screen);
  h.load("src/state/pendingFormationOpen.ts").setPendingWizardAction("prepare-video");
  h.focus();
  const step = find(h.render(screen), (node) => node.type === "VideoStep");
  assert.ok(step, "on the video page");
  h.actions.length = 0;
  step.props.onCreateManually();
  return h;
}

test("我自己摆队形 on the video page adds nothing when there already are formations: it opens the one the video is at", () => {
  const ranged = (id, videoTime, start, end) => ({ ...formation(id, videoTime), startTime: start, endTime: end });
  const three = [ranged("a", 2, 0, 5), ranged("b", 14, 12, 18), ranged("c", 30, 28, 34)];
  // 停在队形里、两个队形之间（离哪个近算哪个）、第一个之前、最后一个之后。
  for (const [time, id] of [[13, "b"], [12, "b"], [7, "a"], [10.5, "b"], [24, "c"], [0, "a"], [44, "c"]]) {
    const h = videoPage(three, time);
    assert.deepEqual(h.actions.filter((action) => /FORMATION$/.test(action.type)), [], `at ${time}: nothing added`);
    assert.equal(h.state.choreography.formations.length, 3);
    assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: id } }, `at ${time}`);
    assert.equal(h.alerts.length, 0);
    // 合并后复查：停在两个队形之间，打开它会把视频带走，要说清打开的是哪个、想在原来那一刻加怎么加。停在它里面、还没动过视频时不说。
    const said = h.load("src/screens/editorEntryNotice.ts").takeEditorEntryNotice();
    if ([7, 10.5, 24, 44].includes(time)) assert.match(said ?? "", new RegExp(`^打开的是离得最近的.*要在 0:${String(Math.floor(time)).padStart(2, "0")} 另加一个，把视频拖到那里再点「添加」。$`), `at ${time}`);
    else assert.equal(said, null, `at ${time}`);
  }
});

test("with no formation yet, 我自己摆队形 still makes the first one", () => {
  const h = videoPage([], 8);
  assert.equal(h.state.choreography.formations.length, 1);
  const [made] = h.state.choreography.formations;
  assert.deepEqual(h.routes.at(-1), { pathname: "/formation/[formationId]", params: { formationId: made.formationId } });
});
