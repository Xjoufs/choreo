import assert from "node:assert/strict";
import test from "node:test";

import {
  describeRowCounts, generateTemplate, hungarian, LEGACY_TWO_ONE_TWO_LABEL, matchTemplate, snapToTemplate, templateInfo, templateLibrary,
  templateVariantLabel,
  TWO_ONE_TWO_LABEL,
} from "../src/cv/formationTemplates";
import { regularizeFormation, shapeLabelOf, withShapeOfDancers } from "../src/cv/formationShape";
import { displayFormationName, displayShapeLabel } from "../src/text/displayNames";
import { setTxLocale } from "../src/i18n/tx";
import type { Formation } from "../src/types/formation";
import { noisyTemplate, representativeTemplates, sameGeometry, scatter, seededRandom } from "../tools/replay/templateSynthetic";

test("原片横向散开时，一列不能靠纵深放大挤进候选", () => {
  const points = generateTemplate("column-5", 5)!;
  const options = { templateIds: ["column-5"] };
  assert.equal(matchTemplate(points, options).templateId, "column-5");
  assert.equal(matchTemplate(points, { ...options, rejectColumn: true }).templateId, "free");
});

const sorted = (points: Array<{ x: number; y: number }>) => [...points].sort((a, b) => b.y - a.y || a.x - b.x).map((p) => [p.x, p.y]);

test("规格：前 3 后 2 前排 26 / 50 / 74、后排 38 / 62 正好在前排空隙；两排 y = 61 / 39", () => {
  assert.deepEqual(sorted(generateTemplate("rows-3-2", 5)!), [[26, 61], [50, 61], [74, 61], [38, 39], [62, 39]]);
  // D2：2-1-2 改为前后错开（outer 前宽后窄 / inner 前窄后宽），旧编号 rows-2-1-2 兼容按 outer 画。
  assert.deepEqual(sorted(generateTemplate("rows-2-1-2-outer", 5)!), [[26, 68], [74, 68], [50, 50], [38, 32], [62, 32]]);
  assert.deepEqual(sorted(generateTemplate("rows-2-1-2-inner", 5)!), [[38, 68], [62, 68], [50, 50], [26, 32], [74, 32]]);
  assert.deepEqual(sorted(generateTemplate("rows-2-1-2", 5)!), [[26, 68], [74, 68], [50, 50], [38, 32], [62, 32]]);
  // 一排：5 人步距 17；≥6 人铺满 [8, 92]。
  assert.deepEqual(generateTemplate("row-5", 5)!.map((p) => p.x), [16, 33, 50, 67, 84]);
  const fifteen = generateTemplate("row-15", 15)!.map((p) => p.x);
  assert.equal(fifteen[0], 8);
  assert.equal(fifteen[14], 92);
  // 3 排排距 18、4 排 15。
  assert.deepEqual([...new Set(generateTemplate("rows-2-3-2", 7)!.map((p) => p.y))].sort((a, b) => b - a), [68, 50, 32]);
  assert.deepEqual([...new Set(generateTemplate("grid-3x4", 12)!.map((p) => p.y))].sort((a, b) => b - a), [72.5, 57.5, 42.5, 27.5]);
  // 方阵对齐，交错错开 1/4 步。
  const grid = generateTemplate("grid-3x2", 6)!;
  assert.deepEqual([...new Set(grid.map((p) => p.x))].sort((a, b) => a - b), [26, 50, 74]);
  const stagger = generateTemplate("rows-3-3-stagger-l", 6)!;
  assert.equal(new Set(stagger.map((p) => p.x)).size, 6);
  assert.equal(generateTemplate("rows-3-2", 4), null, "人数对不上");
  assert.equal(generateTemplate("nonsense-5", 5), null);
});

test("模板库 2–15 人：每个模板都在舞台里、居中、左右对称（斜线中心对称、交错两种互为镜像），没有两人重叠", () => {
  for (let n = 2; n <= 15; n += 1) {
    const ids = templateLibrary(n);
    assert.ok(ids.length >= 2, `n=${n}`);
    for (const id of ids) {
      const points = generateTemplate(id, n);
      assert.ok(points && points.length === n, `${id}`);
      const info = templateInfo(id, n)!;
      assert.equal(info.rows.reduce((sum, value) => sum + value, 0), n, `${id} rows`);
      for (const p of points!) assert.ok(p.x >= 5 && p.x <= 95 && p.y >= 5 && p.y <= 95, `${id} 在舞台里 ${p.x},${p.y}`);
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          assert.ok(Math.hypot(points![i].x - points![j].x, points![i].y - points![j].y) >= 5, `${id} 两人重叠`);
        }
      }
      const xs = points!.map((p) => p.x);
      const ys = points!.map((p) => p.y);
      assert.ok(Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - 50) < 0.011, `${id} 左右居中`);
      assert.ok(Math.abs((Math.max(...ys) + Math.min(...ys)) / 2 - 50) < 0.011, `${id} 前后居中`);
      const key = (list: Array<{ x: number; y: number }>) => list.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).sort().join(";");
      if (id.startsWith("diagonal")) {
        assert.equal(key(points!.map((p) => ({ x: 100 - p.x, y: 100 - p.y }))), key(points!), `${id} 中心对称`);
      } else if (id.includes("-stagger-")) {
        const other = generateTemplate(id.endsWith("-l") ? id.replace(/-l$/, "-r") : id.replace(/-r$/, "-l"), n)!;
        assert.equal(key(points!.map((p) => ({ x: 100 - p.x, y: p.y }))), key(other), `${id} 与另一方向互为镜像`);
      } else {
        assert.equal(key(points!.map((p) => ({ x: 100 - p.x, y: p.y }))), key(points!), `${id} 左右对称`);
      }
    }
  }
});

test("匈牙利算法给出最小代价配对", () => {
  assert.deepEqual(hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]]), [1, 0, 2]);
  assert.deepEqual(hungarian([[1]]), [0]);
});

test("配对每轮重置候选距离和访问状态，重复代价仍按原顺序择位", () => {
  // 多人反复竞争同样的列。最后一行的零代价位置已占满，需要重新分配。
  const cost = Array.from({ length: 15 }, (_, i) =>
    Array.from({ length: 15 }, (_, j) => Math.abs((i * 7 + 1) % 4 - j % 4)));
  const original = cost.map(row => row.slice());
  const expected = [1, 0, 3, 2, 5, 4, 7, 6, 9, 8, 11, 10, 13, 12, 14];
  assert.deepEqual(hungarian(cost), expected);
  assert.deepEqual(hungarian(cost.map(row => row.slice().reverse())), [1, 2, 3, 0, 5, 6, 7, 4, 9, 10, 11, 8, 13, 14, 12]);
  assert.deepEqual(hungarian([]), []);
  assert.deepEqual(hungarian([[0, -1], [-1, 0]]), [1, 0]);
  assert.deepEqual(hungarian(cost), expected);
  assert.deepEqual(cost, original);
});

test("合成数据：2–15 人每种模板 + 抖动 + 透视压缩 + 单人丢失 → 识别 ≥ 95%；吸附后左右、前后顺序不翻转", () => {
  const random = seededRandom(7);
  let hit = 0;
  let total = 0;
  for (let n = 2; n <= 15; n += 1) {
    for (const id of representativeTemplates(n)) {
      for (let k = 0; k < 3; k += 1) {
        const sample = noisyTemplate(id, n, random);
        const weights = sample.points.map((_, i) => (i === sample.lost ? 0.25 : 1));
        const match = matchTemplate(sample.points, { weights });
        total += 1;
        if (match.confident && sameGeometry(match.templateId, id, n)) hit += 1;
        if (!match.confident) continue;
        const snapped = snapToTemplate(sample.points, match);
        for (let i = 0; i < n; i += 1) {
          for (let j = 0; j < n; j += 1) {
            if (i === sample.lost || j === sample.lost) continue;
            const rawDx = sample.points[i].x - sample.points[j].x;
            const newDx = snapped[i].x - snapped[j].x;
            if (rawDx >= 5) assert.ok(newDx >= -0.5, `${id}: 左右翻转`);
            const rawDy = sample.points[i].y - sample.points[j].y;
            const newDy = snapped[i].y - snapped[j].y;
            if (rawDy >= 8) assert.ok(newDy >= -0.5, `${id}: 前后翻转`);
          }
        }
      }
    }
  }
  assert.ok(hit / total >= 0.95, `识别率 ${(100 * hit / total).toFixed(1)}%（${hit}/${total}）`);
});

test("散点负样本（4–15 人）误吸 ≤ 5%", () => {
  const random = seededRandom(11);
  let falseSnap = 0;
  let total = 0;
  for (let n = 4; n <= 15; n += 1) {
    for (let k = 0; k < 20; k += 1) {
      total += 1;
      if (matchTemplate(scatter(n, random)).confident) falseSnap += 1;
    }
  }
  assert.ok(falseSnap / total <= 0.05, `误吸 ${(100 * falseSnap / total).toFixed(1)}%（${falseSnap}/${total}）`);
});

test("吸附：同排 y 完全一致、左右对称误差 < 0.01、前 3 后 2 后排正好在前排空隙；编号和其余字段不动", () => {
  // test2-b 队形 8 的原始站位（前排 3、4、5，后排 1、2，前宽后窄、整体偏右）。
  const raw = [
    { id: 1, name: "A", color: "#111111", x: 42.54, y: 54.92 },
    { id: 2, name: "B", x: 61.57, y: 50.89 },
    { id: 3, name: "C", x: 77.45, y: 66.92 },
    { id: 4, name: "D", x: 49.97, y: 72.81 },
    { id: 5, name: "E", x: 27.21, y: 71.65 },
  ];
  const match = matchTemplate(raw);
  assert.equal(match.templateId, "rows-3-2");
  assert.equal(match.confident, true);
  const out = snapToTemplate(raw, match);
  assert.deepEqual(out.map((d) => [d.id, d.name]), raw.map((d) => [d.id, d.name]));
  assert.equal(out[0].color, "#111111");
  const front = out.filter((d) => d.id >= 3).sort((a, b) => a.x - b.x);
  const back = out.filter((d) => d.id <= 2).sort((a, b) => a.x - b.x);
  assert.equal(new Set(front.map((d) => d.y)).size, 1, "前排 y 完全一致");
  assert.equal(new Set(back.map((d) => d.y)).size, 1, "后排 y 完全一致");
  assert.ok(Math.abs(front[0].x + front[2].x - 100) < 0.01 && Math.abs(front[1].x - 50) < 0.01, "前排左右对称");
  assert.ok(Math.abs(back[0].x + back[1].x - 100) < 0.01, "后排左右对称");
  assert.ok(Math.abs(back[0].x - (front[0].x + front[1].x) / 2) < 0.01 && Math.abs(back[1].x - (front[1].x + front[2].x) / 2) < 0.01, "后排在前排空隙");
  assert.deepEqual(front.map((d) => d.id), [5, 4, 3], "左右顺序不变");
  assert.deepEqual(back.map((d) => d.id), [1, 2]);
});

test("丢失的人按低权重配准，吸附后占对称的空位（test2-b 队形 7：2 号丢失）", () => {
  const raw = [
    { x: 25.41, y: 65.08 }, { x: 46.61, y: 41.91 }, { x: 59.66, y: 45.04 }, { x: 74.9, y: 64.36 }, { x: 47.3, y: 65.2 },
  ];
  const match = matchTemplate(raw, { weights: [1, 0.25, 1, 1, 1] });
  assert.equal(match.templateId, "rows-3-2");
  assert.equal(match.confident, true);
  const out = snapToTemplate(raw, match);
  assert.deepEqual(out.map((p) => [p.x, p.y]), [[26, 61], [38, 39], [62, 39], [74, 61], [50, 61]]);
});

test("蹲姿（test2-b 队形 2，原来因为有把握的人少整段不归整）按低权重仍吸附成对称的前 3 后 2", () => {
  const raw = [
    { x: 26.69, y: 40.19 }, { x: 38.18, y: 31.11 }, { x: 62.64, y: 32.27 }, { x: 76.51, y: 41.66 }, { x: 47.24, y: 40.39 },
  ];
  const match = matchTemplate(raw, { weights: [0.6, 0.6, 0.6, 0.6, 1] });
  assert.equal(match.templateId, "rows-3-2");
  assert.equal(match.confident, true);
});

test("分排器的排结构作为先验：两种分法都给时，几何上更像的那个胜出", () => {
  const raw = [{ x: 20, y: 50 }, { x: 35, y: 51 }, { x: 50, y: 49 }, { x: 65, y: 50 }, { x: 80, y: 51 }];
  assert.equal(matchTemplate(raw, { rowPriors: [[5]], rowVariants: [[3, 2]] }).templateId, "row-5");
  // 前后位置可靠时，前后差 ≥ sameRowDepthLimit 的两个人不能吸进同一排。
  const stepped = [{ x: 20, y: 50 }, { x: 35, y: 50 }, { x: 50, y: 59 }, { x: 65, y: 50 }, { x: 80, y: 50 }];
  assert.equal(matchTemplate(stepped).templateId, "row-5");
  assert.notEqual(matchTemplate(stepped, { sameRowDepthLimit: 8 }).templateId, "row-5");
  // 几何上两可时（中间那位离前排 7、离后排 9，前宽后窄），按分排器的先验分别选前 3 后 2 或 2-1-2-outer。
  const ambiguous = [{ x: 26, y: 57 }, { x: 54, y: 50 }, { x: 44, y: 41 }, { x: 64, y: 41 }, { x: 79, y: 57 }];
  assert.equal(matchTemplate(ambiguous, { rowPriors: [[3, 2]] }).templateId, "rows-3-2");
  assert.equal(matchTemplate(ambiguous, { rowPriors: [[2, 1, 2]] }).templateId, "rows-2-1-2-outer");
  // 审查第 2 轮 C3（S20）：不带先验时现在是 rows-2-1-2-outer（D2 以前是 rows-3-2）。这是 D2 有意改的：前排宽 53、后排宽 20，
  // 中间那位明显在两排之间，正是前宽后窄的错开 2-1-2（tests/formationShape.test.ts「真机队形 3」同一种几何）。
  // 核过主人认可的卡（未命名编舞(5) 1、4、6、7、8、11–14、17、18）没有因此从前三后二翻成 2-1-2；8 份手机文件里 D2 翻成 2-1-2 的
  // 只有 test2 136.8 秒（用户亲口说过 138 秒是 2-1-2）和 Ditto 41–49 秒（看图认可），见 43-review-2-fix-result-C.md「C3」。
  // 这一例正好压在分界上：中间那位离前排 7 格是 outer，6 格就是前 3 后 2（D2 以前分界在 8 / 9 格之间）。所以另取离分界远的点守两边。
  assert.equal(matchTemplate(ambiguous).templateId, "rows-2-1-2-outer", "不带先验：D2 有意从前 3 后 2 改成前宽后窄的 2-1-2");
  const middleAt = (y: number) => [{ x: 26, y: 57 }, { x: 54, y }, { x: 44, y: 41 }, { x: 64, y: 41 }, { x: 79, y: 57 }];
  for (const y of [57, 56, 55, 54, 53]) {
    assert.equal(matchTemplate(middleAt(y)).templateId, "rows-3-2", `中间那位离前排 ${57 - y} 格：真正的前 3 后 2，D2 没误伤`);
  }
  for (const y of [48, 47]) {
    assert.equal(matchTemplate(middleAt(y)).templateId, "rows-2-1-2-outer", `中间那位离前排 ${57 - y} 格：前宽后窄的 2-1-2`);
  }
  assert.equal(templateInfo("rows-3-2")!.label, "前 3 后 2");
  // 审查第 2 轮 C1：主人原话「19 号叫"2-1-2（前后错开）"」，两种错开和旧编号都叫这个名字。
  assert.equal(templateInfo("rows-2-1-2-outer")!.label, "2-1-2（前后错开）");
  assert.equal(templateInfo("rows-2-1-2-inner")!.label, "2-1-2（前后错开）");
  assert.equal(templateInfo("rows-2-1-2")!.label, "2-1-2（前后错开）");
  assert.equal(templateInfo("grid-3x2")!.label, "方阵");
  assert.equal(templateInfo("triangle-1-2")!.label, "三角形");
  assert.equal(templateInfo("v-5")!.shape, "v");
  assert.equal(templateInfo("arc-7")!.label, "弧形");
  assert.equal(templateInfo("circle-8")!.label, "圆形");
  assert.equal(templateInfo("diamond-4")!.label, "菱形");
  assert.equal(templateInfo("free")!.shape, "free");
});

test("少于 2 人、坐标无效时判不出（free，confident = false）", () => {
  assert.equal(matchTemplate([{ x: 50, y: 50 }]).confident, false);
  assert.equal(matchTemplate([{ x: Number.NaN, y: 1 }, { x: 2, y: 3 }]).templateId, "free");
  // 两个人前后左右都错开：不当斜线（留自由队形）。
  assert.equal(matchTemplate([{ x: 30, y: 20 }, { x: 70, y: 80 }]).confident, false);
});

// ── 审查第 2 轮 C1：2-1-2 的名字按主人原话「19 号叫"2-1-2（前后错开）"」──

test("审查 2-C1：2-1-2 叫「2-1-2（前后错开）」（英文 2-1-2 (staggered)），只改 2-1-2、别的形状名字不动", () => {
  assert.equal(TWO_ONE_TWO_LABEL, "2-1-2（前后错开）");
  assert.equal(describeRowCounts([2, 1, 2]), "2-1-2（前后错开）");
  assert.equal(describeRowCounts([5]), "一排");
  assert.equal(describeRowCounts([3, 2]), "前 3 后 2");
  assert.equal(describeRowCounts([2, 3, 2]), "2-3-2");
  assert.equal(describeRowCounts([1, 2, 2]), "1-2-2");
  assert.equal(describeRowCounts([3, 3, 3]), "3-3-3");
  // 模板库里只有 2-1-2 那两种带「前后错开」；别的模板名字里都没有。
  for (let n = 2; n <= 15; n += 1) {
    for (const id of templateLibrary(n)) {
      const label = templateInfo(id, n)!.label;
      assert.equal(label === TWO_ONE_TWO_LABEL, /^rows-2-1-2-(outer|inner)$/.test(id), `${id}: ${label}`);
      assert.ok(!label.includes("前后错开") || label === TWO_ONE_TWO_LABEL, `${id}: ${label}`);
    }
  }
  // 归整（队形卡片、复核页的名字「队形 N · …」由它而来）、旧数据的形状名都用新名字。
  const outer = generateTemplate("rows-2-1-2-outer", 5)!.map((p, i) => ({ id: i + 1, x: p.x, y: p.y }));
  assert.equal(regularizeFormation(outer).label, "2-1-2（前后错开）");
  assert.equal(shapeLabelOf({ templateId: "rows-2-1-2" }), "2-1-2（前后错开）", "旧编号 rows-2-1-2 同样显示");
  assert.equal(shapeLabelOf({ shape: "rows", shapeRows: [2, 1, 2] }), "2-1-2（前后错开）", "更旧的没有模板编号的项目");
  // 英文界面。C1 以前存进项目的「队形 3 · 2-1-2」显示时也换成新名字（收尾 F5，见下一条）。
  setTxLocale("en");
  try {
    assert.equal(displayShapeLabel("2-1-2（前后错开）"), "2-1-2 (staggered)");
    assert.equal(displayFormationName("队形 19 · 2-1-2（前后错开）"), "Formation 19 · 2-1-2 (staggered)");
    assert.equal(displayFormationName("新队形 3:05 · 2-1-2（前后错开）"), "New formation 3:05 · 2-1-2 (staggered)");
    assert.equal(displayFormationName("队形 3 · 2-1-2"), "Formation 3 · 2-1-2 (staggered)");
  } finally {
    setTxLocale("zh");
  }
  assert.equal(displayFormationName("队形 19 · 2-1-2（前后错开）"), "队形 19 · 2-1-2（前后错开）");
});

test("英文界面：模板库每个模板的形状名和同名摆法的区分都有英文", () => {
  setTxLocale("en");
  try {
    for (let n = 2; n <= 15; n += 1) {
      for (const id of templateLibrary(n)) {
        for (const text of [templateInfo(id, n)!.label, templateVariantLabel(id) ?? ""]) {
          assert.doesNotMatch(displayShapeLabel(text), /[\u4e00-\u9fff]/, `${id}: ${text}`);
        }
      }
    }
  } finally {
    setTxLocale("zh");
  }
});

test("收尾 F5：旧项目里存着的自动名「队形 N · 2-1-2」显示时换成「2-1-2（前后错开）」——只换自动名后缀，存着的名字和用户起的名字不动", () => {
  assert.equal(LEGACY_TWO_ONE_TWO_LABEL, "2-1-2");
  // 中文界面：自动名、新加的队形、副本都换后缀。
  assert.equal(displayFormationName("队形 19 · 2-1-2"), "队形 19 · 2-1-2（前后错开）");
  assert.equal(displayFormationName("新队形 3:05 · 2-1-2"), "新队形 3:05 · 2-1-2（前后错开）");
  assert.equal(displayFormationName("队形 19 · 2-1-2 (副本)"), "队形 19 · 2-1-2（前后错开） (副本)");
  // 别的自动名、没有后缀的、用户自己起的名字原样（包括名字里带 2-1-2 但不是自动名后缀的）。
  for (const name of ["队形 3 · 前 3 后 2", "队形 3 · 4-3-4-3", "队形 4", "新队形 3:05", "2-1-2", "我的 2-1-2", "队形 3 · 2-1-2 变体", "副歌 · 2-1-2"]) {
    assert.equal(displayFormationName(name), name, name);
  }
  // 存着的名字不改写：显示是现算的。
  const stored = { name: "队形 19 · 2-1-2" };
  displayFormationName(stored.name);
  assert.equal(stored.name, "队形 19 · 2-1-2");
  setTxLocale("en");
  try {
    assert.equal(displayFormationName("队形 19 · 2-1-2"), "Formation 19 · 2-1-2 (staggered)");
    assert.equal(displayFormationName("新队形 3:05 · 2-1-2"), "New formation 3:05 · 2-1-2 (staggered)");
    assert.equal(displayFormationName("队形 19 · 2-1-2 (副本)"), "Formation 19 · 2-1-2 (staggered) (copy)");
    assert.equal(displayFormationName("我的 2-1-2"), "我的 2-1-2");
  } finally {
    setTxLocale("zh");
  }
});

test("审查 2-C1：改站位时自动名跟着换——新名字、C1 以前存的「· 2-1-2」都认作自动名；用户改过的名字不动", () => {
  const outerSpots = generateTemplate("rows-2-1-2-outer", 5)!.map((p, i) => ({ id: i + 1, name: String(i + 1), x: p.x, y: p.y }));
  const line = outerSpots.map((d, i) => ({ ...d, x: 16 + i * 17, y: 50 }));
  const base = (name: string, extra: Partial<Formation>): Formation => ({
    formationId: "f", name, videoTime: 1, isAIGenerated: true, isManuallyEdited: false, dancers: outerSpots, ...extra,
  });
  // 一排 → 2-1-2：后缀换成新名字。
  const fromLine = withShapeOfDancers(base("队形 3 · 一排", { dancers: line, shape: "row", shapeRows: [5], templateId: "row-5" }), outerSpots);
  assert.equal(fromLine.name, "队形 3 · 2-1-2（前后错开）");
  assert.equal(fromLine.templateId, "rows-2-1-2-outer");
  // 新名字 → 一排。
  assert.equal(withShapeOfDancers(base("队形 19 · 2-1-2（前后错开）", { shape: "rows", shapeRows: [2, 1, 2], templateId: "rows-2-1-2-outer" }), line).name,
    "队形 19 · 一排");
  // C1 以前存的名字（旧编号 rows-2-1-2 / 新编号 / 没有编号）→ 一排：仍认作自动名，跟着换。
  for (const templateId of ["rows-2-1-2", "rows-2-1-2-outer", undefined]) {
    const legacy = base("队形 19 · 2-1-2", { shape: "rows", shapeRows: [2, 1, 2], ...(templateId ? { templateId } : {}) });
    assert.equal(withShapeOfDancers(legacy, line).name, "队形 19 · 一排", `旧名字（${templateId}）`);
  }
  // 用户自己改的名字不动。
  assert.equal(withShapeOfDancers(base("副歌 · 我的 2-1-2", { shape: "rows", shapeRows: [2, 1, 2], templateId: "rows-2-1-2-outer" }), line).name,
    "副歌 · 我的 2-1-2");
});
