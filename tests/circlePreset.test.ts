import assert from "node:assert/strict";
import test from "node:test";

import { circlePresetPlacement } from "../src/cv/formationPresets";
import { withShapeOfDancers } from "../src/cv/formationShape";
import type { Formation, FormationDancer } from "../src/types";

// 盲测第 4 轮：编辑页点「圆形」，6 个人摆出来是竖的椭圆（横 148、竖 178），队形名变成「方阵」。
// 预设自己有一套算法（横半径 25、竖半径 35，从正右起），和模板库的圆不是同一个：摆出来不圆，
// 识别和换摆法也不认它是圆。现在落到模板库的圆上，人少到模板库没有圆时用同一个半径。

const ring = (count: number, turn = 0.3, radius = 18): FormationDancer[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: String(i + 1),
    x: 45 + Math.cos(turn + i * 2 * Math.PI / count) * radius,
    y: 55 + Math.sin(turn + i * 2 * Math.PI / count) * radius,
  }));
const place = (dancers: FormationDancer[]): FormationDancer[] => {
  const placed = circlePresetPlacement(dancers);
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
