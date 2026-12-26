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
  // 位置要真的按比例换算：公共替身只给两头的值。
  class Value extends stub.Animated.Value {
    interpolate({ inputRange: [a, b], outputRange: [p, q] }) { return p + (q - p) * (this.value - a) / (b - a); }
  }
  class ValueXY { constructor({ x, y }) { this.x = new Value(x); this.y = new Value(y); } setValue({ x, y }) { this.x.setValue(x); this.y.setValue(y); } stopAnimation() {} }
  return { ...stub, Animated: { ...stub.Animated, ValueXY } };
}

function stage(moment, time, extra = {}) {
  const native = { ...animated(), Platform: { OS: "ios" }, StyleSheet: { create: (styles) => styles, absoluteFill: { absolute: true } }, View: "View", Text: "Text", Pressable: "Pressable",
    useWindowDimensions: () => ({ width: 390, height: 844 }) };
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG, "react-native": native, useReducedMotion: { useReducedMotion: () => false } } });
  const { FormationMotionStage } = h.load("src/components/FormationMotionStage.tsx");
  const props = { moment, time, ...extra };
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
  const tree = stage({ ...moving, dancers: uncertain }, 2.2);
  const person = all(tree, (node) => node.props?.dancer)[0];
  const drawn = person.type.type(person.props);
  const outer = flat(drawn.props.style);
  const centre = (style) => [style.left + style.width / 2 + outer.borderWidth, style.top + style.height / 2 + outer.borderWidth];
  const rings = all(drawn, (node) => node !== drawn && node.type === "View").map((node) => flat(node.props.style));
  assert.equal(rings.length, 2);
  for (const ring of rings) for (const value of centre(ring)) assert.ok(Math.abs(value - outer.width / 2) < 1e-9, `${value} should be ${outer.width / 2}`);
});

// 盲审第八轮 1.17：站着的时候也套着彩圈，4 号穿蓝衣套黄圈，被认成穿黄衣的人。
test("the coloured ring goes only around people whose path is drawn right now, in that path's colour", () => {
  const ringOf = (tree, id) => {
    const person = all(tree, (node) => node.props?.dancer?.id === id)[0];
    const ring = all(person.type.type(person.props), (node) => node.props?.testID === `route-ring-${id}`)[0];
    return ring ? flat(ring.props.style).borderColor : null;
  };
  const still = { phase: "hold", block: block("a", 1, 0, 2, from), next: null, progress: 0, dancers: from, moves: [] };
  assert.deepEqual([ringOf(stage(still, 1), 5), ringOf(stage(still, 1), 6)], [null, null]);
  const onlyFive = { ...moving, moves: moving.moves.slice(0, 1) };
  const tree = stage(onlyFive, 2.2);
  const line = all(tree, (node) => node.type === "Line" && node.props.strokeDasharray)[0];
  assert.equal(ringOf(tree, 5), line.props.stroke);
  assert.equal(ringOf(tree, 6), null, "6 stays put in this change: no line, no ring");
  const next = { kind: "move", at: 3, move: { id: 5, from: from[0], to: { x: 40, y: 80 } } };
  assert.equal(ringOf(stage(still, 1, { focusId: 5, nextStep: next }), 5), line.props.stroke, "following one person: the announced step has its ring too");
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

// 盲审第九轮 3.6：开关镜像后改队形页左右翻过来，那是换了一种看法，不是人走过去了。
test("switching the picture itself (mirrored or not) cuts; the next move in the new picture still walks", () => {
  const frames = [];
  const saved = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = () => {};
  try {
    const h = harness(undefined, { stubs: { useReducedMotion: { useReducedMotion: () => false } } });
    const { useTweenedDancers } = h.load("src/components/motion/useTweenedDancers.ts");
    let given = { target: from, scope: "p:formations" };
    const Probe = () => useTweenedDancers(given.target, { animate: true, scope: given.scope });
    const shown = () => h.render(Probe).map((dancer) => dancer.x);
    assert.deepEqual(shown(), [20, 80]);
    given = { target: to, scope: "p:formations:mirrored" };
    assert.deepEqual(shown(), [80, 20], "the very first picture is already the mirrored one");
    assert.equal(frames.length, 0, "and nobody walks across the stage");
    assert.deepEqual(shown(), [80, 20]);
    given = { target: from, scope: "p:formations:mirrored" };
    assert.deepEqual(shown(), [80, 20], "a real move inside the same picture starts from where they stand");
    assert.equal(frames.length, 1);
  } finally {
    if (saved) globalThis.requestAnimationFrame = saved; else delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});

// 盲审第七轮 1.3：只看一个人时，站定的几秒里先告诉他下一步去哪、几点走。
const standing = { phase: "hold", block: block("a", 1, 0, 2, from), next: null, progress: 0, dancers: from, moves: [] };
const goes = { kind: "move", at: 19.3, move: { id: 5, from: from[0], to: { x: 40, y: 80 } } };
const label = (tree) => all(tree, (node) => node.props?.testID === "next-step-label").map((node) => all(node, (item) => item.type === "Text")[0].props.children)[0];
/** 舞台（300 见方）上每个人的圆点画在哪：圆心和半径，点。 */
const drawnDots = (tree) => all(tree, (node) => node.props?.dancer).map((person) => {
  const style = flat(person.type.type(person.props).props.style);
  const at = (axis) => style.transform.find((item) => axis in item)[axis] + style.width / 2;
  return { id: person.props.dancer.id, x: at("translateX"), y: at("translateY"), r: style.width / 2 };
});
const targets = (tree) => all(tree, (node) => node.type === "Circle" && String(node.props.r) === "5" && node.props.fill === "none");

test("standing still while following one person: their next place faintly, with the time they go", () => {
  const tree = stage(standing, 1, { focusId: 5, nextStep: goes });
  assert.equal(label(tree), "0:19 走");
  // 舞台坐标 0–100 画在四边留空以内（盲审第九轮 2.13），要去的位置和圆点用同一个换算：等他走到 (40, 80)，圆点正好在圈里。
  const [circle] = targets(tree).map((node) => node.props);
  const there = stage({ ...standing, dancers: [{ ...from[0], x: 40, y: 80 }, from[1]] }, 1);
  const dot = drawnDots(there)[0];
  assert.ok(Math.abs(circle.cx * 3 - dot.x) < 1e-6 && Math.abs(circle.cy * 3 - dot.y) < 1e-6, `${circle.cx * 3},${circle.cy * 3} against ${dot.x},${dot.y}`);
  assert.ok(targets(tree)[0].props.opacity < 0.6, "fainter than during the move itself");
  assert.deepEqual(targets(stage(moving, 2.2, { focusId: 5 })).map((node) => node.props.opacity), [1, 0.15]);
});

test("others already walking, this one not yet: only the time is added, the place is not drawn twice", () => {
  const tree = stage(moving, 2.2, { focusId: 5, nextStep: { ...goes, at: 3 } });
  assert.equal(label(tree), "0:03 走");
  assert.equal(targets(tree).length, 2);
});

// 盲审第十轮 3.11：站定时打开「完整路线」一条线都不多。
const nextLeg = { formationId: "a", moves: moving.moves };
const linesOf = (tree) => all(tree, (node) => node.type === "Line" && node.props.strokeDasharray);
const ringedIds = (tree) => all(tree, (node) => node.props?.dancer).filter((person) =>
  all(person.type.type(person.props), (node) => /^route-ring-/.test(node.props?.testID ?? "")).length > 0).map((person) => person.props.dancer.id);

test("full paths while standing still: everyone's way to the next formation, as faint as one person's announced step, and nobody moves", () => {
  const plain = stage(standing, 1), tree = stage(standing, 1, { routes: nextLeg });
  assert.deepEqual([linesOf(plain).length, targets(plain).length, ringedIds(plain)], [0, 0, []]);
  assert.deepEqual([linesOf(tree).length, targets(tree).length, ringedIds(tree)], [2, 2, [5, 6]]);
  const [announced] = targets(stage(standing, 1, { focusId: 5, nextStep: goes }));
  assert.deepEqual(targets(tree).map((node) => node.props.opacity), [announced.props.opacity, announced.props.opacity]);
  assert.deepEqual(drawnDots(tree), drawnDots(plain), "only lines are added");
});

test("full paths while following one person: his is drawn once, the others fade further", () => {
  const tree = stage(standing, 1, { focusId: 5, nextStep: { ...goes, move: moving.moves[0] }, routes: nextLeg });
  assert.deepEqual(targets(tree).map((node) => node.props.opacity).sort(), [0.15, 0.45]);
  assert.equal(linesOf(tree).length, 2);
});

test("full paths during a change: the way after this one, faint and under the way being walked", () => {
  const after = { formationId: "b", moves: to.map((dancer, index) => ({ id: dancer.id, from: dancer, to: { ...from[index], y: 80 } })) };
  const plain = stage(moving, 2.2), tree = stage(moving, 2.2, { routes: after });
  assert.deepEqual(targets(plain).map((node) => node.props.opacity), [1, 1]);
  assert.deepEqual(targets(tree).map((node) => node.props.opacity), [0.45, 0.45, 1, 1]);
  assert.deepEqual(drawnDots(tree), drawnDots(plain));
});

test("nothing is announced while watching everyone; staying put is said next to the person", () => {
  const everyone = stage(standing, 1, { nextStep: goes });
  assert.deepEqual([label(everyone), targets(everyone).length], [undefined, 0]);
  const stays = stage(standing, 1, { focusId: 5, nextStep: { kind: "stay", until: 33 } });
  assert.deepEqual([label(stays), targets(stays).length], ["先不动，0:33 走", 0]);
});

test("the note keeps clear of the person, stays on the stage and avoids the corner button", () => {
  const { stepLabelSpot, aroundDot } = harness().load("src/components/stepLabelSpot.ts");
  const side = 300;
  const size = { width: 60, height: 20, radius: 18, side };
  const overlaps = (spot, box) => spot.left < box.right && spot.left + 60 > box.left && spot.top < box.bottom && spot.top + 20 > box.top;
  const corner = { left: side - 110, right: side, top: 0, bottom: 34, weight: 50 };
  for (const [x, y] of [[150, 150], [10, 290], [290, 290], [290, 12], [10, 10], [150, 290], [240, 30]]) {
    // 他本人就站在要去的位置下面一点。
    for (const [px, py] of [[x, y + 40], [x, y - 40]].filter(([, value]) => value > 12 && value < 288)) {
      const self = aroundDot(px, py, 16, 100);
      const spot = stepLabelSpot({ anchor: { x, y }, ...size, obstacles: [self, corner] });
      assert.ok(spot.left >= 0 && spot.top >= 0 && spot.left + 60 <= side && spot.top + 20 <= side, `${x},${y} stays inside`);
      assert.ok(!overlaps(spot, self), `${x},${y} covers the person at ${px},${py}`);
      // 要去的位置就在按钮底下时躲不开；其余都不盖它。
      if (y > 34) assert.ok(!overlaps(spot, corner), `${x},${y} covers the corner button`);
    }
  }
});

// 第七轮复查 b：只看 6 号、翻到他已经下场的队形，牌子也没了，看不出还在只看他，也没处取消。
test("following someone who is not on the stage now: the label stays, says so, and still lets go of him", () => {
  const without = [from[0]];
  const gone = { phase: "hold", block: block("b", 2, 4, 6, without), next: null, progress: 0, dancers: without, moves: [] };
  const chosen = [];
  const chip = (moment, extra = {}) => all(stage(moment, 5, { focusId: 6, allDancers: from, onFocus: (id) => chosen.push(id), ...extra }),
    (node) => node.type === "Pressable" && /恢复全部/.test(node.props.accessibilityLabel ?? ""))[0];
  const says = (node) => [all(node, (item) => item.type === "Text")[0].props.children].flat().join("");
  assert.equal(says(chip(gone)), "6 号不在台上 ×");
  chip(gone).props.onPress();
  assert.deepEqual(chosen, [null]);
  assert.equal(says(chip({ ...gone, dancers: from })), "只看 6 号 ×");
  // 有没认出来的人：他可能就在里面，不能说他不在台上。
  const unsure = [...without, { id: 1, name: "?", x: 70, y: 50, unidentified: true }];
  assert.equal(says(chip({ ...gone, dancers: unsure })), "只看 6 号 ×");
  assert.equal(chip(gone, { focusId: null }), undefined);
});

// 盲审第九轮 2.13：站到侧幕、台口的人在播放页被切掉一块。
test("people at the very edge of the stage and in the wings are drawn whole, under the name too, and a tap on them finds them", () => {
  const edge = [{ id: 1, name: "小雨", x: 0, y: 0 }, { id: 2, name: "阿明", x: 100, y: 100 }, { id: 3, name: "3", x: 0, y: 60 }, { id: 4, name: "4", x: 100, y: 40 }];
  const chosen = [];
  const tree = stage({ ...standing, dancers: edge }, 1, { onFocus: (id) => chosen.push(id) });
  const board = all(tree, (node) => flat(node.props?.style).width === 300 && flat(node.props?.style).height === 300)[0];
  assert.notEqual(flat(board.props.style).overflow, "hidden", "names and dashed rings that reach past the frame are not cut by it");
  const floor = all(board, (node) => flat(node.props?.style).overflow === "hidden");
  assert.ok(floor.length > 0 && floor.every((node) => all(node, (inner) => inner.props?.dancer).length === 0), "only the floor is clipped to the rounded corners");
  const dots = drawnDots(tree);
  for (const { id, x, y, r } of dots) assert.ok(x - r * 1.3 >= 0 && x + r * 1.3 <= 300 && y - r * 1.3 >= 0 && y + r * 1.3 <= 300, `the dot of ${id} and the ring around it fit: ${x},${y}`);
  const tap = all(tree, (node) => node.type === "Pressable" && node.props.accessibilityLabel === "点舞台上的人只看他的走位线")[0];
  for (const { x, y } of dots) tap.props.onPress({ nativeEvent: { locationX: x, locationY: y } });
  assert.deepEqual(chosen, [1, 2, 3, 4]);
});
