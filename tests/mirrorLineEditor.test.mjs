// 盲测第 2 轮 1.2：标镜子时选了没有人的墙面一侧，却被警告「这边框住了画面里大部分人，是不是选反了？」，
// 所有人的框也变成虚线；选了有人的那一侧反而不警告。
// 这里执行真实的 AnchorNamingPanel（拿它交给划线页的那份参数）和真实的 MirrorLineEditor（拖线、点边）。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const find = (node, predicate) => !node || typeof node !== "object" ? null : predicate(node) ? node
  : [node.props?.children].flat(Infinity).map((child) => find(child, predicate)).find(Boolean) ?? null;
const findAll = (node, predicate, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  [node.props?.children].flat(Infinity).forEach((child) => findAll(child, predicate, out));
  return out;
};
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : [node?.props?.children].flat(Infinity).filter((child) => child != null).map(text).join("");
const flat = (style) => [style].flat(Infinity).filter(Boolean).reduce((merged, part) => ({ ...merged, ...part }), {});

const reactNative = {
  ...Object.fromEntries(["Pressable", "ScrollView", "Text", "View", "SafeAreaView", "Image", "Switch"].map((name) => [name, name])),
  StyleSheet: { create: (styles) => styles, absoluteFill: {} },
  Alert: { alert() {} },
  Platform: { OS: "ios" },
  PanResponder: { create: (config) => ({ panHandlers: config }) },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
};
// 1280×720 的画面，6 个人站在下半幅（头顶在 0.45），上面是墙。
const IMAGE = { width: 1280, height: 720 };
const BOXES = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7].map((x1) => ({ x1, y1: 0.45, x2: x1 + 0.06, y2: 0.85 }));
const FRAME = { width: 360, height: 202.5 };
const ORIGIN = { x: 14, y: 280 };
const WARNING = /这边框住了画面里大部分人，是不是选反了？/;

/** 点名页点「标镜子」后交给划线页的参数（划线页本身换成占位，免得两个页面的状态串在一起）。 */
function editorPropsFromNamingPanel() {
  const h = harness(undefined, { platform: "ios", stubs: {
    "react-native": reactNative,
    MirrorLineEditor: { __esModule: true, default: "MirrorLineEditor", MirrorShade: "MirrorShade" },
  } });
  const panel = h.load("src/components/workflow/AnchorNamingPanel.tsx");
  const props = {
    naming: { expectedPeople: BOXES.length, anchorIndex: 0, anchorCount: 3, time: 5, imageUri: "file:///frame.jpg",
      imageSize: IMAGE, boxes: BOXES, points: BOXES.map(() => undefined), activeDancer: 1, hints: [], canChangeAnchor: true, reference: null },
    mirror: { line: null, suggestion: null, typicalCount: null, onSet: async () => null },
    onPoint() {}, onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {},
  };
  find(h.render(panel.default, props), (node) => node.props?.accessibilityLabel === "标镜子").props.onPress();
  const editor = find(h.render(panel.default, props), (node) => node.type === "MirrorLineEditor");
  assert.ok(editor, "点「标镜子」后出现划线页");
  return editor.props;
}

function openEditor() {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native": reactNative } });
  const editor = h.load("src/components/workflow/MirrorLineEditor.tsx");
  const props = editorPropsFromNamingPanel();
  const render = () => h.render(editor.default, props);
  const frame = () => find(render(), (node) => node.props?.accessibilityLabel === "划镜子线的画面");
  frame().props.onLayout({ nativeEvent: { layout: FRAME } });
  const touch = (x, y) => ({ nativeEvent: { pageX: ORIGIN.x + x, pageY: ORIGIN.y + y, locationX: x, locationY: y } });
  return {
    render,
    drag([x1, y1], [x2, y2]) {
      frame().props.onPanResponderGrant(touch(x1, y1));
      frame().props.onPanResponderMove(touch(x2, y2));
      frame().props.onPanResponderRelease(touch(x2, y2));
    },
    tap(x, y) {
      frame().props.onPanResponderGrant(touch(x, y));
      frame().props.onPanResponderRelease(touch(x, y));
    },
    /** 画出来的人框里有几个是虚线（算在镜子里）。 */
    dashed() {
      const boxes = findAll(frame(), (node) => node.type === "View" && /%$/.test(String(flat(node.props.style).left ?? "")));
      assert.equal(boxes.length, BOXES.length, "每个人一个框");
      return boxes.filter((node) => flat(node.props.style).borderStyle === "dashed").length;
    },
  };
}

test("线划在所有人头顶上方、选上面那面空墙：不警告选反，没有人的框变虚线；改选有人的那一侧才警告", () => {
  const s = openEditor();
  // 头顶在 0.45 × 202.5 ≈ 91；线划在 y = 60，从左拖到右。
  s.drag([20, 60], [340, 60]);
  assert.match(text(s.render()), /再点一下镜子在哪一边。/);

  s.tap(180, 20);
  assert.match(text(s.render()), /灰色这边不算人，确认后继续点名。/);
  assert.doesNotMatch(text(s.render()), WARNING, "选的那一侧一个人都没有，不该说框住了大部分人");
  assert.equal(s.dashed(), 0, "线下面的人都不在镜子里");

  // 点另一边即换边：现在镜子那一侧是站着 6 个人的下半幅。
  s.tap(180, 170);
  assert.match(text(s.render()), WARNING, "选的那一侧框住了所有人，要提醒");
  assert.equal(s.dashed(), BOXES.length, "人都在选中的那一侧，框全是虚线");
});

test("竖着划线把最左边一个人划进镜子：只有这一个人的框变虚线，不警告", () => {
  const s = openEditor();
  // 最左边的人占 x 0.20–0.26，第二个人从 0.30 起；线划在 x = 0.28 × 360 ≈ 101。
  s.drag([101, 10], [101, 190]);
  s.tap(30, 100);
  assert.equal(s.dashed(), 1);
  assert.doesNotMatch(text(s.render()), WARNING);
});

// 盲审第九轮 4.30：线的「取消」和底部取消整个点名的「取消」写得一样，分不清点哪个会丢掉点过的人。
test("leaving the line is worded as leaving the line, never as 取消", () => {
  const h = harness(undefined, { platform: "ios", stubs: { "react-native": reactNative } });
  const Editor = h.load("src/components/workflow/MirrorLineEditor.tsx").default;
  const left = [];
  const words = (current) => {
    const tree = h.render(Editor, { imageUri: null, imageSize: IMAGE, boxes: BOXES, current, onUse() {}, onCancel: () => left.push(current ? "edit" : "new"), onClear: current ? () => {} : undefined });
    find(tree, (node) => /回去点名$/.test(node.props?.accessibilityLabel ?? "")).props.onPress();
    return findAll(tree, (node) => node.type === "Pressable").map(text);
  };
  assert.deepEqual(words(null), ["用这条线", "重划", "不画了"]);
  assert.deepEqual(words({ a: { x: 0.1, y: 0 }, b: { x: 0.1, y: 1 }, sidePoint: { x: 0, y: 0.5 } }), ["用这条线", "重划", "不改了", "清除镜子线"]);
  assert.deepEqual(left, ["new", "edit"]);
});
