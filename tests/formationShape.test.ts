import assert from "node:assert/strict";
import test from "node:test";

import { regularizeFormation, splitIntoRows } from "../src/cv/formationShape";
import { describeRowCounts, generateTemplate } from "../src/cv/formationTemplates";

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
    assert.equal(out.label, describeRowCounts(item.rows));
    assert.equal(new Set(depths(out)).size, item.rows.length, "同一排的人前后拉平");
    assert.deepEqual(out.points.map((p) => p.id), [1, 2, 3, 4, 5], "编号不动");
    // 2026-11-30 改（原断言「左右位置只做小幅归整 < 12」是半吸附的旧规格）：完全吸附到标准模板，居中到舞台正中。
    const slots = generateTemplate(out.templateId, 5)!.map((p) => `${p.x},${p.y}`).sort();
    assert.deepEqual(out.points.map((p) => `${p.x},${p.y}`).sort(), slots, "站位就是标准模板的槽位");
    out.points.forEach((p, i) => out.points.forEach((q, j) => {
      if (item.points[i][0] - item.points[j][0] >= 5) assert.ok(p.x >= q.x, "左右顺序不翻转");
    }));
  });
}

test("49 秒：前三后二，其中 3 号靠旧位置顶上，不参与定形状但算进后排", () => {
  const points = pts([[24.6, 55.93], [45.31, 54.83], [36.33, 36.86], [59.95, 41.27], [71.03, 58.37]]).map((p) => ({ ...p, held: p.id === 3 }));
  const out = regularizeFormation(points, (p) => p.held);
  assert.deepEqual(out.rows, [3, 2]);
  assert.equal(out.label, "前 3 后 2");
  assert.equal(out.points[2].y, out.points[3].y);
  // 2026-11-30 改（原断言「不确定的人左右位置不动」）：不确定的人按低权重配准，吸附到对称的空位。
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[26, 61], [50, 61], [38, 39], [62, 39], [74, 61]]);
});

test("labels and row splitting", () => {
  assert.equal(describeRowCounts([5]), "一排");
  assert.equal(describeRowCounts([2, 3]), "前 2 后 3");
  // 审查第 2 轮 C1：2-1-2 按主人原话叫「2-1-2（前后错开）」。
  assert.equal(describeRowCounts([2, 1, 2]), "2-1-2（前后错开）");
  assert.deepEqual(splitIntoRows([50, 51, 49, 50.5]).map((row) => row.length), [4]);
  // 小间隔在大间隔面前不算分排：8 不分，14 和 10 分。
  assert.deepEqual(splitIntoRows([72, 64, 50, 40, 40]).map((row) => row.length), [2, 1, 2]);
});

test("a wobbly row becomes a straight, evenly spaced row", () => {
  const out = regularizeFormation(pts([[18, 42], [33, 45], [45, 41], [61, 44], [72, 40]]));
  assert.equal(out.shape, "row");
  // 2026-11-30 改（原来只拉平拉匀、留在原处 [[18, 42.4] …]）：标准一排，步距 17，居中到舞台正中。
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[16, 50], [33, 50], [50, 50], [67, 50], [84, 50]]);
  assert.equal(out.points[0].name, "1", "other fields are carried over");
  // 间距明显不均匀（三人挤在左边、一人在最右）不像任何标准队形：留原样、判不出。
  const uneven = regularizeFormation(pts([[10, 50], [14, 52], [18, 49], [80, 51]]));
  assert.deepEqual(uneven.points.map((p) => p.x), [10, 14, 18, 80]);
  assert.equal(uneven.shape, "free");
  assert.equal(uneven.confident, false);
});

test("three dancers: one in front of two is a triangle", () => {
  const out = regularizeFormation(pts([[30, 30], [52, 62], [70, 33]]));
  assert.equal(out.shape, "triangle");
  assert.equal(out.label, "三角形");
  assert.deepEqual(out.rows, [1, 2]);
  assert.equal(out.points[0].y, out.points[2].y);
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[36, 39], [50, 61], [64, 39]], "标准三角形，居中");
});

test("everyone at a different depth: column, diagonal, V, or left alone", () => {
  const column = regularizeFormation(pts([[49, 20], [52, 41], [47, 58], [51, 80]]));
  assert.equal(column.label, "一列");
  // 2026-11-30 改（原来 x 取平均 49.75、y 拉匀到 20–80）：标准一列在中线 x = 50，步距 16。
  assert.deepEqual(column.points.map((p) => [p.x, p.y]), [[50, 26], [50, 42], [50, 58], [50, 74]]);

  const diagonal = regularizeFormation(pts([[10, 20], [30, 36], [50, 49], [70, 66], [90, 80]]));
  assert.equal(diagonal.label, "斜线");
  const slopes = diagonal.points.slice(1).map((p, i) => (p.y - diagonal.points[i].y) / (p.x - diagonal.points[i].x));
  assert.ok(Math.max(...slopes) - Math.min(...slopes) < 0.01, "everyone sits on one straight line");

  assert.equal(regularizeFormation(pts([[10, 80], [30, 60], [50, 40], [69, 59], [90, 79.5]])).label, "倒 V 字形", "尖朝后台：图上是倒着的 V");
  assert.equal(regularizeFormation(pts([[10, 20], [30, 40], [50, 60], [69, 41], [90, 20.5]])).label, "V 字形", "尖朝观众：图上就是 V");

  const scattered = pts([[10, 10], [80, 25], [45, 50], [15, 85], [90, 65], [50, 98]]);
  const left = regularizeFormation(scattered);
  assert.equal(left.shape, "free");
  assert.equal(left.confident, false);
  assert.equal(left.points, scattered, "a layout that fits nothing is left exactly as it was");
});

test("two dancers, one dancer and bad numbers", () => {
  assert.equal(regularizeFormation(pts([[30, 50], [70, 53]])).label, "一排");
  assert.equal(regularizeFormation(pts([[50, 20], [52, 80]])).label, "一列");
  assert.equal(regularizeFormation(pts([[30, 20], [70, 80]])).shape, "free");
  assert.equal(regularizeFormation(pts([[50, 50]])).shape, "free");
  assert.equal(regularizeFormation(pts([[NaN, 1], [2, 3]])).shape, "free");
});

test("a held dancer barely counts when deciding the shape; few sure dancers no longer means no snapping", () => {
  const points = [
    { id: 1, x: 82, y: 62, held: false }, { id: 2, x: 30, y: 44, held: true }, { id: 3, x: 62, y: 60, held: false },
    { id: 4, x: 44, y: 61, held: false }, { id: 5, x: 8, y: 63, held: false },
  ];
  // 2026-11-30 删（原断言「按表面位置分出 [4, 1]」测的是旧分排器的结果，新引擎下不再成立；分排器本身见 rowStructureOf 的测试）。
  const out = regularizeFormation(points, (point) => point.held);
  assert.equal(out.label, "一排");
  assert.equal(new Set(out.points.map((p) => p.y)).size, 1);
  // 2026-11-13：旧位置（x=30）落在归整后那一排的某个人身上时，往旁边挪开，不再原地重叠。
  assert.ok(out.points.every((p, i) => i === 1 || Math.abs(p.x - out.points[1].x) >= 7), `held dancer at ${out.points[1].x}`);
  // 2026-11-30 改（原断言：有把握的人太少就整段不归整 → free）：主人要求不再因为人少整段放弃，低权重照样吸附。
  assert.equal(regularizeFormation(points.map((p) => ({ ...p, held: p.id !== 1 && p.id !== 3 })), (point) => point.held).shape, "row");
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
  // 2026-12-14 D2 改：2-1-2 改为前后错开（本例前排宽 53、后排宽 20，命中前宽后窄 rows-2-1-2-outer），前后两对各自对称且错开在五列上。
  assert.equal(out.templateId, "rows-2-1-2-outer");
  assert.equal(d1.x, 26);
  assert.equal(d5.x, 74);
  assert.equal(d3.x, 38);
  assert.equal(d4.x, 62);
  assert.equal(centre, 50);
});

// 2026-12-02 改（原断言把后排中间略靠前 0.026 / 主排间距 0.109 ≈ 24% 也拆成 2-1-2）：
// 第 3 步返工 1 规格收紧为「2-1-2 要求中间那人明显突出（≥ 0.45 × 主排间距），不是略靠前」，
// 避免前 2 后 3 / 前 3 后 2 轻微前后起伏被拆成三排；明显突出时仍判 2-1-2，边上的人靠前仍是一排三个人。
test("three in a line: slight middle protrusion stays front-2 back-3, clear protrusion is 2-1-2, edge forward stays front-2 back-3", () => {
  // 队形 4 实际数值：3 号仅比 2/4 靠前 0.026（占主排间距 0.109 的 24%），按新规格保持前 2 后 3。
  const slightDepth = new Map([[1, 2.119], [2, 2.02], [3, 2.046], [4, 2.01], [5, 2.129]]);
  const slight = regularizeFormation(pts([[26.4, 54.1], [43.9, 40.7], [54.5, 46.1], [67.1, 41.5], [79.9, 58.8]]), undefined, (p) => slightDepth.get(p.id));
  assert.deepEqual(slight.rows, [2, 3]);
  assert.equal(slight.label, "前 2 后 3");
  // 3 号明显突出（比 2/4 靠前 0.056，占主排间距 0.109 的 51%）：拆成 2-1-2。
  const clearDepth = new Map([[1, 2.119], [2, 2.02], [3, 2.076], [4, 2.01], [5, 2.129]]);
  const clear = regularizeFormation(pts([[26.4, 54.1], [43.9, 40.7], [54.5, 49.5], [67.1, 41.5], [79.9, 58.8]]), undefined, (p) => clearDepth.get(p.id));
  assert.deepEqual(clear.rows, [2, 1, 2]);
  assert.equal(clear.label, "2-1-2（前后错开）");
  // 靠前的是边上的人（不是中间那个）时，仍是一排三个人：第二段视频 45 秒，前 2 后 3。
  const edge = new Map([[1, 2.0], [2, 2.0], [3, 2.086], [4, 2.064], [5, 2.022]]);
  const row = regularizeFormation(pts([[17, 32], [43, 31], [33, 49], [62, 44], [79, 37]]), undefined, (p) => edge.get(p.id));
  assert.deepEqual(row.rows, [2, 3]);
});

// 2026-11-30 改（原测试「偏在一边的排留在原处，不拉到中线」，断言 rows = [2, 3]）：主人拍板居中、对称；
// 前排两人整体偏在后排左边很远（分团）不像标准的前 2 后 3，判不出时保持原样、标待确认。
test("a pair standing far off to one side of the others is not a standard front-2 back-3: left as recognised", () => {
  const depth = new Map([[1, 2.1], [2, 2.1], [3, 2.0], [4, 2.0], [5, 2.0]]);
  const out = regularizeFormation(pts([[10, 60], [22, 60], [50, 40], [62, 40], [74, 40]]), undefined, (p) => depth.get(p.id));
  assert.equal(out.confident, false);
  assert.equal(out.shape, "free");
  assert.deepEqual(out.points.slice(0, 2).map((p) => p.x), [10, 22], "the front pair is far left of the others and is not dragged to the middle");
});

test("a held dancer who would land on top of someone else is moved one place aside", () => {
  // 1–4 号一排，5 号没认出来、旧位置正好在 2 号身上。
  const points = [...pts([[20, 50], [40, 50], [60, 50], [80, 50]]), { id: 5, x: 40, y: 50.5, name: "5", lost: true }];
  const out = regularizeFormation(points, (point) => (point as { lost?: boolean }).lost === true);
  assert.equal(out.shape, "row");
  const five = out.points.find((point) => point.id === 5)!;
  for (const other of out.points) {
    if (other.id !== 5) assert.ok(Math.abs(other.x - five.x) >= 7 || Math.abs(other.y - five.y) >= 7, `5 overlaps ${other.id}`);
  }
  assert.equal(new Set(out.points.map((point) => `${point.x},${point.y}`)).size, 5);
});


// ── 2026-11-29 队形准确度第 2 批：归整上限（R-12）──

// 2026-11-30 改（原两条 R-12 测试：「同排前后残差 RMS > 5.5 / 单人 > 8.5 退回自由队形」「位移 > 10 取消居中等距」
// 是半吸附的闸门）。新规格偏积极：横向铺开、前后起伏不大的 5 人按一排吸附；一个人明显靠前时不压成一排；
// 斜着站的前 2 后 3 也吸附成居中、左右顺序不变的标准队形。真正不像任何模板的才留自由队形（scattered / uneven / 分团）。
test("five dancers spread across the stage with small front-back wobble snap to a row (aggressive snapping)", () => {
  const out = regularizeFormation(pts([[10, 40], [30, 52], [50, 44], [70, 56], [90, 48]]));
  assert.equal(out.shape, "row");
  assert.deepEqual(out.points.map((p) => [p.x, p.y]), [[16, 50], [33, 50], [50, 50], [67, 50], [84, 50]]);
  const sameDepth = new Map([[1, 2.1], [2, 2.1], [3, 2.1], [4, 2.12], [5, 2.105]]);
  const forward = regularizeFormation(pts([[10, 50], [30, 50], [50, 62], [70, 50], [90, 50]]), undefined, (p) => sameDepth.get(p.id));
  if (forward.shape !== "free") assert.ok(forward.points[2].y >= forward.points[0].y, "the forward dancer is never put behind");
});

test("a slanted front-2 back-3 is snapped to a standard shape centred on the stage, left-right order kept", () => {
  const raw = [33, 43, 46, 56, 66];
  const out = regularizeFormation(pts([[33, 60], [43, 60], [46, 46], [56, 40], [66, 34]]));
  assert.notEqual(out.shape, "free");
  const xs = out.points.map((p) => p.x);
  assert.ok(Math.abs(Math.max(...xs) + Math.min(...xs) - 100) < 0.01, "centred left-right");
  for (let i = 0; i < 5; i += 1) for (let j = 0; j < 5; j += 1) {
    if (raw[i] - raw[j] >= 5) assert.ok(xs[i] >= xs[j], "left-right order kept");
  }
});
