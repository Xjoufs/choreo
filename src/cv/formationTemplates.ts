/**
 * 标准队形模板引擎（设计稿 1.2 / 1.3，副方案 1.2–1.4）：纯函数，不依赖界面。
 *
 * - generateTemplate(id, n)：按人数参数化生成标准槽位，左右以 x = 50 对称、前后以 y = 50 居中（舞台 0–100，y 大 = 靠前）。
 * - matchTemplate(points, options)：每个候选模板做一一配对（匈牙利算法，≤15 人），允许整体平移、缩放和有限的纵横比
 *   （没有校准时地面估计的前后比例不准），算偏差 + 复杂度扣分，左右 / 前后顺序不能翻转；取分最低的。
 *   最好的模板偏差仍大 → confident = false（上层留原始站位，标「形状待确认」）。
 * - snapToTemplate(dancers, match)：位置换成模板槽位，其余字段不动。
 *
 * 规格（设计稿 1.3）：
 * - 横向步距：每排最多 m 人时 2→28、3→24、4→20、5→17，≥6 人铺满 [8, 92]；所有排共用同一个步距。
 * - 排距：2 排 22、3 排 18、4 排 15（5 排金字塔 / 菱形 12），关于 y = 50 对称；前排 y 大。
 * - 相邻排人数差 1：各排都关于中线对称，后排自然落在前排空隙；人数相同：对齐（方阵 grid）或错开 1/4 步（stagger，两个方向都是候选）。
 * - 一列步距 min(16, 76 / (n − 1))；斜线 45°，横纵跨度 min(68, 24 + 8(n − 1))；V 字两翼 45°（顶角 90°）；
 *   弧线张角 160°、半径 min(36, 20 + 1.6n)；圆 半径 min(36, max(24, 20 + 1.2n))，有一个顶点在正后方。
 */

import type { FormationShape } from "../types/formation";

export interface TemplatePoint { x: number; y: number }

interface TemplateInfo {
  id: string;
  shape: FormationShape;
  /** 中文形状名（队形名「队形 3 · 前 3 后 2」的后缀；2-1-2 叫「2-1-2（前后错开）」）。 */
  label: string;
  /** 每排人数，从离镜头近的一排数起（按槽位的前后位置分）。 */
  rows: number[];
  /** 复杂度扣分（越复杂越高，同样像时选简单的）。 */
  complexity: number;
}

export const MIN_TEMPLATE_PEOPLE = 2;
export const MAX_TEMPLATE_PEOPLE = 15;

/** 每排最多 m 人时的横向步距；≥6 人时铺满 [8, 92]。 */
const STEP_BY_COUNT: Record<number, number> = { 1: 28, 2: 28, 3: 24, 4: 20, 5: 17 };
const FULL_WIDTH = 84;
/** 排数 → 排距。 */
const ROW_GAP_BY_ROWS: Record<number, number> = { 1: 0, 2: 22, 3: 18, 4: 15, 5: 12 };

const round2 = (value: number) => Math.round(value * 100) / 100;

function horizontalStep(maxPerRow: number, staggered = false): number {
  const base = STEP_BY_COUNT[maxPerRow] ?? FULL_WIDTH / Math.max(1, maxPerRow - 1);
  const width = (maxPerRow - 1 + (staggered ? 0.5 : 0)) * base;
  return width > FULL_WIDTH ? FULL_WIDTH / (maxPerRow - 1 + (staggered ? 0.5 : 0)) : base;
}

function rowGap(rowCount: number): number {
  return ROW_GAP_BY_ROWS[rowCount] ?? 60 / Math.max(1, rowCount - 1);
}

/** 以 50 为中心对称摆放：偏移先取两位小数，左右两边正好互为镜像。 */
const at = (offsetX: number, offsetY: number): TemplatePoint => ({ x: 50 + round2(offsetX), y: 50 + round2(offsetY) });

/**
 * 多排（rows / triangle / grid / diamond-4 / diamond-9）：counts 从前排数起；shift 是每排额外的横向偏移（步距的倍数）。
 * wide：人少的排（≥2 人）铺满和最宽一排一样的宽度（如前 2 后 3 里前排两人站在后排两端的正前方），否则各排用同一步距居中。
 */
function rowsPoints(counts: number[], shift: number[] = [], stepOverride?: number, gapOverride?: number, wide = false): TemplatePoint[] {
  const maxPerRow = Math.max(...counts);
  const staggered = shift.some((value) => value !== 0);
  const dx = stepOverride ?? horizontalStep(maxPerRow, staggered);
  const dy = gapOverride ?? rowGap(counts.length);
  const width = (maxPerRow - 1) * dx;
  const out: TemplatePoint[] = [];
  counts.forEach((count, row) => {
    const offsetY = ((counts.length - 1) / 2 - row) * dy;
    const step = wide && count >= 2 ? width / (count - 1) : dx;
    for (let j = 0; j < count; j += 1) out.push(at((j - (count - 1) / 2) * step + (shift[row] ?? 0) * dx, offsetY));
  });
  return out;
}

/** 外接框中心挪到 (50, 50)。 */
function centred(points: Array<{ x: number; y: number }>): TemplatePoint[] {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  return points.map((point) => at(point.x - cx, point.y - cy));
}

function linePoints(n: number, front: "left" | "right"): TemplatePoint[] {
  const span = Math.min(68, 24 + 8 * (n - 1));
  return Array.from({ length: n }, (_, k) => {
    const u = n === 1 ? 0 : k / (n - 1) - 0.5;
    return at(u * span, front === "left" ? -u * span : u * span);
  });
}

function wedgePoints(n: number, apexBack: boolean): TemplatePoint[] {
  const odd = n % 2 === 1;
  const steps = odd ? [0, ...Array.from({ length: (n - 1) / 2 }, (_, k) => k + 1)] : Array.from({ length: n / 2 }, (_, k) => k + 0.5);
  const last = steps[steps.length - 1];
  const h = Math.min(14, 42 / Math.max(0.5, last));
  const raw: TemplatePoint[] = [];
  for (const j of steps) {
    const y = (apexBack ? 1 : -1) * j * h;
    if (j === 0) raw.push({ x: 0, y });
    else raw.push({ x: -j * h, y }, { x: j * h, y });
  }
  return centred(raw);
}

function arcPoints(n: number, opensFront: boolean): TemplatePoint[] {
  const radius = Math.min(36, 20 + 1.6 * n);
  const half = (80 * Math.PI) / 180;
  const raw = Array.from({ length: n }, (_, k) => {
    const phi = -half + (2 * half * k) / (n - 1);
    // 弧形：中间的人在后（y 小），两端靠前，开口朝观众；倒弧形相反。
    return { x: radius * Math.sin(phi), y: (opensFront ? -1 : 1) * radius * Math.cos(phi) };
  });
  return centred(raw);
}

function circlePoints(n: number, withCentre: boolean): TemplatePoint[] {
  const ring = withCentre ? n - 1 : n;
  const radius = Math.min(36, Math.max(24, 20 + 1.2 * n));
  const out = Array.from({ length: ring }, (_, k) => {
    const theta = (2 * Math.PI * k) / ring;
    return { x: radius * Math.sin(theta), y: -radius * Math.cos(theta) };
  });
  if (withCentre) out.push({ x: 0, y: 0 });
  // 奇数人的圆前后不对称：按外接框居中。
  return centred(out);
}

function diamond8(): TemplatePoint[] {
  const a = 30;
  return [at(0, a), at(-a / 2, a / 2), at(a / 2, a / 2), at(-a, 0), at(a, 0), at(-a / 2, -a / 2), at(a / 2, -a / 2), at(0, -a)];
}

/**
 * D2：2-1-2 前后错开（五列等距 26/38/50/62/74，和前 3 后 2 共用列）：
 * - outer（前宽后窄）：前 (26,68)(74,68) / 中 (50,50) / 后 (38,32)(62,32)
 * - inner（前窄后宽）：前 (38,68)(62,68) / 中 (50,50) / 后 (26,32)(74,32)
 */
function twoOneTwoPoints(variant: "outer" | "inner"): TemplatePoint[] {
  const frontHalf = variant === "outer" ? 24 : 12;
  const backHalf = variant === "outer" ? 12 : 24;
  return [
    at(-frontHalf, 18),
    at(frontHalf, 18),
    at(0, 0),
    at(-backHalf, -18),
    at(backHalf, -18),
  ];
}

function isTwoOneTwoCounts(counts: readonly number[] | undefined): boolean {
  return counts !== undefined && counts.length === 3 && counts[0] === 2 && counts[1] === 1 && counts[2] === 2;
}

/* ─── 模板编号 ─────────────────────────────────────────── */

/** 「同一种队形」的口径：斜线按方向分，弧 / 倒弧、V / 倒 V 分开，圆中间有没有人都算圆形。 */
export type TemplateFamily = "row" | "column" | "diagonal-l" | "diagonal-r" | "v" | "inverted-v" | "rows" | "triangle" | "grid"
  | "diamond" | "arc" | "inverted-arc" | "circle" | "free";

interface ParsedTemplate {
  family: TemplateFamily | "circle-center";
  counts?: number[];
  stagger?: "l" | "r";
  wide?: boolean;
  /** D2：2-1-2 前后错开版本（outer = 前宽后窄，inner = 前窄后宽）。 */
  zigzag?: "outer" | "inner";
  n?: number;
  columns?: number;
  rowCount?: number;
}

function parseTemplateId(id: string): ParsedTemplate | null {
  const parsed = parseTemplateIdUnchecked(id);
  if (!parsed || parsed.family === "free") return parsed;
  // 导入的文件里编号可能被改过（如 row-100000000）：人数超出模板范围的编号不认，免得生成上亿个点卡死（审查建议 12）。
  const people = parsed.n ?? (parsed.columns !== undefined && parsed.rowCount !== undefined ? parsed.columns * parsed.rowCount
    : parsed.counts?.reduce((sum, value) => sum + value, 0));
  return people !== undefined && Number.isFinite(people) && people >= 1 && people <= MAX_TEMPLATE_PEOPLE ? parsed : null;
}

function parseTemplateIdUnchecked(id: string): ParsedTemplate | null {
  if (id === "free") return { family: "free" };
  let match = /^(row|column|diagonal-l|diagonal-r|v|inverted-v|diamond|arc|inverted-arc|circle|circle-center)-(\d+)$/.exec(id);
  if (match) return { family: match[1] as ParsedTemplate["family"], n: Number(match[2]) };
  match = /^grid-(\d+)x(\d+)$/.exec(id);
  if (match) return { family: "grid", columns: Number(match[1]), rowCount: Number(match[2]) };
  match = /^(rows|triangle)-(\d+(?:-\d+)+)(?:-stagger-(l|r)|-(wide)|-(outer|inner))?$/.exec(id);
  if (match) {
    return {
      family: match[1] as "rows" | "triangle",
      counts: match[2].split("-").map(Number),
      ...(match[3] ? { stagger: match[3] as "l" | "r" } : {}),
      ...(match[4] ? { wide: true } : {}),
      ...(match[5] ? { zigzag: match[5] as "outer" | "inner" } : {}),
    };
  }
  return null;
}

/** 模板编号属于哪一种队形；不认识的编号算 "free"。 */
export function templateFamilyOf(id: string): TemplateFamily {
  const family = parseTemplateId(id)?.family ?? "free";
  return family === "circle-center" ? "circle" : family;
}

function staggerShift(rowCount: number, side: "l" | "r"): number[] {
  // 前排往 side 那边挪 1/4 步，下一排反向，依次交替（整体仍以中线对称）。
  const sign = side === "l" ? -1 : 1;
  return Array.from({ length: rowCount }, (_, row) => (row % 2 === 0 ? sign : -sign) * 0.25);
}

/**
 * 派活单 C 第 5 条：三排、各排人数不全相同、正好有一对相邻排人数相同（≥ 2 人）、而且另一排人更多时，这一对排的第一排下标
 * （0 = 前两排，1 = 后两排）；否则 null。错开版只挪这两排（前一排往 side 挪 1/4 步、后一排反向），另一排居中不动。
 */
function partialStaggerRun(counts: readonly number[]): number | null {
  if (counts.length !== 3 || counts.every((value) => value === counts[0])) return null;
  const runs = [0, 1].filter((row) => counts[row] === counts[row + 1] && counts[row] >= 2);
  if (runs.length !== 1) return null;
  // 只给「一宽排 + 两窄排」（3-2-2、2-2-3、4-3-3 …）出：两窄排各自站在宽排的空当里，常见的是两窄排前后错开。
  // 窄排 + 两宽排（1-3-3、1-2-2）错开以后多出来的自由度会把别的排法吃掉（mascara 75.8 秒 1-2-4 被 1-3-3 错开版抢走）。
  const other = counts[runs[0] === 0 ? 2 : 0];
  return other > counts[runs[0]] ? runs[0] : null;
}

/** 错开版每排的横向偏移（步距的倍数）：每排人数都相同时全部交替（staggerShift），否则只挪相同人数的那一对相邻排。 */
function staggerShiftFor(counts: readonly number[], side: "l" | "r"): number[] | null {
  if (counts.every((value) => value === counts[0])) return staggerShift(counts.length, side);
  const run = partialStaggerRun(counts);
  if (run === null) return null;
  const sign = side === "l" ? -1 : 1;
  return counts.map((_, row) => (row === run ? sign * 0.25 : row === run + 1 ? -sign * 0.5 : 0));
}

/** 派活单 C 第 4 条：前 2 后 2 的梯形，和 2-1-2 共用列（outer 前 ±24 后 ±12，inner 反过来），两排排距 22。 */
function twoTwoTrapezoidPoints(variant: "outer" | "inner"): TemplatePoint[] {
  const frontHalf = variant === "outer" ? 24 : 12;
  const backHalf = variant === "outer" ? 12 : 24;
  const halfGap = rowGap(2) / 2;
  return [at(-frontHalf, halfGap), at(frontHalf, halfGap), at(-backHalf, -halfGap), at(backHalf, -halfGap)];
}

function isTwoTwoCounts(counts: readonly number[] | undefined): boolean {
  return counts !== undefined && counts.length === 2 && counts[0] === 2 && counts[1] === 2;
}

/** 按编号生成标准槽位（居中到 (50, 50)）；编号不认识或人数对不上时返回 null。 */
export function generateTemplate(id: string, count: number): TemplatePoint[] | null {
  const parsed = parseTemplateId(id);
  if (!parsed || parsed.family === "free" || !(count >= 1)) return null;
  const n = parsed.n;
  switch (parsed.family) {
    case "row":
      return n === count ? rowsPoints([count]) : null;
    case "column": {
      if (n !== count) return null;
      const step = count > 1 ? Math.min(16, 76 / (count - 1)) : 0;
      return Array.from({ length: count }, (_, k) => at(0, ((count - 1) / 2 - k) * step));
    }
    case "diagonal-l":
    case "diagonal-r":
      return n === count ? linePoints(count, parsed.family === "diagonal-l" ? "left" : "right") : null;
    case "v":
    case "inverted-v":
      return n === count && count >= 3 ? wedgePoints(count, parsed.family === "v") : null;
    case "arc":
    case "inverted-arc":
      return n === count && count >= 5 ? arcPoints(count, parsed.family === "arc") : null;
    case "circle":
      return n === count && count >= 5 ? circlePoints(count, false) : null;
    case "circle-center":
      return n === count && count >= 6 ? circlePoints(count, true) : null;
    case "diamond":
      if (n !== count) return null;
      if (count === 4) return rowsPoints([1, 2, 1]);
      if (count === 8) return diamond8();
      if (count === 9) return rowsPoints([1, 2, 3, 2, 1], [], 24, 12);
      return null;
    case "grid": {
      const columns = parsed.columns!;
      const rowCount = parsed.rowCount!;
      return columns * rowCount === count && columns >= 2 && rowCount >= 2
        ? rowsPoints(Array.from({ length: rowCount }, () => columns)) : null;
    }
    case "rows":
    case "triangle": {
      const counts = parsed.counts!;
      if (counts.reduce((sum, value) => sum + value, 0) !== count || counts.some((value) => value < 1)) return null;
      if (parsed.wide && !hasWideVariant(counts)) return null;
      const is212 = parsed.family === "rows" && isTwoOneTwoCounts(counts);
      if (parsed.zigzag) {
        if (is212) return twoOneTwoPoints(parsed.zigzag);
        return parsed.family === "rows" && isTwoTwoCounts(counts) ? twoTwoTrapezoidPoints(parsed.zigzag) : null;
      }
      // 旧数据里的 rows-2-1-2 照常解析、显示，标准样子按 outer（前宽后窄）画。
      if (is212 && !parsed.stagger && !parsed.wide) {
        return twoOneTwoPoints("outer");
      }
      const shift = parsed.stagger ? staggerShiftFor(counts, parsed.stagger) : [];
      if (!shift) return null;
      return rowsPoints(counts, shift, undefined, undefined, parsed.wide === true);
    }
    default:
      return null;
  }
}

/**
 * 审查第 2 轮 C1：2-1-2 的名字按主人 12-14 拍板原话「19 号叫"2-1-2（前后错开）"」。
 * 模板库里只有前后错开的两种（outer / inner），旧数据的 rows-2-1-2 也按 outer 画，所以三个编号都叫这个名字。
 * 英文 "2-1-2 (staggered)"（text/displayNames.ts）。两种错开方式在换摆法的候选条上用 templateVariantLabel 区分。
 */
export const TWO_ONE_TWO_LABEL = "2-1-2（前后错开）";
/** C1 以前自动起的名字后缀（「队形 3 · 2-1-2」）：旧项目里存着的名字，手动改站位时仍认作自动名、跟着换。 */
export const LEGACY_TWO_ONE_TWO_LABEL = "2-1-2";

/**
 * 形状的中文名（存进队形名的后缀，显示时由 displayNames 换语言）；多排按每排人数另起名，见 describeRowCounts。
 * 两种 V 照图上看到的叫（主人 2026-12-25 定）：舞台图下边是观众，尖朝观众的画出来就是一个 V；尖朝后台的是倒 V。
 * 形状编号（v = 尖朝后台、inverted-v = 尖朝观众）是早先按相反的叫法起的，存在作品里，不改。
 */
export const SHAPE_LABELS: Record<Exclude<FormationShape, "rows">, string> = {
  row: "一排", column: "一列", diagonal: "斜线", triangle: "三角形", v: "倒 V 字形", "inverted-v": "V 字形",
  grid: "方阵", diamond: "菱形", arc: "弧形", circle: "圆形", free: "自由队形",
};
/** 减人后不重排的候选叫什么（formationRefit）。 */
export const KEEP_GAP_LABEL = "留着空位";

/**
 * 以前存下来的自动名，两种 V 写的是反的。光看名字分不出是哪一种，要拿形状对：读档时把自动名里的这一段换成现在的叫法，
 * 用户自己起的名字不动。
 */
export function withPicturedWedgeName<T extends { name: string; shape?: string; templateId?: string }>(formation: T): T {
  const shape = templateInfo(formation.templateId ?? "")?.shape ?? formation.shape;
  if (shape !== "v" && shape !== "inverted-v") return formation;
  const name = formation.name.replace(/^((?:队形 \d+|新队形 [^·]+) · )(?:倒 )?V 字形((?: \(副本\))*)$/, `$1${SHAPE_LABELS[shape]}$2`);
  return name === formation.name ? formation : { ...formation, name };
}

export function describeRowCounts(rows: number[]): string {
  if (rows.length === 1) return SHAPE_LABELS.row;
  if (rows.length === 2) return `前 ${rows[0]} 后 ${rows[1]}`;
  if (isTwoOneTwoCounts(rows)) return TWO_ONE_TWO_LABEL;
  return rows.join("-");
}

/**
 * 审查第 2 轮 C2：同一个名字下的两种摆法怎么区分（换摆法候选条上跟在名字后面）。
 * - 2-1-2：outer「前宽后窄」、inner「前窄后宽」（旧编号 rows-2-1-2 按 outer 画，也是前宽后窄）；
 * - 每排人数相同的错开（stagger）：-l 前排往左挪 1/4 步、下一排往右，叫「前排偏左」；-r 反过来「前排偏右」；
 * - 各排拉到一样宽（wide）：「各排同宽」，和站在空当里的那种分开（盲审第八轮 3.17：两个按钮叫「前 3 后 2」和「前 3 后 2 2」）。
 * 别的模板没有同名的另一种摆法，返回 undefined。
 */
export function templateVariantLabel(id: string): string | undefined {
  const parsed = parseTemplateId(id);
  if (!parsed || parsed.family !== "rows" || !parsed.counts) return undefined;
  if ((isTwoOneTwoCounts(parsed.counts) && !parsed.stagger && !parsed.wide) || parsed.zigzag) {
    return (parsed.zigzag ?? "outer") === "outer" ? "前宽后窄" : "前窄后宽";
  }
  if (parsed.stagger) {
    // 派活单 C：三排里只错开后两排（如 3-2-2）时挪的是中间一排，叫「中排偏左 / 偏右」。
    const middle = partialStaggerRun(parsed.counts) === 1;
    return `${middle ? "中排" : "前排"}${parsed.stagger === "l" ? "偏左" : "偏右"}`;
  }
  if (parsed.wide) return "各排同宽";
  return undefined;
}

/** 审查第 2 轮 C2：同族姊妹变体（rows-2-1-2-outer ↔ -inner、…-stagger-l ↔ -stagger-r）；旧编号 rows-2-1-2 按 outer 算。没有时返回 undefined。 */
export function siblingTemplateId(id: string): string | undefined {
  const parsed = parseTemplateId(id);
  if (!parsed || parsed.family !== "rows" || !parsed.counts) return undefined;
  if ((isTwoOneTwoCounts(parsed.counts) && !parsed.stagger && !parsed.wide) || parsed.zigzag) {
    const base = `rows-${parsed.counts.join("-")}`;
    return (parsed.zigzag ?? "outer") === "outer" ? `${base}-inner` : `${base}-outer`;
  }
  if (parsed.stagger) return `rows-${parsed.counts.join("-")}-stagger-${parsed.stagger === "l" ? "r" : "l"}`;
  return undefined;
}

/** 同一排的槽位前后相同，取一位小数当排的位置。 */
const rowLevelOf = (point: { y: number }) => Math.round(point.y * 10) / 10;

/** 站在模板槽位上的点按前后位置分排：每排是点的下标，从前排到后排。 */
export function slotRowGroups(points: ReadonlyArray<{ y: number }>): number[][] {
  const levels = new Map<number, number[]>();
  points.forEach((point, index) => {
    const row = levels.get(rowLevelOf(point));
    if (row) row.push(index);
    else levels.set(rowLevelOf(point), [index]);
  });
  return [...levels.entries()].sort((a, b) => b[0] - a[0]).map(([, row]) => row);
}

/** 模板的形状、中文名、每排人数、复杂度。编号不认识时返回 null。 */
export function templateInfo(id: string, count?: number): TemplateInfo | null {
  const parsed = parseTemplateId(id);
  if (!parsed) return null;
  if (parsed.family === "free") return { id, shape: "free", label: SHAPE_LABELS.free, rows: [], complexity: 0 };
  const n = parsed.n ?? (parsed.counts ? parsed.counts.reduce((sum, value) => sum + value, 0)
    : (parsed.columns ?? 0) * (parsed.rowCount ?? 0));
  const points = generateTemplate(id, count ?? n);
  if (!points) return null;
  const rows = slotRowGroups(points).map((row) => row.length);
  const info = (shape: Exclude<FormationShape, "rows">, complexity: number, label = SHAPE_LABELS[shape]): TemplateInfo =>
    ({ id, shape, label, rows, complexity });
  switch (parsed.family) {
    case "row": return info("row", 0);
    case "column": return info("column", 0);
    case "diagonal-l":
    case "diagonal-r": return info("diagonal", 0.02);
    case "v": return info("v", 0.04);
    case "inverted-v": return info("inverted-v", 0.04);
    case "arc": return info("arc", 0.05);
    case "inverted-arc": return info("arc", 0.05, "倒弧形");
    case "circle": return info("circle", 0.06);
    case "circle-center": return info("circle", 0.08);
    case "diamond": return info("diamond", n === 4 ? 0.04 : 0.08);
    case "grid": return info("grid", parsed.rowCount === 2 ? 0.03 : parsed.rowCount === 3 ? 0.04 : 0.08);
    case "triangle": {
      const counts = parsed.counts!;
      return info("triangle", counts.length <= 2 ? 0.02 : counts.length === 3 ? 0.04 : 0.08);
    }
    case "rows": {
      const counts = parsed.counts!;
      const base = counts.length === 2 ? 0.02 : counts.length === 3 ? 0.04 : 0.08;
      const complexity = base + (parsed.stagger || parsed.wide || parsed.zigzag ? 0.01 : 0) + rowCountJumpPenalty(counts);
      return { id, shape: "rows", label: describeRowCounts(counts), rows, complexity };
    }
    default: return null;
  }
}

/** 一个模板在给定人数下的全部信息。槽位是缓存里的同一份，只读。 */
export interface ResolvedTemplate extends TemplateInfo {
  family: TemplateFamily;
  slots: ReadonlyArray<TemplatePoint>;
}

const resolvedCache = new Map<string, ResolvedTemplate | null>();

/** 编号 + 人数 → 槽位、名字、排数、复杂度；编号不认识、人数对不上或自由队形时返回 null。编号要来自模板库或匹配结果（按编号缓存）。 */
export function resolveTemplate(id: string, count: number): ResolvedTemplate | null {
  const key = `${id}@${count}`;
  let resolved = resolvedCache.get(key);
  if (resolved === undefined) {
    const slots = generateTemplate(id, count);
    const info = slots && templateInfo(id, count);
    resolved = slots && info ? { ...info, family: templateFamilyOf(id), slots } : null;
    resolvedCache.set(key, resolved);
  }
  return resolved;
}

/**
 * 派活单 C 第 5 条「复杂度分级」：三排以上相邻排人数差超过 2 的（1-4-2、2-1-4 …）每多差 1 人多扣 ROW_JUMP_PENALTY，
 * 同样像时选人数差小的排法。原来这些直接不出（随机散点误吸靠它压着），现在出、但排在后面。
 */
const ROW_JUMP_PENALTY = 0.03;
/**
 * 相邻排人数差 > 2 的排法只给这么多人以内、而且人数差不超过 MAX_ROW_JUMP 的出（7 人的 1-4-2、2-1-4、4-1-2、2-4-1，6 人的 1-4-1）。
 * 人更多时这种排法（10 人 1-4-5、13 人 7-5-1）不常见，放出来只多出散点误吸（formationRowHysteresis 散点测试 3.5% → 4.0%）；
 * 8 人也不放：8 人的 1-2-5 加一人该成 2-2-5，9 人没有这种排法，增减人重排对不上（formationRefit「全模板库加一人」）。
 * 人数差 4 的（7 人 1-5-1）同理：加一人后的 2-5-1 没有。
 */
export const MAX_PEOPLE_ROW_JUMP = 7;
const MAX_ROW_JUMP = 3;
function rowCountJumpPenalty(counts: readonly number[]): number {
  if (counts.length < 3) return 0;
  const jump = Math.max(...counts.slice(1).map((value, index) => Math.abs(value - counts[index])));
  return jump > 2 ? ROW_JUMP_PENALTY * (jump - 2) : 0;
}

/** 一组人数（从前排数起）是不是逐排加一 / 减一的金字塔（1-2、2-1、1-2-3、3-2-1 …，从 1 开始或到 1 结束）。 */
function isPyramid(counts: number[]): boolean {
  if (counts.length < 2) return false;
  const up = counts.every((value, index) => value === index + 1);
  const down = counts.every((value, index) => value === counts.length - index);
  return up || down;
}

/** 有没有和居中版不一样的「铺满」版：有一排人数 ≥2 但比最宽的一排少。 */
function hasWideVariant(counts: number[]): boolean {
  const most = Math.max(...counts);
  return counts.some((value) => value >= 2 && value < most);
}

function compositions(n: number, parts: number): number[][] {
  if (parts === 1) return n >= 1 ? [[n]] : [];
  const out: number[][] = [];
  for (let first = 1; first <= n - parts + 1; first += 1) {
    for (const rest of compositions(n - first, parts - 1)) out.push([first, ...rest]);
  }
  return out;
}

const libraryCache = new Map<number, string[]>();

/** n 人可用的全部候选模板编号（2–15 人）。 */
export function templateLibrary(n: number): string[] {
  const cached = libraryCache.get(n);
  if (cached) return cached;
  const ids: string[] = [];
  if (n >= MIN_TEMPLATE_PEOPLE && n <= MAX_TEMPLATE_PEOPLE) {
    ids.push(`row-${n}`, `column-${n}`);
    // 两个人前后左右都错开时不当斜线（两点总能连成一条线），留自由队形。
    if (n >= 3) ids.push(`diagonal-l-${n}`, `diagonal-r-${n}`);
    if (n >= 4) ids.push(`v-${n}`, `inverted-v-${n}`);
    // 4 人的弧线和 V 字几乎一样（2-2 两对宽窄不同），只出 V 字。
    if (n >= 5) ids.push(`arc-${n}`, `inverted-arc-${n}`, `circle-${n}`);
    // 中心 1 人 + 外圈：人少时和多排（如 6 人的 2-3-1）几乎一样，9 人起才单独出。
    if (n >= 9) ids.push(`circle-center-${n}`);
    if (n === 4 || n === 8 || n === 9) ids.push(`diamond-${n}`);
    // 4 排要 8 人起（平均每排 2 人以上），否则多半是散点凑出来的。
    const maxRows = n >= 8 ? 4 : n >= 4 ? 3 : 2;
    for (let parts = 2; parts <= Math.min(maxRows, n - 1); parts += 1) {
      for (const counts of compositions(n, parts)) {
        // 连着两排都只有 1 个人的不当多排（那是一列的一段）。
        // 派活单 C 第 5 条：原来三排以上相邻排人数差 > 2 的一律删掉，7 人常见的 1-4-2、2-1-4、4-1-2 都没了；
        // 现在 MAX_PEOPLE_ROW_JUMP 人以内只删连着两排 1 人的，人数差大的按 rowCountJumpPenalty 多扣分（同样像时选人数差小的）。
        if (counts.some((value, index) => index > 0 && value === 1 && counts[index - 1] === 1)) continue;
        const rowJump = Math.max(0, ...counts.slice(1).map((value, index) => Math.abs(value - counts[index])));
        if (parts >= 3 && rowJump > 2 && (n > MAX_PEOPLE_ROW_JUMP || rowJump > MAX_ROW_JUMP)) continue;
        // 1-2-1 就是 4 人菱形，单独出。
        if (counts.join("-") === "1-2-1") continue;
        const allEqual = counts.every((value) => value === counts[0]);
        if (allEqual && counts[0] >= 2) {
          ids.push(`grid-${counts[0]}x${parts}`);
          if (parts <= 3) ids.push(`rows-${counts.join("-")}-stagger-l`, `rows-${counts.join("-")}-stagger-r`);
          // 派活单 C 第 4 条：前 2 后 2 的梯形（前宽后窄 / 前窄后宽）单独出，方阵不再靠大梯形吃掉它。
          if (counts.join("-") === "2-2") ids.push("rows-2-2-outer", "rows-2-2-inner");
          continue;
        }
        if (counts.join("-") === "2-1-2") {
          ids.push("rows-2-1-2-outer", "rows-2-1-2-inner");
          continue;
        }
        ids.push(`${isPyramid(counts) ? "triangle" : "rows"}-${counts.join("-")}`);
        if (!isPyramid(counts) && hasWideVariant(counts)) ids.push(`rows-${counts.join("-")}-wide`);
        // 派活单 C 第 5 条：三排里有相邻两排人数相同（≥ 2 人，如 3-2-2 后两排、2-2-3 前两排）时，这两排前后错开的版本。
        // 和人数差大的排法一样只给 MAX_PEOPLE_ROW_JUMP 人以内出（11 人 3-3-5 错开版只多出散点误吸）。
        if (n <= MAX_PEOPLE_ROW_JUMP && partialStaggerRun(counts) !== null) ids.push(`rows-${counts.join("-")}-stagger-l`, `rows-${counts.join("-")}-stagger-r`);
      }
    }
    // 15 人 5 排金字塔、10 人 4 排金字塔已在上面（4 排）；15 人 1-2-3-4-5 单独补。
    if (n === 15) ids.push("triangle-1-2-3-4-5", "triangle-5-4-3-2-1");
  }
  libraryCache.set(n, ids);
  return ids;
}

/* ─── 匹配 ─────────────────────────────────────────────── */

/**
 * 判定门槛（偏积极，按合成数据标定，见 tests/formationTemplates.test.ts 与 31-backend-result.md）：
 * 加权均方根偏差 ≤ TAU_RMS × 主跨度，且有把握的人单人最大偏差 ≤ TAU_MAX × 主跨度。
 */
export const TAU_RMS = 0.1;
const TAU_MAX = 0.2;
/**
 * 派活单 B3：有条件放宽的 rms 门槛。模板的排结构就是分排器给的主结构或备选结构时（rowPriors / rowVariants 里有它），
 * rms 门槛用 TAU_RMS_ROW_CONFIRMED，否则仍是 TAU_RMS。开关 RELAX_TAU_FOR_CONFIRMED_ROWS 关掉时一律用 TAU_RMS。
 * 开不开、数字多少，见 .workflow/formation-quality/31-backend-result-b.md「B3」。
 */
export const TAU_RMS_ROW_CONFIRMED = 0.12;
export let RELAX_TAU_FOR_CONFIRMED_ROWS = false;
/** 测试 / 回放对照用：切换 B3 开关，返回原值。 */
export function setRelaxTauForConfirmedRows(on: boolean): boolean {
  const previous = RELAX_TAU_FOR_CONFIRMED_ROWS;
  RELAX_TAU_FOR_CONFIRMED_ROWS = on;
  return previous;
}
/**
 * 派活单 B1：每排整体倾斜（前后 ÷ 左右）的上限。配准里每排一个剪切参数，夹在 ±ROW_TILT_LIMIT：
 * 前排一头稍靠前、一头稍靠后（未命名编舞(5) 卡 9：前排 4、5 号框底差 11 像素）不再全算进偏差。
 */
const ROW_TILT_LIMIT = 0.15;
/**
 * 派活单 B1：同排每人前后偏差先扣掉 ROW_DEPTH_DEADBAND_SHARE × 本模板排距（按配准缩放到原始站位），不足的记 0，再算 rms。
 * 同排里稍靠前、稍靠后一点（卡 20 的 1 号靠前约三分之一排距、卡 16 的 3 号框底高 12 像素）不算偏差。
 */
const ROW_DEPTH_DEADBAND_SHARE = 0.5;
/**
 * 派活单 B4 返工 1：排除靠旧位置顶上的人以后，剩下的有把握的人（权重 ≥ SURE_WEIGHT）至少要这么多个，才排除他。
 * 不够时剩下的点太少，什么都配得像（studio-01 12.0–14.1 秒：排除 1 号后 2、4、3 三点一配就是斜线，1 号被放到最前左端挪了 41 格），
 * 这一组按派活单 A 的规矩处理：不排除、判像不像不放宽。
 */
export const B4_MIN_SURE_KEPT = 4;
/** 主跨度下限（舞台坐标）：人挤成一团时不按团的大小算相对偏差。 */
const MIN_SPAN = 20;
/**
 * 允许的纵横比（前后缩放 ÷ 左右缩放）范围。多排类下限放到 0.4（三排的排距常被地面估计压扁，
 * test2-b、2026-11-12 真机的 2-1-2 都在 0.45 左右）；斜线、V 字等其它形状 0.55（再扁就成了别的角度）。
 */
const ASPECT_RANGE: [number, number] = [0.55, 1.8];
const ASPECT_RANGE_ROWS: [number, number] = [0.4, 1.8];
/**
 * 排结构与分排器一致的多排模板：前后分排已经由按人高归一的深度确认过（低机位、远机位时舞台坐标的前后距离被压得很扁，
 * 两排可能只差 2–3 格），纵横比下限放到 0.08，只要求「排得开」，不要求舞台上前后距离像模板。
 */
const ASPECT_RANGE_CONFIRMED_ROWS: [number, number] = [0.08, 4];
/**
 * 圆形的纵横比单独收紧（2026-11-30 Fable 核对 test2-b 队形 10）：前 4 后 1 的松散一排被压扁的圆配上了，
 * 吸附后前排两人被拉到后半场。圆形压扁超过这个范围就不算圆。
 */
const ASPECT_RANGE_RING: [number, number] = [0.7, 1.45];
const ASPECT_PENALTY = 0.03;
/**
 * 排结构已由分排器（含迟滞候选）确认的多排模板，纵横比下限放宽到 ASPECT_RANGE_CONFIRMED_ROWS；
 * 相应降低纵横比扣分，避免两个多排候选（如 2-3-wide 与 2-1-2）因模板默认宽高比不同盖过真实几何误差。
 */
const CONFIRMED_ROW_ASPECT_PENALTY_SCALE = 0.25;
/**
 * 与分排器给出的排结构一致时的加分（减分）：分排器按人高归一的前后位置、站定误差、遮挡调过门槛（formationShape.ts），
 * 前后分排比舞台坐标可靠，所以给得比较重；门槛附近的另一种分法给一半。只影响排名，不影响「像不像」的判定。
 */
const ROW_PRIOR_BONUS = 0.05;
const ROW_VARIANT_BONUS = 0.025;
/** 顺序约束：原始左右差 ≥ 这么多（舞台坐标）的两个有把握的人，吸附后不能左右颠倒。 */
export const ORDER_DX = 5;
/** 原始左右差 ≥ 这么多、前后差 < ORDER_DY 的两个有把握的人，吸附后不能落在同一列。 */
const ORDER_COLLAPSE_DX = 15;
/** 原始前后差 ≥ 这么多的两个有把握的人，吸附后不能前后颠倒。 */
export const ORDER_DY = 8;
/** 两个槽位左右 / 前后差不到这么多算同一列 / 同一排，谈不上谁左谁右、谁前谁后。 */
export const SLOT_ALIGN_EPS = 0.5;
/** 顺序约束的唯一判法：原来差 rawDelta（≥ limit 才算明显一左一右 / 一前一后）的两人，槽位差 slotDelta 换了边。 */
export function orderFlipped(rawDelta: number, slotDelta: number, limit: number): boolean {
  return Math.abs(rawDelta) >= limit && Math.abs(slotDelta) > SLOT_ALIGN_EPS && rawDelta * slotDelta < 0;
}
/** 权重 ≥ 这个值才算「有把握的人」（参与单人最大偏差和顺序约束）。 */
const SURE_WEIGHT = 0.5;

interface MatchTemplateOptions {
  rejectColumn?: boolean;
  /** 每个人的权重（0..1）：被挡 / 蹲下 0.6，丢失 / 整段兜底 0.25；缺省都是 1。 */
  weights?: number[];
  /** 分排器给出的排结构（每排人数，从前排数起）；排结构与之一致的模板加分。 */
  rowPriors?: number[][];
  /** 门槛附近另一种分法（分开 / 合并）给出的排结构；一致的模板加一半分。 */
  rowVariants?: number[][];
  /**
   * 前后位置可靠（来自按人高归一的深度）时给：两个有把握的人前后差 ≥ 这么多（舞台格），吸附后不能站进同一排
   * （否则会把明显靠后的人拉到前排）。不给时不查。
   */
  sameRowDepthLimit?: number;
  primarySingleRow?: boolean;
  measuredGapRescue?: boolean;
  candidateDepthRescue?: boolean;
  /** 只在这些模板里选（测试用）。 */
  templateIds?: string[];
  /**
   * 派活单 B4：不参与配准的人（下标）。靠旧位置顶上太久，位置不可信：不参与拟合、不计偏差、不查顺序，
   * 其余人配好以后，放进离他（旧位置）最近的空槽位。
   */
  excluded?: number[];
  /**
   * 派活单 B1 / B3：前后位置来自按人高归一的深度（formationShape matchingPoints 的 byDepth）时给 true。
   * 这时排结构就是分排器的主结构或备选结构（rowPriors / rowVariants）的模板，判「像不像」用 judgedRms
   * （每排加倾斜、同排前后偏差扣掉半个排距），B3 开关打开时门槛还放到 TAU_RMS_ROW_CONFIRMED。
   * 不给（缺省）时和派活单 A 一样：rms ≤ TAU_RMS。只在这种情况下放宽，是因为前后噪声主要来自深度换算（框底 12 像素就是 7 格）；
   * 无条件放宽的话随机散点的误吸率从 4.2% 涨到 6.7%（只加倾斜）–15.8%（再扣半个排距），见 tests/formationTemplates.test.ts。
   */
  lenientDepthJudgment?: boolean;
  /**
   * 派活单 C 第 3 条：前后几乎没有纵深（formationShape flatDepthOf：地面换算的前后跨度相对左右跨度很扁，实际纵深也小）时给 true。
   * 这时 V 字、倒 V、斜线、弧线、倒弧线不要（rejected = "depth"）：配准能把前后缩放压到很扁，一横排也配得上 45° 斜线 / 深 V，
   * 吸附后被拉成纵跨半个舞台。
   */
  flatDepth?: boolean;
  /**
   * 派活单 C（过吸，和第 3 条同类）：前后来自按人高归一的深度时给（配准坐标的前后格，= 分排器最小排距）。多排模板（多排、三角、方阵）的
   * 排结构不是分排器的主结构时，按配对量相邻两排有把握的人前后均值的距离：不是备选结构的要 ≥ minRowGap，是备选结构的要
   * ≥ VARIANT_ROW_GAP_SHARE × minRowGap，不够就不要（rejected = "rows"）——分排器看不出来的排，模板不能凭空造出来
   * （aespa 70.7 秒一横排前后只差 0.025 人高，被吸成前 2 后 2）。某一排里没有有把握的人时这一对不量。
   */
  minRowGap?: number;
  /** 派活单 C 第 7 条：迟滞配准时给 true，rowVariants 里的多排也按「排结构已确认」放宽纵横比、判像不像（见 matchTemplate）。 */
  confirmVariants?: boolean;
}

/**
 * 两臂往一头收的形状（V 字、倒 V、弧形、倒弧形）在「前后被拉长」这一侧的纵横比上限，只在每一排的人数和分排器的主结构一致时用
 * （2026-12-25 主人定：V 字队形就显示成 V 字）。
 * 没校准时前后距离是按人高归一的前后差乘固定倍数换算的，机位越高这个差越大（4 米高的机位约是落地机位的 4 倍），
 * 站得比模板深的 V 再乘一层；原来上限 1.8，V 字模板拉不到那么长，左右明明对不上的方阵 / 同宽多排反而赢了
 * （6、8 人的 V 画成方阵，5 人的画成 1-2-2 同宽）。多排模板的排结构确认后早就不要求前后距离像模板（ASPECT_RANGE_CONFIRMED_ROWS），
 * 这里让 V 字和它们站在同一条线上：V 字模板本身比多排模板扁一半左右（6 人 V 每排差 14 格，方阵每排差 18–22 格），所以取多排上限的 2 倍。
 * 压扁那一侧不动（一横排配成深 V 的老问题，见 flatDepth 和 ASPECT_RANGE_UNCALIBRATED 的下限）。
 */
const APEX_SHAPES = new Set<FormationShape>(["v", "inverted-v", "arc"]);
const ASPECT_STRETCH_CONFIRMED_APEX = 2 * ASPECT_RANGE_CONFIRMED_ROWS[1];

/** 派活单 C 第 3 条：flatDepth 时不要的形状。 */
const FLAT_REJECT_SHAPES = new Set<FormationShape>(["v", "inverted-v", "diagonal", "arc"]);

/** 派活单 C 第 7 条：备选结构（分排器门槛 ±ROW_HYSTERESIS 迟滞带里的另一种分法）的排距下限按主门槛的这么多倍（= 1 − ROW_HYSTERESIS）。 */
const VARIANT_ROW_GAP_SHARE = 0.6;

interface TemplateCandidateScore {
  templateId: string;
  cost: number;
  /** 配准偏差（参与排名）。 */
  rms: number;
  /** B1：判「像不像」用的 rms（同排前后偏差扣掉半个本模板排距）；不是多排模板时等于 rms。 */
  judgedRms: number;
  max: number;
  /** 派活单 C 第 6 条：和 judgedRms 同一套残差（每排倾斜、同排扣半个排距）算的有把握的人单人最大偏差。 */
  judgedMax: number;
  aspect: number;
  /** 梯形 k（前后排宽窄差）。 */
  taper: number;
  /** B1：每排的倾斜（前后 ÷ 左右，从前排数起）；不允许倾斜的模板没有这一项。 */
  tilt?: number[];
  rejected?: "order" | "rows" | "depth";
}

interface TemplateMatch {
  /** 命中的模板；confident = false 时仍是分最低的那个（上层按自由队形处理）。 */
  templateId: string;
  /** assignment[i] = 第 i 个人对应的槽位下标。 */
  assignment: number[];
  /** 总分（越低越像）。 */
  cost: number;
  /** 相对主跨度的加权均方根偏差 / 有把握的人单人最大偏差。 */
  rms: number;
  /** B1：判像不像用的 rms（同排前后偏差扣掉半个本模板排距），confident 按它和 TAU_RMS 比。 */
  judgedRms: number;
  max: number;
  confident: boolean;
  /** 分最低的几个候选（调试 / 报告用）。 */
  ranking: TemplateCandidateScore[];
}

/** 最小代价完全匹配（匈牙利算法，O(n³)）；cost[i][j] 第 i 行配第 j 列。返回 rowToCol。 */
export function hungarian(cost: number[][]): number[] {
  const n = cost.length;
  const INF = Number.POSITIVE_INFINITY;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(INF);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF;
      let j1 = 0;
      for (let j = 1; j <= n; j += 1) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j += 1) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= n; j += 1) if (p[j] > 0) out[p[j] - 1] = j - 1;
  return out;
}

/**
 * 配准：槽位 (u, v)（相对 50 的偏移）→ 原始站位
 *   x = cx + sx · u · (1 + k · v / 50)，y = cy + sy · v。
 * k 是「梯形」：前后排宽窄不同（地面估计的透视误差，或者站得前宽后窄）。只取有限范围并扣分。
 * B1：允许倾斜的模板（排类）每排再加一个倾斜 t_r：y 再加 t_r ×（这个槽位相对本排中心的左右距离，按配准缩放后），|t_r| ≤ ROW_TILT_LIMIT。
 */
interface Fit { sx: number; sy: number; cx: number; cy: number; k: number; tilt?: number[] }

/** 模板的排划分（B1）：每个槽位在第几排（从前排数起）、每排槽位的左右中心（相对 50）、相邻排的最小排距。 */
interface SlotRows { rowOf: number[]; centreU: number[]; gap: number }

function slotRowsOf(slots: ReadonlyArray<TemplatePoint>): SlotRows {
  const groups = slotRowGroups(slots);
  const rowOf = new Array<number>(slots.length).fill(0);
  groups.forEach((group, row) => group.forEach((j) => { rowOf[j] = row; }));
  const centreU = groups.map((group) => group.reduce((sum, j) => sum + (slots[j].x - 50), 0) / group.length);
  const levels = groups.map((group) => rowLevelOf(slots[group[0]]));
  const gaps = levels.slice(1).map((level, i) => levels[i] - level);
  return { rowOf, centreU, gap: gaps.length > 0 ? Math.min(...gaps) : 0 };
}

const predictX = (fit: Fit, slot: TemplatePoint) => fit.cx + fit.sx * (slot.x - 50) * (1 + fit.k * (slot.y - 50) / 50);
/** 槽位相对本排中心的左右距离（按配准缩放、含梯形）：倾斜项乘它。 */
const tiltLever = (fit: Fit, slot: TemplatePoint, centreU: number) => fit.sx * (slot.x - 50 - centreU) * (1 + fit.k * (slot.y - 50) / 50);
const predictY = (fit: Fit, slot: TemplatePoint, row?: number, rows?: SlotRows) =>
  fit.cy + fit.sy * (slot.y - 50) +
  (fit.tilt && rows && row !== undefined && row >= 0 ? (fit.tilt[row] ?? 0) * tiltLever(fit, slot, rows.centreU[row]) : 0);

const weightedMean = (values: number[], weights: number[]) => {
  let sum = 0;
  let total = 0;
  values.forEach((value, index) => { sum += value * weights[index]; total += weights[index]; });
  return total > 0 ? sum / total : 0;
};

function rangeOf(values: number[]): number {
  return values.length ? Math.max(...values) - Math.min(...values) : 0;
}

/** 允许的梯形 k（网格取值）：三排时前排宽度 ÷ 后排宽度约 0.3–3.3。 */
const TAPER_GRID = [0, -0.3, 0.3, -0.6, 0.6, -0.9, 0.9, -1.2, 1.2, -1.5, 1.5];
/** D2：2-1-2 已有 outer / inner 两种前后错开模板，梯形范围收到 ±0.5，不靠大梯形吃掉宽窄差。前 2 后 2 的梯形（派活单 C）同。 */
const TAPER_GRID_2_1_2 = [0, -0.25, 0.25, -0.5, 0.5];
/**
 * 派活单 C 第 4 条：方阵（grid）的梯形收到 ±0.3（两排时前后排宽度比约 0.75–1.35）。原来 ±1.5 时前后排宽度可差 2.5 倍，
 * 明显前窄后宽的 4 人（aespa 62.8 秒，后排宽是前排的 2.5 倍）也叫方阵；前 2 后 2 的梯形另有 rows-2-2-outer / inner。
 */
const TAPER_GRID_GRID = [0, -0.15, 0.15, -0.3, 0.3];
const TAPER_PENALTY = 0.03;

/** 加权一元回归 p ≈ c + s · q（q 无变化时返回 null）。 */
function regress(p: number[], q: number[], w: number[]): { s: number; c: number } | null {
  const mq = weightedMean(q, w);
  const mp = weightedMean(p, w);
  let vqq = 0; let vqp = 0;
  q.forEach((_, i) => { vqq += w[i] * (q[i] - mq) ** 2; vqp += w[i] * (q[i] - mq) * (p[i] - mp); });
  if (vqq <= 1e-6) return null;
  const s = vqp / vqq;
  return { s, c: mp - s * mq };
}

/** 给定配对，按加权最小二乘求缩放、梯形与平移（缩放只取正，不能翻转），纵横比、梯形夹在范围里。 */
function fitTransform(
  px: number[], py: number[], slots: TemplatePoint[], w: number[], aspect: [number, number], taperGridCandidate: readonly number[],
  /** B1：给了就每排加一个倾斜；rowOfPerson[i] = 第 i 个人所配槽位在第几排。 */
  tiltRows?: { rows: SlotRows; rowOfPerson: number[] },
): Fit {
  const u = slots.map((slot) => slot.x - 50);
  const v = slots.map((slot) => slot.y - 50);
  const yFit = regress(py, v, w);
  // 先按梯形 k 网格（粗）找左右缩放，取误差最小的 k（k 只有一个参数，网格足够）。
  const taperGrid = taperGridCandidate.length > 1 && regress(v, v, w) ? taperGridCandidate : [0];
  let best: { k: number; s: number; c: number; err: number } | null = null;
  for (const k of taperGrid) {
    const q = u.map((value, i) => value * (1 + k * v[i] / 50));
    const xFit = regress(px, q, w);
    if (!xFit) continue;
    const s = Math.max(0.05, xFit.s);
    const c = weightedMean(px.map((x, i) => x - s * q[i]), w);
    const err = px.reduce((sum, x, i) => sum + w[i] * (x - c - s * q[i]) ** 2, 0);
    if (!best || err < best.err - 1e-9) best = { k, s, c, err };
  }
  let sx = best ? best.s : NaN;
  let sy = yFit ? Math.max(0.05, yFit.s) : NaN;
  const k = best ? best.k : 0;
  if (!Number.isFinite(sx) && !Number.isFinite(sy)) { sx = 1; sy = 1; }
  else if (!Number.isFinite(sx)) sx = sy;
  else if (!Number.isFinite(sy)) sy = sx;
  else {
    const ratio = sy / sx;
    const clamped = Math.min(aspect[1], Math.max(aspect[0], ratio));
    if (clamped !== ratio) {
      // 夹住纵横比：固定比例下重解一个整体缩放（加权最小二乘）。
      const q = u.map((value, i) => value * (1 + k * v[i] / 50));
      const mq = weightedMean(q, w); const mpx = weightedMean(px, w);
      const mv = weightedMean(v, w); const mpy = weightedMean(py, w);
      let num = 0; let den = 0;
      q.forEach((_, i) => {
        num += w[i] * ((q[i] - mq) * (px[i] - mpx) + clamped * (v[i] - mv) * (py[i] - mpy));
        den += w[i] * ((q[i] - mq) ** 2 + clamped * clamped * (v[i] - mv) ** 2);
      });
      const scale = Math.max(0.05, den > 0 ? num / den : 1);
      sx = scale;
      sy = scale * clamped;
    }
  }
  const qx = u.map((value, i) => value * (1 + k * v[i] / 50));
  const cx = weightedMean(px.map((x, i) => x - sx * qx[i]), w);
  let cy = weightedMean(py.map((y, i) => y - sy * v[i]), w);
  if (!tiltRows) return { sx, sy, k, cx, cy };
  // B1：每排一个倾斜，按本排的前后残差对「相对本排中心的左右距离」做加权回归，夹在 ±ROW_TILT_LIMIT；再重算前后平移。
  const base: Fit = { sx, sy, k, cx, cy };
  const lever = slots.map((slot, i) => tiltLever(base, slot, tiltRows.rows.centreU[tiltRows.rowOfPerson[i]] ?? 0));
  const tilt = tiltRows.rows.centreU.map((_, row) => {
    let num = 0;
    let den = 0;
    let members = 0;
    slots.forEach((slot, i) => {
      if (tiltRows.rowOfPerson[i] !== row || !(w[i] > 0)) return;
      members += 1;
      num += w[i] * lever[i] * (py[i] - cy - sy * (slot.y - 50));
      den += w[i] * lever[i] * lever[i];
    });
    return members >= 2 && den > 1e-6 ? Math.max(-ROW_TILT_LIMIT, Math.min(ROW_TILT_LIMIT, num / den)) : 0;
  });
  cy = weightedMean(py.map((y, i) => y - sy * v[i] - tilt[tiltRows.rowOfPerson[i]] * lever[i]), w);
  return { sx, sy, k, cx, cy, tilt };
}

interface EvaluatedCandidate extends TemplateCandidateScore { assignment: number[] }

function evaluateTemplate(
  id: string,
  slots: ReadonlyArray<TemplatePoint>,
  px: number[], py: number[], w: number[], span: number,
  aspectRange: [number, number],
  aspectPenalty: number,
  complexity: number,
  prior: number,
  sameRowDepthLimit: number,
  /** 多排类（rows / triangle / grid / diamond）才允许梯形：2-1-2 收到 ±0.5，V 字、弧线、圆不允许。 */
  taperGrid: readonly number[],
  /** B1：排类模板（一排、多排）的排划分：每排加倾斜；两排以上时同排前后偏差扣掉半个排距。其它形状不给。 */
  slotRows: SlotRows | null = null,
  /** B4：不参与配准的人（w 已是 0）：其余人配好后放进离他最近的空槽位。 */
  excluded: boolean[] = [],
  /** B1：前后来自深度（lenientDepthJudgment）时，一排模板排名也允许整体倾斜。 */
  tiltSingleRow = false,
  /**
   * 派活单 C：flat = 这个模板因前后太扁直接不要（第 3 条）；rowGapMin = 相邻两排有把握的人前后均值至少差这么多，0 = 不查（minRowGap）。
   */
  extra: { flat: boolean; rowGapMin: number; candidateDepthRescue?: boolean; singleRowDeadband?: number } = { flat: false, rowGapMin: 0 },
): EvaluatedCandidate {
  const sx0 = rangeOf(slots.map((slot) => slot.x));
  const sy0 = rangeOf(slots.map((slot) => slot.y));
  const hasBoth = sx0 > 1e-6 && sy0 > 1e-6;
  let fit: Fit;
  {
    const keptX = px.filter((_, i) => !excluded[i]);
    const keptY = py.filter((_, i) => !excluded[i]);
    let sx = sx0 > 1e-6 ? rangeOf(keptX) / sx0 : NaN;
    let sy = sy0 > 1e-6 ? rangeOf(keptY) / sy0 : NaN;
    if (!Number.isFinite(sx) && !Number.isFinite(sy)) { sx = 1; sy = 1; }
    else if (!Number.isFinite(sx)) sx = sy;
    else if (!Number.isFinite(sy)) sy = sx;
    sx = Math.max(0.05, sx); sy = Math.max(0.05, sy);
    const ratio = Math.min(aspectRange[1], Math.max(aspectRange[0], sy / sx));
    const s = Math.sqrt(sx * sy / ratio);
    sx = s; sy = s * ratio;
    const mu = slots.reduce((sum, slot) => sum + slot.x - 50, 0) / slots.length;
    const mv = slots.reduce((sum, slot) => sum + slot.y - 50, 0) / slots.length;
    fit = { sx, sy, k: 0, cx: weightedMean(px, w) - sx * mu, cy: weightedMean(py, w) - sy * mv };
  }
  const anyExcluded = excluded.some(Boolean);
  // B1：一排（只有一排的模板）排名时也允许整体倾斜：一排斜着站（机位不正）不该输给 V 字、弧线。
  // 多排模板排名不倾斜（见下面 judgedRms 的说明）。
  const rankTilt = tiltSingleRow && slotRows !== null && slotRows.centreU.length === 1;
  const rankRow = (j: number) => (rankTilt ? 0 : undefined);
  /** 配对 + 配准交替迭代；pin 给了时那个人固定在那个槽位（B4 逐个试空位用）。 */
  const solve = (start: Fit, pin?: { person: number; slot: number }): { fit: Fit; assignment: number[] } => {
    let current = start;
    let assignment: number[] = [];
    for (let iteration = 0; iteration < 6; iteration += 1) {
      const qx = slots.map((slot) => predictX(current, slot));
      const qy = slots.map((slot, j) => predictY(current, slot, rankRow(j), slotRows ?? undefined));
      // B4：不参与配准的人这一行代价全是 0（固定了槽位时只有那一格可选），只占一个其余人用剩的槽位。
      const cost = px.map((x, i) => qx.map((_, j) => {
        if (pin && i === pin.person) return j === pin.slot ? 0 : 1e12;
        if (pin && j === pin.slot) return 1e12;
        return excluded[i] ? 0 : (x - qx[j]) ** 2 + (py[i] - qy[j]) ** 2;
      }));
      let next = hungarian(cost);
      if (anyExcluded && !pin) next = nearestEmptySlots(next, excluded, px, py, qx, qy);
      const same = next.every((slot, i) => slot === assignment[i]);
      assignment = next;
      current = fitTransform(px, py, assignment.map((j) => slots[j]), w, aspectRange, hasBoth ? taperGrid : [0],
        rankTilt ? { rows: slotRows!, rowOfPerson: assignment.map(() => 0) } : undefined);
      if (same) break;
    }
    return { fit: current, assignment };
  };
  let { fit: solvedFit, assignment } = solve(fit);
  const excludedPeople = excluded.map((value, i) => (value ? i : -1)).filter((i) => i >= 0);
  // B4 返工 1：被排除的人放进空槽位后，和有把握的人之间原来明显的左右顺序（≥ ORDER_DX）、前后顺序（≥ ORDER_DY）不能颠倒。
  // 未命名编舞 151.9–156.7 秒：2 号旧位置 x 63.2 在 5 号（75.7）左边，只按「离旧位置最近」被放进了 5 号右边的空槽。
  const sureKept = w.map((value, i) => (!excluded[i] && value >= SURE_WEIGHT ? i : -1)).filter((i) => i >= 0);
  const keepsOrder = (person: number, slotOf: number[]) => sureKept.every((i) =>
    !orderFlipped(px[person] - px[i], slots[slotOf[person]].x - slots[slotOf[i]].x, ORDER_DX) &&
    !orderFlipped(py[person] - py[i], slots[slotOf[person]].y - slots[slotOf[i]].y, ORDER_DY));
  let excludedOutOfOrder = false;
  if (excludedPeople.length === 1) {
    // B4：只排除了一个人时，「其余人配出最好的模板」逐个试他占哪一格（其余人整组能平移时，交替迭代会停在空位不对的那一边，
    // studio-01 15.8–27.0 秒 3 人等距、4 个槽位，空位在左在右几乎一样好）。先只留下他和有把握的人左右 / 前后顺序没颠倒的那几种
    // （返工 1），其中其余人偏差最小的那几种（差不到 1%）里，挑空位离他旧位置最近的。一种都留不下时这个模板按顺序约束拒掉。
    const person = excludedPeople[0];
    const sse = (trial: { fit: Fit; assignment: number[] }) => px.reduce((sum, x, i) => {
      if (excluded[i]) return sum;
      const slot = slots[trial.assignment[i]];
      return sum + w[i] * ((x - predictX(trial.fit, slot)) ** 2 + (py[i] - predictY(trial.fit, slot, rankRow(trial.assignment[i]), slotRows ?? undefined)) ** 2);
    }, 0);
    const distance = (trial: { fit: Fit; assignment: number[] }) => {
      const slot = slots[trial.assignment[person]];
      return Math.hypot(px[person] - predictX(trial.fit, slot), py[person] - predictY(trial.fit, slot, rankRow(trial.assignment[person]), slotRows ?? undefined));
    };
    const allTrials = slots.map((_, j) => solve(fit, { person, slot: j })).map((trial) => ({ trial, sse: sse(trial), distance: distance(trial) }));
    const ordered = allTrials.filter((item) => keepsOrder(person, item.trial.assignment));
    const trials = ordered.length > 0 ? ordered : allTrials;
    excludedOutOfOrder = ordered.length === 0;
    const bestSse = Math.min(...trials.map((item) => item.sse));
    const chosen = trials.filter((item) => item.sse <= bestSse * 1.01 + 1e-6).sort((a, b) => a.distance - b.distance)[0];
    solvedFit = chosen.trial.fit;
    assignment = chosen.trial.assignment;
  } else if (excludedPeople.length > 1) {
    excludedOutOfOrder = excludedPeople.some((person) => !keepsOrder(person, assignment));
  }
  fit = solvedFit;
  const residuals = px.map((x, i) => Math.hypot(x - predictX(fit, slots[assignment[i]]),
    py[i] - predictY(fit, slots[assignment[i]], rankRow(assignment[i]), slotRows ?? undefined)));
  // B1：判「像不像」另做一次配准：同样的配对，每排加一个整体倾斜（±ROW_TILT_LIMIT）；两排以上的模板同排前后偏差
  // 再扣掉半个本模板排距（按配准缩放到原始站位），不足的记 0。得到 judgedRms，confident 按它判。
  // 排名（cost）仍按不倾斜、不扣的配准：2-1-2 和前 3 后 2 / 前 2 后 3 只差中间那人的前后，排名也扣的话两排模板会把中间那人
  // 整个吞进死区（实测未命名编舞(5) 183.0 秒的 2-1-2 变前 3 后 2、115.6 秒的 V 字变 2-2-1）；排名也倾斜的话，188.1 秒
  // 主人要的前 2 后 3 被 2-1-2 以 0.008 的代价差抢走。
  let judged = residuals;
  // 派活单 C 第 2 条：一排模板（row-n）的同排前后差硬拒（sameRowDepthLimit）也看扣掉整排倾斜以后的前后差，两者取小：
  // 一排整体斜着站（机位不正）时两头前后差可以很大，但扣掉倾斜就在一条线上。取小是因为扣倾斜会让个别一对的差变大
  // （中间靠前的人和右边的人），倾斜只该帮忙、不该多拒（identityAnalysis 测试「前后排换人不合并」）。
  // 多排模板不扣：每排倾斜 ±0.15 能把 12 格的硬拒抵掉一半，被挡的后排会被吞进前排（formationRowHysteresis 两阶段配准）。
  let depthForRows = py;
  if (slotRows) {
    const rowOfPerson = assignment.map((j) => slotRows.rowOf[j]);
    const judgeFit = fitTransform(px, py, assignment.map((j) => slots[j]), w, aspectRange, hasBoth ? taperGrid : [0],
      { rows: slotRows, rowOfPerson });
    const deadband = slotRows.gap > 0 ? ROW_DEPTH_DEADBAND_SHARE * slotRows.gap * judgeFit.sy : (extra.singleRowDeadband ?? 0);
    judged = px.map((x, i) => {
      const slot = slots[assignment[i]];
      const dy = py[i] - predictY(judgeFit, slot, rowOfPerson[i], slotRows);
      return Math.hypot(x - predictX(judgeFit, slot), Math.sign(dy) * Math.max(0, Math.abs(dy) - deadband));
    });
    if (slotRows.centreU.length === 1) {
      depthForRows = py.map((y, i) => y - (judgeFit.tilt?.[rowOfPerson[i]] ?? 0) *
        tiltLever(judgeFit, slots[assignment[i]], slotRows.centreU[rowOfPerson[i]] ?? 0));
    }
    fit = { ...fit, tilt: judgeFit.tilt };
  }
  // 偏差主要看有把握的人：丢失 / 整段兜底的人位置是旧的，按权重的平方计入（只参与配准、占一个槽位）。
  const sureIdx = w.map((value, i) => (value >= SURE_WEIGHT ? i : -1)).filter((i) => i >= 0);
  const maxIdx = sureIdx.length >= 2 ? sureIdx : w.map((value, i) => (value > 0 ? i : -1)).filter((i) => i >= 0);
  const w2 = w.map((value) => value * value);
  const totalW = w2.reduce((sum, value) => sum + value, 0);
  const rmsOf = (values: number[]) => Math.sqrt(values.reduce((sum, r, i) => sum + w2[i] * r * r, 0) / Math.max(1e-9, totalW)) / span;
  const rms = rmsOf(residuals);
  const judgedRms = rmsOf(judged);
  const max = Math.max(...maxIdx.map((i) => residuals[i])) / span;
  const judgedMax = Math.max(...maxIdx.map((i) => judged[i])) / span;
  const aspect = fit.sy / fit.sx;
  const cost = rms + 0.35 * max + (hasBoth ? aspectPenalty * Math.abs(Math.log(aspect)) + TAPER_PENALTY * Math.abs(fit.k) : 0) +
    complexity + prior;
  // 顺序约束：有把握的两个人，原始明显一左一右 / 一前一后，吸附后不能颠倒。
  let rejected: "order" | "rows" | "depth" | undefined;
  // 派活单 C 第 3 条：前后太扁，V 字 / 斜线 / 弧线不要。
  if (extra.flat) rejected = "depth";
  // 派活单 C（过吸）：分排器没确认的排，相邻两排有把握的人前后均值至少要差 rowGapMin。
  if (!rejected && (extra.rowGapMin > 0 || extra.candidateDepthRescue) && slotRows && slotRows.centreU.length >= 2) {
    const rowMeans = slotRows.centreU.map((_, row) => {
      const members = sureIdx.filter((i) => slotRows.rowOf[assignment[i]] === row);
      return members.length > 0 ? members.reduce((sum, i) => sum + py[i], 0) / members.length : undefined;
    });
    if (extra.candidateDepthRescue && rowMeans.every((v) => v !== undefined)) {
      const gaps = rowMeans.slice(1).map((v, i) => rowMeans[i]! - v!);
      sameRowDepthLimit = Math.max(sameRowDepthLimit, Math.min(18, Math.min(...gaps)));
    }
    for (let row = 1; row < rowMeans.length; row += 1) {
      const front = rowMeans[row - 1];
      const back = rowMeans[row];
      if (front !== undefined && back !== undefined && front - back < extra.rowGapMin) { rejected = "rows"; break; }
    }
  }
  // B4 返工 1：被排除的人怎么放都会和有把握的人颠倒顺序时，这个模板不要。
  if (!rejected && excludedOutOfOrder) rejected = "order";
  outer: for (let a = 0; a < sureIdx.length && !rejected; a += 1) {
    for (let b = a + 1; b < sureIdx.length; b += 1) {
      const i = sureIdx[a];
      const j = sureIdx[b];
      const rawDx = px[i] - px[j];
      const slotDx = slots[assignment[i]].x - slots[assignment[j]].x;
      if (orderFlipped(rawDx, slotDx, ORDER_DX)) { rejected = "order"; break outer; }
      // 左右明显分开、前后差不多的两个人，吸附后不能叠进同一列（test2-b 队形 10：最左两人被排成一前一后）。
      if (Math.abs(rawDx) >= ORDER_COLLAPSE_DX && Math.abs(py[i] - py[j]) < ORDER_DY && Math.abs(slotDx) <= SLOT_ALIGN_EPS) { rejected = "order"; break outer; }
      const rawDy = py[i] - py[j];
      const slotDy = slots[assignment[i]].y - slots[assignment[j]].y;
      if (orderFlipped(rawDy, slotDy, ORDER_DY)) { rejected = "order"; break outer; }
      if (Math.min(Math.abs(rawDy), Math.abs(depthForRows[i] - depthForRows[j])) >= sameRowDepthLimit + 2 * (extra.singleRowDeadband ?? 0) && Math.abs(slotDy) <= SLOT_ALIGN_EPS) { rejected = "rows"; break outer; }
    }
  }
  return {
    templateId: id, cost, rms, judgedRms, max, judgedMax, aspect, taper: fit.k, assignment,
    ...(fit.tilt ? { tilt: fit.tilt.map((value) => Math.round(value * 1000) / 1000) } : {}),
    ...(rejected ? { rejected } : {}),
  };
}

/**
 * B4：其余人已经配好；不参与配准的人占着的那些槽位（空槽位）重新分给他们，按到各自旧位置的距离最小（人多时用匈牙利）。
 */
function nearestEmptySlots(
  assignment: number[], excluded: boolean[], px: number[], py: number[], qx: number[], qy: number[],
): number[] {
  const people = assignment.map((_, i) => i).filter((i) => excluded[i]);
  const empty = people.map((i) => assignment[i]);
  const pick = hungarian(people.map((i) => empty.map((j) => (px[i] - qx[j]) ** 2 + (py[i] - qy[j]) ** 2)));
  const out = [...assignment];
  people.forEach((i, k) => { out[i] = empty[pick[k]]; });
  return out;
}

/**
 * 在 n 人的模板库里找最像的标准队形。points 是舞台坐标（0–100，y 大 = 靠前）。
 * 少于 2 人、多于 15 人或坐标无效时返回 free / confident = false。
 */
export function matchTemplate(points: ReadonlyArray<{ x: number; y: number }>, options: MatchTemplateOptions = {}): TemplateMatch {
  const n = points.length;
  const none: TemplateMatch = { templateId: "free", assignment: points.map((_, i) => i), cost: Infinity, rms: Infinity, judgedRms: Infinity, max: Infinity, confident: false, ranking: [] };
  if (n < MIN_TEMPLATE_PEOPLE || n > MAX_TEMPLATE_PEOPLE ||
    points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return none;
  const px = points.map((point) => point.x);
  const py = points.map((point) => point.y);
  const givenWeight = (i: number) => {
    const value = options.weights?.[i];
    return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0.05, value)) : 1;
  };
  // B4：不参与配准的人权重 0。B 返工 1：排除后剩下的有把握的人（权重 ≥ SURE_WEIGHT）不到 B4_MIN_SURE_KEPT 个时不排除，
  // 而且这一组判像不像也不放宽（lenientDepthJudgment 不生效），整个按派活单 A 的规矩处理。
  const excludedSet = new Set((options.excluded ?? []).filter((i) => Number.isInteger(i) && i >= 0 && i < n));
  const keptSure = points.filter((_, i) => !excludedSet.has(i) && givenWeight(i) >= SURE_WEIGHT).length;
  const tooFewKept = excludedSet.size > 0 && keptSure < B4_MIN_SURE_KEPT;
  const excluded = points.map((_, i) => excludedSet.size > 0 && !tooFewKept && excludedSet.has(i));
  const lenientDepth = options.lenientDepthJudgment === true && !tooFewKept;
  const w = points.map((_, i) => (excluded[i] ? 0 : givenWeight(i)));
  const kept = points.map((_, i) => i).filter((i) => !excluded[i]);
  const span = Math.max(MIN_SPAN, rangeOf(kept.map((i) => px[i])), rangeOf(kept.map((i) => py[i])));
  const priorKeys = new Set((options.rowPriors ?? []).map((rows) => rows.join("-")));
  const variantKeys = new Set((options.rowVariants ?? []).map((rows) => rows.join("-")));
  const ids = options.templateIds ?? templateLibrary(n);
  const evaluated: EvaluatedCandidate[] = [];
  for (const id of ids) {
    const info = resolveTemplate(id, n);
    if (!info || (options.rejectColumn && info.shape === "column")) continue;
    const multiRow = info.shape === "rows" || info.shape === "triangle" || info.shape === "grid";
    const rowsKey = info.rows.join("-");
    const prior = priorKeys.has(rowsKey) ? -ROW_PRIOR_BONUS : variantKeys.has(rowsKey) ? -ROW_VARIANT_BONUS : 0;
    const rowLike = multiRow || info.shape === "diamond";
    // 派活单 C 第 7 条：迟滞配准（confirmVariants）时，排结构是备选结构的也算排结构已确认。原来只看 priorKeys：迟滞候选里只要
    // 有一个一排（如 [7]），全部候选都进了备选，多排候选的纵横比下限卡在 0.4（mascara 48 秒前 3 后 4 判不像）。
    // 只在迟滞配准时放：主配准也放的话，备选（2-1-2、1-4）拿到宽纵横比会抢走主人认可的卡（ITZY 卡 4 前 2 后 3、Ditto 94.9 秒 1-2-2）。
    // 备选结构另有排距下限（minRowGap × VARIANT_ROW_GAP_SHARE）防平排吸成两排。
    const confirmedRow = rowLike && (priorKeys.has(rowsKey) || (options.confirmVariants === true && variantKeys.has(rowsKey))) && info.rows.length >= 2;
    const confirmedApex = APEX_SHAPES.has(info.shape) && priorKeys.has(rowsKey) && info.rows.length >= 2;
    // 圆形：压扁那一侧照旧收紧（ASPECT_RANGE_RING）；每一排人数和分排结果一致时，拉长那一侧和 V 字一样放宽。
    const confirmedRing = info.shape === "circle" && priorKeys.has(rowsKey);
    const range = info.shape === "circle" ? [ASPECT_RANGE_RING[0], confirmedRing ? ASPECT_STRETCH_CONFIRMED_APEX : ASPECT_RANGE_RING[1]] as [number, number]
      : confirmedRow ? ASPECT_RANGE_CONFIRMED_ROWS
      : confirmedApex ? [ASPECT_RANGE[0], Math.max(ASPECT_RANGE[1], ASPECT_STRETCH_CONFIRMED_APEX)] as [number, number]
      : rowLike ? ASPECT_RANGE_ROWS : ASPECT_RANGE;
    const aspectPenalty = confirmedRow ? ASPECT_PENALTY * CONFIRMED_ROW_ASPECT_PENALTY_SCALE : ASPECT_PENALTY;
    const zigzagLike = info.shape === "rows" && (isTwoOneTwoCounts(info.rows) || /-(outer|inner)$/.test(id));
    const taperGrid = !rowLike ? [0] : zigzagLike ? TAPER_GRID_2_1_2 : info.shape === "grid" ? TAPER_GRID_GRID : TAPER_GRID;
    // B1：一排和多排类（多排、三角、方阵、菱形）每排可以整体倾斜；V 字、弧线、圆、斜线、一列不加。
    const slotRows = rowLike || info.shape === "row" ? slotRowsOf(info.slots) : null;
    const flat = options.flatDepth === true && FLAT_REJECT_SHAPES.has(info.shape);
    const rowGapMin = !multiRow || !(options.minRowGap! > 0) || priorKeys.has(rowsKey) ? 0
      : variantKeys.has(rowsKey) && !options.primarySingleRow ? VARIANT_ROW_GAP_SHARE * options.minRowGap! : options.minRowGap! * (options.primarySingleRow ? 1.6 : 1);
    const judgedRowSupport = info.rows.some((count) => count >= 3);
    evaluated.push(evaluateTemplate(id, info.slots, px, py, w, span, range, aspectPenalty, info.complexity, prior,
      options.sameRowDepthLimit ?? Number.POSITIVE_INFINITY, taperGrid, slotRows, excluded, lenientDepth, { flat, rowGapMin,
        candidateDepthRescue: options.measuredGapRescue && multiRow && judgedRowSupport,
        singleRowDeadband: options.candidateDepthRescue && options.primarySingleRow && options.flatDepth && info.shape === "row"
          ? (options.minRowGap ?? 0) * 0.65 : 0,
      }));
  }
  const ranked = [...evaluated].sort((a, b) => a.cost - b.cost);
  const best = ranked.find((candidate) => !candidate.rejected);
  const ranking = ranked.slice(0, 5).map(({ assignment: _assignment, ...rest }) => rest);
  if (!best) return { ...none, ranking };
  // B1 / B3（见 lenientDepthJudgment）：前后来自深度、排结构就是分排器的主结构或备选结构时，判像不像用 judgedRms；
  // B3 开关打开时门槛再放到 TAU_RMS_ROW_CONFIRMED。否则和派活单 A 一样。
  const bestRows = resolveTemplate(best.templateId, n)?.rows.join("-");
  const rowConfirmed = bestRows !== undefined && (priorKeys.has(bestRows) || variantKeys.has(bestRows));
  const lenient = lenientDepth && rowConfirmed;
  const tauRms = RELAX_TAU_FOR_CONFIRMED_ROWS && lenient ? TAU_RMS_ROW_CONFIRMED : TAU_RMS;
  const judgedRms = lenient ? best.judgedRms : best.rms;
  // 派活单 C 第 6 条：单人最大偏差也和 judgedRms 同一口径（排倾斜 + 同排扣半个排距）。原来 rms 已经扣了，单人最大偏差还用原始残差，
  // 7 人里一个人前后微偏就整张掉回自由队形（shootingstar 152.6 秒前 3 后 4：judgedRms 0.024、原始单人最大 0.212）。
  const judgedMax = lenient ? best.judgedMax : best.max;
  const confident = judgedRms <= tauRms && judgedMax <= TAU_MAX;
  return {
    templateId: best.templateId,
    assignment: best.assignment,
    cost: best.cost,
    rms: best.rms,
    judgedRms,
    max: best.max,
    confident,
    ranking,
  };
}

/** 位置换成模板的标准槽位（居中到舞台正中），其余字段（编号、名字、颜色、状态）不动。模板不对时原样返回。 */
export function snapToTemplate<T extends { x: number; y: number }>(dancers: T[], match: Pick<TemplateMatch, "templateId" | "assignment">): T[] {
  const slots = generateTemplate(match.templateId, dancers.length);
  if (!slots || match.assignment.length !== dancers.length) return dancers;
  return dancers.map((dancer, i) => {
    const slot = slots[match.assignment[i]];
    return slot ? { ...dancer, x: slot.x, y: slot.y } : dancer;
  });
}
