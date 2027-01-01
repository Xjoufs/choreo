import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/guidedWorkflowHarness.mjs";

const SVG = { __esModule: true, default: "Svg", Text: "SvgText", Line: "Line", Circle: "Circle", G: "G", Rect: "Rect" };
const h = harness(undefined, { platform: "ios", stubs: { "react-native-svg": SVG } });
const { MiniFormationStage } = h.load("src/components/FormationMotionStage.tsx");
const { summarizeDancerMove } = h.load("src/cv/transitionSummary.ts");
const group = points => points.map(([x, y], index) => ({ id: index + 1, name: String(index + 1), x, y }));
const find = (node, type) => !node || typeof node !== "object" ? []
  : Array.isArray(node) ? node.flatMap(child => find(child, type))
    : [...(node.type === type ? [node.props] : []), ...find(node.props?.children, type)];
function show(dancers, props = {}) {
  const tree = h.render(MiniFormationStage.type, { dancers, ...props });
  const names = find(tree, "SvgText");
  const dots = find(tree, "Circle").filter(dot => dot.fill !== "none");
  assert.equal(dots.length, dancers.length);
  const byName = new Map(names.map(({ children, x, y }, i) => {
    assert.ok(Math.abs(x - dots[i].cx) < 1e-6 && Math.abs(y - 2.8 - dots[i].cy) < 1e-6);
    return [String(children), { x, y: dots[i].cy, r: dots[i].r }];
  }));
  return { byName, lines: find(tree, "Line").filter(p => p.strokeLinecap === "round"), rings: find(tree, "Circle").filter(p => p.fill === "none") };
}

test("overview keeps the front/back and left/right order when crowded dots move apart", () => {
  for (const points of [[[42, 46], [42, 50], [75, 52]], [[46, 42], [50, 42], [52, 75]]]) {
    const dancers = group(points);
    const prior = structuredClone(dancers);
    const { byName } = show(dancers);
    const mirrored = show(dancers.map(d => ({ ...d, x: 100 - d.x }))).byName;
    for (const a of dancers) {
      const p = byName.get(a.name);
      const q = mirrored.get(a.name);
      assert.ok(Math.abs(q.x + p.x - 100) < 1e-5 && Math.abs(q.y - p.y) < 1e-5);
      for (const b of dancers.filter(b => b.id < a.id)) {
        const r = byName.get(b.name);
        for (const k of ["x", "y"]) if (a[k] !== b[k]) assert.ok((a[k] - b[k]) * (p[k] - r[k]) > 0);
        assert.ok(Math.hypot(p.x - r.x, p.y - r.y) >= p.r + r.r - .02);
      }
    }
    assert.deepEqual(dancers, prior);
  }
});

test("overview does not mistake spacing or zoom for a step in the single-person note", () => {
  for (const [dancers, previous, zoom] of [
    [group([[50, 50], [51, 50]]), group([[51, 50], [51, 50]]), 1],
    [group([[50, 50], [60, 50]]), group([[46, 50], [60, 50]]), 2],
  ]) {
    assert.equal(summarizeDancerMove(previous, dancers, 1).kind, "still");
    const one = show(dancers, { previous, zoom, focusId: 1 });
    assert.equal(one.lines.length, 0);
    assert.equal(one.rings.length, 0);
    assert.equal(show(dancers, { previous, zoom }).lines.length, 0);
  }
});

test("the focused line starts and ends at the two projected positions before label spacing", () => {
  const dancers = group([[50, 50], [52, 50]]);
  const previous = group([[32, 46], [52, 50]]);
  const { lines, rings } = show(dancers, { previous, focusId: 1 });
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].x1, lines[0].y1, lines[0].x2, lines[0].y2], [32, 46, 50, 50]);
  assert.deepEqual([rings[0].cx, rings[0].cy], [32, 46]);
});

test("anonymous spots never take a route or an entry ring and a dense row keeps its order", () => {
  const dancers = group(Array.from({ length: 9 }, (_, i) => [18 + 8 * i, 40]));
  const row = show(dancers).byName;
  for (let i = 0; i < dancers.length; i++) {
    const p = row.get(dancers[i].name);
    assert.equal(p.y, 40);
    assert.ok(p.x >= p.r && p.x <= 100 - p.r);
    if (i) assert.ok(p.x > row.get(dancers[i - 1].name).x);
  }
  const unknown = { id: -1, name: "?", x: 30, y: 36, unidentified: true };
  const one = show([unknown, dancers[1]], { previous: [{ ...unknown, x: 80 }], focusId: 2 });
  assert.ok(one.byName.has("?"));
  assert.equal(one.lines.length, 0);
  assert.equal(one.rings.length, 0);
});

test("closely spaced rows and columns stay on one axis, including two-digit labels", () => {
  for (const [count, gap] of [[5, .00001], [7, 4], [9, 8], [12, 7]]) {
    for (const k of ["x", "y"]) {
      const other = k === "x" ? "y" : "x";
      const dancers = group(Array.from({ length: count }, (_, i) => {
        const pos = 50 + gap * (i - (count - 1) / 2);
        return k === "x" ? [pos, 36] : [36, pos];
      }));
      const points = show(dancers).byName;
      const reversed = show([...dancers].reverse()).byName;
      for (let i = 0; i < count; i++) {
        const p = points.get(dancers[i].name);
        assert.equal(p[other], 36);
        assert.deepEqual(p, reversed.get(dancers[i].name));
        assert.ok(p[k] >= p.r - 1e-6 && p[k] <= 100 - p.r + 1e-6);
        if (!i) continue;
        const d = p[k] - points.get(dancers[i - 1].name)[k];
        assert.ok(d >= (count <= 9 ? 11 : k === "x" && i >= 10 ? 10 : 6.5) - 1e-6);
      }
    }
  }
});

test("a focused line that ends outside its shifted badge still points to that badge", () => {
  const dancers = group(Array.from({ length: 9 }, (_, i) => [18 + 8 * i, 45]));
  const previous = group([[26, 75]]);
  const tree = h.render(MiniFormationStage.type, { dancers, previous, focusId: 1 });
  const lines = find(tree, "Line");
  const guide = lines.find(line => line.testID === "mini-anchor-1");
  assert.ok(guide);
  assert.deepEqual([guide.x1, guide.y1], [18, 45]);
  assert.equal(guide.y2, 45);
  assert.ok(guide.x2 < 12);
});
