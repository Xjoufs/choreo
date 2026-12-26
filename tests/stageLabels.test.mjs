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

test("the apron line breaks where 舞台前方 is written, and the words sit on the line", () => {
  const s = viewer({ dancers: DANCERS, side: 300 });
  assert.equal(text(s.label()), "舞台前方");
  // 四个汉字 48 点宽，两边各留 6 点：60 点在 300 点宽的舞台上是 20 个画布单位，正中间断开 40–60。
  assert.equal(s.frontLine(), "M18 98 L18 95 L40 95 M60 95 L82 95 L82 98");
  const row = flat(s.row().props.style);
  assert.deepEqual([row.bottom, row.marginBottom, row.alignItems], ["5%", -8, "center"], "centred on the line, which is 5% above the bottom edge");
  assert.equal(flat(s.label().props.style).lineHeight, 16);
  assert.equal(s.row().props.pointerEvents, "none");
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
  assert.equal(s.frontLine(), "M18 98 L18 95 L42.5 95 M57.5 95 L82 95 L82 98");
  assert.equal(flat(s.row().props.style).bottom, "5%");
});

test("small cards have no words and an unbroken front line", () => {
  const s = viewer({ dancers: DANCERS, side: 120, compact: true });
  assert.equal(s.label(), null);
  const node = find(s.render(), (n) => n.props?.plain === true);
  assert.equal(node.props.frontGap, 0);
  const narrow = viewer({ dancers: DANCERS, side: 160 });
  assert.equal(narrow.label(), null, "under 200 points the words would cover the dancers");
  assert.equal(narrow.frontLine(), "M18 98 L18 95 L82 95 L82 98");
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
  const help = (uncertain, page = "sync") => h.render(StageHelpSheet, { visible: true, onClose() {}, page, timeline: timeline(uncertain), mirrored: false, tidied: false, realPaths: false, fullPaths: false, focused: false });
  const ring = (tree) => find(tree, (n) => n.props?.testID === "stage-help-ring");
  assert.equal(ring(help(false)), null);
  assert.match(text(ring(help(true))), /橙色虚线圈：.*没把握/);
  const swatch = find(ring(help(true)), (n) => n.type === "Circle" && n.props.strokeDasharray).props;
  assert.equal(swatch.stroke, "#f2a122", "drawn like the ring on the stage");
  assert.equal(ring(help(true, "overview")), null, "the small pictures have no ring");
  assert.doesNotMatch(text(h.render(FormationLegend, { timeline: timeline(true) })), /橙色/);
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
  const draw = (visible = true) => h.render(StageHelpSheet, { visible, onClose() {}, page: "sync", timeline: [], mirrored: false, tidied: true, realPaths: false, fullPaths: false, focused: false });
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
