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

/** 挂着的同一个舞台：每调一次就是时间走了一格。 */
function mountedStage(side = 300) {
  const native = { ...animated(), Platform: { OS: "ios" }, StyleSheet: { create: (styles) => styles, absoluteFill: { absolute: true } }, View: "View", Text: "Text", Pressable: "Pressable",
    useWindowDimensions: () => ({ width: 390, height: 844 }) };
  const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG, "react-native": native, useReducedMotion: { useReducedMotion: () => false } } });
  const { FormationMotionStage } = h.load("src/components/FormationMotionStage.tsx");
  let laidOut = false;
  return (moment, time, extra = {}) => {
    const props = { moment, time, ...extra };
    const root = h.render(FormationMotionStage, props);
    if (laidOut) return root;
    laidOut = true;
    root.props.onLayout({ nativeEvent: { layout: { width: side, height: side } } });
    return h.render(FormationMotionStage, props);
  };
}
const stage = (moment, time, extra, side) => mountedStage(side)(moment, time, extra);

const block = (id, index, start, end, dancers) => ({ formationId: id, index, name: `队形 ${index}`, start, end, time: start, needsReview: false, estimated: false, dancers });
const from = [{ id: 5, name: "5", x: 20, y: 50 }, { id: 6, name: "6", x: 80, y: 50 }];
const to = [{ id: 5, name: "5", x: 80, y: 50 }, { id: 6, name: "6", x: 20, y: 50 }];
const moving = { phase: "move", block: block("a", 1, 0, 2, from), next: block("b", 2, 4, 6, to), progress: 0.1,
  dancers: from, moves: from.map((dancer, index) => ({ id: dancer.id, from: dancer, to: to[index] })) };

test("video positions stay readable while moving, with a single route on focus and all routes on request", () => {
  const render = mountedStage(380);
  const targets = tree => all(tree, node => node.type === "Circle" && String(node.props.r) === "5" && node.props.fill === "none").length;
  const plain = render(moving, 2.2, { positionsOnly: true });
  assert.equal(targets(plain), 0);
  assert.deepEqual(all(plain, n => n.props?.dancer).map(n => [n.props.dancer.id, n.props.ring]), [[5, null], [6, null]]);
  assert.equal(targets(render(moving, 2.2, { positionsOnly: true, focusId: 6 })), 1);
  assert.equal(targets(render(moving, 2.2, { positionsOnly: false })), 2);
});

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

// 盲审第十轮 3.2：4、5、6 号三人重叠时总是大号盖住小号，视频里 5 号明明在 6 号前面。
test("whoever is nearer the audience is drawn over the others, routes and places too; the person being followed is on top", () => {
  const at = (id, x, y, more) => ({ id, name: String(id), x, y, ...more });
  const people = [at(4, 50, 80), at(5, 52, 70), at(6, 54, 60)];
  const spots = { 4: 20, 5: 40, 6: 30 };
  const moment = { ...moving, dancers: people, moves: people.map((dancer) => ({ id: dancer.id, from: dancer, to: at(dancer.id, 50, spots[dancer.id]) })) };
  const seen = (extra) => {
    const tree = stage(moment, 2.2, extra);
    return { people: all(tree, (node) => node.props?.dancer).map((node) => node.props.dancer.id),
      places: all(tree, (node) => node.type === "Circle" && String(node.props.r) === "5" && node.props.fill === "none").map((node) => Math.round((node.props.cy - 5.5) / 0.89)) };
  };
  assert.deepEqual([seen().people, seen().places], [[6, 5, 4], [20, 30, 40]], "back to front, the hollow circles by where they are");
  assert.deepEqual([seen({ focusId: 6 }).people, seen({ focusId: 6 }).places], [[5, 4, 6], [20, 40, 30]]);
  // 点在 4、5 号两个圆点叠着的地方，离 5 号的圆心近一点：看得见的是 4 号，点到的也是他。
  const chosen = [];
  const tree = stage({ ...moment, dancers: [at(4, 50, 73), at(5, 52, 70)], moves: [] }, 2.2, { onFocus: (id) => chosen.push(id) });
  const point = (value) => 300 * (5.5 + value * 0.89) / 100;
  all(tree, (node) => node.type === "Pressable" && node.props.accessibilityLabel === "点舞台上的人只看他的走位线")[0]
    .props.onPress({ nativeEvent: { locationX: point(51.6), locationY: point(71) } });
  assert.deepEqual(chosen, [4]);
});

test("when two people pass each other the order changes, and each keeps the dot he had: nobody jumps or starts over", () => {
  const show = mountedStage();
  const at = (first, second) => ({ ...moving, dancers: [{ ...from[0], y: first }, { ...from[1], y: second }] });
  const dots = (tree) => all(tree, (node) => node.props?.dancer).map((node) => ({ id: node.props.dancer.id, position: node.props.position }));
  const before = dots(show(at(40, 60), 2.2));
  const after = dots(show(at(60, 40), 2.3));
  assert.deepEqual([before.map((dot) => dot.id), after.map((dot) => dot.id)], [[5, 6], [6, 5]]);
  assert.ok(after[0].position === before[1].position && after[1].position === before[0].position);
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
  const at = (axis) => style.transform.find((item) => axis in item)[axis] + style.width / 2 + (axis === "translateX" ? style.left : style.top);
  return { id: person.props.dancer.id, x: at("translateX"), y: at("translateY"), r: style.width / 2 };
});
const targets = (tree) => all(tree, (node) => node.type === "Circle" && String(node.props.r) === "5" && node.props.fill === "none");

test("跟视频看时密集编号可以分别点中，保留原坐标和前后层，切换聚焦时位置不变", () => {
  const sample = [[49.787,52.966],[43.579,45.209],[39.049,37.089],[55.090,49.678],
    [59.186,48.844],[62.977,37.580],[43.855,40.775]];
  for (const width of [260, 408, 640]) for (const mirror of [false, true]) {
    const dancers = Object.freeze(sample.map(([x,y],i) => Object.freeze({ id: i+1, name: String(i+1), x: mirror ? 100-x : x, y })));
    const picked = [];
    const render = mountedStage(width);
    const show = focusId => render({ ...moving, dancers, moves: [] }, 59.6, { positionsOnly:true, focusId, onFocus:id=>picked.push(id) });
    const tree = show(null);
    const dots = drawnDots(tree);
    const tap = all(tree, n=>n.type === "Pressable" && n.props.accessibilityLabel === "点舞台上的人只看他的走位线")[0];
    for (const { x,y,id } of dots) {
      tap.props.onPress({ nativeEvent: { locationX:x, locationY:y } });
      assert.equal(picked.at(-1), id, `点 ${id} 号中心却选了 ${picked.at(-1)} 号，宽 ${width}`);
    }
    const focused = drawnDots(show(7));
    for (const d of dots) {
      const actor = dancers[d.id-1];
      assert.deepEqual(focused.find(q=>q.id===d.id), d);
      const gap = Math.hypot(d.x - width*(.055+.0089*actor.x), d.y - width*(.055+.0089*actor.y));
      assert.ok(gap < d.r, "实测点仍在自己的圆牌里");
      if (d.id === 6) assert.ok(gap < 1e-5, "独立站位完全不动");
      for (const q of dots) if (d !== q) assert.ok(Math.hypot(d.x-q.x, d.y-q.y) >= d.r+q.r-.1);
    }
  }
});

test("从跟视频看切回直线时，同一人使用新半径，不能复用小圆牌", () => {
  const render = mountedStage(408);
  const still = { ...moving, moves: [] };
  const first = positionsOnly => all(render(still, 2.2, {positionsOnly}), n => n.props?.dancer)[0];
  const badge = first(true), regular = first(false);
  assert.equal(badge.type, regular.type);
  assert.equal(badge.type.compare(badge.props, regular.props), false);
  assert.equal(badge.type.compare(regular.props, badge.props), false);
});

test("密集换位不把实际站位挤到编号之外，也不把问号点成旁人", () => {
  const dancers = Array.from({length: 5}, (_,i) => ({ id:i+1, name:String(i+1), x:50, y:50 }));
  const dots = drawnDots(stage({ ...moving, dancers }, 2.2, {positionsOnly:true}, 260));
  for (const dot of dots) assert.ok(Math.hypot(dot.x-130, dot.y-130) <= dot.r+1e-6);
  const picked = [];
  const unknown = { id: -1, name:"?", unidentified:true, x:50, y:51 };
  const tree = stage({ ...moving, dancers: [dancers[0], unknown] }, 2.2, {positionsOnly:true, onFocus:id=>picked.push(id)}, 260);
  const q = drawnDots(tree).find(d => d.id === -1);
  const tap = all(tree, n=>n.type === "Pressable" && n.props.accessibilityLabel === "点舞台上的人只看他的走位线")[0];
  tap.props.onPress({ nativeEvent: {locationX:q.x,locationY:q.y} });
  assert.ok(picked.every(v=>v===null));
});

test("同步过渡的问号在完整路线里也不点穿，暂时没有实测编号不算整段没编号", () => {
  const picked = [];
  const unknown = { id: -8, name: "?", unidentified: true, x: 50, y: 50 };
  const at = { ...moving, observed: { missing: 0, routeIds: [] }, moves: [] };
  const tree = stage({ ...at, dancers: [{ ...from[0], x: 48 }, unknown] }, 2.2, { onFocus: id => picked.push(id) });
  const tap = all(tree, n => n.type === "Pressable" && n.props.accessibilityLabel === "点舞台上的人只看他的走位线")[0];
  tap.props.onPress({ nativeEvent: { locationX: 150, locationY: 150 } });
  assert.deepEqual(picked, []);
  const blurred = stage({ ...at, dancers: [unknown] }, 2.3);
  const titles = all(blurred, n => n.type === "SvgText").map(t => t.props.children);
  assert.ok(titles.includes("这一帧暂时认不出编号"));
  assert.ok(!titles.includes("这段还没编号，暂不画走位线"));
});

test("standing still while following one person: their next place faintly, with the time they go", () => {
  const tree = stage(standing, 1, { focusId: 5, nextStep: goes });
  assert.equal(label(tree), "0:19.3 走");
  // 舞台坐标 0–100 画在四边留空以内（盲审第九轮 2.13），要去的位置和圆点用同一个换算：等他走到 (40, 80)，圆点正好在圈里。
  const [circle] = targets(tree).map((node) => node.props);
  const there = stage({ ...standing, dancers: [{ ...from[0], x: 40, y: 80 }, from[1]] }, 1);
  const dot = drawnDots(there).find(({ id }) => id === 5);
  assert.ok(Math.abs(circle.cx * 3 - dot.x) < 1e-6 && Math.abs(circle.cy * 3 - dot.y) < 1e-6, `${circle.cx * 3},${circle.cy * 3} against ${dot.x},${dot.y}`);
  assert.ok(targets(tree)[0].props.opacity < 0.6, "fainter than during the move itself");
  assert.deepEqual(targets(stage(moving, 2.2, { focusId: 5 })).map((node) => node.props.opacity), [0.15, 1], "his own is drawn last, over the faded ones");
});

test("others already walking, this one not yet: only the time is added, the place is not drawn twice", () => {
  const tree = stage(moving, 2.2, { focusId: 5, nextStep: { ...goes, at: 3 } });
  assert.equal(label(tree), "0:03.0 走");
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

// 第十轮复查 2.2：下一个队形才上场的人，图上没有他要站的位置，像是没有这个人。
test("full paths: whoever comes on in the next formation has a place on the picture, in the colour he will have, drawn once", () => {
  const seven = { id: 7, name: "7", x: 60, y: 30, color: "#4CD07D" };
  const extra = { routes: { formationId: "a", moves: [], enters: [{ id: 7, to: { x: 60, y: 30 } }] }, allDancers: [...from, seven] };
  const tree = stage(standing, 1, extra);
  const [place, ...others] = targets(tree).map((node) => node.props);
  assert.equal(others.length, 0);
  assert.deepEqual([place.stroke, place.opacity], ["#4CD07D", 0.45]);
  const dot = drawnDots(stage({ ...standing, dancers: [...from, seven] }, 1)).find(({ id }) => id === 7);
  assert.ok(Math.abs(place.cx * 3 - dot.x) < 1e-6 && Math.abs(place.cy * 3 - dot.y) < 1e-6, "where his dot will be");
  assert.ok(all(tree, (node) => node.type === "SvgText" && node.props.children === 7).length === 1, "with his number");
  assert.equal(linesOf(tree).length, 0, "he comes from nowhere on this picture: no line");
  // 只看他一个人：预告里已经画了这个位置，不画第二遍；只看别人时他的淡下去。
  const followed = targets(stage(standing, 1, { ...extra, focusId: 7, nextStep: { kind: "enter", at: 12.2, to: { x: 60, y: 30 } } }));
  assert.deepEqual(followed.map((node) => [node.props.stroke, node.props.opacity]), [["#4CD07D", 0.45]]);
  assert.deepEqual(targets(stage(standing, 1, { ...extra, focusId: 5 })).map((node) => node.props.opacity), [0.15]);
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
  assert.deepEqual([label(stays), targets(stays).length], ["先不动，0:33.0 走", 0]);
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

// 盲审第十轮 3.4：写到零点几秒以后牌子宽了。6 号往右下走一小步，四个正中的位置不是压着他就是压着 5 号。
test("the note slides sideways along the ring instead of covering the number of whoever stands next to it", () => {
  const { stepLabelSpot, aroundDot } = harness().load("src/components/stepLabelSpot.ts");
  const side = 361, height = 20, six = aroundDot(225, 122, 19, 100), five = aroundDot(225, 180, 14.4, 2);
  // 「约 0:12 走」和英文的「Go at ~0:12」；左右对调（镜像）时也一样。
  for (const width of [75, 87]) for (const flip of [false, true]) {
    const place = (box) => (flip ? { ...box, left: side - box.right, right: side - box.left } : box);
    const spot = stepLabelSpot({ anchor: { x: flip ? side - 257 : 257, y: 145 }, radius: 21.7, width, height, side, obstacles: [place(six), place(five)] });
    for (const box of [place(six), place(five)]) {
      assert.ok(!(spot.left < box.right && spot.left + width > box.left && spot.top < box.bottom && spot.top + height > box.top), `${width} ${flip}`);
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
  const says = (node) => all(node, (item) => item.type === "Text").map((item) => item.props.children).flat().join("");
  assert.equal(says(chip(gone)), "6 号不在台上 ×");
  const held = chip(gone, { focusUncertain: true });
  assert.equal(says(held), "只看 6 号 ×");
  assert.doesNotMatch(held.props.accessibilityLabel, /不在台上/);
  chip(gone).props.onPress();
  assert.deepEqual(chosen, [null]);
  assert.equal(says(chip({ ...gone, dancers: from })), "只看 6 号 ×");
  // 有没认出来的人：他可能就在里面，不能说他不在台上。
  const unsure = [...without, { id: 1, name: "?", x: 70, y: 50, unidentified: true }];
  assert.equal(says(chip({ ...gone, dancers: unsure })), "只看 6 号 ×");
  assert.equal(chip(gone, { focusId: null }), undefined);
});

// 盲审第十轮 3.16：起了名字，牌子上还写「只看 4 号」，每次都要换算是谁。
test("the corner chip calls people by the name they were given; when it does not fit, the number stays and the name is cut", () => {
  const chipOf = (name, side = 300, extra = {}) => {
    const cast = [{ id: 4, name, x: 50, y: 50 }];
    const tree = stage({ ...standing, dancers: cast }, 1, { focusId: 4, onFocus() {}, ...extra }, side);
    const chip = all(tree, (node) => node.type === "Pressable" && /恢复全部/.test(node.props.accessibilityLabel ?? ""))[0];
    const words = all(chip, (item) => item.type === "Text");
    return { text: words.map((item) => item.props.children).flat().join(""), spoken: chip.props.accessibilityLabel,
      shrinks: words.map((item) => flat(item.props.style).flexShrink ?? 0), tree };
  };
  assert.equal(chipOf("4").text, "只看 4 号 ×");
  assert.equal(chipOf("大伟").text, "只看 大伟 ×");
  assert.equal(chipOf("JK").text, "只看 JK ×", "a short name written inside the dot is a name too");
  assert.equal(chipOf("大伟").spoken, "只看 4 号 大伟的走位线，点一下恢复全部", "spoken with the number, which is what is written in the dot");
  const long = chipOf("亚历山德拉欧文斯", 200);
  assert.equal(long.text, "只看 4 号 亚历山德拉欧文斯 ×");
  assert.deepEqual(long.shrinks, [1, 0], "the end of the name gives way, never the ×");
  // 左上角的牌子和它在同一行里：它多宽，左边就让多宽。
  const row = all(long.tree, (node) => flat(node.props?.style).flexDirection === "row" && flat(node.props?.style).position === "absolute")[0];
  assert.deepEqual([flat(row.props.style).left, flat(row.props.style).right, row.props.pointerEvents], [6, 6, "box-none"]);
  assert.match(String(flat(row.props.children[1].props.style).maxWidth), /^52%$/);
  // 还没上场的人，牌子写在他要站的空位旁边，也叫名字。
  const enters = stage({ ...standing, dancers: from }, 1, { focusId: 4, onFocus() {}, allDancers: [{ id: 4, name: "大伟", x: 0, y: 0 }], nextStep: { kind: "enter", at: 12.2, to: { x: 50, y: 50 } } });
  assert.equal(label(enters), "大伟 0:12.2 上场");
});

test("the note about when to go stays out from under the badges in the corner, however many lines they take on a small stage", () => {
  const show = mountedStage(220);
  // 他要去左后角，那个圈的下面站着 6 号：没有角标时牌子写在圈的上面。
  const people = [{ id: 5, name: "5", x: 70, y: 80 }, { id: 6, name: "6", x: 25, y: 48 }];
  const step = { focusId: 5, onFocus() {}, nextStep: { kind: "move", at: 12.6, move: { id: 5, from: people[0], to: { x: 25, y: 28 } } } };
  const place = (tree) => {
    const { left, top, width } = flat(all(tree, (node) => node.props?.pointerEvents === "none" && all(node.props.children, (inner) => inner.props?.testID === "next-step-label").length > 0 && flat(node.props.style).width)[0].props.style);
    return { left, top, right: left + width, bottom: top + 20 };
  };
  const crowded = { ...standing, dancers: people };
  const tree = show(crowded, 1, step);
  assert.ok(place(tree).top < 40, JSON.stringify(place(tree)));
  all(tree, (node) => node.props?.testID === "motion-stage-badges")[0].props.onLayout({ nativeEvent: { layout: { width: 120, height: 62 } } });
  const spot = place(show(crowded, 1, step));
  assert.ok(spot.left >= 126 || spot.top >= 68, `under the badges: ${JSON.stringify(spot)}`);
});

// 盲审第十轮 1.8：舞台上只有一条灰线，看不出哪边是观众。
test("the stage says which side the audience is on, on the floor: people standing at the front edge cover the words, not the other way round", () => {
  const tree = stage({ ...standing, dancers: [{ id: 1, name: "1", x: 50, y: 100 }] }, 1);
  const words = all(tree, (node) => node.props?.testID === "motion-stage-front-label");
  assert.deepEqual(words.map((node) => node.props.children), ["观众"]);
  assert.ok(flat(words[0].props.style).fontSize >= 12);
  const order = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node === words[0]) order.push("words");
    if (node.props?.dancer) order.push("person");
    walk(node.props?.children);
  };
  walk(tree);
  assert.deepEqual(order, ["words", "person"]);
  // 前沿那道线在字那里断开，不从字上划过去。
  const floor = all(tree, (node) => node.props?.inset !== undefined && node.props?.frontGap !== undefined)[0];
  assert.ok(floor.props.frontGap * 3 > 24 && floor.props.frontGap < 20, String(floor.props.frontGap));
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
  assert.deepEqual(chosen, dots.map(({ id }) => id));
  assert.deepEqual([...chosen].sort(), [1, 2, 3, 4]);
});
