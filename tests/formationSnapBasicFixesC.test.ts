/**
 * 基础修复派活单 C（修吸附两头出错，.workflow/basic-fixes/30-backend-order-c.md）的行为测试。每条对应一处改动，撤掉改动会失败：
 * - C-1 全员蹲 / 坐 / 趴地时按人高归一深度的分母改用站立身高（crouchedStandingHeight）；
 * - C-2 一排模板的同排前后差硬拒也看扣掉整排倾斜以后的差（两者取小）；
 * - C-3 前后几乎没有纵深时 V 字 / 倒 V / 斜线 / 弧线不要（flatDepthOf / flatDepth）；
 * - C-4 方阵梯形收到 ±0.3，前 2 后 2 的梯形另出 rows-2-2-outer / inner；
 * - C-5 7 人常见多排（1-4-2、2-1-4 …，人数差大的多扣复杂度）和 3-2-2 后两排错开版；
 * - C-6 放宽判定时单人最大偏差也用校正后的残差（judgedMax）；
 * - C-7 迟滞配准时备选结构里的多排也算排结构已确认（confirmVariants）；
 * - 过吸：前后来自深度时，分排器没确认的排要隔开最小排距（minRowGap）。
 * 真实数据用的是全视频评测里逐张导出的站位（work-c/dump0，tools/pose-eval/shape_dump.ts），只用来固定机理，阈值不是按这几张调的。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEPTH_TO_STAGE, flatDepthOf, FLAT_DEPTH_RATIO, regularizeFormation, type ShapePoint,
} from "../src/cv/formationShape";
import {
  generateTemplate, matchTemplate, MAX_PEOPLE_ROW_JUMP, siblingTemplateId, templateInfo, templateLibrary, templateVariantLabel,
} from "../src/cv/formationTemplates";
import { referenceHeights } from "../src/cv/groupLayout";
import { crouchedStandingHeight, relativeDepths } from "../src/cv/holdSegmentation";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { scatter, seededRandom } from "../tools/replay/templateSynthetic";

/** 一张卡的输入：[编号, 舞台 x, 舞台 y, 按人高归一深度, 地面远近, 权重]。 */
type CardRow = [number, number, number, number | null, number | null, number];

function regularizeCard(rows: CardRow[]) {
  const points: ShapePoint[] = rows.map(([id, x, y]) => ({ id, x, y }));
  const byId = new Map(rows.map((row) => [row[0], row]));
  return regularizeFormation(points, undefined,
    (point) => byId.get(point.id)![3] ?? undefined,
    (point) => byId.get(point.id)![4] ?? undefined,
    { weight: (point) => byId.get(point.id)![5] });
}

// ── C-1：蹲地分母 ──

function frameOf(timestamp: number, people: Array<{ id: number; x: number; bottom: number; h: number }>): NativePoseFrameDetection {
  return {
    timestamp,
    imageSize: { width: 1920, height: 1080 },
    needsReview: false,
    persons: people.map((p) => ({
      trackId: `dancer-${p.id}`,
      targetDancerId: p.id,
      trackingState: "tracked",
      confidence: 0.98,
      identityConfidence: 1,
      bbox: { x1: p.x - 60, y1: p.bottom - p.h, x2: p.x + 60, y2: p.bottom },
      footPoint: { x: p.x, y: p.bottom },
      keypoints: [],
      needsReview: false,
    })),
  };
}

test("C-1 全员趴地时深度分母用站立身高：两人框底差 20 像素，站着时人高 400 是 0.05，趴下框高 200 仍是 0.05（原来 0.10）", () => {
  // 0–4 秒站着（框高 400），5–9 秒全员趴地（框高 200）。两人框底一直差 20 像素。
  const frames = Array.from({ length: 10 }, (_, t) => {
    const h = t < 5 ? 400 : 200;
    return frameOf(t, [{ id: 1, x: 600, bottom: 900, h }, { id: 2, x: 1200, bottom: 920, h }]);
  });
  const tall = referenceHeights(frames);
  const crouchTs = [6, 7, 8];
  const standTs = [1, 2, 3];
  const gap = (depths: Map<number, number>) => depths.get(2)! - depths.get(1)!;
  assert.ok(Math.abs(gap(relativeDepths(frames, standTs, tall)) - 0.05) < 1e-9, "站着不变");
  assert.equal(crouchedStandingHeight(frames, standTs, tall), undefined, "站着时不换分母");
  assert.equal(crouchedStandingHeight(frames, crouchTs, tall), 400);
  assert.ok(Math.abs(gap(relativeDepths(frames, crouchTs, tall)) - 0.05) < 1e-9, `趴地：${gap(relativeDepths(frames, crouchTs, tall))}`);
  assert.ok(Math.abs(gap(relativeDepths(frames, crouchTs)) - 0.1) < 1e-9, "不给站立身高时照旧按框高（对照）");
});

// ── C-2：一排扣倾斜再判同排前后差 ──

test("C-2 一排整体斜着站（两头前后差 12 格 = 硬拒门槛）：扣掉倾斜后在一条线上，仍是一排", () => {
  const xs = [20, 35, 50, 65, 80];
  const points = xs.map((x) => ({ x, y: 50 + 0.2 * (x - 50) }));
  const match = matchTemplate(points, { rowPriors: [[5]], sameRowDepthLimit: 12, lenientDepthJudgment: true });
  assert.equal(match.templateId, "row-5");
  assert.equal(match.confident, true);
  assert.ok(!match.ranking.find((candidate) => candidate.templateId === "row-5")?.rejected);
});

// ── C-3：V 字 / 斜线 / 弧线的最小纵深 ──

test("C-3 flatDepthOf：舞台前后 ÷ 左右 < 0.25 且实际纵深 < 0.6 人高才算扁；左右铺得很开但前后实际差得多的不算", () => {
  const points: ShapePoint[] = [1, 2, 3, 4].map((id) => ({ id, x: 0, y: 0 }));
  const coords = [{ x: 30, y: 50 }, { x: 40, y: 51 }, { x: 50, y: 52 }, { x: 60, y: 53 }];
  const weights = [1, 1, 1, 1];
  const ground = (spread: number) => (point: ShapePoint) => (point.id - 1) * spread;
  assert.ok(3 / 30 < FLAT_DEPTH_RATIO);
  assert.equal(flatDepthOf(points, coords, weights, undefined, ground(0.05)), true, "左右 30、前后 3、纵深 0.15 人高");
  assert.equal(flatDepthOf(points, coords, weights, undefined, ground(0.3)), false, "纵深 0.9 人高：远机位的真浅 V / 斜线不误伤");
  assert.equal(flatDepthOf(points, coords, weights, (point) => (point.id - 1) * 0.01, undefined), true, "没有地面远近时看像素深度（跨度 0.03）");
  const deep = [{ x: 30, y: 40 }, { x: 40, y: 45 }, { x: 50, y: 50 }, { x: 60, y: 55 }];
  assert.equal(flatDepthOf(points, deep, weights, undefined, ground(0.05)), false, "前后 ÷ 左右 0.5");
  assert.equal(flatDepthOf(points, coords, [1, 1, 0.25, 0.25], undefined, ground(0.05)), false, "有把握的人不到 3 个不判");
});

test("C-3 真实数据 aespa 111.7 秒：一字横排（地面坐标前后 ÷ 左右 0.14、纵深 0.13 人高）不再被吸成 45° 斜线", () => {
  const card: CardRow[] = [
    [1, 34.58, 49.77, 1.4825, -2.5404, 1], [2, 56.07, 52.33, 1.5321, -2.4084, 1],
    [3, 49.63, 52.73, 1.5218, -2.4348, 1], [4, 41.56, 50.47, 1.4925, -2.5127, 1],
  ];
  const out = regularizeCard(card);
  assert.ok(!out.templateId.startsWith("diagonal"), `得到 ${out.templateId}`);
  assert.notEqual(out.shape, "v");
});

test("C-3 matchTemplate flatDepth：一横排里有人稍前稍后时 V 字、斜线、弧线一律 rejected = depth，一排照常", () => {
  const points = [{ x: 10, y: 52 }, { x: 25, y: 50 }, { x: 40, y: 48 }, { x: 55, y: 48 }, { x: 70, y: 50 }, { x: 85, y: 52 }];
  const match = matchTemplate(points, { flatDepth: true });
  const all = matchTemplate(points, { flatDepth: true, templateIds: ["v-6", "diagonal-l-6", "arc-6", "row-6"] });
  for (const candidate of all.ranking) {
    if (candidate.templateId === "row-6") assert.notEqual(candidate.rejected, "depth");
    else assert.equal(candidate.rejected, "depth", candidate.templateId);
  }
  assert.ok(!["v", "inverted-v", "diagonal", "arc"].includes(templateInfo(match.templateId, 6)?.shape ?? "free"));
});

// ── C-4：方阵梯形收紧、前 2 后 2 梯形 ──

test("C-4 真实数据 aespa 62.8 秒：后排宽是前排 2.5 倍的 4 人叫「前 2 后 2（前窄后宽）」，不叫方阵；正方形仍是方阵", () => {
  const card: CardRow[] = [
    [1, 66.83, 50.32, 1.3535, -2.6029, 0.6], [2, 48.75, 55.76, 1.4966, -2.2151, 1],
    [3, 40.07, 49.72, 1.3571, -2.5912, 0.6], [4, 59.54, 55.65, 1.4804, -2.2529, 1],
  ];
  const out = regularizeCard(card);
  assert.equal(out.templateId, "rows-2-2-inner");
  assert.equal(out.label, "前 2 后 2");
  assert.equal(templateVariantLabel("rows-2-2-inner"), "前窄后宽");
  assert.equal(siblingTemplateId("rows-2-2-inner"), "rows-2-2-outer");
  const square = matchTemplate([{ x: 30, y: 70 }, { x: 70, y: 70 }, { x: 30, y: 30 }, { x: 70, y: 30 }]);
  assert.equal(square.templateId, "grid-2x2");
  // 梯形 k 网格：方阵 ±0.3，所以明显的梯形（前 40、后 100 宽）方阵配不上。
  const trapezoid = matchTemplate([{ x: 40, y: 70 }, { x: 60, y: 70 }, { x: 20, y: 30 }, { x: 80, y: 30 }], { templateIds: ["grid-2x2"] });
  assert.ok(Math.abs(trapezoid.ranking[0].taper) <= 0.3 + 1e-9);
  assert.deepEqual(generateTemplate("rows-2-2-outer", 4)!.map((p) => [p.x, p.y]), [[26, 61], [74, 61], [38, 39], [62, 39]]);
});

// ── C-5：7 人常见多排、复杂度分级、3-2-2 错开 ──

test("C-5 模板库：7 人有 1-4-2、2-1-4、4-1-2、2-4-1 和 3-2-2 / 2-2-3 错开版；人数差大的多扣复杂度；8 人以上、人数差 4 不放", () => {
  const seven = new Set(templateLibrary(7));
  for (const id of ["rows-1-4-2", "rows-2-1-4", "rows-4-1-2", "rows-2-4-1", "rows-3-2-2-stagger-l", "rows-3-2-2-stagger-r", "rows-2-2-3-stagger-l"]) {
    assert.ok(seven.has(id), id);
  }
  // 窄排 + 两宽排（1-3-3）不出错开版；连着两排 1 人照旧不出。
  assert.ok(!seven.has("rows-1-3-3-stagger-l"));
  assert.ok(!seven.has("rows-1-1-5"));
  assert.ok(!new Set(templateLibrary(MAX_PEOPLE_ROW_JUMP + 3)).has("rows-1-4-5"));
  assert.ok(!new Set(templateLibrary(MAX_PEOPLE_ROW_JUMP + 1)).has("rows-1-2-5"), "8 人不放（加一人后的 2-2-5 没有）");
  assert.ok(!seven.has("rows-1-5-1"), "人数差 4 不放（加一人后的 2-5-1 没有）");
  assert.equal(templateInfo("rows-1-4-2", 7)!.label, "1-4-2");
  assert.ok(Math.abs(templateInfo("rows-1-4-2", 7)!.complexity - 0.07) < 1e-9, "三排 0.04 + 人数差 3 多扣 0.03");
  assert.ok(Math.abs(templateInfo("rows-3-2-2", 7)!.complexity - 0.04) < 1e-9);
  // 3-2-2 错开版：前排 3 人不动，后两排各挪 1/4 步、方向相反；叫「中排偏左」。
  const plain = generateTemplate("rows-3-2-2", 7)!;
  const staggered = generateTemplate("rows-3-2-2-stagger-l", 7)!;
  assert.deepEqual(staggered.slice(0, 3), plain.slice(0, 3));
  assert.ok(staggered[3].x < plain[3].x && staggered[5].x > plain[5].x);
  assert.equal(templateVariantLabel("rows-3-2-2-stagger-l"), "中排偏左");
  assert.equal(templateVariantLabel("rows-2-2-3-stagger-r"), "前排偏右");
  assert.equal(siblingTemplateId("rows-3-2-2-stagger-l"), "rows-3-2-2-stagger-r");
});

test("C-5 真实数据 shootingstar 67.9 秒：分排器分出 1-4-2，现在吸成 1-4-2（原来模板库没有，只给自由队形）", () => {
  const card: CardRow[] = [
    [1, 56.47, 23.94, 2.0043, -4.865, 0.6], [2, 38.59, 42.63, 2.1241, -3.8942, 1], [3, 62.61, 45.88, 2.1448, -3.7643, 1],
    [4, 72.8, 35.46, 2.0922, -4.1129, 1], [5, 30.68, 40.12, 2.0915, -4.1179, 1], [6, 50.31, 49.27, 2.1931, -3.4926, 1],
    [7, 45.66, 31.15, 2.0222, -4.6909, 0.6],
  ];
  const out = regularizeCard(card);
  assert.equal(out.templateId, "rows-1-4-2");
  assert.equal(out.confident, true);
});

// ── C-6：单人最大偏差用校正后的残差 ──

test("C-6 真实数据 shootingstar 152.6 秒前 3 后 4：同排扣半个排距后单人最大偏差不到 0.2，不再整张掉回自由队形", () => {
  // 送进 matchTemplate 的配准坐标（前后已按人高深度换算）和分排器给的主结构 / 备选结构、同排硬拒门槛，取自全视频评测。
  const points = [[45.31, 46.77], [58.91, 80.36], [53.97, 43.89], [70.98, 46.69], [39.48, 89.31], [29.36, 45.04], [49.74, 70.4]]
    .map(([x, y]) => ({ x, y }));
  const match = matchTemplate(points, {
    weights: [0.6, 1, 0.6, 1, 1, 0.6, 1], rowPriors: [[3, 4]], rowVariants: [[7]], sameRowDepthLimit: 20.66, lenientDepthJudgment: true,
  });
  assert.deepEqual(templateInfo(match.templateId, 7)!.rows, [3, 4]);
  assert.ok(match.max > 0.2, `原始单人最大偏差 ${match.max}`);
  assert.equal(match.confident, true);
});

// ── C-7：迟滞配准时备选结构也算确认 ──

test("C-7 迟滞配准（confirmVariants）：前后被压得很扁的两排在备选结构里，纵横比下限放到 0.08，配准不再被夹在 0.4", () => {
  // 前 3 后 3 错开，前后只差 3 格（左右 60 格）：纵横比 ≈ 0.14，低于没确认时的下限 0.4。
  const points = [{ x: 20, y: 51.5 }, { x: 44, y: 51.5 }, { x: 68, y: 51.5 }, { x: 32, y: 48.5 }, { x: 56, y: 48.5 }, { x: 80, y: 48.5 }];
  const base = { rowPriors: [] as number[][], rowVariants: [[6], [3, 3]], lenientDepthJudgment: true, templateIds: ["rows-3-3-stagger-l"] };
  const without = matchTemplate(points, base).ranking[0];
  const withVariants = matchTemplate(points, { ...base, confirmVariants: true }).ranking[0];
  assert.ok(without.aspect >= 0.4 - 1e-9, `不放宽时纵横比夹在 0.4：${without.aspect}`);
  assert.ok(withVariants.aspect < 0.2, `纵横比 ${withVariants.aspect}`);
  assert.ok(withVariants.rms < 0.01 && without.rms > 0.03, `${withVariants.rms} / ${without.rms}`);
});

// ── 过吸：分排器没确认的排要隔开最小排距 ──

test("过吸 真实数据 aespa 70.7 秒：一横排前后只差 0.025 人高、分排器给一排，不再被吸成前 2 后 2", () => {
  const card: CardRow[] = [
    [1, 60.98, 58.83, 1.3385, -2.0829, 1], [2, 49.24, 58.22, 1.3501, -2.0557, 1],
    [3, 42.78, 57.26, 1.3151, -2.1398, 1], [4, 54.5, 56.96, 1.3227, -2.121, 1],
  ];
  const out = regularizeCard(card);
  assert.ok(!out.templateId.startsWith("rows-2-2"), `得到 ${out.templateId}`);
  // matchTemplate 层：同样的点不给 minRowGap 时前 2 后 2 能配上（对照），给了就 rejected = rows。
  const depthPoints = card.map(([, x, , rel]) => ({ x, y: 57.8 + (rel! - 1.3316) * DEPTH_TO_STAGE }));
  const ids = ["rows-2-2-stagger-l", "rows-2-2-stagger-r"];
  const loose = matchTemplate(depthPoints, { rowPriors: [[4]], templateIds: ids });
  const guarded = matchTemplate(depthPoints, { rowPriors: [[4]], templateIds: ids, minRowGap: 6.5 });
  assert.equal(loose.confident, true);
  assert.equal(guarded.confident, false);
  assert.ok(guarded.ranking.every((candidate) => candidate.rejected === "rows"));
});

// ── 散点误吸：前后来自深度（放宽判定）这条路 ──

test("散点（4–15 人）走「前后来自深度、放宽判定」这条路时误吸 ≤ 8%（B 后 7.1%，本单 7.6%；无条件放宽曾到 15.8%）", () => {
  const random = seededRandom(20261216);
  let falseSnap = 0;
  let total = 0;
  for (let n = 4; n <= 15; n += 1) {
    for (let k = 0; k < 48; k += 1) {
      const points = scatter(n, random).map((p, i) => ({ id: i + 1, x: p.x, y: p.y }));
      total += 1;
      const out = regularizeFormation(points, undefined, (point) => point.y / DEPTH_TO_STAGE, (point) => point.y / 20);
      if (out.confident) falseSnap += 1;
    }
  }
  assert.ok(falseSnap / total <= 0.08, `误吸 ${(100 * falseSnap / total).toFixed(1)}%（${falseSnap}/${total}）`);
});

test("候选多排的实测排距只在补救时放宽同排深差，并封顶", () => {
  const layout = (offset: number) => [
    { x: 20, y: 68 }, { x: 50, y: 68 + offset }, { x: 80, y: 68 },
    { x: 30, y: 45 }, { x: 70, y: 45 },
  ];
  const opts = { templateIds: ["rows-3-2"], rowPriors: [[3, 2]], lenientDepthJudgment: true, sameRowDepthLimit: 12 };
  assert.equal(matchTemplate(layout(14), opts).confident, false);
  assert.equal(matchTemplate(layout(14), { ...opts, measuredGapRescue: true }).confident, true);
  assert.equal(matchTemplate(layout(20), { ...opts, measuredGapRescue: true }).confident, false);
});

test("平扁且分排器确认一排时可容纳脚点测深噪声", () => {
  const points = [20, 30, 40, 50].map((x, i) => ({ x, y: 50 + [0, 5, -5, 0][i] }));
  const opts = { templateIds: ["row-4"], rowPriors: [[4]], lenientDepthJudgment: true,
    minRowGap: 6.5, primarySingleRow: true, flatDepth: true, candidateDepthRescue: true };
  const withBand = matchTemplate(points, opts).judgedRms;
  assert.ok(withBand < matchTemplate(points, { ...opts, flatDepth: false }).judgedRms);
  assert.ok(withBand < matchTemplate(points, { ...opts, primarySingleRow: false }).judgedRms);
});

test("主分排为一排时，浅多排备选必须达到完整的排距", () => {
  const pts = [{ x: 20, y: 53 }, { x: 44, y: 53 }, { x: 68, y: 53 },
    { x: 32, y: 48 }, { x: 56, y: 48 }, { x: 80, y: 48 }];
  const opts = { templateIds: ["rows-3-3-stagger-l"], rowVariants: [[3, 3]],
    confirmVariants: true, minRowGap: 6.5 };
  assert.equal(matchTemplate(pts, opts).confident, true);
  assert.equal(matchTemplate(pts, { ...opts, primarySingleRow: true }).confident, false);
});
