// 盲审第七轮：换位时目标圈盖住正在走的人（4.2），橙色虚线圈偏右下（3.13），翻转时人先闪到终点再弹回来（3.26 / 4.13）。
// 执行真实的 FormationMotionStage 和 useTweenedDancers。
import assert from "node:assert/strict";
import test from "node:test";

import { harness } from "./support/guidedWorkflowHarness.mjs";
import { animatedStub } from "./support/uiStubs.mjs";

const all = (node, predicate, found = []) => {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) { node.forEach((child) => all(child, predicate, found)); return found; }
  if (predicate(node)) found.push(node);
  all(node.props?.children, predicate, found);
  return found;
};
const flat = (style) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const SVG = { __esModule: true, default: "Svg", ...Object.fromEntries(["Line", "Path", "Polygon", "Polyline", "Rect", "G", "Circle"].map((name) => [name, name])), Text: "SvgText" };

/** 舞台要用的那一个动画值（x 和 y）；公共替身里没有。 */
function animated() {
  const stub = animatedStub();
  class ValueXY { constructor({ x, y }) { this.x = new stub.Animated.Value(x); this.y = new stub.Animated.Value(y); } setValue({ x, y }) { this.x.setValue(x); this.y.setValue(y); } stopAnimation() {} }
  return { ...stub, Animated: { ...stub.Animated, ValueXY } };
}

function stage(moment, time) {
  const native = { ...animated(), Platform: { OS: "ios" }, StyleSheet: { create: (styles) => styles, absoluteFill: { absolute: true } }, View: "View", Text: "Text", Pressable: "Pressable",
    useWindowDimensions: () => ({ width: 390, height: 844 }) };
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG, "react-native": native, useReducedMotion: { useReducedMotion: () => false } } });
  const { FormationMotionStage } = h.load("src/components/FormationMotionStage.tsx");
  const props = { moment, time };
  const root = h.render(FormationMotionStage, props);
  root.props.onLayout({ nativeEvent: { layout: { width: 300, height: 300 } } });
  return h.render(FormationMotionStage, props);
}

const block = (id, index, start, end, dancers) => ({ formationId: id, index, name: `队形 ${index}`, start, end, time: start, needsReview: false, estimated: false, dancers });
const from = [{ id: 5, name: "5", x: 20, y: 50 }, { id: 6, name: "6", x: 80, y: 50 }];
const to = [{ id: 5, name: "5", x: 80, y: 50 }, { id: 6, name: "6", x: 20, y: 50 }];
const moving = { phase: "move", block: block("a", 1, 0, 2, from), next: block("b", 2, 4, 6, to), progress: 0.1,
  dancers: from, moves: from.map((dancer, index) => ({ id: dancer.id, from: dancer, to: to[index] })) };

test("where people are heading is drawn under the people, so nobody walking is covered by someone else's number", () => {
  const tree = stage(moving, 2.2);
  const order = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.props?.dancer) order.push(`person ${node.props.dancer.id}`);
    // 终点圈：半径 5、只有描边的圆。
    if (node.type === "Circle" && String(node.props.r) === "5" && node.props.fill === "none") order.push("target");
    walk(node.props?.children);
  };
  walk(tree);
  assert.deepEqual(order, ["target", "target", "person 5", "person 6"]);
});

test("the dashed ring and the route ring share the centre of the dot", () => {
  const uncertain = from.map((dancer) => ({ ...dancer, depthUncertain: true }));
  const tree = stage({ phase: "hold", block: block("a", 1, 0, 2, uncertain), next: null, progress: 0, dancers: uncertain, moves: [] }, 1);
  const person = all(tree, (node) => node.props?.dancer)[0];
  const drawn = person.type.type(person.props);
  const outer = flat(drawn.props.style);
  const centre = (style) => [style.left + style.width / 2 + outer.borderWidth, style.top + style.height / 2 + outer.borderWidth];
  const rings = all(drawn, (node) => node !== drawn && node.type === "View").map((node) => flat(node.props.style));
  assert.equal(rings.length, 2);
  for (const ring of rings) for (const value of centre(ring)) assert.ok(Math.abs(value - outer.width / 2) < 1e-9, `${value} should be ${outer.width / 2}`);
});

test("when the positions change, the first picture still shows everyone where they were; the walk starts from there", () => {
  const frames = [];
  const saved = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = () => {};
  try {
    const h = harness(undefined, { stubs: { useReducedMotion: { useReducedMotion: () => false } } });
    const { useTweenedDancers } = h.load("src/components/motion/useTweenedDancers.ts");
    let given = { target: from, animate: true };
    const Probe = () => useTweenedDancers(given.target, { animate: given.animate });
    const shown = () => h.render(Probe).map((dancer) => dancer.x);
    assert.deepEqual(shown(), [20, 80]);
    given = { target: to, animate: true };
    assert.deepEqual(shown(), [20, 80], "used to paint the end position once before walking");
    assert.equal(frames.length, 1, "and the walk has been started");
    frames.shift()();
    const now = shown();
    assert.ok(now[0] >= 20 && now[0] < 80 && now[1] <= 80 && now[1] > 20, String(now));
    // 手指拖着的时候照旧立刻跟手。
    given = { target: [{ ...from[0], x: 33 }, from[1]], animate: false };
    shown();
    assert.deepEqual(shown().slice(0, 1), [33]);
  } finally {
    if (saved) globalThis.requestAnimationFrame = saved; else delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
