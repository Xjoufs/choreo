// 2026-11-22 真机反馈：点名画面在手机上太小（舞者离镜头远时人框只有指甲盖大），又不能放大。
// 这里执行真实的 AnchorNamingPanel / VideoStep：自动对准舞者、双指缩放、放大后拖动、单击点人换回整幅画面的坐标。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");
const find = (node, predicate) => !node || typeof node !== "object" ? null : predicate(node) ? node
  : [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : [node?.props?.children].flat(Infinity).filter((child) => child != null).map(text).join("");

// 真机截图里的情形：1280×720 的画面，5 个人挤在中间，每个人框约 48×125 像素。
const BOXES = [0.385, 0.435, 0.48, 0.527, 0.572].map((x1) => ({ x1, y1: 0.52, x2: x1 + 0.045, y2: 0.7 }));
const FRAME = { width: 360, height: 202.5 };
// 画框在页面上的位置（上面还有标题和编号按钮）。
const ORIGIN = { x: 14, y: 280 };

function setup({ boxes = BOXES, points, bare = false, window = { width: 390, height: 844 } } = {}) {
  const reactNative = {
    ...Object.fromEntries(["Pressable", "ScrollView", "Text", "View", "SafeAreaView", "Image", "Switch"].map((name) => [name, name])),
    StyleSheet: { create: (styles) => styles, absoluteFill: {} },
    Alert: { alert() {} },
    Platform: { OS: "ios" },
    useWindowDimensions: () => window,
    // 原生的 PanResponder 把回调接到视图上；这里直接把回调交出来，由测试按触摸顺序调用。
    PanResponder: { create: (config) => ({ panHandlers: config }) },
  };
  const h = harness(undefined, { platform: "ios", stubs: { "react-native": reactNative } });
  const panel = h.load("src/components/workflow/AnchorNamingPanel.tsx");
  const taps = [];
  const locks = [];
  const naming = {
    expectedPeople: boxes.length, anchorIndex: 5, anchorCount: 6, time: 5, imageUri: "file:///frame.jpg",
    imageSize: { width: 1280, height: 720 }, boxes, points: points ?? boxes.map(() => undefined), activeDancer: 1,
    hints: [], canChangeAnchor: true, reference: null,
  };
  const props = {
    naming, onPoint: (point) => taps.push(point), onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {},
    onFrameGestureActive: (active) => locks.push(active),
  };
  const render = () => h.render(panel.default, props);
  const frame = () => find(render(), (node) => /画面上点/.test(node.props?.accessibilityLabel ?? ""));
  if (!bare) find(render(), (node) => typeof node.props?.onLayout === "function").props.onLayout({ nativeEvent: { layout: FRAME } });
  /** 一根或两根手指在画框里的位置（相对画框的像素）→ 触摸事件。 */
  const touch = (...fingers) => {
    const touches = fingers.map(([x, y]) => ({ pageX: ORIGIN.x + x, pageY: ORIGIN.y + y, locationX: x, locationY: y }));
    return { nativeEvent: { ...touches[0], touches } };
  };
  const tap = (x, y) => {
    frame().props.onPanResponderGrant(touch([x, y]));
    frame().props.onPanResponderRelease(touch([x, y]));
    return taps.at(-1);
  };
  const press = (label) => find(render(), (node) => node.props?.accessibilityLabel === label).props.onPress();
  /** 画面内容相对画框放大了多少倍。 */
  const zoom = () => parseFloat(find(frame(), (node) => node.props?.pointerEvents === "none").props.style
    .flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {}).width) / 100;
  const insideBox = (point, box) => box.x1 <= point.x && point.x <= box.x2 && box.y1 <= point.y && point.y <= box.y2;
  return { h, panel, render, frame, touch, tap, press, zoom, taps, locks, naming, props, insideBox };
}

/** 画面上的一个点现在显示在画框里的哪个位置（像素）：读渲染出来的内容块的位置和大小。 */
function onScreen(s, point) {
  const style = find(s.frame(), (node) => node.props?.pointerEvents === "none").props.style
    .flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const percent = (value) => parseFloat(value) / 100;
  return [
    (percent(style.left) + point.x * percent(style.width)) * FRAME.width,
    (percent(style.top) + point.y * percent(style.height)) * FRAME.height,
  ];
}

test("the naming frame opens zoomed onto the dancers, so a far-away group is big enough to tap", () => {
  const s = setup();
  assert.ok(s.frame(), "the frame the user taps is there");
  // 全景下每个人框只有 0.045 × 360 ≈ 16 点宽；对准后要明显变大。
  assert.ok(s.zoom() >= 2.5, `opened at ${s.zoom()}×`);
  for (const box of BOXES) {
    const [left] = onScreen(s, { x: box.x1, y: box.y1 });
    const [right, bottom] = onScreen(s, { x: box.x2, y: box.y2 });
    assert.ok(left >= 0 && right <= FRAME.width && bottom <= FRAME.height, "every dancer stays inside the frame");
    assert.ok(right - left >= 40, `each box is at least 40 pt wide on screen (was ${(right - left).toFixed(1)})`);
  }
  // 编号牌贴在头顶上方：头顶以上要留得出地方。
  assert.ok(onScreen(s, { x: 0.5, y: 0.52 })[1] >= 22, "room above the heads for the number tags");
});

test("a tap on a zoomed frame records the point in whole-picture coordinates, inside the person that was tapped", () => {
  const s = setup();
  BOXES.forEach((box) => {
    const centre = { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 };
    const point = s.tap(...onScreen(s, centre));
    assert.ok(point, "the tap reached onPoint");
    assert.ok(Math.abs(point.x - centre.x) < 1e-9 && Math.abs(point.y - centre.y) < 1e-9, "exact round trip");
    assert.ok(s.insideBox(point, box));
    assert.equal(BOXES.filter((other) => s.insideBox(point, other)).length, 1, "and in nobody else's box");
  });
  assert.equal(s.taps.length, BOXES.length);
});

test("the full view is one press away, taps there still map one to one, and the dancers are one press back", () => {
  const s = setup();
  s.press("看全景");
  assert.equal(s.zoom(), 1);
  // 点在 3 号身上（全景下画框位置就是画面位置）。
  const full = s.tap(180, 0.61 * FRAME.height);
  assert.ok(Math.abs(full.x - 0.5) < 1e-9 && Math.abs(full.y - 0.61) < 1e-9);
  assert.equal(find(s.render(), (node) => node.props?.accessibilityLabel === "看全景"), null);
  assert.equal(find(s.render(), (node) => node.props?.accessibilityLabel === "缩小画面").props.disabled, true);
  s.press("对准舞者");
  assert.ok(s.zoom() >= 2.5);
  const before = s.zoom();
  s.press("放大画面");
  assert.ok(s.zoom() > before);
  s.press("缩小画面");
  assert.ok(Math.abs(s.zoom() - before) < 1e-9);
  assert.match(text(s.render()), /已放大 \d\.\d 倍/);
});

test("two fingers zoom about the point between them, and lifting them does not count as a tap", () => {
  const s = setup();
  s.press("看全景");
  const target = { x: 0.5, y: 0.61 };
  const [x, y] = onScreen(s, target);
  s.frame().props.onPanResponderGrant(s.touch([x - 20, y]));
  s.frame().props.onPanResponderMove(s.touch([x - 20, y], [x + 20, y]));
  s.frame().props.onPanResponderMove(s.touch([x - 60, y], [x + 60, y]));
  assert.ok(Math.abs(s.zoom() - 3) < 1e-9, `fingers three times as far apart: ${s.zoom()}×`);
  const [nx, ny] = onScreen(s, target);
  assert.ok(Math.abs(nx - x) < 1e-6 && Math.abs(ny - y) < 1e-6, "the point between the fingers stays under them");
  assert.deepEqual(s.locks, [true], "the page behind stops scrolling while pinching");
  assert.equal(s.frame().props.onPanResponderTerminationRequest(), false, "and the scroll view may not steal the gesture");
  s.frame().props.onPanResponderRelease(s.touch([x - 60, y]));
  assert.deepEqual(s.taps, [], "a pinch never names anyone");
  assert.deepEqual(s.locks, [true, false]);
  // 捏回去不会小于全景，也不会露出画面外面。
  s.frame().props.onPanResponderGrant(s.touch([100, 100]));
  s.frame().props.onPanResponderMove(s.touch([100, 100], [300, 100]));
  s.frame().props.onPanResponderMove(s.touch([199, 100], [201, 100]));
  assert.equal(s.zoom(), 1);
  s.frame().props.onPanResponderRelease(s.touch([199, 100]));
});

test("one finger drags a zoomed picture without naming anyone; in the full view the same drag is left to the page", () => {
  const s = setup();
  const target = { x: 0.5, y: 0.61 };
  const [x, y] = onScreen(s, target);
  s.frame().props.onPanResponderGrant(s.touch([x, y]));
  assert.deepEqual(s.locks, [true], "zoomed in: the frame owns the finger from the start");
  s.frame().props.onPanResponderMove(s.touch([x + 30, y - 12]));
  const [nx, ny] = onScreen(s, target);
  assert.ok(Math.abs(nx - (x + 30)) < 1e-6 && Math.abs(ny - (y - 12)) < 1e-6, "the picture follows the finger");
  s.frame().props.onPanResponderRelease(s.touch([x + 30, y - 12]));
  assert.deepEqual(s.taps, []);
  // 手指抖了几个点仍然算点击（点在人身上）。
  s.frame().props.onPanResponderGrant(s.touch([nx, ny]));
  s.frame().props.onPanResponderMove(s.touch([nx + 3, ny + 2]));
  s.frame().props.onPanResponderRelease(s.touch([nx + 3, ny + 2]));
  assert.equal(s.taps.length, 1);
  // 拖到头就停，不露出画面外面。
  s.frame().props.onPanResponderGrant(s.touch([10, 10]));
  s.frame().props.onPanResponderMove(s.touch([5000, 5000]));
  s.frame().props.onPanResponderRelease(s.touch([5000, 5000]));
  assert.ok(Math.abs(onScreen(s, { x: 0, y: 0 })[0]) < 1e-6 && Math.abs(onScreen(s, { x: 0, y: 0 })[1]) < 1e-6);

  s.press("看全景");
  s.locks.length = 0;
  s.frame().props.onPanResponderGrant(s.touch([180, 100]));
  assert.deepEqual(s.locks, [], "full view: scrolling the page with one finger still works");
  assert.equal(s.frame().props.onPanResponderTerminationRequest(), true);
  s.frame().props.onPanResponderTerminate(s.touch([180, 160]));
  assert.equal(s.taps.length, 1, "a scroll that started on the frame names nobody");
});

test("a new naming moment starts from its own dancers again, not from where the last one was left", () => {
  const s = setup();
  s.press("看全景");
  assert.equal(s.zoom(), 1);
  // 下一个时刻：人在画面左边。
  s.props.naming = { ...s.naming, anchorIndex: 1, time: 40,
    boxes: [0.1, 0.16, 0.22].map((x1) => ({ x1, y1: 0.4, x2: x1 + 0.05, y2: 0.62 })), points: [undefined, undefined, undefined], expectedPeople: 3 };
  assert.ok(s.zoom() >= 2.5, "zoomed onto the new group");
  const centre = { x: 0.185, y: 0.51 };
  const point = s.tap(...onScreen(s, centre));
  assert.ok(Math.abs(point.x - centre.x) < 1e-9 && Math.abs(point.y - centre.y) < 1e-9);
  // 标了一个人（同一组人框）不会把视图弹回去。
  s.press("放大画面");
  const kept = s.zoom();
  s.props.naming = { ...s.props.naming, points: [point, undefined, undefined] };
  assert.equal(s.zoom(), kept);
});

test("dancers who already fill the picture are not zoomed, and frames without boxes show the whole picture", () => {
  const near = setup({ boxes: [0.1, 0.4, 0.7].map((x1) => ({ x1, y1: 0.1, x2: x1 + 0.2, y2: 0.95 })) });
  assert.equal(near.zoom(), 1);
  assert.equal(find(near.render(), (node) => node.props?.accessibilityLabel === "对准舞者"), null, "nothing to offer");
  const inside = near.tap(72, 60.75);
  assert.ok(Math.abs(inside.x - 0.2) < 1e-9 && Math.abs(inside.y - 0.3) < 1e-9, "full view: frame position is picture position");
  const empty = setup({ boxes: [] });
  assert.equal(empty.zoom(), 1);
  // 这一刻一个人框都没有：点哪里都照旧交出去，不拦。
  assert.ok(empty.tap(180, 100));
});

// 2026-12-23 走查：点偏了照样落一个编号、跳到下一位，编号牌飘在半空，报错在屏幕下方。
test("a near miss counts as the nearest dancer; a tap far from everyone places nothing and says so", () => {
  const s = setup();
  s.press("看全景");
  const first = BOXES[0];
  // 全景下人框只有约 16 点宽：点在框左边 10 点处，算点中他，点被夹进框里。
  const near = s.tap(first.x1 * FRAME.width - 10, 0.6 * FRAME.height);
  assert.ok(near && s.insideBox(near, first), "ten points off still names that dancer");
  assert.equal(BOXES.filter((box) => s.insideBox(near, box)).length, 1);
  assert.doesNotMatch(text(s.render()), /没点到人/);
  // 离谁都远（画面左上角）：不算，不落编号。
  const before = s.taps.length;
  s.tap(20, 20);
  assert.equal(s.taps.length, before, "nothing is placed");
  assert.match(text(s.render()), /没点到人/, "and the page says why nothing happened");
  // 下一次点中，这句话就收起。
  s.tap(...onScreen(s, { x: 0.5, y: 0.61 }));
  assert.equal(s.taps.length, before + 1);
  assert.doesNotMatch(text(s.render()), /没点到人/);
});

test("the naming page stops scrolling while the frame is being pinched or dragged", () => {
  const s = setup({ bare: true });
  const step = s.h.load("src/components/workflow/VideoStep.tsx").default;
  const props = { anchorNaming: s.naming, onPlaceNaming() {}, onUndoNaming() {}, onSkipNaming() {}, onConfirmNamings() {}, onCancelTargets() {} };
  // 2026-11-25：「下一个时刻」和「取消」固定在底部，滚动区不再是最外层，要在里面找。
  const page = () => s.h.render(step, props);
  const scroll = () => find(page(), (node) => node?.type === "ScrollView");
  assert.notEqual(scroll().props.scrollEnabled, false);
  const isNext = (node) => node?.props?.accessibilityLabel === "下一个时刻" || node?.props?.accessibilityLabel === "开始推断编号";
  assert.ok(find(page(), isNext), "the main button is on the page");
  assert.equal(find(scroll(), isNext) ?? null, null, "and it is outside the scrolling part, so it never scrolls out of reach");
  assert.equal(find(scroll(), (node) => node?.props?.accessibilityLabel === "取消点名") ?? null, null);
  const frame = () => find(scroll(), (node) => /画面上点/.test(node.props?.accessibilityLabel ?? ""));
  find(scroll(), (node) => typeof node.props?.onLayout === "function").props.onLayout({ nativeEvent: { layout: FRAME } });
  frame().props.onPanResponderGrant(s.touch([100, 100]));
  assert.equal(scroll().type, "ScrollView");
  assert.equal(scroll().props.scrollEnabled, false, "zoomed in and a finger is down on the frame");
  frame().props.onPanResponderRelease(s.touch([100, 100]));
  assert.equal(scroll().props.scrollEnabled, true);
});

// 新视频适配第二批：镜子线（设计稿 .workflow/new-videos/20-design.md 第四、七节）。
test("with a mirror line, a tap on a box behind it names nobody and says why; the button reads 改镜子线", () => {
  const boxes = BOXES.map((box, i) => i === 0 ? { ...box, inMirror: true } : box);
  const s = setup({ boxes });
  s.props.mirror = {
    line: { a: { x: 0.42, y: 0 }, b: { x: 0.42, y: 1 }, sidePoint: { x: 0, y: 0.5 } },
    suggestion: null, typicalCount: null, onSet: async () => null,
  };
  assert.ok(find(s.render(), (node) => node.props?.accessibilityLabel === "改镜子线"));
  s.press("看全景");
  const box = boxes[0];
  const before = s.taps.length;
  s.tap(((box.x1 + box.x2) / 2) * FRAME.width, ((box.y1 + box.y2) / 2) * FRAME.height);
  assert.equal(s.taps.length, before, "the box behind the mirror line is not named");
  assert.match(text(s.render()), /这个人在镜子线里，点不到/);
  const real = boxes[2];
  assert.ok(s.tap(((real.x1 + real.x2) / 2) * FRAME.width, ((real.y1 + real.y2) / 2) * FRAME.height), "a real dancer is still named");
});

test("without a line, a suspected mirror side is pointed out next to 标镜子; without the mirror prop there is no button", () => {
  const s = setup();
  assert.equal(find(s.render(), (node) => node.props?.accessibilityLabel === "标镜子"), null);
  s.props.mirror = { line: null, suggestion: "left", typicalCount: null, onSet: async () => null };
  assert.ok(find(s.render(), (node) => node.props?.accessibilityLabel === "标镜子"));
  assert.match(text(s.render()), /画面左边像有镜子倒影/);
});

// 2026-12-24 盲审第四轮 4.6：横屏 iPad 上点名画面按宽度排满有 520 点高，前排的人下半身压在底栏下面，
// 「点在了同一个人身上」的说明在屏幕外。宽而矮的窗口上画面限高，手机不限。
test("on a wide, short window the naming picture is capped so the people, the status and the problem lines fit; phones are not capped", () => {
  const flat = (node) => [node.props.style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
  const phone = setup();
  assert.equal(flat(phone.frame()).maxWidth, undefined, "a phone keeps the full-width picture");
  const tablet = setup({ window: { width: 1194, height: 834 } });
  const capped = flat(tablet.frame());
  assert.equal(capped.maxWidth, Math.round((834 - 506) * 1280 / 720), "landscape iPad: 328 points high at most");
  assert.equal(capped.aspectRatio, 1280 / 720, "the picture keeps its shape");
  const upright = setup({ window: { width: 834, height: 1194 } });
  assert.ok(flat(upright.frame()).maxWidth >= 834, "an upright iPad has the height, so the cap does not bind");
  const tiny = setup({ window: { width: 900, height: 500 } });
  assert.equal(flat(tiny.frame()).maxWidth, Math.round(280 * 1280 / 720), "never smaller than 280 points high");
  // 限了高，画面右边空出来：状态、出错说明、撤销排到画面旁边（放不下时自己折到下面）。手机上还是排在画面下面。
  const under = (s) => find(s.render(), (node) => node.props?.testID === "naming-under-picture");
  assert.equal(flat(under(tablet)).flexBasis, 280);
  assert.equal(flat(under(phone)).flexBasis, undefined);
  const labels = (node) => typeof node === "string" ? [node] : [node?.props?.children].flat(Infinity).filter((child) => child != null).flatMap(labels);
  assert.match(labels(under(phone)).join(""), /已标/, "the status line is in the block under (or beside) the picture");
});

const flatStyle = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});
/** 看得见的那部分：收起来的（占着地方、看不见、读屏不念）整块去掉。 */
const visible = (node) => !node || typeof node !== "object" ? node
  : node.props?.["aria-hidden"] === true ? null
  : { ...node, props: { ...node.props, children: [node.props?.children].flat(Infinity).map(visible) } };
/** 画面上画着的编号牌：[编号, 左, 上]（占整幅画面的比例）。 */
const tagsOn = (frame) => {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    const style = flatStyle(node.props?.style);
    // 整幅内容那一层也有百分比的 left，它还带着百分比的宽；牌子没有。
    if (node.type === "View" && /%$/.test(String(style.left ?? "")) && !/%$/.test(String(style.width ?? "")) && /^\d+$/.test(text(node))) found.push([Number(text(node)), parseFloat(style.left) / 100, parseFloat(style.top) / 100]);
    else [node.props?.children].flat(Infinity).forEach(walk);
  };
  walk(frame);
  return found;
};

// 盲审第九轮 4.4：放大后画面外的人的编号贴在画面边上，看着像旁边那个人的号。
test("zoomed in, a dancer who is entirely outside the picture has no number tag at the edge, and the page says how many there are", () => {
  const boxes = [0.05, 0.45, 0.9].map((x1) => ({ x1, y1: 0.4, x2: x1 + 0.06, y2: 0.7 }));
  const s = setup({ boxes, points: boxes.map((box) => ({ x: (box.x1 + box.x2) / 2, y: 0.55 })) });
  assert.deepEqual(tagsOn(s.frame()).map(([id]) => id), [1, 2, 3]);
  assert.doesNotMatch(text(s.render()), /在画面外/);
  for (let i = 0; i < 4; i += 1) s.press("放大画面");
  assert.ok(s.zoom() > 2);
  assert.deepEqual(tagsOn(s.frame()).map(([id]) => id), [2], "only the one in the middle is in view");
  assert.match(text(s.render()), /2 个编号在画面外/);
  s.press("看全景");
  assert.equal(tagsOn(s.frame()).length, 3);
});

test("a dancer who is partly in view keeps the tag, held inside the edge; a mark that belongs to no box goes by its own point", () => {
  const s = setup();
  const view = { zoom: 2, cx: 0.5, cy: 0.5 };
  const { markerPlacement } = s.panel;
  // 只露出右半边：牌子夹在左边以内。
  const half = markerPlacement({ x: 0.24, y: 0.5, above: true }, view, { x1: 0.2, y1: 0.5, x2: 0.28, y2: 0.7 });
  assert.ok(half.x > 0.25 && half.x < 0.3, JSON.stringify(half));
  // 头在画面上边以外、身子还在：牌子贴着顶边，不跟着头跑出去。
  const headless = markerPlacement({ x: 0.5, y: 0.1, above: true }, view, { x1: 0.46, y1: 0.1, x2: 0.54, y2: 0.4 });
  assert.equal(headless.y, 0.25); assert.equal(headless.inside, true);
  assert.equal(markerPlacement({ x: 0.2, y: 0.5, above: true }, view, { x1: 0.16, y1: 0.5, x2: 0.24, y2: 0.7 }), null);
  assert.equal(markerPlacement({ x: 0.5, y: 0.8, above: false }, view), null);
  assert.ok(markerPlacement({ x: 0.5, y: 0.7, above: false }, view));
});

const LINE = { line: null, suggestion: "left", typicalCount: null, onSet: async () => null };
const pageProps = (s, extra = {}) => ({ naming: s.naming, onPoint() {}, onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {}, onChangeAnchor() {}, mirror: LINE, ...extra });

// 盲审第九轮 4.48 / 4.49：补点名页的内容全贴着屏幕边；「先选编号再标看不见」比别的按钮宽出去。
test("the first naming and the extra one from the review page share the page margins; the two buttons in a row share its width", () => {
  const s = setup({ bare: true, points: BOXES.map((box) => ({ x: box.x1 + 0.01, y: 0.6 })) });
  const Page = s.panel.AnchorNamingScroll;
  for (const repair of [false, true]) {
    const tree = s.h.render(Page, pageProps(s, { naming: { ...s.naming, repair } }));
    const content = flatStyle(find(tree, (node) => node.type === "ScrollView").props.contentContainerStyle);
    assert.equal(content.padding, 16); assert.equal(content.maxWidth, 960); assert.equal(content.alignSelf, "center");
    const bar = flatStyle(find(tree, (node) => flatStyle(node.props?.style).paddingHorizontal === 16 && find(node, (inner) => inner.props?.accessibilityLabel === "取消点名") !== null).props.style);
    assert.equal(bar.maxWidth, 960, "the pinned buttons line up with the content");
    for (const label of ["撤销上一位舞者", "先选编号再标看不见"]) {
      const button = flatStyle(find(tree, (node) => node.props?.accessibilityLabel === label).props.style);
      assert.deepEqual([button.flexGrow, button.flexShrink, button.flexBasis, button.minWidth], [1, 1, 0, 0], label);
    }
  }
});

// 盲审第九轮 4.30：划镜子线时一屏两个「取消」，一个取消线、一个取消整个点名。
test("while the mirror line is being drawn only its own buttons are there; leaving it brings everything back with the marks", () => {
  const s = setup({ bare: true, points: [{ x: 0.4, y: 0.6 }, undefined, undefined, undefined, undefined] });
  // 划线页有自己的状态，换成占位，免得两个页面的状态串在一起；它自己的字在 mirrorLineEditor.test 里看。
  const h = harness(undefined, { platform: "ios", stubs: { MirrorLineEditor: { __esModule: true, default: "MirrorLineEditor", MirrorShade: "MirrorShade" } } });
  const Page = h.load("src/components/workflow/AnchorNamingPanel.tsx").AnchorNamingScroll;
  const cancelled = [];
  const props = pageProps(s, { onCancel: () => cancelled.push("naming") });
  const draw = () => h.render(Page, props);
  const buttons = (tree) => {
    const out = [];
    const walk = (node) => { if (!node || typeof node !== "object") return; if (node.type === "Pressable") out.push(text(node)); [node.props?.children].flat(Infinity).forEach(walk); };
    walk(visible(tree));
    return out;
  };
  const before = buttons(draw());
  for (const label of ["取消", "撤销上一人", "标镜子"]) assert.ok(before.includes(label), `${label} in ${before.join("|")}`);
  find(draw(), (node) => node.props?.accessibilityLabel === "标镜子").props.onPress();
  const drawing = visible(draw());
  const line = find(drawing, (node) => node.type === "MirrorLineEditor");
  assert.ok(line);
  assert.deepEqual(buttons(drawing), [], "no naming button is left beside the line's own");
  assert.doesNotMatch(text(drawing), /已标|先选编号|现在点|镜子倒影/);
  // 收起来的几块还占着地方（画面不动），但点不到。
  const status = find(draw(), (node) => node.props?.testID === "naming-under-picture");
  assert.equal(status.props.pointerEvents, "none");
  assert.equal(flatStyle(status.props.style).opacity, 0);
  line.props.onCancel();
  assert.deepEqual(buttons(draw()), before, "all of it is back");
  assert.deepEqual(tagsOn(find(draw(), (node) => /画面上点/.test(node.props?.accessibilityLabel ?? ""))).map(([id]) => id), [1], "the mark made before is still there");
  assert.deepEqual(cancelled, []);
});

// 盲审第九轮 3.7：开着镜像时检查页是翻过来的，点名的画面不翻，要说一声。
test("with the piece viewed mirrored, the naming page says its picture is not", () => {
  const s = setup({ bare: true });
  const said = (viewMirrored) => /这张画面没有镜像/.test(text(s.h.render(s.panel.AnchorNamingScroll, pageProps(s, { viewMirrored }))));
  assert.equal(said(true), true);
  assert.equal(said(false), false);
});
