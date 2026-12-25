import assert from "node:assert/strict";
import test from "node:test";

import { presetPlacement, type FormationPreset } from "../src/cv/formationPresets";
import { withShapeOfDancers } from "../src/cv/formationShape";
import type { Formation, FormationDancer } from "../src/types";

// 编辑页「横排 / 竖排 / 圆形」三个预设的落位（src/cv/formationPresets）。
// 盲测第 4 轮：编辑页点「圆形」，6 个人摆出来是竖的椭圆（横 148、竖 178），队形名变成「方阵」。
// 预设自己有一套算法（横半径 25、竖半径 35，从正右起），和模板库的圆不是同一个：摆出来不圆，
// 识别和换摆法也不认它是圆。现在落到模板库的圆上，人少到模板库没有圆时用同一个半径。

const ring = (count: number, turn = 0.3, radius = 18): FormationDancer[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: String(i + 1),
    x: 45 + Math.cos(turn + i * 2 * Math.PI / count) * radius,
    y: 55 + Math.sin(turn + i * 2 * Math.PI / count) * radius,
  }));
/** 全选时点「圆形」。 */
const place = (dancers: FormationDancer[]): FormationDancer[] => {
  const placed = presetPlacement("circle", dancers, true);
  return dancers.map((dancer) => ({ ...dancer, ...placed.get(dancer.id)! }));
};
// 圆心取这几个点的中心：奇数个人的正多边形，模板库按外框居中，圆心不正好在 (50, 50)。
const radii = (dancers: FormationDancer[]) => {
  const cx = dancers.reduce((sum, d) => sum + d.x, 0) / dancers.length;
  const cy = dancers.reduce((sum, d) => sum + d.y, 0) / dancers.length;
  return dancers.map((d) => Math.hypot(d.x - cx, d.y - cy));
};
const bearing = (x: number, y: number) => (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
const turnBetween = (a: number, b: number) => { const d = Math.abs(a - b) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };

test("「圆形」摆出来是圆的：每个人离圆心一样远，都在舞台里", () => {
  for (let count = 2; count <= 15; count += 1) {
    const placed = place(ring(count));
    const r = radii(placed);
    assert.ok(Math.max(...r) / Math.min(...r) < 1.02, `${count} 人：离圆心最远 ${Math.max(...r).toFixed(1)}，最近 ${Math.min(...r).toFixed(1)}`);
    assert.ok(Math.min(...r) >= 20, `${count} 人：圆太小`);
    assert.ok(placed.every((d) => d.x >= 0 && d.x <= 100 && d.y >= 0 && d.y <= 100));
    assert.equal(new Set(placed.map((d) => `${d.x.toFixed(2)},${d.y.toFixed(2)}`)).size, count, `${count} 人：没有两个人落在同一点`);
  }
});

test("排完名字是「圆形」：和识别、换摆法认的是同一个圆", () => {
  for (let count = 5; count <= 15; count += 1) {
    const before = ring(count);
    const formation: Formation = {
      formationId: "f1", name: "队形 1 · 一排", shape: "row", videoTime: 4, dancers: before, isAIGenerated: true, isManuallyEdited: false,
    };
    assert.equal(withShapeOfDancers(formation, place(before)).name, "队形 1 · 圆形", `${count} 人`);
  }
});

test("谁在哪个方位，排完还在那个方位", () => {
  for (let count = 3; count <= 15; count += 1) {
    for (const turn of [0, 0.3, 1.1, 2.9, 4.4]) {
      const before = ring(count, turn);
      const after = place(before);
      const worst = Math.max(...before.map((d, i) => turnBetween(bearing(d.x - 45, d.y - 55), bearing(after[i].x - 50, after[i].y - 50))));
      assert.ok(worst <= Math.PI / count + 0.12, `${count} 人、转 ${turn}：有人绕了 ${(worst * 180 / Math.PI).toFixed(0)} 度`);
    }
  }
});

test("两个人：左右各一个，一样高", () => {
  const placed = place([{ id: 7, name: "7", x: 70, y: 30 }, { id: 3, name: "3", x: 20, y: 60 }]);
  assert.deepEqual(placed.map((d) => [d.id, Math.round(d.x), Math.round(d.y)]), [[7, 75, 50], [3, 25, 50]]);
});

// 2026-12-25 主人定：只选一部分人点预设时，围着这几个人原来的位置摆，不摆到舞台正中（盲审第四轮复查：
// 6 人里只选左边一列的 3 个点「圆形」，3 个人被摆到舞台中间，和没选的人挤在一起）。

const person = (id: number, x: number, y: number): FormationDancer => ({ id, name: String(id), x, y });
/** 只选了这几个人（还有别人没选）时点预设。 */
const placePart = (kind: FormationPreset, dancers: FormationDancer[]): FormationDancer[] => {
  const placed = presetPlacement(kind, dancers, false);
  return dancers.map((dancer) => ({ ...dancer, ...placed.get(dancer.id)! }));
};
const centreOf = (dancers: FormationDancer[]) => [
  dancers.reduce((sum, d) => sum + d.x, 0) / dancers.length,
  dancers.reduce((sum, d) => sum + d.y, 0) / dancers.length,
];
const near = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) < 1e-6, `${what}：${actual}，应为 ${expected}`);
const closestPair = (dancers: FormationDancer[]) => Math.min(...dancers.flatMap((a, i) => dancers.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));

/** 两列三排的 6 人方阵的左边一列，和没选的右边一列。 */
const leftColumn = [person(1, 36, 32), person(2, 36, 50), person(3, 36, 68)];
const rightColumn = [person(4, 64, 32), person(5, 64, 50), person(6, 64, 68)];

test("全选时三个预设都摆在舞台正中（和原来一样）", () => {
  const all = [person(1, 12, 30), person(2, 40, 44), person(3, 26, 61)];
  const line = presetPlacement("line", all, true);
  assert.deepEqual([1, 3, 2].map((id) => line.get(id)), [{ x: 20, y: 50 }, { x: 50, y: 50 }, { x: 80, y: 50 }]);
  const column = presetPlacement("column", all, true);
  assert.deepEqual([1, 2, 3].map((id) => column.get(id)), [{ x: 50, y: 20 }, { x: 50, y: 50 }, { x: 50, y: 80 }]);
  const [cx, cy] = centreOf(place(all));
  assert.ok(Math.abs(cx - 50) < 1 && Math.abs(cy - 50) < 13, "圆在舞台中间");
});

test("只选左边一列点「圆形」：圆围着这一列原来的位置，不跑到舞台中间和右边一列挤", () => {
  const placed = placePart("circle", leftColumn);
  const [cx, cy] = centreOf(placed);
  near(cx, 36, "圆心左右"); near(cy, 50, "圆心前后");
  const r = radii(placed);
  assert.ok(Math.max(...r) - Math.min(...r) < 1e-6, "是圆的");
  near(r[0], 18, "半径是这一列原来长度的一半");
  for (const dancer of placed) for (const other of rightColumn) {
    assert.ok(Math.hypot(dancer.x - other.x, dancer.y - other.y) >= 10 - 1e-6, `${dancer.id} 号和没选的 ${other.id} 号挨上了`);
  }
});

test("只选左边一列点「横排」：排在这一列自己的中心那一行，长度是这一列原来的长度", () => {
  const placed = placePart("line", leftColumn);
  assert.deepEqual(placed.map((d) => d.y), [50, 50, 50]);
  assert.deepEqual(placed.map((d) => d.x).sort((a, b) => a - b), [18, 36, 54]);
});

test("只选前排几个人点「竖排」：排在他们自己的中心那一列", () => {
  const placed = placePart("column", [person(1, 20, 70), person(2, 44, 70), person(3, 32, 74)]);
  assert.deepEqual(placed.map((d) => d.x), [32, 32, 32]);
  const ys = placed.map((d) => d.y).sort((a, b) => a - b);
  near(ys[1] - ys[0], 12, "间距"); near(ys[2] - ys[1], 12, "间距");
  near((ys[0] + ys[2]) / 2, (70 + 70 + 74) / 3, "中心前后");
});

test("只选一部分人：谁在左谁在右、谁在前谁在后，排完不变", () => {
  const some = [person(4, 20, 48), person(1, 50, 42), person(2, 80, 55)];
  assert.deepEqual(placePart("line", some).sort((a, b) => a.x - b.x).map((d) => d.id), [4, 1, 2]);
  assert.deepEqual(placePart("column", some).sort((a, b) => a.y - b.y).map((d) => d.id), [1, 4, 2]);
});

test("原来挤成一团的几个人：拉开到相邻两人至少隔 10 格，中心不动", () => {
  const huddle = [person(1, 60, 40), person(2, 61, 41), person(3, 59, 41), person(4, 60, 42)];
  for (const kind of ["line", "column", "circle"] as const) {
    const placed = placePart(kind, huddle);
    assert.ok(closestPair(placed) >= 10 - 1e-6, `${kind}：最近的两个人只隔 ${closestPair(placed).toFixed(1)}`);
    const [cx, cy] = centreOf(placed);
    near(cx, 60, `${kind} 中心左右`); near(cy, 41, `${kind} 中心前后`);
  }
});

test("贴着舞台边的几个人：整体往里让，没有人出舞台边 8 格以内", () => {
  const corner = [person(1, 2, 96), person(2, 4, 70), person(3, 1, 84)];
  for (const kind of ["line", "column", "circle"] as const) {
    const placed = placePart(kind, corner);
    for (const dancer of placed) {
      assert.ok(dancer.x >= 8 - 1e-6 && dancer.x <= 92 + 1e-6 && dancer.y >= 8 - 1e-6 && dancer.y <= 92 + 1e-6, `${kind}：${dancer.id} 号在 (${dancer.x.toFixed(1)}, ${dancer.y.toFixed(1)})`);
    }
  }
});

test("只选了一部分但人很多、散得很开：最多铺到离舞台边 8 格，不出舞台", () => {
  const many = Array.from({ length: 14 }, (_, i) => person(i + 1, 3 + i * 7, i % 2 ? 20 : 80));
  for (const kind of ["line", "column", "circle"] as const) {
    const placed = placePart(kind, many);
    assert.ok(placed.every((d) => d.x >= 8 - 1e-6 && d.x <= 92 + 1e-6 && d.y >= 8 - 1e-6 && d.y <= 92 + 1e-6), kind);
    assert.equal(new Set(placed.map((d) => `${d.x.toFixed(2)},${d.y.toFixed(2)}`)).size, 14, `${kind}：没有两个人落在同一点`);
  }
});
