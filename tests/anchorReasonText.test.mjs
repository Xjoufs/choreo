// 盲测第 2 轮 4.7：点名页顶上写「0:33–0:35 有人挤在一起或被挡住，这一刻大家分开了，请确认谁是谁。」，
// 画面里红衣舞者正挡在紫衣舞者前面，两个框叠在一起。这里执行真实的 AnchorNamingPanel，看它拿这一刻的框说什么。
import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const findAll = (node, predicate, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  [node.props?.children].flat(Infinity).forEach((child) => findAll(child, predicate, out));
  return out;
};
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : [node?.props?.children].flat(Infinity).filter((child) => child != null).map(text).join("");

const reactNative = {
  ...Object.fromEntries(["Pressable", "ScrollView", "Text", "View", "SafeAreaView", "Image", "Switch"].map((name) => [name, name])),
  StyleSheet: { create: (styles) => styles, absoluteFill: {} },
  Alert: { alert() {} },
  Platform: { OS: "ios" },
  PanResponder: { create: (config) => ({ panHandlers: config }) },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
};
const box = (x1, y1, x2, y2, extra = {}) => ({ x1, y1, x2, y2, ...extra });
// 按截图量的六个框：蓝、黄、紫、红、绿、白；紫在后、红在前，两个框上下叠了一段（交并比约 0.2，过得了「可点」的门槛）。
const OVERLAPPED = [
  box(0.22, 0.37, 0.27, 0.64), box(0.275, 0.47, 0.34, 0.80), box(0.474, 0.37, 0.528, 0.68),
  box(0.46, 0.54, 0.54, 0.93), box(0.66, 0.47, 0.72, 0.80), box(0.73, 0.37, 0.78, 0.64),
];
const APART = OVERLAPPED.map((item, index) => index === 3 ? box(0.56, 0.54, 0.64, 0.93) : item);

function reasonLine(reason, boxes, language = "zh") {
  const h = harness(undefined, { platform: "ios", stubs: {
    "react-native": reactNative,
    MirrorLineEditor: { __esModule: true, default: "MirrorLineEditor", MirrorShade: "MirrorShade" },
  } });
  h.load("src/i18n/tx.ts").setTxLocale(language);
  const panel = h.load("src/components/workflow/AnchorNamingPanel.tsx");
  const tree = h.render(panel.default, {
    naming: { expectedPeople: 6, anchorIndex: 2, anchorCount: 3, time: 36, imageUri: "file:///frame.jpg",
      imageSize: { width: 1280, height: 720 }, boxes, points: boxes.map(() => undefined), activeDancer: 1, hints: [],
      canChangeAnchor: true, reference: null, reason },
    onPoint() {}, onUndo() {}, onSkip() {}, onConfirm() {}, onCancel() {},
  });
  const lines = findAll(tree, (node) => node.type === "Text").map(text).filter((line) => /^0:3\d–0:3\d/.test(line));
  assert.equal(lines.length, 1, "顶上只有一行「为什么是这一刻」");
  return lines[0];
}

const CROWDING = { kind: "after-crowding", from: 33, to: 35 };

test("这一刻还有两个框叠着：不说「这一刻大家分开了」，提醒挨得近的人看准了再点", () => {
  const line = reasonLine(CROWDING, OVERLAPPED);
  assert.doesNotMatch(line, /分开/);
  assert.equal(line, "0:33–0:35 有人挤在一起或被挡住。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。");
});

test("这一刻框两两不相叠：照旧说「这一刻大家分开了」", () => {
  assert.equal(reasonLine(CROWDING, APART), "0:33–0:35 有人挤在一起或被挡住，这一刻大家分开了，请确认谁是谁。");
});

test("其余几种「刚分开 / 大家分开了」的说法同样看这一刻的框；镜子里的框不算人", () => {
  const cases = [
    [{ ...CROWDING, dancers: [2, 3, 5] }, "0:33–0:35 约 2、3、5 号挤在一起，这一刻大家分开了，请确认谁是谁。",
      "0:33–0:35 约 2、3、5 号挤在一起。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。"],
    [{ ...CROWDING, conflict: true }, "0:33–0:35 编号前后对不上，这一刻大家分开了，请确认谁是谁。",
      "0:33–0:35 编号前后对不上。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。"],
    [{ kind: "after-crossing", from: 33, to: 35, dancers: [5, 1] }, "0:33–0:35 刚有交叉（约 1、5 号），这一刻刚分开，请确认谁是谁。",
      "0:33–0:35 刚有交叉（约 1、5 号）。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。"],
    [{ kind: "after-crossing", from: 33, to: 35, dancers: [] }, "0:33–0:35 有舞者交叉走位，这一刻刚分开，请确认谁是谁。",
      "0:33–0:35 有舞者交叉走位。请在这之后的画面里确认谁是谁；挨得近的人看准了再点。"],
  ];
  for (const [reason, apart, close] of cases) {
    assert.equal(reasonLine(reason, APART), apart);
    assert.equal(reasonLine(reason, OVERLAPPED), close);
  }
  // 镜子里的倒影框压在真人框上：真人之间是分开的，照旧说分开了。
  const withReflection = [...APART, box(0.47, 0.30, 0.53, 0.60, { inMirror: true })];
  assert.equal(reasonLine(CROWDING, withReflection), "0:33–0:35 有人挤在一起或被挡住，这一刻大家分开了，请确认谁是谁。");
  // 少一个框（有人整个被挡住没框出来）：也不说大家分开了。
  assert.doesNotMatch(reasonLine(CROWDING, APART.slice(0, 5)), /分开/);
});

test("英文界面同样不说 separated / apart", () => {
  const line = reasonLine(CROWDING, OVERLAPPED, "en");
  assert.doesNotMatch(line, /[\u4e00-\u9fff]/, "英文句子里没有漏出中文");
  assert.doesNotMatch(line, /separated|apart/i);
  assert.match(reasonLine(CROWDING, APART, "en"), /separated/);
});
