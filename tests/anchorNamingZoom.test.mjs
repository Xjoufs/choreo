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
