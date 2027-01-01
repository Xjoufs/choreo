/**
 * 增减人自动重排与换摆法纯函数（不依赖 React）。
 *
 * 舞台坐标 0–100，y 越大越靠近观众；人数上限沿用 MAX_TEMPLATE_PEOPLE（15）。
 */

import type { Formation, FormationDancer } from "../types/formation";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { regularizeFormation, rowCandidatesOf, type RegularizedFormation, type ShapePoint } from "./formationShape";
import {
  generateTemplate,
  hungarian,
  keepGapLabel,
  matchTemplate,
  MAX_TEMPLATE_PEOPLE,
  MIN_TEMPLATE_PEOPLE,
  ORDER_DX,
  ORDER_DY,
  siblingTemplateId,
  templateInfo,
  templateLibrary,
  templateVariantLabel,
  type TemplatePoint,
} from "./formationTemplates";

export interface RefitOption {
  /** 稳定标识：模板编号（如 "rows-3-3"、"v-6"）、"free-even"（自由站位重新排匀）、"keep-gap"（留着空位）。 */
  key: string;
  /** 命中标准队形时的模板编号；"free-even" / "keep-gap" 没有。 */
  templateId?: string;
  /** 形状名，取 templateInfo(...).label；"free-even" 给 "自由队形"，"keep-gap" 给 "留着空位"。界面会自己翻译，不要拼句子。 */
  label: string;
  /**
   * 审查第 2 轮 C2：同名的两种摆法怎么区分，取 templateVariantLabel(...)：2-1-2「前宽后窄 / 前窄后宽」，
   * 每排人数相同的错开「前排偏左 / 前排偏右」。别的模板没有。候选条显示在名字后面，界面会自己翻译。
   */
  variant?: string;
  /** 重排后的站位。原有舞者保持传入顺序，新加的人排在最后。id / name / color 等原字段原样带上，只改 x、y、depthLayer。 */
  dancers: FormationDancer[];
  /** 原有舞者位移之和（舞台单位），用来排序。 */
  totalMove: number;
}

export type RefitScope = "this" | "from-here" | "all";

export type RefitChange =
  | { kind: "add"; dancer: Pick<FormationDancer, "id" | "name" | "color" | "unidentified"> }
  | { kind: "remove"; ids: ReadonlyArray<number> };

export interface RefitBatchResult {
  /** 每个被改的队形的新站位（没改的队形不出现）。 */
  patches: Array<{ formationId: string; dancers: FormationDancer[]; option: RefitOption }>;
  /** 因为已满 15 人没加的队形数。 */
  skippedFull: number;
}

export type TemplateFamily =
  | "row"
  | "column"
  | "diagonal-l"
  | "diagonal-r"
  | "v"
  | "inverted-v"
  | "arc"
  | "inverted-arc"
  | "circle"
  | "diamond"
  | "triangle"
  | "grid"
  | "rows"
  | "free";

const STAGE_MIN = 0;
const STAGE_MAX = 100;
const STAGE_CENTER = 50;
const SLOT_ALIGN_EPS = 0.5;
const SAME_POS_EPS = 0.25;
const RELAXED_ORDER_DX = 10;
const RELAXED_ORDER_DY = 12;
const FORBIDDEN_COST = 1e9;
const MAX_BNB_NODES = 16;
const MAX_GREEDY_REPAIR_STEPS = 40;
export const DEFAULT_FREE_STEP = 20;

const FREE_LABEL = () => templateInfo("free")!.label;

interface CachedTemplateMeta {
  id: string;
  family: TemplateFamily;
  rows: number[];
  rowsKey: string;
  rowCount: number;
  complexity: number;
  label: string;
  slots: TemplatePoint[];
}

const templateMetaCache = new Map<string, CachedTemplateMeta | null>();

function getTemplateMeta(templateId: string, count: number): CachedTemplateMeta | null {
  const cacheKey = `${templateId}@${count}`;
  if (templateMetaCache.has(cacheKey)) {
    return templateMetaCache.get(cacheKey)!;
  }
  const slots = generateTemplate(templateId, count);
  const info = slots ? templateInfo(templateId, count) : null;
  if (!slots || !info) {
    templateMetaCache.set(cacheKey, null);
    return null;
  }
  const meta: CachedTemplateMeta = {
    id: templateId,
    family: templateFamilyOf(templateId),
    rows: info.rows,
    rowsKey: info.rows.join("-"),
    rowCount: info.rows.length,
    complexity: info.complexity,
    label: info.label,
    slots,
  };
  templateMetaCache.set(cacheKey, meta);
  return meta;
}

function isRowDescribedFamily(family: TemplateFamily): boolean {
  return family === "rows" || family === "grid" || family === "triangle";
}

function isRowTargetTemplate(meta: CachedTemplateMeta, targetCounts: ReadonlyArray<number>): boolean {
  if (meta.rows.length !== targetCounts.length) return false;
  for (let i = 0; i < targetCounts.length; i += 1) {
    if (meta.rows[i] !== targetCounts[i]) return false;
  }
  if (meta.family === "rows" || meta.family === "grid" || meta.family === "triangle") return true;
  if (targetCounts.length === 1 && meta.family === "row") return true;
  if (targetCounts.every((c) => c === 1) && meta.family === "column") return true;
  // 1-2-1 在模板库里单独归为 diamond-4（rowsPoints([1, 2, 1])）
  if (meta.id === "diamond-4" && meta.rowsKey === "1-2-1") return true;
  return false;
}

/** 根据认出模板的吸附点 y（从前到后）计算删人后每排剩余人数（减到 0 的排移除）。 */
function remainingRowCountsAfterRemove(
  snappedPoints: ReadonlyArray<{ id: number; y: number }>,
  removedSet: ReadonlySet<number>,
): number[] {
  const buckets = new Map<number, number[]>();
  for (const p of snappedPoints) {
    const key = Math.round(p.y * 10) / 10;
    const list = buckets.get(key);
    if (list) list.push(p.id);
    else buckets.set(key, [p.id]);
  }
  const orderedRows = [...buckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, ids]) => ids);
  const nextCounts: number[] = [];
  for (const ids of orderedRows) {
    const rem = ids.filter((id) => !removedSet.has(id)).length;
    if (rem > 0) nextCounts.push(rem);
  }
  return nextCounts;
}

interface PreferredRowTarget {
  counts: number[];
  /** 加人时用于并列决胜（靠后的排优先，下标越大越靠后）。 */
  tieRowIndex: number;
}

const round2 = (value: number): number => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const clampStage = (value: number): number => {
  const clamped = Math.min(STAGE_MAX, Math.max(STAGE_MIN, value));
  return round2(clamped);
};

/** 从模板编号提取「同一族」标识（斜线按方向分，弧/倒弧、V/倒V 分开，circle 与 circle-center 归为 circle）。 */
export function templateFamilyOf(templateId: string): TemplateFamily {
  if (templateId.startsWith("row-")) return "row";
  if (templateId.startsWith("column-")) return "column";
  if (templateId.startsWith("diagonal-l-")) return "diagonal-l";
  if (templateId.startsWith("diagonal-r-")) return "diagonal-r";
  if (templateId.startsWith("v-")) return "v";
  if (templateId.startsWith("inverted-v-")) return "inverted-v";
  if (templateId.startsWith("arc-")) return "arc";
  if (templateId.startsWith("inverted-arc-")) return "inverted-arc";
  if (templateId.startsWith("circle-center-") || templateId.startsWith("circle-")) return "circle";
  if (templateId.startsWith("diamond-")) return "diamond";
  if (templateId.startsWith("triangle-")) return "triangle";
  if (templateId.startsWith("grid-")) return "grid";
  if (templateId.startsWith("rows-")) return "rows";
  return "free";
}

/** 按前后位置分排（与 rowStructureOf 同口径，返回每排的下标，从前排到后排）。 */
export function splitDancerRows(dancers: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>): number[][] {
  if (dancers.length === 0) return [];
  const copy = dancers.map((d) => ({ id: d.id, x: d.x, y: d.y }));
  const { candidates } = rowCandidatesOf(copy);
  const primary = candidates.find((c) => c.isPrimary) ?? candidates[0];
  return primary ? primary.groups : [dancers.map((_, idx) => idx)];
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

function boundsOf(points: ReadonlyArray<{ x: number; y: number }>): Bounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    width: maxX - minX,
    height: maxY - minY,
  };
}

interface FrameTransform {
  cx: number;
  cy: number;
  scaleX: number;
  scaleY: number;
  /** 给了时：放大以后最多占这么宽、这么深（形状本来就更大的照它本来的大小）。 */
  within?: { width: number; height: number };
}

/** 计算当前队形相对认出模板的中心与缩放比例。 */
function frameTransformOf(
  currentDancers: ReadonlyArray<{ x: number; y: number }>,
  recognizedTemplateId?: string,
): FrameTransform {
  const cur = boundsOf(currentDancers);
  let scaleX = 1;
  let scaleY = 1;
  if (recognizedTemplateId) {
    const origSlots = generateTemplate(recognizedTemplateId, currentDancers.length);
    if (origSlots && origSlots.length > 0) {
      const orig = boundsOf(origSlots);
      const hasW = orig.width > 1e-6;
      const hasH = orig.height > 1e-6;
      if (hasW && hasH) {
        scaleX = cur.width / orig.width;
        scaleY = cur.height / orig.height;
      } else if (hasW) {
        scaleX = cur.width / orig.width;
        scaleY = scaleX;
      } else if (hasH) {
        scaleY = cur.height / orig.height;
        scaleX = scaleY;
      }
      if (!Number.isFinite(scaleX) || scaleX <= 0) scaleX = 1;
      if (!Number.isFinite(scaleY) || scaleY <= 0) scaleY = 1;
      scaleX = Math.min(10, Math.max(0.1, scaleX));
      scaleY = Math.min(10, Math.max(0.1, scaleY));
    }
  }
  return { cx: cur.cx, cy: cur.cy, scaleX, scaleY };
}

/** 把标准槽位按中心与缩放摆放，再整体平移（必要时整体等比缩小）回 [0, 100] 内，不逐人夹边。 */
function placeTemplateSlots(
  slots: ReadonlyArray<TemplatePoint>,
  transform: FrameTransform,
): TemplatePoint[] {
  let { scaleX, scaleY } = transform;
  if (transform.within && (scaleX > 1 || scaleY > 1)) {
    const natural = boundsOf(slots);
    if (natural.width > 1e-6) scaleX = Math.min(scaleX, Math.max(1, transform.within.width / natural.width));
    if (natural.height > 1e-6) scaleY = Math.min(scaleY, Math.max(1, transform.within.height / natural.height));
  }
  const raw = slots.map((s) => ({
    x: transform.cx + (s.x - STAGE_CENTER) * scaleX,
    y: transform.cy + (s.y - STAGE_CENTER) * scaleY,
  }));
  const b = boundsOf(raw);
  let pts = raw;
  if (b.width > STAGE_MAX || b.height > STAGE_MAX) {
    const shrink = Math.min(
      1,
      b.width > STAGE_MAX ? STAGE_MAX / b.width : 1,
      b.height > STAGE_MAX ? STAGE_MAX / b.height : 1,
    );
    pts = raw.map((p) => ({
      x: b.cx + (p.x - b.cx) * shrink,
      y: b.cy + (p.y - b.cy) * shrink,
    }));
  }
  const pb = boundsOf(pts);
  let shiftX = 0;
  if (pb.minX < STAGE_MIN) shiftX = STAGE_MIN - pb.minX;
  else if (pb.maxX > STAGE_MAX) shiftX = STAGE_MAX - pb.maxX;
  let shiftY = 0;
  if (pb.minY < STAGE_MIN) shiftY = STAGE_MIN - pb.minY;
  else if (pb.maxY > STAGE_MAX) shiftY = STAGE_MAX - pb.maxY;

  return pts.map((p) => ({
    x: clampStage(p.x + shiftX),
    y: clampStage(p.y + shiftY),
  }));
}

function findOrderViolation(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  assignment: ReadonlyArray<number>,
  orderDx: number,
  orderDy: number,
): [number, number] | null {
  const k = kept.length;
  for (let i = 0; i < k; i += 1) {
    const si = slots[assignment[i]];
    for (let j = i + 1; j < k; j += 1) {
      const sj = slots[assignment[j]];
      const rawDx = kept[i].x - kept[j].x;
      const slotDx = si.x - sj.x;
      if (Math.abs(rawDx) >= orderDx && Math.abs(slotDx) > SLOT_ALIGN_EPS && rawDx * slotDx < 0) {
        return [i, j];
      }
      const rawDy = kept[i].y - kept[j].y;
      const slotDy = si.y - sj.y;
      if (Math.abs(rawDy) >= orderDy && Math.abs(slotDy) > SLOT_ALIGN_EPS && rawDy * slotDy < 0) {
        return [i, j];
      }
    }
  }
  return null;
}

function countOrderViolations(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  assignment: ReadonlyArray<number>,
  orderDx: number,
  orderDy: number,
): number {
  const k = kept.length;
  let count = 0;
  for (let i = 0; i < k; i += 1) {
    const si = slots[assignment[i]];
    for (let j = i + 1; j < k; j += 1) {
      const sj = slots[assignment[j]];
      const rawDx = kept[i].x - kept[j].x;
      const slotDx = si.x - sj.x;
      if (Math.abs(rawDx) >= orderDx && Math.abs(slotDx) > SLOT_ALIGN_EPS && rawDx * slotDx < 0) {
        count += 1;
      }
      const rawDy = kept[i].y - kept[j].y;
      const slotDy = si.y - sj.y;
      if (Math.abs(rawDy) >= orderDy && Math.abs(slotDy) > SLOT_ALIGN_EPS && rawDy * slotDy < 0) {
        count += 1;
      }
    }
  }
  return count;
}

function computeTotalMove(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  assignment: ReadonlyArray<number>,
): number {
  let sum = 0;
  for (let i = 0; i < kept.length; i += 1) {
    const s = slots[assignment[i]];
    sum += Math.hypot(kept[i].x - s.x, kept[i].y - s.y);
  }
  return sum;
}

function buildCostMatrix(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
): number[][] {
  const m = slots.length;
  const k = kept.length;
  return Array.from({ length: m }, (_, i) =>
    i < k
      ? slots.map((s) => Math.hypot(kept[i].x - s.x, kept[i].y - s.y))
      : new Array<number>(m).fill(0),
  );
}

function greedyRepairAssignment(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  initial: ReadonlyArray<number>,
  orderDx: number,
  orderDy: number,
): { assignment: number[]; totalMove: number } | null {
  const k = kept.length;
  const m = slots.length;
  const assign = [...initial];
  let curViol = countOrderViolations(kept, slots, assign, orderDx, orderDy);
  if (curViol === 0) return { assignment: assign, totalMove: computeTotalMove(kept, slots, assign) };

  for (let step = 0; step < MAX_GREEDY_REPAIR_STEPS && curViol > 0; step += 1) {
    // 只尝试涉及当前违例的舞者做交换，大幅减少无谓搜索。
    const bad = new Set<number>();
    for (let i = 0; i < k; i += 1) {
      const si = slots[assign[i]];
      for (let j = i + 1; j < k; j += 1) {
        const sj = slots[assign[j]];
        const rawDx = kept[i].x - kept[j].x;
        const slotDx = si.x - sj.x;
        const rawDy = kept[i].y - kept[j].y;
        const slotDy = si.y - sj.y;
        if (
          (Math.abs(rawDx) >= orderDx && Math.abs(slotDx) > SLOT_ALIGN_EPS && rawDx * slotDx < 0) ||
          (Math.abs(rawDy) >= orderDy && Math.abs(slotDy) > SLOT_ALIGN_EPS && rawDy * slotDy < 0)
        ) {
          bad.add(i);
          bad.add(j);
        }
      }
    }

    let bestSwap: [number, number] | null = null;
    let bestViol = curViol;
    let bestMove = Infinity;

    for (const i of bad) {
      for (let j = 0; j < m; j += 1) {
        if (j === i || (j < i && bad.has(j))) continue;
        const tmp = assign[i];
        assign[i] = assign[j];
        assign[j] = tmp;
        const v = countOrderViolations(kept, slots, assign, orderDx, orderDy);
        if (v < bestViol) {
          bestViol = v;
          bestMove = computeTotalMove(kept, slots, assign);
          bestSwap = [i, j];
        } else if (v === bestViol && v < curViol) {
          const mv = computeTotalMove(kept, slots, assign);
          if (mv < bestMove - 1e-6) {
            bestMove = mv;
            bestSwap = [i, j];
          }
        }
        assign[j] = assign[i];
        assign[i] = tmp;
      }
    }

    if (!bestSwap) break;
    const [a, b] = bestSwap;
    const tmp = assign[a];
    assign[a] = assign[b];
    assign[b] = tmp;
    curViol = bestViol;
  }

  if (curViol === 0) {
    return { assignment: assign, totalMove: computeTotalMove(kept, slots, assign) };
  }
  return null;
}

interface MatchedTemplateResult {
  assignment: number[];
  totalMove: number;
}

/**
 * 在不翻转左右 / 前后顺序（ORDER_DX / ORDER_DY）的约束下，求原有舞者到目标槽位的最小总位移配对。
 * 先跑一次无约束匈牙利（绝大部分情况一步即得全局最优）；有翻转时再结合贪心修复与有限分支定界求解。
 */
function matchOrderPreserving(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  upperBound = Infinity,
  orderDx = ORDER_DX,
  orderDy = ORDER_DY,
): MatchedTemplateResult | null {
  const baseCost = buildCostMatrix(kept, slots);
  const rootAssign = hungarian(baseCost);
  const rootMove = computeTotalMove(kept, slots, rootAssign);
  if (rootMove >= upperBound) return null;

  const rootViol = findOrderViolation(kept, slots, rootAssign, orderDx, orderDy);
  if (!rootViol) {
    return { assignment: rootAssign, totalMove: rootMove };
  }

  return matchOrderPreservingFromRoot(kept, slots, rootAssign, rootMove, rootViol, upperBound, orderDx, orderDy, baseCost);
}

function buildDancersFromAssignment(
  kept: ReadonlyArray<FormationDancer>,
  slots: ReadonlyArray<TemplatePoint>,
  assignment: ReadonlyArray<number>,
  added?: Pick<FormationDancer, "id" | "name" | "color">,
): FormationDancer[] {
  const out: FormationDancer[] = kept.map((dancer, i) => {
    const slot = slots[assignment[i]];
    return {
      ...dancer,
      x: slot.x,
      y: slot.y,
      depthLayer: getDepthLayerForStageY(slot.y),
    };
  });
  if (added) {
    const addedSlot = slots[assignment[kept.length]];
    out.push({
      ...added,
      x: addedSlot.x,
      y: addedSlot.y,
      depthLayer: getDepthLayerForStageY(addedSlot.y),
    });
  }
  return out;
}

function sameFormationPositions(
  a: ReadonlyArray<Pick<FormationDancer, "x" | "y">>,
  b: ReadonlyArray<Pick<FormationDancer, "x" | "y">>,
): boolean {
  if (a.length !== b.length) return false;
  let sameByIndex = true;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y) > SAME_POS_EPS) {
      sameByIndex = false;
      break;
    }
  }
  if (sameByIndex) return true;

  // 也检查忽略舞者顺序的集合重合，避免两个候选摆出完全一样的点集。
  const sortedA = [...a].sort((p, q) => p.y - q.y || p.x - q.x);
  const sortedB = [...b].sort((p, q) => p.y - q.y || p.x - q.x);
  for (let i = 0; i < sortedA.length; i += 1) {
    if (Math.hypot(sortedA[i].x - sortedB[i].x, sortedA[i].y - sortedB[i].y) > SAME_POS_EPS) {
      return false;
    }
  }
  return true;
}

interface EvaluatedTemplateOption {
  option: RefitOption;
  family: TemplateFamily;
  rowCount: number;
  complexity: number;
}

function evaluateTemplateCandidate(
  templateId: string,
  targetCount: number,
  kept: ReadonlyArray<FormationDancer>,
  transform: { cx: number; cy: number; scaleX: number; scaleY: number },
  added?: Pick<FormationDancer, "id" | "name" | "color">,
  upperBound = Infinity,
  orderDx = ORDER_DX,
  orderDy = ORDER_DY,
): EvaluatedTemplateOption | null {
  const rawSlots = generateTemplate(templateId, targetCount);
  const info = rawSlots ? templateInfo(templateId, targetCount) : null;
  if (!rawSlots || !info) return null;
  const placedSlots = placeTemplateSlots(rawSlots, transform);
  const matched = matchOrderPreserving(kept, placedSlots, upperBound, orderDx, orderDy);
  if (!matched) return null;
  const dancers = buildDancersFromAssignment(kept, placedSlots, matched.assignment, added);
  const variant = templateVariantLabel(templateId);
  return {
    option: {
      key: templateId,
      templateId,
      label: info.label,
      ...(variant ? { variant } : {}),
      dancers,
      totalMove: round2(matched.totalMove),
    },
    family: templateFamilyOf(templateId),
    rowCount: info.rows.length,
    complexity: info.complexity,
  };
}

/**
 * 审查第 2 轮 C2：姊妹变体之间只能「前后两排左右交错着换位」——前宽后窄换成前窄后宽时，前排左边那人要从后排左边那人的
 * 左边换到右边（错开的 -l ↔ -r 同理）。全局的左右顺序约束因此一定拒掉它（实测原来从来给不出）。
 * 配对不另找：每人先对上当前模板里的槽位，再换到姊妹模板里同一排、同一个名次的槽位（两种变体的槽位生成顺序一样：
 * 2-1-2 是前左、前右、中、后左、后右，错开是逐排从左到右）。取总位移最小的话，前后排挤得近时会让前后两排对调（实测约 1/4）。
 * 最后只查：所有人前后不颠倒（ORDER_DY），排在同一排（槽位前后相同）的人左右不颠倒（ORDER_DX）。
 * 同一排按槽位认、不按原始前后差：前后压得扁时两排的人原始前后差也可能不到 ORDER_DY（实测约 1/30 的加噪样本）。
 */
function siblingOrderKept(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  assignment: ReadonlyArray<number>,
): boolean {
  for (let i = 0; i < kept.length; i += 1) {
    const si = slots[assignment[i]];
    for (let j = i + 1; j < kept.length; j += 1) {
      const sj = slots[assignment[j]];
      const rawDy = kept[i].y - kept[j].y;
      const slotDy = si.y - sj.y;
      if (Math.abs(rawDy) >= ORDER_DY && Math.abs(slotDy) > SLOT_ALIGN_EPS && rawDy * slotDy < 0) return false;
      if (Math.abs(slotDy) > SLOT_ALIGN_EPS) continue;
      const rawDx = kept[i].x - kept[j].x;
      const slotDx = si.x - sj.x;
      if (Math.abs(rawDx) >= ORDER_DX && Math.abs(slotDx) > SLOT_ALIGN_EPS && rawDx * slotDx < 0) return false;
    }
  }
  return true;
}

function evaluateSiblingCandidate(
  templateId: string,
  currentTemplateId: string,
  kept: ReadonlyArray<FormationDancer>,
  transform: { cx: number; cy: number; scaleX: number; scaleY: number },
): EvaluatedTemplateOption | null {
  const rawSlots = generateTemplate(templateId, kept.length);
  const currentSlots = generateTemplate(currentTemplateId, kept.length);
  const info = rawSlots ? templateInfo(templateId, kept.length) : null;
  if (!rawSlots || !currentSlots || !info || currentSlots.length !== rawSlots.length) return null;
  const placedSlots = placeTemplateSlots(rawSlots, transform);
  // 每人在当前模板里的槽位下标，原样用到姊妹模板上（同一排、同一个名次）。
  const assignment = hungarian(buildCostMatrix(kept, placeTemplateSlots(currentSlots, transform)));
  if (!siblingOrderKept(kept, placedSlots, assignment)) return null;
  const variant = templateVariantLabel(templateId);
  return {
    option: {
      key: templateId,
      templateId,
      label: info.label,
      ...(variant ? { variant } : {}),
      dancers: buildDancersFromAssignment(kept, placedSlots, assignment),
      totalMove: round2(computeTotalMove(kept, placedSlots, assignment)),
    },
    family: templateFamilyOf(templateId),
    rowCount: info.rows.length,
    complexity: info.complexity,
  };
}

function compareByMoveThenMeta(a: EvaluatedTemplateOption, b: EvaluatedTemplateOption): number {
  if (Math.abs(a.option.totalMove - b.option.totalMove) > 1e-6) {
    return a.option.totalMove - b.option.totalMove;
  }
  if (Math.abs(a.complexity - b.complexity) > 1e-6) {
    return a.complexity - b.complexity;
  }
  return a.option.key.localeCompare(b.option.key);
}

interface RootPrecheck {
  id: string;
  family: TemplateFamily;
  rowCount: number;
  complexity: number;
  label: string;
  placedSlots: TemplatePoint[];
  rootAssign: number[];
  rootMove: number;
}

function precheckTemplate(
  templateId: string,
  targetCount: number,
  kept: ReadonlyArray<FormationDancer>,
  transform: { cx: number; cy: number; scaleX: number; scaleY: number },
): RootPrecheck | null {
  const meta = getTemplateMeta(templateId, targetCount);
  if (!meta) return null;
  const placedSlots = placeTemplateSlots(meta.slots, transform);
  const rootAssign = hungarian(buildCostMatrix(kept, placedSlots));
  const rootMove = computeTotalMove(kept, placedSlots, rootAssign);
  return {
    id: templateId,
    family: meta.family,
    rowCount: meta.rowCount,
    complexity: meta.complexity,
    label: meta.label,
    placedSlots,
    rootAssign,
    rootMove,
  };
}

function finishPrecheckCandidate(
  pre: RootPrecheck,
  kept: ReadonlyArray<FormationDancer>,
  added?: Pick<FormationDancer, "id" | "name" | "color">,
  upperBound = Infinity,
  orderDx = ORDER_DX,
  orderDy = ORDER_DY,
  skipOrderCheck = false,
): EvaluatedTemplateOption | null {
  if (pre.rootMove >= upperBound) return null;
  let matched: MatchedTemplateResult | null;
  if (skipOrderCheck) {
    matched = { assignment: pre.rootAssign, totalMove: pre.rootMove };
  } else {
    const rootViol = findOrderViolation(kept, pre.placedSlots, pre.rootAssign, orderDx, orderDy);
    if (!rootViol) {
      matched = { assignment: pre.rootAssign, totalMove: pre.rootMove };
    } else {
      matched = matchOrderPreservingFromRoot(
        kept,
        pre.placedSlots,
        pre.rootAssign,
        pre.rootMove,
        rootViol,
        upperBound,
        orderDx,
        orderDy,
      );
    }
  }
  if (!matched) return null;
  const dancers = buildDancersFromAssignment(kept, pre.placedSlots, matched.assignment, added);
  const variant = templateVariantLabel(pre.id);
  return {
    option: {
      key: pre.id,
      templateId: pre.id,
      label: pre.label,
      ...(variant ? { variant } : {}),
      dancers,
      totalMove: round2(matched.totalMove),
    },
    family: pre.family,
    rowCount: pre.rowCount,
    complexity: pre.complexity,
  };
}

function matchOrderPreservingFromRoot(
  kept: ReadonlyArray<{ x: number; y: number }>,
  slots: ReadonlyArray<TemplatePoint>,
  rootAssign: number[],
  rootMove: number,
  rootViol: [number, number],
  upperBound: number,
  orderDx: number,
  orderDy: number,
  baseCost?: number[][],
): MatchedTemplateResult | null {
  const k = kept.length;
  let bestValid = greedyRepairAssignment(kept, slots, rootAssign, orderDx, orderDy);
  if (bestValid && bestValid.totalMove >= upperBound) {
    bestValid = null;
  }

  interface BnbNode {
    forbidden: Array<[number, number]>;
    assign: number[];
    cost: number;
    viol: [number, number];
  }

  const queue: BnbNode[] = [{ forbidden: [], assign: rootAssign, cost: rootMove, viol: rootViol }];
  let expanded = 0;
  // 每个候选的距离固定。工作矩阵仅限这一次同步搜索，每个分支只改禁用的边，判定后还原。
  // 预筛过的模板到这里再算一次距离，避免为所有待选模板同时保留整张矩阵。
  const distances = baseCost ?? buildCostMatrix(kept, slots);
  const costMatrix = distances.map(row => row.slice());

  while (queue.length > 0 && expanded < MAX_BNB_NODES) {
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i += 1) {
      if (queue[i].cost < queue[bestIdx].cost) bestIdx = i;
    }
    const node = queue.splice(bestIdx, 1)[0];
    const limit = bestValid ? Math.min(upperBound, bestValid.totalMove) : upperBound;
    if (node.cost >= limit - 1e-6) break;

    expanded += 1;
    const [vi, vj] = node.viol;
    const branches: Array<[number, number]> = [
      [vi, node.assign[vi]],
      [vj, node.assign[vj]],
    ];

    for (const edge of branches) {
      if (node.forbidden.some(([r, c]) => r === edge[0] && c === edge[1])) continue;
      const nextForbidden: Array<[number, number]> = [...node.forbidden, edge];
      for (const [r, c] of nextForbidden) costMatrix[r][c] = FORBIDDEN_COST;
      const nextAssign = hungarian(costMatrix);
      let feasible = true;
      let nextMove = 0;
      for (let i = 0; i < k; i += 1) {
        const distance = costMatrix[i][nextAssign[i]];
        if (distance >= FORBIDDEN_COST / 2) {
          feasible = false;
          break;
        }
        nextMove += distance;
      }
      for (const [r, c] of nextForbidden) costMatrix[r][c] = distances[r][c];
      if (!feasible) continue;
      const curLimit = bestValid ? Math.min(upperBound, bestValid.totalMove) : upperBound;
      if (nextMove >= curLimit - 1e-6) continue;

      const nextViol = findOrderViolation(kept, slots, nextAssign, orderDx, orderDy);
      if (!nextViol) {
        bestValid = { assignment: nextAssign, totalMove: nextMove };
      } else {
        queue.push({ forbidden: nextForbidden, assign: nextAssign, cost: nextMove, viol: nextViol });
      }
    }
  }

  return bestValid;
}

/**
 * 对有名字队形挑选候选（加人 / 减人共用）：
 * - 多排类（rows / grid / triangle）给出 preferredRowTargets 时：优先从目标排数对应的行结构模板里挑总位移最小的
 *   （加人并列取靠后的排）；无模板或在不翻转约束下无解时，再退回同族优先规则。
 * - 圆形（circle / circle-center）到圆形：不受左右 / 前后不翻转约束，按总位移最小配对；其他族不放宽。
 * - 其余候选：同族其他排法 + 别的族里各自 totalMove 最小的，按 totalMove 从小到大补到 limit；
 *   保证候选之间站位互不相同（且优先标签各不相同，避免界面出现同名按钮）。
 */
function selectNamedRefitOptions(
  targetCount: number,
  kept: ReadonlyArray<FormationDancer>,
  currentDancers: ReadonlyArray<FormationDancer>,
  recognizedTemplateId: string,
  recognizedRowCount: number,
  limit: number,
  added?: Pick<FormationDancer, "id" | "name" | "color">,
  forbiddenPositions?: ReadonlyArray<ReadonlyArray<Pick<FormationDancer, "x" | "y">>>,
  preferredRowTargets?: ReadonlyArray<PreferredRowTarget>,
): RefitOption[] {
  const transform = frameTransformOf(currentDancers, recognizedTemplateId);
  const curFamily = templateFamilyOf(recognizedTemplateId);
  const isCircleSource = curFamily === "circle";
  const library = templateLibrary(targetCount);

  const samePre: RootPrecheck[] = [];
  const otherPre: RootPrecheck[] = [];
  const preferredPre: Array<{ pre: RootPrecheck; tieRowIndex: number }> = [];

  for (const id of library) {
    const pre = precheckTemplate(id, targetCount, kept, transform);
    if (!pre) continue;
    if (pre.family === curFamily) samePre.push(pre);
    else otherPre.push(pre);

    if (preferredRowTargets && preferredRowTargets.length > 0) {
      const meta = getTemplateMeta(id, targetCount);
      if (meta) {
        for (const target of preferredRowTargets) {
          if (isRowTargetTemplate(meta, target.counts)) {
            preferredPre.push({ pre, tieRowIndex: target.tieRowIndex });
            break;
          }
        }
      }
    }
  }

  const isForbidden = (dancers: ReadonlyArray<Pick<FormationDancer, "x" | "y">>): boolean =>
    Boolean(forbiddenPositions?.some((pos) => sameFormationPositions(dancers, pos)));

  // 返工 1 第 1、2 条：多排类目标每排人数优先挑选默认候选（仍受不翻转约束）。
  let preferredDefault: EvaluatedTemplateOption | null = null;
  if (preferredPre.length > 0) {
    preferredPre.sort(
      (a, b) =>
        a.pre.rootMove - b.pre.rootMove ||
        b.tieRowIndex - a.tieRowIndex ||
        a.pre.complexity - b.pre.complexity ||
        a.pre.id.localeCompare(b.pre.id),
    );
    const evaluatedPreferred: Array<{ item: EvaluatedTemplateOption; tieRowIndex: number }> = [];
    let bestPrefMove = Infinity;
    for (const entry of preferredPre) {
      if (entry.pre.rootMove > bestPrefMove + 1e-6) break;
      const item = finishPrecheckCandidate(entry.pre, kept, added, bestPrefMove + 1e-6);
      if (item && !isForbidden(item.option.dancers)) {
        evaluatedPreferred.push({ item, tieRowIndex: entry.tieRowIndex });
        if (item.option.totalMove < bestPrefMove) bestPrefMove = item.option.totalMove;
      }
    }
    if (evaluatedPreferred.length === 0) {
      for (const entry of preferredPre) {
        const item = finishPrecheckCandidate(
          entry.pre,
          kept,
          added,
          Infinity,
          RELAXED_ORDER_DX,
          RELAXED_ORDER_DY,
        );
        if (item && !isForbidden(item.option.dancers)) {
          evaluatedPreferred.push({ item, tieRowIndex: entry.tieRowIndex });
        }
      }
    }
    if (evaluatedPreferred.length > 0) {
      evaluatedPreferred.sort((a, b) => {
        if (Math.abs(a.item.option.totalMove - b.item.option.totalMove) > 1e-6) {
          return a.item.option.totalMove - b.item.option.totalMove;
        }
        if (a.tieRowIndex !== b.tieRowIndex) return b.tieRowIndex - a.tieRowIndex;
        return compareByMoveThenMeta(a.item, b.item);
      });
      preferredDefault = evaluatedPreferred[0].item;
    }
  }

  // 先按（rows 排数不变优先，再按无约束下界 rootMove）排序，仅在必要时才展开分支定界。
  samePre.sort((a, b) => {
    if (curFamily === "rows") {
      const aKeep = a.rowCount === recognizedRowCount ? 0 : 1;
      const bKeep = b.rowCount === recognizedRowCount ? 0 : 1;
      if (aKeep !== bKeep) return aKeep - bKeep;
    }
    return a.rootMove - b.rootMove || a.complexity - b.complexity || a.id.localeCompare(b.id);
  });

  const sameEvaluated: EvaluatedTemplateOption[] = [];
  const sameDistinctLabels = new Set<string>();
  let sameCutoff = Infinity;
  let sameHasPreferredRow = false;

  for (const pre of samePre) {
    if (preferredDefault && pre.id === preferredDefault.option.key) continue;
    const isSameRowTier = curFamily === "rows" && pre.rowCount === recognizedRowCount;
    if (
      sameDistinctLabels.size >= limit &&
      (!isSameRowTier || sameHasPreferredRow || preferredDefault !== null) &&
      pre.rootMove > sameCutoff + 1e-6
    ) {
      continue;
    }
    // 返工 1 第 3 条：圆形到圆形不受左右 / 前后不翻转约束，直接取最小总位移配对。
    const item = finishPrecheckCandidate(pre, kept, added, Infinity, ORDER_DX, ORDER_DY, isCircleSource);
    if (item && !isForbidden(item.option.dancers)) {
      sameEvaluated.push(item);
      if (isSameRowTier) sameHasPreferredRow = true;
      sameDistinctLabels.add(item.option.label);
      if (sameDistinctLabels.size >= limit) {
        const sortedMoves = sameEvaluated.map((e) => e.option.totalMove).sort((a, b) => a - b);
        sameCutoff = Math.min(sameCutoff, sortedMoves[limit - 1] ?? Infinity);
      }
    }
  }
  // 极端情况下同族在严格门槛无解时，放宽到 (10, 12) 再试一次（仍严格保证 ≥10 / ≥12 不翻转）。
  if (!isCircleSource && !preferredDefault && sameEvaluated.length === 0 && samePre.length > 0) {
    for (const pre of samePre) {
      const item = finishPrecheckCandidate(pre, kept, added, Infinity, RELAXED_ORDER_DX, RELAXED_ORDER_DY);
      if (item && !isForbidden(item.option.dancers)) {
        sameEvaluated.push(item);
      }
    }
  }

  sameEvaluated.sort((a, b) => {
    if (curFamily === "rows") {
      const aKeep = a.rowCount === recognizedRowCount ? 0 : 1;
      const bKeep = b.rowCount === recognizedRowCount ? 0 : 1;
      if (aKeep !== bKeep) return aKeep - bKeep;
    }
    return compareByMoveThenMeta(a, b);
  });

  otherPre.sort((a, b) => a.rootMove - b.rootMove || a.complexity - b.complexity || a.id.localeCompare(b.id));

  const bestByOtherFamily = new Map<TemplateFamily, EvaluatedTemplateOption>();
  const otherEvaluated: EvaluatedTemplateOption[] = [];
  const otherDistinctLabels = new Set<string>();
  let otherCutoff = Infinity;
  const hasDefault = preferredDefault !== null || sameEvaluated.length > 0;
  const neededFromOther = hasDefault ? Math.max(0, limit - 1) : limit;

  for (const pre of otherPre) {
    if (preferredDefault && pre.id === preferredDefault.option.key) continue;
    if (otherDistinctLabels.size >= limit && pre.rootMove > otherCutoff + 1e-6) {
      break;
    }
    const existingFam = bestByOtherFamily.get(pre.family);
    const upper = existingFam && otherDistinctLabels.size >= neededFromOther
      ? Math.min(existingFam.option.totalMove, otherCutoff)
      : otherCutoff;
    if (pre.rootMove > upper + 1e-6) continue;

    const item = finishPrecheckCandidate(pre, kept, added, upper + 1e-6);
    if (item && !isForbidden(item.option.dancers)) {
      otherEvaluated.push(item);
      if (!existingFam || compareByMoveThenMeta(item, existingFam) < 0) {
        bestByOtherFamily.set(pre.family, item);
      }
      otherDistinctLabels.add(item.option.label);
      if (otherDistinctLabels.size >= limit && bestByOtherFamily.size >= limit) {
        const famMoves = [...bestByOtherFamily.values()]
          .map((e) => e.option.totalMove)
          .sort((a, b) => a - b);
        otherCutoff = Math.min(otherCutoff, famMoves[limit - 1] ?? Infinity);
      }
    }
  }
  otherEvaluated.sort(compareByMoveThenMeta);

  const chosen: RefitOption[] = [];
  const usedLabels = new Set<string>();

  const tryPush = (item: EvaluatedTemplateOption, allowSameLabel: boolean): boolean => {
    if (chosen.length >= limit) return false;
    if (!allowSameLabel && usedLabels.has(item.option.label)) return false;
    if (chosen.some((existing) => sameFormationPositions(existing.dancers, item.option.dancers))) {
      return false;
    }
    chosen.push(item.option);
    usedLabels.add(item.option.label);
    return true;
  };

  let remainingSame: EvaluatedTemplateOption[];
  let remainingOther: EvaluatedTemplateOption[];

  if (preferredDefault) {
    tryPush(preferredDefault, true);
    remainingSame = sameEvaluated;
    remainingOther = otherEvaluated;
  } else if (sameEvaluated.length > 0) {
    tryPush(sameEvaluated[0], true);
    remainingSame = sameEvaluated.slice(1);
    remainingOther = otherEvaluated;
  } else if (otherEvaluated.length > 0) {
    tryPush(otherEvaluated[0], true);
    remainingSame = [];
    remainingOther = otherEvaluated.slice(1);
  } else {
    return [];
  }

  if (chosen.length >= limit) return chosen;

  // 别的族里各取 totalMove 最小的代表，与同族其余排法一起按 totalMove 升序排列。
  const bestByOther = new Map<TemplateFamily, EvaluatedTemplateOption>();
  const leftoverOther: EvaluatedTemplateOption[] = [];
  for (const item of remainingOther) {
    if (!bestByOther.has(item.family)) {
      bestByOther.set(item.family, item);
    } else {
      leftoverOther.push(item);
    }
  }

  const primaryPool = [...remainingSame, ...bestByOther.values()].sort(compareByMoveThenMeta);

  // 第一轮：优先不同形状名，避免界面候选条出现重复文案。
  for (const item of primaryPool) {
    if (chosen.length >= limit) break;
    tryPush(item, false);
  }
  // 第二轮：仍未满上限时放开同名限制（但仍要求站位不同）。
  if (chosen.length < limit) {
    for (const item of primaryPool) {
      if (chosen.length >= limit) break;
      tryPush(item, true);
    }
  }
  if (chosen.length < limit) {
    for (const item of leftoverOther) {
      if (chosen.length >= limit) break;
      tryPush(item, false);
    }
  }
  if (chosen.length < limit) {
    for (const item of leftoverOther) {
      if (chosen.length >= limit) break;
      tryPush(item, true);
    }
  }

  return chosen;
}

function refitFreeAdd(
  dancers: ReadonlyArray<FormationDancer>,
  added: Pick<FormationDancer, "id" | "name" | "color">,
): RefitOption {
  const rows = splitDancerRows(dancers);
  // 人数最少的一排，并列取靠后的一排（rows 从前到后排，下标越大越靠后）。
  let targetRowIdx = 0;
  for (let r = 1; r < rows.length; r += 1) {
    if (rows[r].length <= rows[targetRowIdx].length) {
      targetRowIdx = r;
    }
  }
  const targetRow = rows[targetRowIdx];
  const allBounds = boundsOf(dancers);
  const refCenterX = rows.length > 1 || targetRow.length >= 2 ? allBounds.cx : STAGE_CENTER;

  let leftCount = 0;
  let rightCount = 0;
  for (const idx of targetRow) {
    const x = dancers[idx].x;
    if (x < refCenterX - 1e-6) leftCount += 1;
    else if (x > refCenterX + 1e-6) rightCount += 1;
  }
  const side: "left" | "right" = leftCount < rightCount ? "left" : "right";

  const sortedRow = [...targetRow].sort((a, b) => dancers[a].x - dancers[b].x || a - b);
  const rowMinX = dancers[sortedRow[0]].x;
  const rowMaxX = dancers[sortedRow[sortedRow.length - 1]].x;

  let step: number;
  if (sortedRow.length >= 2 && rowMaxX - rowMinX > 1e-6) {
    step = (rowMaxX - rowMinX) / (sortedRow.length - 1);
  } else {
    const otherSteps: number[] = [];
    for (let r = 0; r < rows.length; r += 1) {
      if (r === targetRowIdx || rows[r].length < 2) continue;
      const xs = rows[r].map((idx) => dancers[idx].x);
      const span = Math.max(...xs) - Math.min(...xs);
      if (span > 1e-6) otherSteps.push(span / (rows[r].length - 1));
    }
    if (otherSteps.length > 0) {
      const avgOther = otherSteps.reduce((sum, v) => sum + v, 0) / otherSteps.length;
      step = Math.min(28, Math.max(8, avgOther));
    } else {
      step = DEFAULT_FREE_STEP;
    }
  }

  let newMinX = side === "left" ? rowMinX - step : rowMinX;
  let newMaxX = side === "right" ? rowMaxX + step : rowMaxX;
  if (newMaxX - newMinX > STAGE_MAX) {
    newMinX = STAGE_MIN;
    newMaxX = STAGE_MAX;
  } else if (newMinX < STAGE_MIN) {
    newMaxX += STAGE_MIN - newMinX;
    newMinX = STAGE_MIN;
  } else if (newMaxX > STAGE_MAX) {
    newMinX -= newMaxX - STAGE_MAX;
    newMaxX = STAGE_MAX;
  }

  const totalInRow = sortedRow.length + 1;
  const positions = Array.from({ length: totalInRow }, (_, k) =>
    clampStage(newMinX + ((newMaxX - newMinX) * k) / (totalInRow - 1)),
  );

  const newXByIndex = new Map<number, number>();
  sortedRow.forEach((origIdx, k) => {
    const slotIdx = side === "left" ? k + 1 : k;
    newXByIndex.set(origIdx, positions[slotIdx]);
  });
  const addedX = side === "left" ? positions[0] : positions[totalInRow - 1];
  const addedY = clampStage(
    sortedRow.reduce((sum, idx) => sum + dancers[idx].y, 0) / sortedRow.length,
  );

  let totalMove = 0;
  const outDancers: FormationDancer[] = dancers.map((dancer, idx) => {
    const nx = newXByIndex.has(idx) ? newXByIndex.get(idx)! : dancer.x;
    const ny = dancer.y;
    totalMove += Math.hypot(nx - dancer.x, ny - dancer.y);
    return {
      ...dancer,
      x: nx,
      y: ny,
      depthLayer: getDepthLayerForStageY(ny),
    };
  });
  outDancers.push({
    ...added,
    x: addedX,
    y: addedY,
    depthLayer: getDepthLayerForStageY(addedY),
  });

  return {
    key: "free-even",
    label: FREE_LABEL(),
    dancers: outDancers,
    totalMove: round2(totalMove),
  };
}

function refitFreeRemove(
  dancers: ReadonlyArray<FormationDancer>,
  removedSet: ReadonlySet<number>,
): RefitOption {
  const rows = splitDancerRows(dancers);
  const newXByIndex = new Map<number, number>();

  for (const row of rows) {
    const hasRemoved = row.some((idx) => removedSet.has(dancers[idx].id));
    if (!hasRemoved) continue;
    const remaining = row
      .filter((idx) => !removedSet.has(dancers[idx].id))
      .sort((a, b) => dancers[a].x - dancers[b].x || a - b);
    if (remaining.length === 0) continue;

    const origXs = row.map((idx) => dancers[idx].x);
    const origMinX = Math.min(...origXs);
    const origMaxX = Math.max(...origXs);

    if (remaining.length === 1) {
      newXByIndex.set(remaining[0], clampStage((origMinX + origMaxX) / 2));
    } else {
      remaining.forEach((origIdx, k) => {
        const x = clampStage(origMinX + ((origMaxX - origMinX) * k) / (remaining.length - 1));
        newXByIndex.set(origIdx, x);
      });
    }
  }

  let totalMove = 0;
  const outDancers: FormationDancer[] = [];
  dancers.forEach((dancer, idx) => {
    if (removedSet.has(dancer.id)) return;
    const nx = newXByIndex.has(idx) ? newXByIndex.get(idx)! : dancer.x;
    const ny = dancer.y;
    totalMove += Math.hypot(nx - dancer.x, ny - dancer.y);
    outDancers.push({
      ...dancer,
      x: nx,
      y: ny,
      depthLayer: getDepthLayerForStageY(ny),
    });
  });

  return {
    key: "free-even",
    label: FREE_LABEL(),
    dancers: outDancers,
    totalMove: round2(totalMove),
  };
}

function makeKeepGapOption(kept: ReadonlyArray<FormationDancer>): RefitOption {
  return {
    key: "keep-gap",
    label: keepGapLabel(),
    dancers: kept.map((dancer) => ({
      ...dancer,
      depthLayer: getDepthLayerForStageY(dancer.y),
    })),
    totalMove: 0,
  };
}

/** 坐标不是有限数（读坏的数据）时三个入口都不算：配对算法遇到 NaN 会跳不出循环（审查 41-1b 建议 6）。 */
function hasFinitePositions(dancers: ReadonlyArray<Pick<FormationDancer, "x" | "y">>): boolean {
  return dancers.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y));
}

// 列出候选、选择和切换范围会反复询问同一张原卡。只记最近一份站位的匹配，
// 用弱键避免留住作品。候选每次按当前舞者重建，不复用姓名、颜色或轨迹。
type ShapeMatch = { input: ShapePoint[]; shape: RegularizedFormation<ShapePoint> };
let lastMatch = new WeakMap<readonly FormationDancer[], ShapeMatch>();

function recognizeShape(dancers: readonly FormationDancer[]) {
  const last = lastMatch.get(dancers);
  if (last && last.input.length === dancers.length && dancers.every((d, i) => {
    const p = last.input[i];
    return Object.is(d.id, p.id) && Object.is(d.x, p.x) && Object.is(d.y, p.y) && d.trackingState === p.trackingState;
  })) return last.shape;

  const input = dancers.map(({ id, x, y, trackingState }) => ({ id, x, y, trackingState }));
  const shape = regularizeFormation(input);
  lastMatch = new WeakMap();
  if (input.length <= MAX_TEMPLATE_PEOPLE) lastMatch.set(dancers, { input, shape });
  return shape;
}

/** 加一个人。返回 1–3 个候选，第 0 个是默认。满 15 人或 id 已在场返回 []。0 人时新人放在中心。 */
export function refitAfterAdd(
  dancers: ReadonlyArray<FormationDancer>,
  added: Pick<FormationDancer, "id" | "name" | "color">,
): RefitOption[] {
  return addCandidates(dancers, added, recognizeShape);
}

function addCandidates(
  dancers: ReadonlyArray<FormationDancer>,
  added: Pick<FormationDancer, "id" | "name" | "color">,
  recognize: typeof recognizeShape,
): RefitOption[] {
  if (dancers.length >= MAX_TEMPLATE_PEOPLE) return [];
  if (dancers.some((d) => d.id === added.id)) return [];
  if (!hasFinitePositions(dancers)) return [];

  if (dancers.length === 0) {
    const y = STAGE_CENTER;
    return [
      {
        key: "free-even",
        label: FREE_LABEL(),
        dancers: [
          {
            ...added,
            x: STAGE_CENTER,
            y,
            depthLayer: getDepthLayerForStageY(y),
          },
        ],
        totalMove: 0,
      },
    ];
  }

  const recognized = recognize(dancers);
  if (recognized.confident && recognized.shape !== "free") {
    const curFamily = templateFamilyOf(recognized.templateId);
    let preferredRowTargets: PreferredRowTarget[] | undefined;
    if (isRowDescribedFamily(curFamily) && recognized.rows.length > 0) {
      const minCount = Math.min(...recognized.rows);
      preferredRowTargets = [];
      recognized.rows.forEach((count, rowIdx) => {
        if (count === minCount) {
          const nextCounts = [...recognized.rows];
          nextCounts[rowIdx] += 1;
          preferredRowTargets!.push({ counts: nextCounts, tieRowIndex: rowIdx });
        }
      });
    }
    const options = selectNamedRefitOptions(
      dancers.length + 1,
      dancers,
      dancers,
      recognized.templateId,
      recognized.rows.length,
      3,
      added,
      undefined,
      preferredRowTargets,
    );
    if (options.length > 0) return options;
  }

  return [refitFreeAdd(dancers, added)];
}

/** 留空位和重新排匀用同一份校验与站位，前者不用计算其余候选。 */
function prepareRemoval(dancers: ReadonlyArray<FormationDancer>, removedIds: ReadonlyArray<number>) {
  if (!dancers.length || !removedIds.length || !hasFinitePositions(dancers)) return null;
  const removedSet = new Set(removedIds);
  const kept = dancers.filter((d) => !removedSet.has(d.id));
  if (kept.length === dancers.length) return null;
  return { kept, removedSet, keepGap: makeKeepGapOption(kept) };
}

/** 去掉若干人。返回 0–2 个重排候选，再加最后一个 "keep-gap"（其余人原地不动）。removedIds 里不在场的忽略；一个都没去掉返回 []；剩 0 或 1 人时只返回 "keep-gap"。 */
export function refitAfterRemove(
  dancers: ReadonlyArray<FormationDancer>,
  removedIds: ReadonlyArray<number>,
): RefitOption[] {
  return removeCandidates(dancers, removedIds, recognizeShape);
}

function removeCandidates(
  dancers: ReadonlyArray<FormationDancer>,
  removedIds: ReadonlyArray<number>,
  recognize: typeof recognizeShape,
): RefitOption[] {
  const removal = prepareRemoval(dancers, removedIds);
  if (!removal) return [];
  const { kept, removedSet, keepGap } = removal;
  if (kept.length <= 1) return [keepGap];

  const recognized = recognize(dancers);
  if (
    recognized.confident &&
    recognized.shape !== "free" &&
    kept.length >= MIN_TEMPLATE_PEOPLE &&
    kept.length <= MAX_TEMPLATE_PEOPLE
  ) {
    const curFamily = templateFamilyOf(recognized.templateId);
    let preferredRowTargets: PreferredRowTarget[] | undefined;
    if (isRowDescribedFamily(curFamily) && recognized.rows.length > 0) {
      const targetCounts = remainingRowCountsAfterRemove(recognized.points, removedSet);
      if (targetCounts.length > 0) {
        preferredRowTargets = [{ counts: targetCounts, tieRowIndex: 0 }];
      }
    }
    const options = selectNamedRefitOptions(
      kept.length,
      kept,
      dancers,
      recognized.templateId,
      recognized.rows.length,
      2,
      undefined,
      [keepGap.dancers],
      preferredRowTargets,
    );
    return [...options, keepGap];
  }

  const freeEven = refitFreeRemove(dancers, removedSet);
  if (sameFormationPositions(freeEven.dancers, keepGap.dancers)) {
    return [keepGap];
  }
  return [freeEven, keepGap];
}

/**
 * 人数不变换一种摆法。返回 0–3 个候选，不含和当前站位相同的那个。少于 2 人或多于 15 人返回 []。
 * 当前是 2-1-2 或每排人数相同的错开时，另一种错开方式（姊妹变体）固定占最后一个名额（审查第 2 轮 C2）。
 */
export function rearrangeOptions(dancers: ReadonlyArray<FormationDancer>): RefitOption[] {
  const n = dancers.length;
  if (n < MIN_TEMPLATE_PEOPLE || n > MAX_TEMPLATE_PEOPLE) return [];
  if (!hasFinitePositions(dancers)) return [];

  const recognized = recognizeShape(dancers);
  const limit = 3;

  if (recognized.confident && recognized.shape !== "free") {
    // 人数没变，换一种摆法后还占原来那么大的地方。以前只按每两排之间的距离放大：标过地面的作品里两排本来就隔得远，
    // 换成三排就从舞台后沿一直排到前沿，名字被切掉（盲审第八轮 3.9）。
    const transform = { ...frameTransformOf(dancers, recognized.templateId), within: boundsOf(dancers) };
    const curFamily = templateFamilyOf(recognized.templateId);
    const curLabel = recognized.label;
    const library = templateLibrary(n);
    // 审查第 2 轮 C2（S10）：同族的姊妹变体（2-1-2 的前宽后窄 ↔ 前窄后宽、每排人数相同的错开 -l ↔ -r）和当前同名，
    // 下面按同名过滤时总被别的形状占满名额，全局左右顺序约束也一定拒掉它，永远轮不到。单独算一次（只守前后顺序和同排左右顺序），
    // 固定给它留一个名额（排在最后，前面几个和原来一样）；候选条上用 variant（「前窄后宽」等）和当前的区分。
    const siblingId = siblingTemplateId(recognized.templateId);
    const siblingItem = siblingId !== undefined && library.includes(siblingId)
      ? evaluateSiblingCandidate(siblingId, recognized.templateId, dancers, transform) : null;
    const sibling = siblingItem && !sameFormationPositions(siblingItem.option.dancers, dancers) ? siblingItem : null;

    const prechecked: RootPrecheck[] = [];
    for (const id of library) {
      if (id === recognized.templateId || id === siblingId) continue;
      const pre = precheckTemplate(id, n, dancers, transform);
      if (pre) prechecked.push(pre);
    }
    prechecked.sort((a, b) => a.rootMove - b.rootMove || a.complexity - b.complexity || a.id.localeCompare(b.id));

    const sameEvaluated: EvaluatedTemplateOption[] = [];
    const otherEvaluated: EvaluatedTemplateOption[] = [];
    const distinctNonCurLabels = new Set<string>();
    const bestByFamily = new Map<TemplateFamily, EvaluatedTemplateOption>();
    let cutoff = Infinity;

    for (const pre of prechecked) {
      if (distinctNonCurLabels.size >= limit && pre.rootMove > cutoff + 1e-6) break;
      const isSame = pre.family === curFamily;
      const existingFam = !isSame ? bestByFamily.get(pre.family) : undefined;
      if (existingFam && distinctNonCurLabels.size >= limit && pre.rootMove > existingFam.option.totalMove + 1e-6) {
        continue;
      }
      const item = finishPrecheckCandidate(pre, dancers, undefined, cutoff + 1e-6);
      if (!item) continue;
      if (sameFormationPositions(item.option.dancers, dancers)) continue;
      if (isSame) {
        sameEvaluated.push(item);
      } else {
        otherEvaluated.push(item);
        if (!existingFam || compareByMoveThenMeta(item, existingFam) < 0) {
          bestByFamily.set(pre.family, item);
        }
      }
      if (item.option.label !== curLabel) {
        distinctNonCurLabels.add(item.option.label);
        if (distinctNonCurLabels.size >= limit) {
          const bestNonCur = [...sameEvaluated, ...bestByFamily.values()]
            .filter((e) => e.option.label !== curLabel)
            .map((e) => e.option.totalMove)
            .sort((a, b) => a - b);
          if (bestNonCur.length >= limit) {
            cutoff = Math.min(cutoff, bestNonCur[limit - 1]);
          }
        }
      }
    }

    sameEvaluated.sort(compareByMoveThenMeta);
    otherEvaluated.sort(compareByMoveThenMeta);

    const bestByOtherFamily = new Map<TemplateFamily, EvaluatedTemplateOption>();
    const leftoverOther: EvaluatedTemplateOption[] = [];
    for (const item of otherEvaluated) {
      if (!bestByOtherFamily.has(item.family)) bestByOtherFamily.set(item.family, item);
      else leftoverOther.push(item);
    }

    const primaryPool = [...sameEvaluated, ...bestByOtherFamily.values()].sort(compareByMoveThenMeta);
    const chosen: RefitOption[] = [];
    const usedLabels = new Set<string>();

    const tryPush = (item: EvaluatedTemplateOption, cap: number, allowSameLabel: boolean, allowCurLabel: boolean): boolean => {
      if (chosen.length >= cap) return false;
      if (!allowCurLabel && item.option.label === curLabel) return false;
      if (!allowSameLabel && usedLabels.has(item.option.label)) return false;
      if (chosen.some((existing) => sameFormationPositions(existing.dancers, item.option.dancers))) {
        return false;
      }
      chosen.push(item.option);
      usedLabels.add(item.option.label);
      return true;
    };

    const fillUpTo = (cap: number) => {
      for (const item of primaryPool) {
        if (chosen.length >= cap) break;
        tryPush(item, cap, false, false);
      }
      if (chosen.length < cap) {
        for (const item of primaryPool) {
          if (chosen.length >= cap) break;
          tryPush(item, cap, false, true);
        }
      }
      if (chosen.length < cap) {
        for (const item of primaryPool) {
          if (chosen.length >= cap) break;
          tryPush(item, cap, true, true);
        }
      }
      if (chosen.length < cap) {
        for (const item of leftoverOther) {
          if (chosen.length >= cap) break;
          tryPush(item, cap, false, false);
        }
      }
      if (chosen.length < cap) {
        for (const item of leftoverOther) {
          if (chosen.length >= cap) break;
          tryPush(item, cap, true, true);
        }
      }
    };

    fillUpTo(sibling ? limit - 1 : limit);
    // 姊妹变体放最后一个（点「换一种摆法」先换上的仍是第一个）；和已选的站位重了就照原规则补满。
    if (sibling && !tryPush(sibling, limit, true, true)) fillUpTo(limit);

    return chosen;
  }

  // 自由站位：返回按 matchTemplate 排名最靠前的至多 3 个模板（不要求 confident）。
  const transform = frameTransformOf(dancers);
  const match = matchTemplate(dancers);
  const chosen: RefitOption[] = [];
  const triedIds = new Set<string>();

  const tryTemplateId = (id: string): void => {
    if (chosen.length >= limit || triedIds.has(id)) return;
    triedIds.add(id);
    const item = evaluateTemplateCandidate(id, n, dancers, transform);
    if (!item) return;
    if (sameFormationPositions(item.option.dancers, dancers)) return;
    if (chosen.some((existing) => sameFormationPositions(existing.dancers, item.option.dancers))) {
      return;
    }
    chosen.push(item.option);
  };

  for (const entry of match.ranking) {
    if (entry.rejected) continue;
    tryTemplateId(entry.templateId);
  }

  // 若 match.ranking 前 5 项因顺序约束拒绝过多导致不足 3 个，从其余模板按 totalMove 补齐。
  if (chosen.length < limit) {
    const rest: EvaluatedTemplateOption[] = [];
    for (const id of templateLibrary(n)) {
      if (triedIds.has(id)) continue;
      const item = evaluateTemplateCandidate(id, n, dancers, transform);
      if (!item) continue;
      if (sameFormationPositions(item.option.dancers, dancers)) continue;
      rest.push(item);
    }
    rest.sort(compareByMoveThenMeta);
    for (const item of rest) {
      if (chosen.length >= limit) break;
      if (chosen.some((existing) => sameFormationPositions(existing.dancers, item.option.dancers))) {
        continue;
      }
      chosen.push(item.option);
    }
  }

  return chosen;
}

/**
 * 按范围批量增减人。formations 不要求有序，内部按 videoTime 排。
 * scope: "this" 只改 formationId 这个；"from-here" 改它和时间上在它之后的；"all" 全部。
 * 当前队形（formationId）用 chosenKey 指定的候选（没给或找不到就用默认第 0 个）。别的队形：和当前队形站的是同一个形状的，
 * 跟着用同一种摆法（盲审第八轮 2.13：前后两个都是六人三角形，这个选了「V 字形」，后面那个却摆成 1-2-2）；形状不同的用各自的默认候选。
 * 加人：队形里已经有这个 id 的跳过；满 15 人的跳过并计入 skippedFull。减人：队形里没有这些 id 的跳过。
 */
export function refitAcrossFormations(
  formations: ReadonlyArray<Formation>,
  formationId: string,
  scope: RefitScope,
  change: RefitChange,
  chosenKey?: string,
  /** 已经有空位可直接填时，用该站位，略过用不到的重排候选。 */
  fillVacancy?: (formation: Formation) => RefitOption | undefined,
  /** 编辑器还允许只放新人，站位以匿名点完成避号后的本卡为准。 */
  addChoices?: (dancers: ReadonlyArray<FormationDancer>, options: RefitOption[]) => RefitOption[],
): RefitBatchResult {
  const ordered = formations
    .map((formation, index) => ({ formation, index }))
    .sort((a, b) => a.formation.videoTime - b.formation.videoTime || a.index - b.index)
    .map((entry) => entry.formation);

  const anchorIndex = ordered.findIndex((f) => f.formationId === formationId);
  let targets: Formation[];
  if (scope === "all") {
    targets = ordered;
  } else if (anchorIndex < 0) {
    return { patches: [], skippedFull: 0 };
  } else if (scope === "this") {
    targets = [ordered[anchorIndex]];
  } else {
    targets = ordered.slice(anchorIndex);
  }

  const patches: RefitBatchResult["patches"] = [];
  let nextAnonymousId = -1;
  if (change.kind === "add") {
    if (change.dancer.unidentified || change.dancer.id < 0) return { patches, skippedFull: 0 };
    for (const f of formations) for (const d of f.dancers) nextAnonymousId = Math.min(nextAnonymousId, d.id - 1);
  }
  let skippedFull = 0;
  // 只在这次同步批处理里复用，生成候选与判断同形状共用一次匹配。匿名位改号后是另一份输入。
  const shapes = new Map<ReadonlyArray<FormationDancer>, ReturnType<typeof recognizeShape>>();
  const recognize: typeof recognizeShape = (dancers) => {
    const known = shapes.get(dancers);
    if (known) return known;
    const shape = recognizeShape(dancers);
    shapes.set(dancers, shape);
    return shape;
  };
  const shapeOf = (formation: Formation): string | null => {
    const recognized = recognize(formation.dancers);
    return recognized.confident && recognized.shape !== "free" ? `${recognized.templateId}/${formation.dancers.length}` : null;
  };
  const chosenShape = chosenKey !== undefined && chosenKey !== "keep-gap" && anchorIndex >= 0 && targets.length > 1
    ? shapeOf(ordered[anchorIndex]) : null;
  const pick = (formation: Formation, options: RefitOption[]): RefitOption | undefined => {
    if (options.length === 0) return undefined;
    const follows = formation.formationId === formationId ||
      (chosenShape !== null && shapeOf(formation) === chosenShape);
    return (follows ? options.find((o) => o.key === chosenKey) : undefined) ?? options[0];
  };

  for (const formation of targets) {
    let picked: RefitOption | undefined;
    if (change.kind === "add") {
      if (formation.dancers.some((d) => !d.unidentified && d.id === change.dancer.id)) continue;
      if (formation.dancers.length >= MAX_TEMPLATE_PEOPLE) {
        skippedFull += 1;
        continue;
      }
      // 旧档的匿名位可能仍借用正编号；仅在此编号真的需要加入时解除冲突。
      const conflict = (d: FormationDancer) => d.unidentified && d.id === change.dancer.id;
      const dancers = formation.dancers.some(conflict)
        ? formation.dancers.map(d => conflict(d) ? { ...d, id: nextAnonymousId-- } : d)
        : formation.dancers;
      if (!hasFinitePositions(dancers)) continue;
      picked = fillVacancy?.(formation);
      if (!picked) {
        const options = addCandidates(dancers, change.dancer, recognize);
        picked = pick(formation, addChoices ? addChoices(dancers, options) : options);
      }
    } else {
      const ids = formation.formationId === formationId ? change.ids : change.ids.filter(id =>
        !ordered[anchorIndex]?.dancers.some(d => d.unidentified && d.id === id) &&
        formation.dancers.some(d => !d.unidentified && d.id === id));
      // 当前队形选了「留着空位」：别的队形也留空位，不自动收拢（审查 41-1b 建议 2）。
      picked = chosenKey === "keep-gap"
        ? prepareRemoval(formation.dancers, ids)?.keepGap
        : pick(formation, removeCandidates(formation.dancers, ids, recognize));
    }
    if (picked) patches.push({ formationId: formation.formationId, dancers: picked.dancers, option: picked });
  }

  return { patches, skippedFull };
}
