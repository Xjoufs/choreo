import assert from "node:assert/strict";
import test from "node:test";

import { describeRows, regularizeFormation, splitIntoRows } from "../src/cv/formationShape";

const pts = (list: Array<[number, number]>) => list.map(([x, y], index) => ({ id: index + 1, x, y, name: String(index + 1) }));
const depths = (out: { points: Array<{ y: number }> }) => out.points.map((p) => p.y);

// 2026-11-11 真机第二段视频（5 人）里用户亲口给的队形；坐标是按人框底边换算的舞台位置（编号 1–5 顺序）。
const USER_TRUTH: Array<{ at: string; said: string; rows: number[]; points: Array<[number, number]> }> = [
  { at: "45 秒", said: "前二后三", rows: [2, 3], points: [[17.23, 31.78], [43.41, 31], [32.57, 49.13], [61.76, 43.91], [79.09, 36.9]] },
  { at: "138 秒", said: "2-1-2", rows: [2, 1, 2], points: [[13.07, 67.44], [79.49, 73.28], [32.12, 38.93], [58.52, 39.09], [47, 50.04]] },
  { at: "149 秒", said: "2-1-2", rows: [2, 1, 2], points: [[46.52, 62.82], [66.64, 83.09], [18.23, 42.46], [29.47, 84.04], [79.02, 40.88]] },
  { at: "166 秒", said: "一排（用户未提出异议）", rows: [5], points: [[47.23, 50.14], [56.67, 49.83], [37.7, 50.18], [26.78, 52.13], [66.79, 51.33]] },
  { at: "183 秒", said: "前三后二（用户未提出异议）", rows: [3, 2], points: [[14.3, 70.96], [82.09, 73.21], [34.67, 52.53], [63.47, 55.45], [49.36, 72.84]] },
];

for (const item of USER_TRUTH) {
  test(`${item.at}：${item.said}`, () => {
    const out = regularizeFormation(pts(item.points));
    assert.deepEqual(out.rows, item.rows);
    assert.equal(out.shape, item.rows.length === 1 ? "row" : "rows");
    assert.equal(out.label, describeRows(item.rows));
    assert.equal(new Set(depths(out)).size, item.rows.length, "同一排的人前后拉平");
    assert.deepEqual(out.points.map((p) => p.id), [1, 2, 3, 4, 5], "编号不动");
    out.points.forEach((p, index) => assert.ok(Math.abs(p.x - item.points[index][0]) < 12, "左右位置只做小幅归整"));
  });
}

test("49 秒：前三后二，其中 3 号靠旧位置顶上，不参与定形状但算进后排", () => {
  const points = pts([[24.6, 55.93], [45.31, 54.83], [36.33, 36.86], [59.95, 41.27], [71.03, 58.37]]).map((p) => ({ ...p, held: p.id === 3 }));
  const out = regularizeFormation(points, (p) => p.held);
  assert.deepEqual(out.rows, [3, 2]);
  assert.equal(out.label, "前 3 后 2");
  assert.equal(out.points[2].y, out.points[3].y);
  assert.equal(out.points[2].x, 36.33, "不确定的人左右位置不动");
});

test("labels and row splitting", () => {
  assert.equal(describeRows([5]), "一排");
  assert.equal(describeRows([2, 3]), "前 2 后 3");
  assert.equal(describeRows([2, 1, 2]), "2-1-2");
  assert.deepEqual(splitIntoRows([50, 51, 49, 50.5]).map((row) => row.length), [4]);
  // 小间隔在大间隔面前不算分排：8 不分，14 和 10 分。
  assert.deepEqual(splitIntoRows([72, 64, 50, 40, 40]).map((row) => row.length), [2, 1, 2]);
});

test("a wobbly row becomes a straight, evenly spaced row", () => {
  const out = regularizeFormation(pts([[18, 42], [33, 45], [45, 41], [61, 44], [72, 40]]));
  assert.equal(out.shape, "row");
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[18, 42.4], [31.5, 42.4], [45, 42.4], [58.5, 42.4], [72, 42.4]]);
  assert.equal(out.points[0].name, "1", "other fields are carried over");
  // 间距明显不均匀时不强行拉匀。
  const uneven = regularizeFormation(pts([[10, 50], [14, 52], [18, 49], [80, 51]]));
  assert.deepEqual(uneven.points.map((p) => p.x), [10, 14, 18, 80]);
});

test("three dancers: one in front of two is a triangle", () => {
  const out = regularizeFormation(pts([[30, 30], [52, 62], [70, 33]]));
  assert.equal(out.shape, "triangle");
  assert.equal(out.label, "三角形");
  assert.deepEqual(out.rows, [1, 2]);
  assert.equal(out.points[0].y, out.points[2].y);
});

test("everyone at a different depth: column, diagonal, V, or left alone", () => {
  const column = regularizeFormation(pts([[49, 20], [52, 41], [47, 58], [51, 80]]));
  assert.equal(column.label, "一列");
  assert.deepEqual(column.points.map((p) => [p.x, p.y]), [[49.75, 20], [49.75, 40], [49.75, 60], [49.75, 80]]);

  const diagonal = regularizeFormation(pts([[10, 20], [30, 36], [50, 49], [70, 66], [90, 80]]));
  assert.equal(diagonal.label, "斜线");
  const slopes = diagonal.points.slice(1).map((p, i) => (p.y - diagonal.points[i].y) / (p.x - diagonal.points[i].x));
  assert.ok(Math.max(...slopes) - Math.min(...slopes) < 0.01, "everyone sits on one straight line");

  assert.equal(regularizeFormation(pts([[10, 80], [30, 60], [50, 40], [69, 59], [90, 79.5]])).label, "V 字形");

  const scattered = pts([[10, 10], [80, 25], [45, 50], [15, 85], [90, 65], [50, 98]]);
  const left = regularizeFormation(scattered);
  assert.equal(left.shape, "free");
  assert.equal(left.points, scattered, "a layout that fits nothing is left exactly as it was");
});

test("two dancers, one dancer and bad numbers", () => {
  assert.equal(regularizeFormation(pts([[30, 50], [70, 53]])).label, "一排");
  assert.equal(regularizeFormation(pts([[50, 20], [52, 80]])).label, "一列");
  assert.equal(regularizeFormation(pts([[30, 20], [70, 80]])).shape, "free");
  assert.equal(regularizeFormation(pts([[50, 50]])).shape, "free");
  assert.equal(regularizeFormation(pts([[NaN, 1], [2, 3]])).shape, "free");
});

test("a held dancer is not used to decide the shape; too few sure dancers means no snapping", () => {
  const points = [
    { id: 1, x: 82, y: 62, held: false }, { id: 2, x: 30, y: 44, held: true }, { id: 3, x: 62, y: 60, held: false },
    { id: 4, x: 44, y: 61, held: false }, { id: 5, x: 8, y: 63, held: false },
  ];
  assert.deepEqual(regularizeFormation(points).rows, [4, 1], "taken at face value the stale position makes a second row");
  const out = regularizeFormation(points, (point) => point.held);
  assert.equal(out.label, "一排");
  assert.equal(new Set(out.points.map((p) => p.y)).size, 1);
  // 2026-11-13：旧位置（x=30）落在归整后那一排的某个人身上时，往旁边挪开，不再原地重叠。
  assert.ok(out.points.every((p, i) => i === 1 || Math.abs(p.x - out.points[1].x) >= 7), `held dancer at ${out.points[1].x}`);
  assert.equal(regularizeFormation(points.map((p, i) => ({ ...p, held: i > 1 })), (point) => point.held).shape, "free");
});

// ── 2026-11-12 第三次真机反馈（166 秒、5 人）：2-1-2 画出来左宽右窄；队形 4 的 2-1-2 被判成前 2 后 3 ──

test("a 2-1-2 is drawn symmetric: pairs mirrored about the centre line, the single one on it, rows evenly apart", () => {
  // 队形 3 的实际站位：前排 1、5，中间 2，后排 3、4。
  const depth = new Map([[1, 2.088], [2, 2.032], [3, 1.961], [4, 1.953], [5, 2.081]]);
  const out = regularizeFormation(pts([[26, 57], [54, 51], [44, 41], [64, 41], [79, 57]]), undefined, (p) => depth.get(p.id));
  assert.deepEqual(out.rows, [2, 1, 2]);
  const [d1, d2, d3, d4, d5] = out.points;
  const centre = d2.x;
  assert.ok(Math.abs((d1.x + d5.x) / 2 - centre) < 0.01, "front pair mirrored about the centre");
  assert.ok(Math.abs((d3.x + d4.x) / 2 - centre) < 0.01, "back pair mirrored about the centre");
  assert.equal(d1.y, d5.y);
  assert.equal(d3.y, d4.y);
  assert.ok(Math.abs((d1.y - d2.y) - (d2.y - d3.y)) < 0.01, "the three rows are evenly spaced front to back");
  assert.ok(d1.x < d3.x && d4.x < d5.x, "the front pair stays wider than the back pair");
});

test("three in a line with the middle one a little forward of both neighbours is 2-1-2, not front-2 back-3", () => {
  // 队形 4 的实际数值：3 号在 2、4 号中间，比两人都靠前一点（按人高 0.026 / 0.036）。
  const depth = new Map([[1, 2.119], [2, 2.02], [3, 2.046], [4, 2.01], [5, 2.129]]);
  const out = regularizeFormation(pts([[26.4, 54.1], [43.9, 40.7], [54.5, 46.1], [67.1, 41.5], [79.9, 58.8]]), undefined, (p) => depth.get(p.id));
  assert.deepEqual(out.rows, [2, 1, 2]);
  assert.equal(out.label, "2-1-2");
  // 靠前的是边上的人（不是中间那个）时，仍是一排三个人：第二段视频 45 秒，前 2 后 3。
  const edge = new Map([[1, 2.0], [2, 2.0], [3, 2.086], [4, 2.064], [5, 2.022]]);
  const row = regularizeFormation(pts([[17, 32], [43, 31], [33, 49], [62, 44], [79, 37]]), undefined, (p) => edge.get(p.id));
  assert.deepEqual(row.rows, [2, 3]);
});

test("a row that stands off to one side stays there; only rows near the centre line are pulled onto it", () => {
  const depth = new Map([[1, 2.1], [2, 2.1], [3, 2.0], [4, 2.0], [5, 2.0]]);
  const out = regularizeFormation(pts([[10, 60], [22, 60], [50, 40], [62, 40], [74, 40]]), undefined, (p) => depth.get(p.id));
  assert.deepEqual(out.rows, [2, 3]);
  assert.deepEqual(out.points.slice(0, 2).map((p) => p.x), [10, 22], "the front pair is far left of the others and is not dragged to the middle");
});

test("a held dancer who would land on top of someone else is moved one place aside", () => {
  // 1–4 号一排，5 号没认出来、旧位置正好在 2 号身上。
  const points = [...pts([[20, 50], [40, 50], [60, 50], [80, 50]]), { id: 5, x: 40, y: 50.5, name: "5", lost: true }];
  const out = regularizeFormation(points, (point) => (point as { lost?: boolean }).lost === true);
  const five = out.points.find((point) => point.id === 5)!;
  for (const other of out.points) {
    if (other.id !== 5) assert.ok(Math.abs(other.x - five.x) >= 7 || Math.abs(other.y - five.y) >= 7, `5 overlaps ${other.id}`);
  }
  assert.equal(new Set(out.points.map((point) => `${point.x},${point.y}`)).size, 5);
});


// ── 2026-11-29 队形准确度第 2 批：归整上限（R-12）──

test("five dancers standing staggered front-to-back are not pulled into one row: they stay a free formation", () => {
  // 按舞台前后位置分不出两排（相邻差都只有 4），但同排前后残差 RMS 5.66 超过 5.5：不是一排。
  const staggered = pts([[10, 40], [30, 52], [50, 44], [70, 56], [90, 48]]);
  const out = regularizeFormation(staggered);
  assert.equal(out.shape, "free");
  assert.equal(out.label, "自由队形");
  assert.equal(out.points, staggered, "positions are left exactly as recognised");
  // 画面里按人高归一的前后位置也分不出排时，同样退回自由队形。
  const sameDepth = new Map([[1, 2.1], [2, 2.11], [3, 2.1], [4, 2.12], [5, 2.105]]);
  assert.equal(regularizeFormation(staggered, undefined, (p) => sameDepth.get(p.id)).shape, "free");
  // 单人残差超过 8.5（RMS 4.8 <= 5.5、单人最大 9.6 > 8.5）也退回。
  assert.equal(regularizeFormation(pts([[10, 50], [30, 50], [50, 62], [70, 50], [90, 50]]), undefined, (p) => sameDepth.get(p.id)).shape, "free");
});

test("a row structure that fits but would move someone more than 10 keeps its sideways positions (no centring, no even spacing)", () => {
  // 前 2（中心 38）后 3（中心 56），整个队形中线 47：居中吸附各挪 9；后排 3 号前后残差 6 → 合起来挪 10.8，超过 10。
  const out = regularizeFormation(pts([[33, 60], [43, 60], [46, 46], [56, 40], [66, 34]]));
  assert.deepEqual(out.rows, [2, 3]);
  assert.equal(out.label, "前 2 后 3");
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[33, 60], [43, 60], [46, 40], [56, 40], [66, 40]]);
});
