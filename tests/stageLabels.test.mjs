import { readFileSync } from "node:fs";
// 第五批（盲审第四轮 2.12 / 4.8 / 3.4）：只读舞台上「舞台前方」几个字被前沿那道线从中间划穿；
// 「跟视频看」那一页没有说橙色虚线圈是什么。这里执行真实的 FormationViewerStage / FormationStageBackdrop / FormationLegend / StageHelpSheet。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const all = (node, predicate, found = []) => {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) { node.forEach((child) => all(child, predicate, found)); return found; }
  if (predicate(node)) found.push(node);
  all(node.props?.children, predicate, found);
  return found;
};
const find = (node, predicate) => all(node, predicate)[0] ?? null;
const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : [node?.props?.children].flat(Infinity).filter((child) => child != null).map(text).join("");

const SVG = { __esModule: true, default: "Svg", ...Object.fromEntries(["Line", "Path", "Polygon", "Polyline", "Rect", "G", "Circle"].map((name) => [name, name])), Text: "SvgText" };

function viewer(props) {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG, DancerMarker: { __esModule: true, default: "DancerMarker" } } });
  const Stage = h.load("src/components/FormationViewerStage.tsx").default;
  const Backdrop = h.load("src/components/FormationStageBackdrop.tsx").default;
  const render = () => h.render(Stage, props);
  /** 前沿那道线实际画出来的路径：地面组件是 memo 包着的，取出里面的函数照着属性画一遍。 */
  const frontLine = () => {
    const node = find(render(), (n) => n.type === Backdrop);
    return find(Backdrop.type(node.props), (n) => n.type === "Path").props.d;
  };
  const label = () => find(render(), (n) => n.props?.testID === "viewer-stage-front-label");
  const row = () => find(render(), (n) => all(n.props?.children, (c) => c === label()).length === 0 && [n.props?.children].flat(Infinity).some((c) => c?.props?.testID === "viewer-stage-front-label"));
  const wrapper = () => render();
  return { render, frontLine, label, row, wrapper };
}

const DANCERS = [{ id: 1, name: "1", x: 50, y: 100 }, { id: 2, name: "2", x: 20, y: 40 }];

test("the apron line breaks where 观众 is written, and the words sit on the line", () => {
  const s = viewer({ dancers: DANCERS, side: 300 });
  assert.equal(text(s.label()), "观众");
  // 两个汉字 24 点宽，两边各留 6 点：36 点在 300 点宽的舞台上是 12 个画布单位，正中间断开 44–56。
  assert.equal(s.frontLine(), "M18 98 L18 95 L44 95 M56 95 L82 95 L82 98");
  const row = flat(s.row().props.style);
  assert.deepEqual([row.bottom, row.marginBottom, row.alignItems], ["5%", -8, "center"], "centred on the line, which is 5% above the bottom edge");
  assert.equal(flat(s.label().props.style).lineHeight, 16);
  assert.equal(s.row().props.pointerEvents, "none");
});

// 盲审第十轮 3.19 / 2.21：淡色的上一队形和现在的人挨着，两份名字叠成一条；浅色圆点上的白字看不清。
test("a faded reference dot carries the number and no name; the number is dark on a light dot", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const Marker = h.load("src/components/DancerMarker.tsx").default;
  const words = (props) => all(Marker.type({ isSelected: false, workspace: true, ...props }), (n) => n.type === "SvgText");
  const dancer = { id: 3, name: "欧阳佳佳", x: 50, y: 50, color: "#C9E265" };
  assert.deepEqual(words({ dancer }).map(text), ["3", "欧阳佳佳", "欧阳佳佳"], "outline and fill of the name under the dot");
  assert.deepEqual(words({ dancer, reference: true }).map(text), ["3"]);
  assert.equal(words({ dancer })[0].props.fill, "#090A0F");
  assert.equal(words({ dancer: { ...dancer, color: "#8F5A33" } })[0].props.fill, "#FFFFFF");
});

test("the break follows the real width of the words (another language, larger type)", () => {
  const s = viewer({ dancers: DANCERS, side: 300 });
  s.label().props.onLayout({ nativeEvent: { layout: { width: 78 } } });
  assert.equal(s.frontLine(), "M18 98 L18 95 L35 95 M65 95 L82 95 L82 98", "78 + 12 points = 30 units");
  s.label().props.onLayout({ nativeEvent: { layout: { width: 400 } } });
  assert.equal(s.frontLine(), "M18 98 L18 95 L20 95 M80 95 L82 95 L82 98", "never wider than 60 units: the two corners of the apron stay");
});

test("without a known size the words stay where they were until the stage has been laid out", () => {
  const s = viewer({ dancers: DANCERS });
  assert.equal(s.frontLine(), "M18 98 L18 95 L82 95 L82 98");
  assert.equal(flat(s.row().props.style).bottom, 8);
  s.wrapper().props.onLayout({ nativeEvent: { layout: { width: 400, height: 400 } } });
  assert.equal(s.frontLine(), "M18 98 L18 95 L45.5 95 M54.5 95 L82 95 L82 98");
  assert.equal(flat(s.row().props.style).bottom, "5%");
});

test("small cards have no words and an unbroken front line", () => {
  const s = viewer({ dancers: DANCERS, side: 120, compact: true });
  assert.equal(s.label(), null);
  const node = find(s.render(), (n) => n.props?.plain === true);
  assert.equal(node.props.frontGap, 0);
  const narrow = viewer({ dancers: DANCERS, side: 159 });
  assert.equal(narrow.label(), null, "below the front label threshold, keep only the line");
  assert.equal(narrow.frontLine(), "M18 98 L18 95 L82 95 L82 98");
  const phone = viewer({ dancers: DANCERS, side: 160 });
  assert.equal(text(phone.label()), "观众");
  assert.equal(phone.frontLine(), "M18 98 L18 95 L38.75 95 M61.25 95 L82 95 L82 98");
  assert.doesNotMatch(text(phone.render()), /舞台后方/);
});

// 盲审第六轮 1.23 / 2.10 / 3.22 / 4.18：首页「最近项目」的小图没用上小图的画法，58 点宽里写着「舞台后方 / 舞台前方」，后一句被裁掉半截。
test("the home page's project thumbnails are drawn as small cards: floor and dots, no words", () => {
  const home = readFileSync(new URL("../app/index.tsx", import.meta.url), "utf8");
  const uses = home.match(/<FormationViewerStage\b[^>]*>/g) ?? [];
  assert.ok(uses.length > 0);
  for (const use of uses) assert.match(use, /\scompact\b/, use);
});

// 一览的小图上不画这个圈，那一行图例也就不列它（盲审第九轮 1.22：只讲这一页真的看得到的）；「跟视频看」的说明里列。
test("the help sheet of the watch tab explains the orange dashed ring while someone has one", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const { FormationLegend } = h.load("src/components/FormationMotionStage.tsx");
  const StageHelpSheet = h.load("src/components/StageHelpSheet.tsx").default;
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const formations = (uncertain) => [
    { formationId: "a", name: "A", videoTime: 0, dancers: [{ id: 1, name: "1", x: 30, y: 50 }, { id: 2, name: "2", x: 70, y: 50, depthUncertain: uncertain }] },
    { formationId: "b", name: "B", videoTime: 6, dancers: [{ id: 1, name: "1", x: 40, y: 30 }, { id: 2, name: "2", x: 60, y: 70 }] },
  ];
  const timeline = (uncertain) => buildFormationTimeline(formations(uncertain),
    [{ linkedFormationId: "a", startTime: 0, endTime: 4 }, { linkedFormationId: "b", startTime: 6, endTime: 10 }]);
  const help = (uncertain, page = "sync") => h.render(StageHelpSheet, { visible: true, onClose() {}, page, timeline: timeline(uncertain), mirrored: false, tidied: false, realPaths: false });
  const ring = (tree) => find(tree, (n) => n.props?.testID === "stage-help-ring");
  assert.equal(ring(help(false)), null);
  // 被挡住、蹲下的人也圈（盲审第十轮 1.4），不只是前后没把握。
  assert.match(text(ring(help(true))), /橙色虚线圈：这个人的位置没把握，可能站偏了。$/);
  const swatch = find(ring(help(true)), (n) => n.type === "Circle" && n.props.strokeDasharray).props;
  assert.equal(swatch.stroke, "#f2a122", "drawn like the ring on the stage");
  assert.equal(ring(help(true, "overview")), null, "the small pictures have no ring");
  assert.doesNotMatch(text(h.render(FormationLegend, { timeline: timeline(true) })), /橙色/);
});

// 盲审第十轮 1.13、4.15：「1 段过渡待确认」在时间条上和别的换位一样是蓝的，找不到是哪一段。
test("the time bar paints the transition waiting to be confirmed as a yellow line, on the very first frame, and the legend names it", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const { FormationLegend, FormationTrack } = h.load("src/components/FormationMotionStage.tsx");
  const { STUDIO_COLORS } = h.load("src/constants/theme.ts");
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const at = (id, videoTime, x, needsReview = false) => ({ formationId: id, name: id, videoTime, needsReview, dancers: [{ id: 1, name: "1", x, y: 50 }, { id: 2, name: "2", x: 80, y: 50 }] });
  const timeline = buildFormationTimeline([at("a", 0, 20), at("b", 6, 60, true), at("c", 12, 20)],
    [{ linkedFormationId: "a", startTime: 0, endTime: 4 }, { linkedFormationId: "b", startTime: 6, endTime: 10 }, { linkedFormationId: "c", startTime: 10.1, endTime: 60 }]);
  const pendingMoves = new Set(["c"]);
  const track = (props) => h.render(FormationTrack, { timeline, duration: 60, time: 0, onSeek() {}, onStep() {}, pendingMoves, initialWidth: 360, ...props });
  const waiting = (tree) => all(tree, (n) => /^track-pending-move-/.test(n.props?.testID ?? ""));
  const marked = waiting(track());
  assert.deepEqual(marked.map((n) => n.props.testID), ["track-pending-move-c"], "only that one, drawn before anything has been measured");
  const look = flat(marked[0].props.style);
  assert.equal(look.backgroundColor, STUDIO_COLORS.warning);
  assert.equal(look.height, 4, "still the thin line of a move, not a formation's block");
  assert.equal(look.width, 4, "a tenth of a second would be under one point wide: drawn as wide as the shortest formation");
  assert.deepEqual(waiting(track({ pendingMoves: undefined })), []);
  assert.match(text(h.render(FormationLegend, { timeline, pendingMoves })), /过渡待确认/);
  assert.doesNotMatch(text(h.render(FormationLegend, { timeline, pendingMoves: new Set() })), /过渡待确认/);
});

// 第十轮复查 4.6：第 20 个队形在时间条上写成「2..」。字宽是在浏览器里量的：12 号粗体两位数最宽 16.2（「30」「48」）。
test("twenty formations: every number above the bar has room for two digits, and on the smallest phone they still share one row", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const { FormationTrack } = h.load("src/components/FormationMotionStage.tsx");
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const timeline = buildFormationTimeline(Array.from({ length: 20 }, (_, index) => ({ formationId: `f${index}`, name: "", videoTime: index * 2.4, dancers: [{ id: 1, name: "1", x: 50, y: 50 }] })),
    Array.from({ length: 20 }, (_, index) => ({ linkedFormationId: `f${index}`, startTime: index * 2.4, endTime: index * 2.4 + 1.8 })));
  const tree = h.render(FormationTrack, { timeline, duration: 48, time: 0, tall: true, initialWidth: 343 });
  const numbers = all(tree, (n) => n.type === "Text" && /^\d+$/.test(text(n)));
  assert.deepEqual(numbers.map(text), Array.from({ length: 20 }, (_, index) => String(index + 1)));
  for (const node of numbers) assert.ok(flat(node.props.style).width >= 16.2, `${text(node)}: ${flat(node.props.style).width}`);
  assert.equal(new Set(numbers.map((node) => flat(node.props.style).top)).size, 1);
});

// 盲审第十轮 1.21、4.23：当前时刻写在左端、总长写在右端，停在 0:44 时看着像这一条从 0:44 开始。
// 2.17：时间条按着没有反应。1.17：时间条放进能上下滚的一览里，从它上面起手往上划是滚页面。
test("the time bar writes now and total together, shows it is held, and leaves an upward swipe to the page", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const { FormationTrack } = h.load("src/components/FormationMotionStage.tsx");
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const at = (id, videoTime, x) => ({ formationId: id, name: id, videoTime, dancers: [{ id: 1, name: "1", x, y: 50 }, { id: 2, name: "2", x: 80, y: 50 }] });
  const timeline = buildFormationTimeline([at("a", 0, 20), at("b", 24, 60)],
    [{ linkedFormationId: "a", startTime: 0, endTime: 20 }, { linkedFormationId: "b", startTime: 24, endTime: 48 }]);
  const seeks = [], drags = [];
  const render = (time = 44) => h.render(FormationTrack, { timeline, duration: 48, time, initialWidth: 480, onStep() {},
    onSeek: (value) => seeks.push(value), onDragChange: (dragging) => drags.push(dragging) });
  const readout = (tree) => find(tree, (n) => n.type === "Text" && /\//.test(text(n)));
  assert.equal(text(readout(render())), "0:44 / 0:48");
  assert.equal(text(readout(render(0))), "0:00 / 0:48");
  assert.deepEqual(flat(readout(render()).props.style).fontVariant, ["tabular-nums"], "running digits do not push the rest about");

  const bar = () => find(render(), (n) => n.props?.onResponderGrant).props;
  const held = () => Boolean(find(render(), (n) => n.props?.testID === "track-held"));
  const touch = (x, y) => ({ nativeEvent: { locationX: x, pageX: x, pageY: y } });
  // 点一下：按下描一圈，松手跳过去、不描了。
  assert.equal(held(), false);
  bar().onResponderGrant(touch(100, 200));
  assert.equal(held(), true);
  assert.deepEqual(seeks, []);
  bar().onResponderRelease(touch(100, 200));
  assert.equal(held(), false);
  assert.deepEqual(seeks.splice(0), [10]);
  assert.deepEqual(drags, [], "a tap is not a drag");

  // 起手往上划：不跳，页面要滚就让给它；让出去以后不描了。
  bar().onResponderGrant(touch(100, 200));
  bar().onResponderMove(touch(108, 160));
  assert.equal(bar().onResponderTerminationRequest(), true, "the page may take over");
  bar().onResponderTerminate();
  assert.equal(held(), false);
  assert.deepEqual([seeks, drags], [[], []]);

  // 横着拖：时刻跟手；拖开了以后上下歪一点也还是拖，页面抢不走。
  bar().onResponderGrant(touch(100, 200));
  bar().onResponderMove(touch(200, 205));
  assert.deepEqual(seeks.splice(0), [20]);
  assert.deepEqual(drags, [true]);
  assert.equal(bar().onResponderTerminationRequest(), false);
  bar().onResponderMove(touch(210, 400));
  assert.deepEqual(seeks.splice(0), [21]);
  bar().onResponderRelease(touch(300, 400));
  assert.deepEqual(seeks, [30]);
  assert.deepEqual(drags, [true, false], "told once at each end");
});

// 盲审第十轮 2.11：说明写「没有尾巴就是没动」，刚上场的人也没有尾巴，看着像一直站在这里。
test("overview: someone who has just come on gets a ring around the dot, and the notes say what it is", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const { MiniFormationStage } = h.load("src/components/FormationMotionStage.tsx");
  const StageHelpSheet = h.load("src/components/StageHelpSheet.tsx").default;
  const { buildFormationTimeline } = h.load("src/cv/formationTimeline.ts");
  const one = { id: 1, name: "1", x: 30, y: 50 }, two = { id: 2, name: "2", x: 70, y: 50, color: "#F2C94C" }, unknown = { id: 9, name: "?", x: 50, y: 80, unidentified: true };
  const card = (props) => h.render(MiniFormationStage.type, props);
  const rings = (tree) => all(tree, (n) => /^mini-enter-/.test(n.props?.testID ?? ""));
  const ids = (props) => rings(card(props)).map((n) => n.props.testID.slice(11));
  const held = { ...two, trackingState: "lost", identityConfidence: 0 };
  assert.deepEqual(ids({ dancers: [one, held], previous: [one] }), [], "an old position is not an arrival");
  assert.deepEqual(ids({ dancers: [one, held], focusId: 2 }), [], "no opening ring for a lost placeholder");
  const [ring] = rings(card({ dancers: [one, two], previous: [one] }));
  assert.equal(ring.props.testID, "mini-enter-2");
  assert.deepEqual([ring.props.fill, ring.props.stroke], ["none", "#F2C94C"], "a ring in his own colour");
  const dot = all(card({ dancers: [one, two], previous: [one] }), (n) => n.type === "Circle" && n.props.fill === "#F2C94C")[0];
  assert.deepEqual([ring.props.cx, ring.props.cy], [dot.props.cx, dot.props.cy]);
  assert.ok(ring.props.r - 0.7 > dot.props.r + 1, "a gap between dot and ring, so it reads as a second line");
  assert.deepEqual(ids({ dancers: [one, two], previous: [one, two] }), [], "nobody came on");
  assert.deepEqual(ids({ dancers: [one, two] }), [], "the opening: everyone is simply there, and its line says 「开场」");
  assert.deepEqual(ids({ dancers: [one, two], previous: [one, unknown] }), [], "he may have been the one nobody recognised");
  // 只看一个人：只给他画；第一张卡那行写着「上场：…」，也画。
  assert.deepEqual(ids({ dancers: [one, two], previous: [one], focusId: 1 }), []);
  assert.deepEqual(ids({ dancers: [one, two], previous: [one], focusId: 2 }), ["2"]);
  assert.deepEqual(ids({ dancers: [one, two], focusId: 1 }), ["1"]);

  const timeline = (first) => buildFormationTimeline([{ formationId: "a", name: "A", videoTime: 0, dancers: first }, { formationId: "b", name: "B", videoTime: 6, dancers: [{ ...one, x: 45 }, two] }], []);
  const help = (first, focusId = null) => h.render(StageHelpSheet, { visible: true, onClose() {}, page: "overview", timeline: timeline(first), mirrored: false, tidied: false, realPaths: false, focusId });
  const line = (tree, id) => { const row = find(tree, (n) => n.props?.testID === `stage-help-${id}`); return row && text(row); };
  assert.match(line(help([one]), "enter"), /圆点外面多一圈：他这时刚上场。/);
  assert.match(line(help([one]), "tail"), /没有尾巴、外面也没有圈，就是没动。/);
  assert.equal(line(help([one, two]), "enter"), null, "nobody comes on in this work");
  assert.match(line(help([one, two]), "tail"), /没有尾巴就是没动。/);
  assert.ok(line(help([one, two], 2), "enter"), "following one dancer, the card of the opening has the ring too");
});

// 盲审第十轮 1.5：检查页上这句图例原来在队形名下面另占一行，那一行要留给舞台；现在和编辑页一样写在舞台框里。
test("a read-only stage with a ringed dancer says in its own corner what the ring means", () => {
  const ringed = [{ ...DANCERS[0], depthUncertain: true }, DANCERS[1]];
  const legend = (props) => find(viewer(props).render(), (n) => n.props?.testID === "viewer-stage-ring-legend");
  assert.equal(text(legend({ dancers: ringed, side: 342 })), "橙色虚线圈＝位置没把握");
  assert.equal(text(legend({ dancers: ringed, side: 178 })), "虚线圈＝没把握", "a small stage gets the short form");
  assert.equal(legend({ dancers: ringed, side: 342 }).props.pointerEvents, "none");
  // 有「舞台后方」的舞台上写在它下面一行，不和它叠在一起。
  const labelled = flat(legend({ dancers: ringed, side: 210 }).props.style), bare = flat(legend({ dancers: ringed, side: 178 }).props.style);
  assert.ok(labelled.top >= 6 + 16, `below the 舞台后方 line: ${labelled.top}`);
  assert.ok(bare.top < labelled.top);
  assert.equal(legend({ dancers: DANCERS, side: 342 }), null, "nobody ringed: nothing to explain");
  assert.equal(legend({ dancers: [{ ...ringed[0], unidentified: true }], side: 342 }), null, "a ? place has its own mark");
  assert.equal(legend({ dancers: ringed, side: 120, compact: true }), null, "small cards draw no ring");
});

// 第九轮合并后复查：小手机上说明正好露出整五条，下面就是「知道了」，看不出后面还有七条。
test("the help sheet says there is more below until it is scrolled to the end", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
  const StageHelpSheet = h.load("src/components/StageHelpSheet.tsx").default;
  const draw = (visible = true) => h.render(StageHelpSheet, { visible, onClose() {}, page: "sync", timeline: [], mirrored: false, tidied: true, realPaths: false });
  const more = () => find(draw(), (n) => n.props?.testID === "stage-help-more");
  const list = () => find(draw(), (n) => n.type === "ScrollView").props;
  assert.equal(more(), null, "not measured yet");
  list().onLayout({ nativeEvent: { layout: { height: 300 } } });
  list().onContentSizeChange(300, 590);
  assert.match(text(more()), /往下滑还有/);
  list().onScroll({ nativeEvent: { contentOffset: { y: 288 } } });
  assert.equal(more(), null, "at the end");
  draw(false); draw(true);
  list().onLayout({ nativeEvent: { layout: { height: 300 } } });
  list().onContentSizeChange(300, 436);
  assert.match(text(more()), /往下滑还有/, "opened again: back at the top");
  list().onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  list().onContentSizeChange(300, 280);
  assert.equal(more(), null, "everything fits");
});

// 盲审第五轮（三个评审都报了）：「跟视频看」的舞台上，起的名字「小雨」显示成「小..」，还画在圆点左下方老远。
// 原因在网页版：单行文字自带 max-width: 100%，而这里的 100% 是圆点自己的宽，名字框（本来有 10 个半径宽）被压成圆点那么窄。
// 圆点由 Animated 驱动，测试环境里画不出来，这里按源码守住这一处写法；真正的样子在浏览器里核对（见核对记录第六批）。
test("the name under a dot on the sync stage keeps its own width on the web", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/components/FormationMotionStage.tsx", import.meta.url), "utf8");
  const caption = /style=\{\[styles\.dancerCaption, \{([^}]*)\}\]\}/.exec(source);
  assert.ok(caption, "the caption style is where it was");
  assert.match(caption[1], /width: radius \* 10\b/);
  assert.match(caption[1], /maxWidth: radius \* 10\b/, "without an explicit max width the web build clamps it to the dot");
  assert.match(caption[1], /left: -radius \* 4 - border\b/, "and it stays centred under the dot: 10r wide around a dot 2r wide, measured from inside the border");
});
