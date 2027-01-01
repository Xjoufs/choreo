import assert from "node:assert/strict";
import test from "node:test";

import {
  rearrangeOptions,
  refitAcrossFormations,
  refitAfterAdd,
  refitAfterRemove,
  splitDancerRows,
  templateFamilyOf,
  type RefitOption,
  type TemplateFamily,
} from "../src/cv/formationRefit";
import { regularizeFormation } from "../src/cv/formationShape";
import * as templates from "../src/cv/formationTemplates";
import {
  generateTemplate,
  MAX_TEMPLATE_PEOPLE,
  siblingTemplateId,
  templateInfo,
  templateLibrary,
  templateVariantLabel,
} from "../src/cv/formationTemplates";
import type { Formation, FormationDancer } from "../src/types/formation";
import { getDepthLayerForStageY } from "../src/utils/depthUncertainty";
import { noisyTemplate, scatter, seededRandom } from "../tools/replay/templateSynthetic";

function makeDancers(points: ReadonlyArray<{ x: number; y: number }>, startId = 1): FormationDancer[] {
  return points.map((p, index) => ({
    id: startId + index,
    name: `${startId + index}号`,
    color: `#${String(100000 + index * 11111).slice(0, 6)}`,
    x: p.x,
    y: p.y,
    depthLayer: getDepthLayerForStageY(p.y),
    trackId: `t-${startId + index}`,
  }));
}

function makeTemplateDancers(templateId: string, n: number): FormationDancer[] {
  const slots = generateTemplate(templateId, n);
  assert.ok(slots, `模板 ${templateId} (${n}) 应能生成`);
  return makeDancers(slots);
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

function bboxCenter(points: ReadonlyArray<{ x: number; y: number }>): { cx: number; cy: number } {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    cx: (Math.min(...xs) + Math.max(...xs)) / 2,
    cy: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
}

function isRowFamily(family: TemplateFamily): boolean {
  return family === "rows" || family === "grid" || family === "triangle";
}

function isRowTargetMatch(candidateId: string, n: number, targetRows: ReadonlyArray<number>): boolean {
  const info = templateInfo(candidateId, n);
  if (!info || info.rows.length !== targetRows.length) return false;
  for (let i = 0; i < targetRows.length; i += 1) {
    if (info.rows[i] !== targetRows[i]) return false;
  }
  const fam = templateFamilyOf(candidateId);
  if (isRowFamily(fam)) return true;
  if (targetRows.length === 1 && fam === "row") return true;
  if (targetRows.every((c) => c === 1) && fam === "column") return true;
  if (candidateId === "diamond-4" && info.rows.join("-") === "1-2-1") return true;
  return false;
}

/** 验证逐排由左到右的唯一自然映射是否存在 (10, 12) 不翻转解（用于精确区分「确因不翻转约束无解」的回退）。 */
function isRowAlignedNoFlipFeasible(
  kept: ReadonlyArray<Pick<FormationDancer, "x" | "y">>,
  targetSlots: ReadonlyArray<{ x: number; y: number }>,
): boolean {
  if (kept.length !== targetSlots.length) return false;
  const groupByY = <T extends { x: number; y: number }>(pts: ReadonlyArray<T>): T[][] => {
    const map = new Map<number, T[]>();
    for (const p of pts) {
      const k = Math.round(p.y * 10) / 10;
      const list = map.get(k);
      if (list) list.push(p);
      else map.set(k, [p]);
    }
    return [...map.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, list]) => [...list].sort((a, b) => a.x - b.x));
  };
  const srcRows = groupByY(kept);
  const dstRows = groupByY(targetSlots);
  if (srcRows.length !== dstRows.length) return false;
  const pairs: Array<[{ x: number; y: number }, { x: number; y: number }]> = [];
  for (let r = 0; r < srcRows.length; r += 1) {
    if (srcRows[r].length !== dstRows[r].length) return false;
    for (let c = 0; c < srcRows[r].length; c += 1) {
      pairs.push([srcRows[r][c], dstRows[r][c]]);
    }
  }
  for (let i = 0; i < pairs.length; i += 1) {
    for (let j = i + 1; j < pairs.length; j += 1) {
      const rawDx = pairs[i][0].x - pairs[j][0].x;
      const newDx = pairs[i][1].x - pairs[j][1].x;
      if (Math.abs(rawDx) >= 10 && Math.abs(newDx) > 0.5 && rawDx * newDx < 0) return false;
      const rawDy = pairs[i][0].y - pairs[j][0].y;
      const newDy = pairs[i][1].y - pairs[j][1].y;
      if (Math.abs(rawDy) >= 12 && Math.abs(newDy) > 0.5 && rawDy * newDy < 0) return false;
    }
  }
  return true;
}

function assertValidOptionGeometry(
  option: RefitOption,
  keptBefore: ReadonlyArray<FormationDancer>,
  context: string,
  allowOrderFlip = false,
): void {
  for (const d of option.dancers) {
    assert.ok(
      Number.isFinite(d.x) && d.x >= 0 && d.x <= 100 && Number.isFinite(d.y) && d.y >= 0 && d.y <= 100,
      `${context} (${option.key}): 坐标越界 (${d.x}, ${d.y})`,
    );
    assert.equal(d.depthLayer, getDepthLayerForStageY(d.y), `${context} (${option.key}): depthLayer 不一致`);
  }

  // 原有舞者顺序与非位置字段保留
  for (let i = 0; i < keptBefore.length; i += 1) {
    assert.equal(option.dancers[i].id, keptBefore[i].id, `${context}: 原有舞者顺序改变`);
    assert.equal(option.dancers[i].name, keptBefore[i].name, `${context}: name 未保留`);
    assert.equal(option.dancers[i].color, keptBefore[i].color, `${context}: color 未保留`);
    assert.equal(option.dancers[i].trackId, keptBefore[i].trackId, `${context}: trackId 未保留`);
  }

  if (allowOrderFlip) return;

  // 原有舞者左右 / 前后顺序不翻转（x 差 ≥ 10、y 差 ≥ 12）
  for (let i = 0; i < keptBefore.length; i += 1) {
    for (let j = i + 1; j < keptBefore.length; j += 1) {
      const rawDx = keptBefore[i].x - keptBefore[j].x;
      const newDx = option.dancers[i].x - option.dancers[j].x;
      if (Math.abs(rawDx) >= 10) {
        assert.ok(
          Math.abs(newDx) <= 0.5 || rawDx * newDx > 0,
          `${context} (${option.key}): 左右翻转 i=${i}(${keptBefore[i].x}->${option.dancers[i].x}) j=${j}(${keptBefore[j].x}->${option.dancers[j].x})`,
        );
      }
      const rawDy = keptBefore[i].y - keptBefore[j].y;
      const newDy = option.dancers[i].y - option.dancers[j].y;
      if (Math.abs(rawDy) >= 12) {
        assert.ok(
          Math.abs(newDy) <= 0.5 || rawDy * newDy > 0,
          `${context} (${option.key}): 前后翻转 i=${i}(${keptBefore[i].y}->${option.dancers[i].y}) j=${j}(${keptBefore[j].y}->${option.dancers[j].y})`,
        );
      }
    }
  }
}

function assertDistinctOptions(options: ReadonlyArray<RefitOption>, context: string): void {
  for (let i = 0; i < options.length; i += 1) {
    for (let j = i + 1; j < options.length; j += 1) {
      const a = options[i].dancers;
      const b = options[j].dancers;
      assert.equal(a.length, b.length);
      const maxDiff = Math.max(...a.map((d, idx) => Math.hypot(d.x - b[idx].x, d.y - b[idx].y)));
      assert.ok(maxDiff > 0.25, `${context}: 候选 ${options[i].key} 与 ${options[j].key} 站位相同`);
    }
  }
}

function hasFamilyAt(family: TemplateFamily, count: number): boolean {
  return templateLibrary(count).some((id) => templateFamilyOf(id) === family);
}

// 非多排族在 n+1 人没有同族模板的例外集合
const ADD_NON_ROW_MISSING_FAMILY_EXCEPTIONS = new Set([
  "diamond@4", // diamond 只有 4 / 8 / 9 人
  "diamond@9",
]);

// 多排类加人：这 12 个 n≥11 的 -wide 模板在「最少排 +1」下所有目标模板都不存在 (10, 12) 不翻转解，按规则退回同族最小位移
const ADD_ROW_ORDER_INFEASIBLE_EXCEPTIONS = new Set([
  "rows-1-2-3-5-wide",
  "rows-2-1-3-5-wide",
  "rows-5-3-1-2-wide",
  "rows-5-3-2-1-wide",
  "rows-3-9-wide",
  "rows-9-3-wide",
  "rows-1-2-4-5-wide",
  "rows-5-4-2-1-wide",
  "rows-1-2-4-6-wide",
  "rows-6-4-2-1-wide",
  "rows-1-3-4-6-wide",
  "rows-6-4-3-1-wide",
]);

// 非多排族在 n-1 人没有同族模板的例外集合
const REMOVE_NON_ROW_MISSING_FAMILY_EXCEPTIONS = new Set([
  "diagonal-l@3", // diagonal 从 3 人起
  "diagonal-r@3",
  "v@4", // v / inverted-v 从 4 人起
  "inverted-v@4",
  "arc@5", // arc / inverted-arc / circle 从 5 人起
  "inverted-arc@5",
  "circle@5",
  "diamond@4", // diamond 只有 4 / 8 / 9 人
  "diamond@8",
]);

// 非多排非圆形在减一人时几何不可行例外：diamond-9 去掉 4 个外角顶点(1/4/6/9)切空心 diamond-8 时中心人外移必然产生 ≥12 翻转
const REMOVE_NON_ROW_GEOMETRIC_EXCEPTIONS = new Set([
  "diamond-9@-1",
  "diamond-9@-4",
  "diamond-9@-6",
  "diamond-9@-9",
]);

test("返工 1 固定样例：多排最少排 +1、多排删人去空排、圆形减人保持圆形", () => {
  const added = { id: 99, name: "新人", color: "#ff6600" };

  // 1. 前 3 后 2 → 前 3 后 3
  const r32 = refitAfterAdd(makeTemplateDancers("rows-3-2", 5), added);
  assert.deepEqual(templateInfo(r32[0].templateId!, 6)!.rows, [3, 3]);

  // 2. 前 2 后 3 → 前 3 后 3
  const r23 = refitAfterAdd(makeTemplateDancers("rows-2-3", 5), added);
  assert.deepEqual(templateInfo(r23[0].templateId!, 6)!.rows, [3, 3]);

  // 3. 2-1-2 → 2-2-2
  const r212 = refitAfterAdd(makeTemplateDancers("rows-2-1-2", 5), added);
  assert.deepEqual(templateInfo(r212[0].templateId!, 6)!.rows, [2, 2, 2]);

  // 4. 一排 5 人 → 一排 6 人
  const row5 = refitAfterAdd(makeTemplateDancers("row-5", 5), added);
  assert.equal(row5[0].templateId, "row-6");
  assert.deepEqual(templateInfo(row5[0].templateId!, 6)!.rows, [6]);

  // 并列最少排时：先比总位移，再并列取靠后的一排（前 3 后 3 → 前 3 后 4）
  const r33 = refitAfterAdd(makeTemplateDancers("grid-3x2", 6), added);
  assert.deepEqual(templateInfo(r33[0].templateId!, 7)!.rows, [3, 4]);

  // 多排减人减到 0 排直接没有：前 4 后 1 去掉后排 1 人 → 一排 4 人（row-4）
  const r41 = makeTemplateDancers("rows-4-1", 5);
  const backOnly = [...r41].sort((a, b) => a.y - b.y)[0];
  const r41Rem = refitAfterRemove(r41, [backOnly.id]);
  assert.equal(r41Rem[0].templateId, "row-4");
  assert.equal(templateFamilyOf(r41Rem[0].templateId!), "row");

  // 圆形减人：circle-6 去掉 1 号 → circle-5
  const c6Rem = refitAfterRemove(makeTemplateDancers("circle-6", 6), [1]);
  assert.equal(c6Rem[0].templateId, "circle-5");
});

test("返工 1 第 3 条：circle-5..15（含 circle-center-9..15）逐人减一与加一人默认均为圆形", () => {
  const added = { id: 99, name: "新人", color: "#33aaee" };

  // circle-5..14 & circle-center-9..14 加一人 -> 默认圆形
  for (let n = 5; n <= 14; n += 1) {
    const circleIds = templateLibrary(n).filter((id) => templateFamilyOf(id) === "circle");
    assert.ok(circleIds.length >= 1);
    for (const id of circleIds) {
      const dancers = makeTemplateDancers(id, n);
      const opts = refitAfterAdd(dancers, added);
      assert.ok(opts.length >= 1 && opts.length <= 3, `add ${id}`);
      assert.equal(templateFamilyOf(opts[0].templateId!), "circle", `add ${id} 默认应为圆形，实际 ${opts[0].templateId}`);
      assertDistinctOptions(opts, `add ${id}`);
      for (const opt of opts) {
        const isCircleToCircle = Boolean(opt.templateId && templateFamilyOf(opt.templateId) === "circle");
        assertValidOptionGeometry(opt, dancers, `add ${id}`, isCircleToCircle);
      }
    }
  }

  // circle-5..15 & circle-center-9..15 每个去掉每一个人 -> n-1 >= 5 时默认均为圆形
  for (let n = 5; n <= 15; n += 1) {
    const circleIds = templateLibrary(n).filter((id) => templateFamilyOf(id) === "circle");
    for (const id of circleIds) {
      const dancers = makeTemplateDancers(id, n);
      for (const target of dancers) {
        const kept = dancers.filter((d) => d.id !== target.id);
        const opts = refitAfterRemove(dancers, [target.id]);
        assert.ok(opts.length >= 2 && opts.length <= 3, `remove ${id} (-${target.id})`);
        assert.equal(opts[opts.length - 1].key, "keep-gap");
        assertDistinctOptions(opts, `remove ${id} (-${target.id})`);
        if (n - 1 >= 5) {
          assert.equal(
            templateFamilyOf(opts[0].templateId!),
            "circle",
            `remove ${id} (-${target.id}) 默认应为圆形，实际 ${opts[0].templateId}`,
          );
        } else {
          assert.notEqual(templateFamilyOf(opts[0].templateId!), "circle");
        }
        for (const opt of opts) {
          const isCircleToCircle = Boolean(opt.templateId && templateFamilyOf(opt.templateId) === "circle");
          assertValidOptionGeometry(opt, kept, `remove ${id} (-${target.id})`, isCircleToCircle);
        }
      }
    }
  }
});

test("全模板库加一人（n = 2..14）：多排最少排 +1、圆形同族、其余同族优先、坐标合法、不翻转、两两不同", () => {
  let tested = 0;
  let rowTested = 0;
  let rowFallbackCount = 0;
  let nonRowFallbackCount = 0;

  for (let n = 2; n <= 14; n += 1) {
    for (const id of templateLibrary(n)) {
      tested += 1;
      const dancers = makeTemplateDancers(id, n);
      const added = { id: 99, name: "新人", color: "#ff00aa" };
      const opts = refitAfterAdd(dancers, added);

      assert.ok(opts.length >= 1 && opts.length <= 3, `add ${id}: 候选数 ${opts.length}`);
      assertDistinctOptions(opts, `add ${id}`);
      assert.ok(opts[0].templateId, `add ${id}: 默认候选应命中标准模板`);

      const curFamily = templateFamilyOf(id);
      const firstId = opts[0].templateId!;
      const firstFamily = templateFamilyOf(firstId);

      if (isRowFamily(curFamily)) {
        rowTested += 1;
        const origRows = templateInfo(id, n)!.rows;
        const minC = Math.min(...origRows);
        const validRowKeys = new Set<string>();
        origRows.forEach((c, idx) => {
          if (c === minC) {
            const next = [...origRows];
            next[idx] += 1;
            validRowKeys.add(next.join("-"));
          }
        });
        const gotRowsKey = templateInfo(firstId, n + 1)!.rows.join("-");
        if (ADD_ROW_ORDER_INFEASIBLE_EXCEPTIONS.has(id)) {
          rowFallbackCount += 1;
          assert.ok(isRowFamily(firstFamily), `add ${id}: 回退仍应为多排类，实际 ${firstId}`);
        } else {
          assert.ok(
            isRowFamily(firstFamily) && validRowKeys.has(gotRowsKey),
            `add ${id}: 期望每排人数属于 [${[...validRowKeys].join(", ")}]，实际 ${firstId} (${gotRowsKey})`,
          );
        }
      } else if (curFamily === "circle") {
        assert.equal(firstFamily, "circle", `add ${id}: 默认候选应为圆形，实际 ${firstId}`);
      } else {
        const expectedMissing = ADD_NON_ROW_MISSING_FAMILY_EXCEPTIONS.has(`${curFamily}@${n}`);
        assert.equal(!hasFamilyAt(curFamily, n + 1), expectedMissing, `例外表与模板库不一致: ${curFamily}@${n}`);
        if (expectedMissing) {
          nonRowFallbackCount += 1;
          assert.notEqual(firstFamily, curFamily, `add ${id}: 无同族应回退到其他族`);
          for (const other of opts.slice(1)) {
            assert.ok(opts[0].totalMove <= other.totalMove + 1e-6);
          }
        } else {
          assert.equal(firstFamily, curFamily, `add ${id}: 默认候选应同族，实际 ${firstId}`);
          for (const other of opts.slice(1)) {
            if (other.templateId && templateFamilyOf(other.templateId) === curFamily) {
              assert.ok(opts[0].totalMove <= other.totalMove + 1e-6);
            }
          }
        }
      }

      for (const opt of opts) {
        assert.equal(opt.dancers.length, n + 1);
        assert.equal(opt.dancers[n].id, added.id, `add ${id}: 新人应排在最后`);
        assert.equal(opt.dancers[n].name, added.name);
        assert.equal(opt.dancers[n].color, added.color);
        const allowFlip = curFamily === "circle" && Boolean(opt.templateId && templateFamilyOf(opt.templateId) === "circle");
        assertValidOptionGeometry(opt, dancers, `add ${id}`, allowFlip);
      }
    }
  }

  assert.ok(tested > 500, `应覆盖全部模板库，实际 ${tested}`);
  assert.ok(rowTested > 400);
  assert.equal(rowFallbackCount, ADD_ROW_ORDER_INFEASIBLE_EXCEPTIONS.size);
  assert.ok(nonRowFallbackCount > 0);
});

test("全模板库逐人减一（n = 3..15，每个模板去掉每一个人）：多排减排、圆形保圆、其余同族、末尾 keep-gap", () => {
  let tested = 0;
  let rowDirectHits = 0;
  let rowNoTemplateFallbacks = 0;
  let rowOrderInfeasibleFallbacks = 0;
  let circleHits = 0;
  let nonRowGeometricFallbacks = 0;

  for (let n = 3; n <= 15; n += 1) {
    const libNext = templateLibrary(n - 1);
    for (const id of templateLibrary(n)) {
      const dancers = makeTemplateDancers(id, n);
      const curFamily = templateFamilyOf(id);

      // 按 y 分组以计算每排原有成员（用于断言多排第 2 条）
      const rowsByY = (() => {
        const map = new Map<number, number[]>();
        for (const d of dancers) {
          const k = Math.round(d.y * 10) / 10;
          const list = map.get(k);
          if (list) list.push(d.id);
          else map.set(k, [d.id]);
        }
        return [...map.entries()].sort((a, b) => b[0] - a[0]).map(([, ids]) => ids);
      })();

      for (const target of dancers) {
        tested += 1;
        const removeId = target.id;
        const kept = dancers.filter((d) => d.id !== removeId);
        const opts = refitAfterRemove(dancers, [removeId]);

        assert.ok(opts.length >= 2 && opts.length <= 3, `remove ${id} (-${removeId}): 候选数 ${opts.length}`);
        const last = opts[opts.length - 1];
        assert.equal(last.key, "keep-gap");
        assert.equal(last.label, "留着空位");
        assert.equal(last.templateId, undefined);
        assert.equal(last.totalMove, 0);
        assertDistinctOptions(opts, `remove ${id} (-${removeId})`);

        const refitOpts = opts.slice(0, -1);
        const firstId = refitOpts[0].templateId!;
        const firstFamily = templateFamilyOf(firstId);

        if (curFamily === "circle") {
          if (n - 1 >= 5) {
            circleHits += 1;
            assert.equal(firstFamily, "circle", `remove ${id} (-${removeId}): 圆形应保持圆形，实际 ${firstId}`);
          } else {
            assert.notEqual(firstFamily, "circle");
          }
        } else if (isRowFamily(curFamily)) {
          const targetRows = rowsByY
            .map((ids) => ids.filter((x) => x !== removeId).length)
            .filter((c) => c > 0);
          const targetKey = targetRows.join("-");
          const matchingIds = libNext.filter((cid) => isRowTargetMatch(cid, n - 1, targetRows));
          const gotRowsKey = templateInfo(firstId, n - 1)!.rows.join("-");

          if (matchingIds.length === 0) {
            rowNoTemplateFallbacks += 1;
          } else if (gotRowsKey === targetKey && isRowTargetMatch(firstId, n - 1, targetRows)) {
            rowDirectHits += 1;
          } else {
            // 仅当目标排数所有候选模板要么与 keep-gap 站位完全重合，要么在 (10, 12) 不翻转约束下均无解时才允许退回
            const samePointSet = (
              a: ReadonlyArray<{ x: number; y: number }>,
              b: ReadonlyArray<{ x: number; y: number }>,
            ) => {
              const sa = [...a].sort((p, q) => p.y - q.y || p.x - q.x);
              const sb = [...b].sort((p, q) => p.y - q.y || p.x - q.x);
              return sa.every((p, idx) => Math.hypot(p.x - sb[idx].x, p.y - sb[idx].y) <= 0.25);
            };
            const anyFeasible = matchingIds.some((cid) => {
              const slots = generateTemplate(cid, n - 1)!;
              return !samePointSet(kept, slots) && isRowAlignedNoFlipFeasible(kept, slots);
            });
            assert.equal(
              anyFeasible,
              false,
              `remove ${id} (-${removeId}): 目标排数 ${targetKey} 存在合法模板 [${matchingIds.join(",")}] 却选了 ${firstId} (${gotRowsKey})`,
            );
            rowOrderInfeasibleFallbacks += 1;
          }
        } else {
          const expectedMissing = REMOVE_NON_ROW_MISSING_FAMILY_EXCEPTIONS.has(`${curFamily}@${n}`);
          assert.equal(!hasFamilyAt(curFamily, n - 1), expectedMissing, `减人例外表与模板库不一致: ${curFamily}@${n}`);
          const expectedGeom = REMOVE_NON_ROW_GEOMETRIC_EXCEPTIONS.has(`${id}@-${removeId}`);
          if (expectedMissing || expectedGeom) {
            if (expectedGeom) nonRowGeometricFallbacks += 1;
            assert.notEqual(firstFamily, curFamily);
            for (const other of refitOpts.slice(1)) {
              assert.ok(refitOpts[0].totalMove <= other.totalMove + 1e-6);
            }
          } else {
            assert.equal(
              firstFamily,
              curFamily,
              `remove ${id} (-${removeId}): 默认候选应同族，实际 ${firstId}`,
            );
            for (const other of refitOpts.slice(1)) {
              if (other.templateId && templateFamilyOf(other.templateId) === curFamily) {
                assert.ok(refitOpts[0].totalMove <= other.totalMove + 1e-6);
              }
            }
          }
        }

        for (const opt of opts) {
          assert.equal(opt.dancers.length, n - 1);
          const allowFlip = curFamily === "circle" && Boolean(opt.templateId && templateFamilyOf(opt.templateId) === "circle");
          assertValidOptionGeometry(opt, kept, `remove ${id} (-${removeId})`, allowFlip);
        }
      }
    }
  }

  assert.ok(tested > 9000, `全模板库逐人减一应覆盖 >9000 例，实际 ${tested}`);
  assert.ok(rowDirectHits > 6000);
  assert.ok(rowNoTemplateFallbacks > 0);
  assert.ok(rowOrderInfeasibleFallbacks > 0);
  assert.ok(circleHits > 150);
  assert.equal(nonRowGeometricFallbacks, REMOVE_NON_ROW_GEOMETRIC_EXCEPTIONS.size);
});

test("整体平移（x + 15, y - 10）与整体缩放的队形：重排后保持中心（偏差 ≤ 2）与缩放比例", () => {
  const shiftedIds: Array<[string, number]> = [
    ["rows-3-2", 5],
    ["v-5", 5],
    ["grid-2x2", 4],
    ["diamond-4", 4],
  ];

  for (const [id, n] of shiftedIds) {
    const base = makeTemplateDancers(id, n);
    const shifted = base.map((d) => ({
      ...d,
      x: d.x + 15,
      y: d.y - 10,
      depthLayer: getDepthLayerForStageY(d.y - 10),
    }));
    const targetCenter = bboxCenter(shifted);
    assert.ok(Math.abs(targetCenter.cx - 65) < 0.05 && Math.abs(targetCenter.cy - 40) < 0.05);

    const addOpts = refitAfterAdd(shifted, { id: 99, name: "新", color: "#123456" });
    assert.ok(addOpts.length >= 1);
    const addCenter = bboxCenter(addOpts[0].dancers);
    assert.ok(
      Math.hypot(addCenter.cx - targetCenter.cx, addCenter.cy - targetCenter.cy) <= 2,
      `add shifted ${id}: center=(${addCenter.cx}, ${addCenter.cy}) vs (${targetCenter.cx}, ${targetCenter.cy})`,
    );

    const removeOpts = refitAfterRemove(shifted, [shifted[0].id]);
    assert.ok(removeOpts.length >= 2);
    const remCenter = bboxCenter(removeOpts[0].dancers);
    assert.ok(
      Math.hypot(remCenter.cx - targetCenter.cx, remCenter.cy - targetCenter.cy) <= 2,
      `remove shifted ${id}: center=(${remCenter.cx}, ${remCenter.cy}) vs (${targetCenter.cx}, ${targetCenter.cy})`,
    );
  }

  // 整体缩放（0.6 倍）：新模板宽度应随之缩小而非还原成 1.0 倍
  const baseRow = makeTemplateDancers("row-4", 4);
  const shrunk = baseRow.map((d) => ({
    ...d,
    x: 50 + (d.x - 50) * 0.6,
    y: 50,
  }));
  const addShrunk = refitAfterAdd(shrunk, { id: 9, name: "9" });
  assert.equal(addShrunk[0].templateId, "row-5");
  const xs = addShrunk[0].dancers.map((d) => d.x);
  const newWidth = Math.max(...xs) - Math.min(...xs);
  const stdRow5 = generateTemplate("row-5", 5)!;
  const stdWidth = Math.max(...stdRow5.map((p) => p.x)) - Math.min(...stdRow5.map((p) => p.x));
  assert.ok(Math.abs(newWidth - stdWidth * 0.6) < 0.5, `缩放未保持：${newWidth} vs ${stdWidth * 0.6}`);
});

test("自由站位（scatter 筛掉有名字的）：减人只动同排，加人别的排不动，换摆法给至多 3 个模板", () => {
  const random = seededRandom(2026);
  const freeCases: FormationDancer[][] = [];
  for (let attempt = 0; attempt < 120 && freeCases.length < 15; attempt += 1) {
    const n = 5 + (attempt % 6); // 5..10 人
    const pts = scatter(n, random);
    const dancers = makeDancers(pts);
    const reg = regularizeFormation(dancers);
    if (!reg.confident || reg.shape === "free") {
      const rows = splitDancerRows(dancers);
      if (rows.length >= 2) freeCases.push(dancers);
    }
  }
  assert.ok(freeCases.length >= 10, `应造出足够多自由多排样例，实际 ${freeCases.length}`);

  for (let c = 0; c < freeCases.length; c += 1) {
    const dancers = freeCases[c];
    const rows = splitDancerRows(dancers);

    // 1. 减人：挑一排至少 2 人的，去掉其中 1 人 -> 别的排纹丝不动
    const multiRowIdx = rows.findIndex((r) => r.length >= 2);
    if (multiRowIdx >= 0) {
      const targetRow = rows[multiRowIdx];
      const removedId = dancers[targetRow[0]].id;
      const sameRowIds = new Set(targetRow.map((idx) => dancers[idx].id));
      const remOpts = refitAfterRemove(dancers, [removedId]);
      assert.equal(remOpts[remOpts.length - 1].key, "keep-gap");
      const freeEven = remOpts.find((o) => o.key === "free-even");
      if (freeEven) {
        assert.equal(freeEven.label, "自由队形");
        assert.equal(freeEven.templateId, undefined);
        const origById = new Map(dancers.map((d) => [d.id, d]));
        for (const d of freeEven.dancers) {
          assert.ok(d.x >= 0 && d.x <= 100 && d.y >= 0 && d.y <= 100);
          const prev = origById.get(d.id)!;
          if (!sameRowIds.has(d.id)) {
            assert.equal(d.x, prev.x, `free case ${c}: 别的排 x 不应移动`);
            assert.equal(d.y, prev.y, `free case ${c}: 别的排 y 不应移动`);
          }
        }
      }
    }

    // 2. 加人：只有一个候选 free-even，别的排不动
    const addOpts = refitAfterAdd(dancers, { id: 99, name: "新", color: "#00aa88" });
    assert.equal(addOpts.length, 1);
    assert.equal(addOpts[0].key, "free-even");
    assert.equal(addOpts[0].label, "自由队形");
    assert.equal(addOpts[0].templateId, undefined);

    let minRowIdx = 0;
    for (let r = 1; r < rows.length; r += 1) {
      if (rows[r].length <= rows[minRowIdx].length) minRowIdx = r;
    }
    const targetRowIds = new Set(rows[minRowIdx].map((idx) => dancers[idx].id));
    const origById = new Map(dancers.map((d) => [d.id, d]));
    for (const d of addOpts[0].dancers) {
      assert.ok(d.x >= 0 && d.x <= 100 && d.y >= 0 && d.y <= 100);
      const prev = origById.get(d.id);
      if (prev && !targetRowIds.has(d.id)) {
        assert.equal(d.x, prev.x, `free add case ${c}: 别的排 x 不应移动`);
        assert.equal(d.y, prev.y, `free add case ${c}: 别的排 y 不应移动`);
      }
    }

    // 3. 自由站位换摆法：至多 3 个标准模板候选，两两不同，均在 0–100 内
    const rearr = rearrangeOptions(dancers);
    assert.ok(rearr.length >= 1 && rearr.length <= 3);
    assertDistinctOptions(rearr, `free rearrange ${c}`);
    for (const opt of rearr) {
      assert.ok(opt.templateId);
      assertValidOptionGeometry(opt, dancers, `free rearrange ${c}`);
    }
  }
});

test("rearrangeOptions（有名字）：不含当前站位、至多 3 个、两两不同、不翻转", () => {
  for (const [id, n] of [
    ["row-5", 5],
    ["rows-3-2", 5],
    ["v-6", 6],
    ["grid-3x2", 6],
    ["circle-8", 8],
  ] as const) {
    const dancers = makeTemplateDancers(id, n);
    const opts = rearrangeOptions(dancers);
    assert.ok(opts.length >= 1 && opts.length <= 3, `rearrange ${id}: 数量 ${opts.length}`);
    assertDistinctOptions(opts, `rearrange ${id}`);
    for (const opt of opts) {
      assert.notEqual(opt.templateId, id, `rearrange ${id}: 不应包含当前模板`);
      const maxDiff = Math.max(
        ...opt.dancers.map((d, i) => Math.hypot(d.x - dancers[i].x, d.y - dancers[i].y)),
      );
      assert.ok(maxDiff > 0.25, `rearrange ${id}: 候选 ${opt.key} 不应与当前站位相同`);
      assertValidOptionGeometry(opt, dancers, `rearrange ${id}`);
    }
  }
});

test("边界条件：0 人 / 1 人 / 15 人 / 16 人 / 重复 id / 不存在 id / 去到剩 0–1 人", () => {
  const newDancer = { id: 1, name: "1号", color: "#ff0000" };

  // 0 人加人：放 (50, 50)
  const fromZero = refitAfterAdd([], newDancer);
  assert.equal(fromZero.length, 1);
  assert.equal(fromZero[0].key, "free-even");
  assert.equal(fromZero[0].label, "自由队形");
  assert.equal(fromZero[0].dancers.length, 1);
  assert.equal(fromZero[0].dancers[0].x, 50);
  assert.equal(fromZero[0].dancers[0].y, 50);
  assert.equal(fromZero[0].dancers[0].depthLayer, getDepthLayerForStageY(50));

  // 1 人加人：自由站位加到右边
  const one = fromZero[0].dancers;
  const fromOne = refitAfterAdd(one, { id: 2, name: "2号", color: "#00ff00" });
  assert.equal(fromOne.length, 1);
  assert.equal(fromOne[0].dancers.length, 2);
  assert.ok(fromOne[0].dancers[1].x > fromOne[0].dancers[0].x);

  // 15 人加人：返回 []
  const fifteen = makeTemplateDancers("row-15", MAX_TEMPLATE_PEOPLE);
  assert.deepEqual(refitAfterAdd(fifteen, { id: 99, name: "16号" }), []);

  // id 已在场：返回 []
  const row4 = makeTemplateDancers("row-4", 4);
  assert.deepEqual(refitAfterAdd(row4, { id: 2, name: "重复" }), []);

  // 去掉不存在的 id：返回 []
  assert.deepEqual(refitAfterRemove(row4, [999, 888]), []);
  assert.deepEqual(refitAfterRemove(row4, []), []);

  // 忽略不存在的 id、只去在场的
  const partialRem = refitAfterRemove(row4, [999, 2]);
  assert.ok(partialRem.length >= 2);
  assert.equal(partialRem[0].dancers.length, 3);

  // 去到剩 1 人：只返回 keep-gap
  const toOne = refitAfterRemove(row4, [1, 2, 3]);
  assert.equal(toOne.length, 1);
  assert.equal(toOne[0].key, "keep-gap");
  assert.equal(toOne[0].dancers.length, 1);
  assert.equal(toOne[0].dancers[0].id, 4);

  // 去到剩 0 人：只返回 keep-gap（空数组）
  const toZero = refitAfterRemove(row4, [1, 2, 3, 4]);
  assert.equal(toZero.length, 1);
  assert.equal(toZero[0].key, "keep-gap");
  assert.equal(toZero[0].dancers.length, 0);

  // rearrangeOptions：1 人和 16 人返回 []
  assert.deepEqual(rearrangeOptions(one), []);
  assert.deepEqual(rearrangeOptions([]), []);
  const sixteen = makeDancers(
    Array.from({ length: 16 }, (_, i) => ({ x: 5 + i * 6, y: 50 })),
  );
  assert.deepEqual(rearrangeOptions(sixteen), []);
});

test("refitAcrossFormations：三种范围、乱序排序、跳过已有/满员（skippedFull）、减人跳过、chosenKey 作用于当前队形和同形状的队形", () => {
  const mkFormation = (id: string, videoTime: number, dancers: FormationDancer[]): Formation => ({
    formationId: id,
    name: id,
    videoTime,
    dancers,
    isAIGenerated: false,
    isManuallyEdited: true,
  });

  // 故意乱序传入
  const f1 = mkFormation("f1", 10, makeTemplateDancers("rows-3-2", 5)); // id 1..5
  const f2 = mkFormation("f2", 20, makeTemplateDancers("rows-3-2", 5)); // id 1..5（锚点）
  const f3 = mkFormation("f3", 30, makeTemplateDancers("row-15", 15)); // 满 15 人（id 1..15）
  const f4 = mkFormation("f4", 40, [
    ...makeTemplateDancers("row-4", 4),
    { id: 20, name: "20号", x: 90, y: 50, depthLayer: "middle" },
  ]); // 已有 id 20
  const f5 = mkFormation("f5", 50, makeTemplateDancers("v-5", 5)); // id 1..5
  const unsorted = [f4, f2, f5, f1, f3];

  const added = { id: 20, name: "20号", color: "#abcdef" };
  const f2Opts = refitAfterAdd(f2.dancers, added);
  assert.ok(f2Opts.length >= 2);
  const altKey = f2Opts[1].key;

  // scope = "this" + chosenKey
  const resThis = refitAcrossFormations(unsorted, "f2", "this", { kind: "add", dancer: added }, altKey);
  assert.equal(resThis.skippedFull, 0);
  assert.deepEqual(resThis.patches.map((p) => p.formationId), ["f2"]);
  assert.equal(resThis.patches[0].option.key, altKey);

  // scope = "from-here"：f2 用 chosenKey，f3 满员跳过并计入 skippedFull，f4 已有 id 20 跳过（不计 full），f5 用默认
  const resFrom = refitAcrossFormations(unsorted, "f2", "from-here", { kind: "add", dancer: added }, altKey);
  assert.equal(resFrom.skippedFull, 1);
  assert.deepEqual(resFrom.patches.map((p) => p.formationId), ["f2", "f5"]);
  assert.equal(resFrom.patches[0].option.key, altKey);
  assert.equal(resFrom.patches[1].option.key, refitAfterAdd(f5.dancers, added)[0].key);

  // scope = "all"：f1(和 f2 同一个形状：altKey)、f2(altKey)、f3(skippedFull)、f4(跳过已有)、f5(默认)
  const resAll = refitAcrossFormations(unsorted, "f2", "all", { kind: "add", dancer: added }, altKey);
  assert.equal(resAll.skippedFull, 1);
  assert.deepEqual(resAll.patches.map((p) => p.formationId), ["f1", "f2", "f5"]);
  assert.equal(resAll.patches[0].option.key, altKey);
  assert.equal(resAll.patches[1].option.key, altKey);
  assert.equal(resAll.patches[2].option.key, refitAfterAdd(f5.dancers, added)[0].key);

  // 减人：f4 没有 id 5 -> 跳过；f2 指定 keep-gap -> 别的队形也留空位（审查 41-1b 建议 2，2026-12-04 改的约定）
  const resRem = refitAcrossFormations(unsorted, "f2", "all", { kind: "remove", ids: [5] }, "keep-gap");
  assert.equal(resRem.skippedFull, 0);
  assert.deepEqual(resRem.patches.map((p) => p.formationId), ["f1", "f2", "f3", "f5"]);
  assert.ok(resRem.patches.every((p) => p.option.key === "keep-gap"));
  // 指定别的摆法（或不指定）时，别的队形照旧各用各的默认摆法
  const resDefault = refitAcrossFormations(unsorted, "f2", "all", { kind: "remove", ids: [5] });
  assert.notEqual(resDefault.patches[0].option.key, "keep-gap");
  assert.notEqual(resDefault.patches[3].option.key, "keep-gap");
});

test("不可变性与确定性：深冻结入参不抛错，同输入两次调用结果深相等", () => {
  const dancers = deepFreeze(makeTemplateDancers("rows-3-2", 5));
  const added = deepFreeze({ id: 9, name: "9号", color: "#336699" });
  const remIds = deepFreeze([2]);

  const a1 = refitAfterAdd(dancers, added);
  const a2 = refitAfterAdd(dancers, added);
  assert.deepEqual(a1, a2);

  const r1 = refitAfterRemove(dancers, remIds);
  const r2 = refitAfterRemove(dancers, remIds);
  assert.deepEqual(r1, r2);

  const o1 = rearrangeOptions(dancers);
  const o2 = rearrangeOptions(dancers);
  assert.deepEqual(o1, o2);

  const formations = deepFreeze<Formation[]>([
    {
      formationId: "a",
      name: "A",
      videoTime: 0,
      dancers: makeTemplateDancers("rows-3-2", 5),
      isAIGenerated: false,
      isManuallyEdited: false,
    },
  ]);
  const b1 = refitAcrossFormations(formations, "a", "all", { kind: "add", dancer: added });
  const b2 = refitAcrossFormations(formations, "a", "all", { kind: "add", dancer: added });
  assert.deepEqual(b1, b2);
});

test("圆形减人和换摆法的分支搜索按模板复用距离矩阵，不把禁用位置带到其他分支", (t) => {
  const solve = t.mock.method(templates, "hungarian");
  const dancers = deepFreeze(makeTemplateDancers("circle-15", 15));
  const remove = refitAfterRemove(dancers, [8]);
  const rearrange = rearrangeOptions(dancers);
  assert.deepEqual(remove.map(option => option.key), ["circle-14", "grid-7x2", "keep-gap"]);
  assert.deepEqual(rearrange.map(option => option.key), ["rows-8-7", "row-15", "column-15"]);
  const matrices = new Set(solve.mock.calls.map(call => call.arguments[0]));
  // 预筛和受限求解各可用一份，给不同次序限制的回退再留一份。搜索分支不应每次都重建。
  const limit = 3 * (templateLibrary(14).length + templateLibrary(15).length);
  assert.ok(matrices.size <= limit, `两种操作共建了 ${matrices.size} 份距离矩阵，上限 ${limit}`);
  for (const matrix of matrices) {
    assert.ok(matrix.every(row => row.every(distance => distance <= Math.hypot(100, 100))), "搜索结束后不能留下禁用标记");
  }
  assert.deepEqual(refitAfterRemove(dancers, [8]), remove);
  assert.deepEqual(rearrangeOptions(dancers), rearrange);
});

test("性能：15 人规模下 refitAfterAdd(14->15)、refitAfterRemove(15->14)、rearrangeOptions(15) 单次中位数 ≤ 150ms", () => {
  const d14 = makeTemplateDancers("rows-4-3-4-3", 14);
  const d15 = makeTemplateDancers("rows-4-4-4-3", 15);
  const added = { id: 99, name: "15号", color: "#112233" };

  const measureMedianMs = (fn: () => void): number => {
    fn(); // 预热 1 次
    const times: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const t0 = performance.now();
      fn();
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return times[2];
  };

  const addMs = measureMedianMs(() => {
    const out = refitAfterAdd(d14, added);
    assert.ok(out.length >= 1);
  });
  const remMs = measureMedianMs(() => {
    const out = refitAfterRemove(d15, [8]);
    assert.ok(out.length >= 2);
  });
  const rearrMs = measureMedianMs(() => {
    const out = rearrangeOptions(d15);
    assert.ok(out.length >= 1);
  });

  assert.ok(addMs <= 150, `refitAfterAdd(14->15) 中位数 ${addMs.toFixed(2)}ms > 150ms`);
  assert.ok(remMs <= 150, `refitAfterRemove(15->14) 中位数 ${remMs.toFixed(2)}ms > 150ms`);
  assert.ok(rearrMs <= 150, `rearrangeOptions(15) 中位数 ${rearrMs.toFixed(2)}ms > 150ms`);
});

// 审查 41-1b 建议 2：当前队形选了「留着空位」，范围扩到别的队形时别的队形也留空位，不自动收拢。
test("refitAcrossFormations：选留着空位时别的队形也留空位", () => {
  const rows = (): FormationDancer[] => makeDancers([
    { x: 30, y: 35 }, { x: 50, y: 35 }, { x: 70, y: 35 },
    { x: 30, y: 65 }, { x: 50, y: 65 }, { x: 70, y: 65 },
  ]);
  const formations = [0, 10].map((time, index) => ({
    formationId: `g${index + 1}`, name: `G${index + 1}`, videoTime: time, dancers: rows(), isAIGenerated: false, isManuallyEdited: true,
  })) as Formation[];
  const kept = refitAcrossFormations(formations, "g1", "all", { kind: "remove", ids: [5] }, "keep-gap");
  assert.equal(kept.patches.length, 2);
  for (const patch of kept.patches) {
    assert.equal(patch.option.key, "keep-gap", `${patch.formationId} 也留空位`);
    assert.deepEqual(patch.dancers.map((d) => [d.id, d.x, d.y]), rows().filter((d) => d.id !== 5).map((d) => [d.id, d.x, d.y]));
  }
  const closed = refitAcrossFormations(formations, "g1", "all", { kind: "remove", ids: [5] });
  assert.ok(closed.patches.every((patch) => patch.option.key !== "keep-gap"), "没选留空位时照旧自动收拢");
});

// 盲审第八轮 2.13：片尾两个队形都是同样的六人三角形，去掉 6 号选「V 字形」、再选「从此往后都去掉」，后一个摆成了 1-2-2。
test("refitAcrossFormations：站同一个形状的队形跟着用选的那种摆法，形状不同的各用各的", () => {
  const at = (id: string, videoTime: number, dancers: FormationDancer[]): Formation =>
    ({ formationId: id, name: id, videoTime, dancers, isAIGenerated: false, isManuallyEdited: true });
  const triangle = makeTemplateDancers("triangle-1-2-3", 6);
  // 同一个三角形，整体挪开、大小也不同，照样是同一个形状。
  const moved = triangle.map((d) => ({ ...d, x: 20 + d.x * 0.7, y: 10 + d.y * 0.8 }));
  const line = makeTemplateDancers("row-6", 6);
  const options = refitAfterRemove(triangle, [6]);
  const chosen = options.find((option) => option.key !== options[0].key && option.key !== "keep-gap")!;
  assert.ok(chosen, "六人三角形去掉一个人有两种重排");
  const batch = refitAcrossFormations([at("a", 0, triangle), at("b", 5, moved), at("c", 9, line)], "a", "from-here", { kind: "remove", ids: [6] }, chosen.key);
  assert.deepEqual(batch.patches.map((patch) => patch.option.key), [chosen.key, chosen.key, refitAfterRemove(line, [6])[0].key]);
});

// 审查 41-1b 建议 6：坐标不是数时三个入口都直接返回空，不能卡死（配对算法遇到 NaN 跳不出循环）。
test("坐标不是有限数时不重排", () => {
  const broken = makeDancers([{ x: Number.NaN, y: 30 }, { x: 40, y: 30 }, { x: 60, y: 30 }]);
  assert.deepEqual(rearrangeOptions(broken), []);
  assert.deepEqual(refitAfterAdd(broken, { id: 9, name: "9" }), []);
  assert.deepEqual(refitAfterRemove(broken, [2]), []);
  const infinite = makeDancers([{ x: 20, y: Number.POSITIVE_INFINITY }, { x: 40, y: 30 }, { x: 60, y: 30 }]);
  assert.deepEqual(rearrangeOptions(infinite), []);
});

// 盲审第八轮 3.9：标过地面的作品里前后两排隔得远，换成 2-1-2 时按两排之间的距离再加一排，从后沿一直排到前沿，名字被切掉。
test("换一种摆法后还占原来那么大的地方，不撑到舞台边上", () => {
  const extent = (list: ReadonlyArray<{ x: number; y: number }>) => ({
    width: Math.max(...list.map((d) => d.x)) - Math.min(...list.map((d) => d.x)),
    height: Math.max(...list.map((d) => d.y)) - Math.min(...list.map((d) => d.y)),
  });
  for (const [id, n, wide, deep] of [["rows-3-2", 5, 1, 2], ["rows-3-2", 5, 1.6, 2.6], ["rows-3-3", 6, 1.4, 2]] as const) {
    const now = makeTemplateDancers(id, n).map((d) => ({ ...d, x: 50 + (d.x - 50) * wide, y: 50 + (d.y - 50) * deep }));
    const before = extent(now);
    const options = rearrangeOptions(now);
    assert.ok(options.length >= 2);
    for (const option of options) {
      const natural = extent(generateTemplate(option.templateId!, n)!);
      const after = extent(option.dancers);
      assert.ok(after.width <= Math.max(before.width, natural.width) + 0.1, `${id} → ${option.key} 宽 ${after.width}`);
      assert.ok(after.height <= Math.max(before.height, natural.height) + 0.1, `${id} → ${option.key} 深 ${after.height}`);
    }
  }
});

// ── 审查第 2 轮 C2（S10）：换一种摆法能换到另一种 2-1-2 / 另一种错开 ──

test("审查 2-C2：姊妹变体（2-1-2 前宽后窄 ↔ 前窄后宽、错开 -l ↔ -r）的编号和区分说法", () => {
  assert.equal(siblingTemplateId("rows-2-1-2-outer"), "rows-2-1-2-inner");
  assert.equal(siblingTemplateId("rows-2-1-2-inner"), "rows-2-1-2-outer");
  assert.equal(siblingTemplateId("rows-2-1-2"), "rows-2-1-2-inner", "旧编号按 outer 算");
  assert.equal(siblingTemplateId("rows-3-3-stagger-l"), "rows-3-3-stagger-r");
  assert.equal(siblingTemplateId("rows-3-3-3-stagger-r"), "rows-3-3-3-stagger-l");
  for (const id of ["rows-3-2", "grid-3x2", "row-5", "triangle-1-2", "v-5", "free"]) {
    assert.equal(siblingTemplateId(id), undefined, id);
    assert.equal(templateVariantLabel(id), undefined, id);
  }
  // 盲审第八轮 3.17：两个按钮叫「前 3 后 2」和「前 3 后 2 2」，看不出后一个是后排拉到和前排一样宽。
  assert.equal(siblingTemplateId("rows-2-3-wide"), undefined);
  assert.equal(templateVariantLabel("rows-2-3-wide"), "各排同宽");
  assert.equal(templateVariantLabel("rows-2-1-2-outer"), "前宽后窄");
  assert.equal(templateVariantLabel("rows-2-1-2"), "前宽后窄");
  assert.equal(templateVariantLabel("rows-2-1-2-inner"), "前窄后宽");
  assert.equal(templateVariantLabel("rows-2-2-stagger-l"), "前排偏左");
  assert.equal(templateVariantLabel("rows-4-4-stagger-r"), "前排偏右");
  // 「前排偏左」：前排比后排靠左（x 小）。
  const left = generateTemplate("rows-3-3-stagger-l", 6)!;
  const meanX = (pts: ReadonlyArray<{ x: number; y: number }>) => pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
  assert.ok(meanX(left.filter((p) => p.y > 50)) < meanX(left.filter((p) => p.y < 50)));
});

test("审查 2-C2：2-1-2 前宽后窄点「换一种摆法」能换到前窄后宽（反过来也行），固定占最后一个名额，前面的候选不变", () => {
  for (const [id, other, variant] of [
    ["rows-2-1-2-outer", "rows-2-1-2-inner", "前窄后宽"],
    ["rows-2-1-2-inner", "rows-2-1-2-outer", "前宽后窄"],
    ["rows-2-1-2", "rows-2-1-2-inner", "前窄后宽"],
  ] as const) {
    const dancers = makeTemplateDancers(id, 5);
    const opts = rearrangeOptions(dancers);
    assert.equal(opts.length, 3, id);
    assertDistinctOptions(opts, `C2 ${id}`);
    const sibling = opts[2];
    assert.equal(sibling.templateId, other, `${id}: ${opts.map((o) => o.templateId).join(" / ")}`);
    assert.equal(sibling.label, "2-1-2（前后错开）");
    assert.equal(sibling.variant, variant);
    // 前面两个和原来一样（点「换一种摆法」先换上的仍是第一个）。
    assert.deepEqual(opts.slice(0, 2).map((o) => o.templateId),
      id.endsWith("inner") ? ["rows-2-3", "rows-3-2-wide"] : ["rows-3-2", "rows-2-3-wide"]);
    // 站位：每人留在原来那一排、同一排左右顺序不变，前后两排左右交错着换位（前排两人往里 / 往外，后排反过来）。
    assertValidOptionGeometry(sibling, dancers, `C2 ${id}`, true);
    const byId = new Map(sibling.dancers.map((d) => [d.id, d]));
    for (const a of dancers) {
      for (const b of dancers) {
        if (a.y - b.y >= 8) assert.ok(byId.get(a.id)!.y > byId.get(b.id)!.y, `${id}: ${a.id} 号仍在 ${b.id} 号前面`);
        if (Math.abs(a.y - b.y) < 0.5 && a.x - b.x >= 5) assert.ok(byId.get(a.id)!.x > byId.get(b.id)!.x, `${id}: 同排左右不翻`);
      }
    }
    const width = (pts: ReadonlyArray<{ x: number; y: number }>, front: boolean) => {
      const row = pts.filter((p) => (front ? p.y > 55 : p.y < 45)).map((p) => p.x);
      return Math.max(...row) - Math.min(...row);
    };
    assert.equal(width(sibling.dancers, true) > width(sibling.dancers, false), variant === "前宽后窄", `${id}: ${variant}`);
  }
});

test("审查 2-C2：每排人数相同的错开（-l ↔ -r）同样换得到；标准站位和加噪站位认成自身时都给得出姊妹变体", () => {
  for (const [id, n] of [["rows-3-3-stagger-l", 6], ["rows-3-3-stagger-r", 6], ["rows-2-2-stagger-l", 4], ["rows-4-4-stagger-r", 8], ["rows-3-3-3-stagger-l", 9]] as const) {
    const opts = rearrangeOptions(makeTemplateDancers(id, n));
    const sibling = opts.find((o) => o.templateId === siblingTemplateId(id));
    assert.ok(sibling, `${id}: ${opts.map((o) => o.templateId).join(" / ")}`);
    assert.equal(sibling!.variant, id.endsWith("-l") ? "前排偏右" : "前排偏左");
    assert.equal(opts.indexOf(sibling!), opts.length - 1, "固定排在最后");
  }
  // 加噪（整体缩放、前后压扁、梯形、抖动、一人丢失）：认成 2-1-2 / 错开自身的，都给得出姊妹变体。
  // 只去掉同名过滤、仍用全局左右顺序约束时一个都给不出；姊妹变体按总位移最小配对时，前后压扁的错开约 1/4 会让两排对调而给不出。
  for (const [id, n] of [["rows-2-1-2-outer", 5], ["rows-2-1-2-inner", 5], ["rows-3-3-stagger-l", 6], ["rows-2-2-stagger-r", 4]] as const) {
    const random = seededRandom(20261214);
    let recognised = 0;
    for (let k = 0; k < 120; k += 1) {
      const dancers = makeDancers(noisyTemplate(id, n, random).points);
      if (regularizeFormation(dancers.map((d) => ({ ...d }))).templateId !== id) continue;
      recognised += 1;
      const opts = rearrangeOptions(dancers);
      assert.ok(opts.some((o) => o.templateId === siblingTemplateId(id)), `${id} #${k}: ${opts.map((o) => o.templateId).join(" / ")}`);
    }
    assert.ok(recognised >= 80, `${id}: 认成自身 ${recognised}`);
  }
});

test("审查 2-C2：别的形状不受影响——没有姊妹变体的不留名额、候选不带区分说法；增减人出的 2-1-2 也带区分说法", () => {
  for (const [id, n] of [["row-5", 5], ["rows-3-2", 5], ["grid-3x2", 6], ["v-6", 6]] as const) {
    const opts = rearrangeOptions(makeTemplateDancers(id, n));
    for (const o of opts) assert.equal(o.variant, o.templateId ? templateVariantLabel(o.templateId) : undefined, `${id}: ${o.key}`);
    assert.equal(siblingTemplateId(id), undefined, id);
    assert.equal(opts.length, 3, `${id}: 没有姊妹变体，三个名额照旧`);
  }
  const sixGrid = makeTemplateDancers("grid-2x3", 6);
  const middleId = sixGrid.find((d) => d.y === 50)!.id;
  const fromSix = refitAfterRemove(sixGrid, [middleId]);
  assert.ok(fromSix[0].templateId?.startsWith("rows-2-1-2-"));
  assert.equal(fromSix[0].variant, templateVariantLabel(fromSix[0].templateId!));
});
