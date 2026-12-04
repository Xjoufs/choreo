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

export interface TemplatePoint { x: number; y: number }

export type TemplateShape =
  | "row" | "column" | "diagonal" | "triangle" | "v" | "inverted-v" | "rows"
  | "grid" | "diamond" | "arc" | "circle" | "free";

export interface TemplateInfo {
  id: string;
  shape: TemplateShape;
  /** 中文形状名（队形名「队形 3 · 前 3 后 2」的后缀）。 */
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

export function horizontalStep(maxPerRow: number, staggered = false): number {
  const base = STEP_BY_COUNT[maxPerRow] ?? FULL_WIDTH / Math.max(1, maxPerRow - 1);
  const width = (maxPerRow - 1 + (staggered ? 0.5 : 0)) * base;
  return width > FULL_WIDTH ? FULL_WIDTH / (maxPerRow - 1 + (staggered ? 0.5 : 0)) : base;
}

export function rowGap(rowCount: number): number {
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

/* ─── 模板编号 ─────────────────────────────────────────── */

interface ParsedTemplate {
  family: "row" | "column" | "diagonal-l" | "diagonal-r" | "v" | "inverted-v" | "rows" | "triangle" | "grid"
    | "diamond" | "arc" | "inverted-arc" | "circle" | "circle-center" | "free";
  counts?: number[];
  stagger?: "l" | "r";
  wide?: boolean;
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
  match = /^(rows|triangle)-(\d+(?:-\d+)+)(?:-stagger-(l|r)|-(wide))?$/.exec(id);
  if (match) {
    return {
      family: match[1] as "rows" | "triangle",
      counts: match[2].split("-").map(Number),
      ...(match[3] ? { stagger: match[3] as "l" | "r" } : {}),
      ...(match[4] ? { wide: true } : {}),
    };
  }
  return null;
}

function staggerShift(rowCount: number, side: "l" | "r"): number[] {
  // 前排往 side 那边挪 1/4 步，下一排反向，依次交替（整体仍以中线对称）。
  const sign = side === "l" ? -1 : 1;
  return Array.from({ length: rowCount }, (_, row) => (row % 2 === 0 ? sign : -sign) * 0.25);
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
      return rowsPoints(counts, parsed.stagger ? staggerShift(counts.length, parsed.stagger) : [], undefined, undefined, parsed.wide === true);
    }
    default:
      return null;
  }
}

export function describeRowCounts(rows: number[]): string {
  if (rows.length === 1) return "一排";
  if (rows.length === 2) return `前 ${rows[0]} 后 ${rows[1]}`;
  return rows.join("-");
}

/** 槽位按前后位置分排（从前到后每排几人）。 */
function rowsOfPoints(points: TemplatePoint[]): number[] {
  const levels = new Map<number, number>();
  for (const point of points) {
    const key = Math.round(point.y * 10) / 10;
    levels.set(key, (levels.get(key) ?? 0) + 1);
  }
  return [...levels.entries()].sort((a, b) => b[0] - a[0]).map(([, count]) => count);
}

/** 模板的形状、中文名、每排人数、复杂度。编号不认识时返回 null。 */
export function templateInfo(id: string, count?: number): TemplateInfo | null {
  const parsed = parseTemplateId(id);
  if (!parsed) return null;
  if (parsed.family === "free") return { id, shape: "free", label: "自由队形", rows: [], complexity: 0 };
  const n = parsed.n ?? (parsed.counts ? parsed.counts.reduce((sum, value) => sum + value, 0)
    : (parsed.columns ?? 0) * (parsed.rowCount ?? 0));
  const points = generateTemplate(id, count ?? n);
  if (!points) return null;
  const rows = rowsOfPoints(points);
  const info = (shape: TemplateShape, label: string, complexity: number): TemplateInfo => ({ id, shape, label, rows, complexity });
  switch (parsed.family) {
    case "row": return info("row", "一排", 0);
    case "column": return info("column", "一列", 0);
    case "diagonal-l":
    case "diagonal-r": return info("diagonal", "斜线", 0.02);
    case "v": return info("v", "V 字形", 0.04);
    case "inverted-v": return info("inverted-v", "倒 V 字形", 0.04);
    case "arc": return info("arc", "弧形", 0.05);
    case "inverted-arc": return info("arc", "倒弧形", 0.05);
    case "circle": return info("circle", "圆形", 0.06);
    case "circle-center": return info("circle", "圆形", 0.08);
    case "diamond": return info("diamond", "菱形", n === 4 ? 0.04 : 0.08);
    case "grid": return info("grid", "方阵", parsed.rowCount === 2 ? 0.03 : parsed.rowCount === 3 ? 0.04 : 0.08);
    case "triangle": {
      const counts = parsed.counts!;
      return info("triangle", "三角形", counts.length <= 2 ? 0.02 : counts.length === 3 ? 0.04 : 0.08);
    }
    case "rows": {
      const counts = parsed.counts!;
      const base = counts.length === 2 ? 0.02 : counts.length === 3 ? 0.04 : 0.08;
      return info("rows", describeRowCounts(counts), base + (parsed.stagger || parsed.wide ? 0.01 : 0));
    }
    default: return null;
  }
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
        if (counts.some((value, index) => index > 0 && value === 1 && counts[index - 1] === 1)) continue;
        // 三排以上相邻排人数差太多的不是常见队形。
        if (parts >= 3 && counts.some((value, index) => index > 0 && Math.abs(value - counts[index - 1]) > 2)) continue;
        // 1-2-1 就是 4 人菱形，单独出。
        if (counts.join("-") === "1-2-1") continue;
        const allEqual = counts.every((value) => value === counts[0]);
        if (allEqual && counts[0] >= 2) {
          ids.push(`grid-${counts[0]}x${parts}`);
          if (parts <= 3) ids.push(`rows-${counts.join("-")}-stagger-l`, `rows-${counts.join("-")}-stagger-r`);
          continue;
        }
        ids.push(`${isPyramid(counts) ? "triangle" : "rows"}-${counts.join("-")}`);
        if (!isPyramid(counts) && hasWideVariant(counts)) ids.push(`rows-${counts.join("-")}-wide`);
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
export const TAU_MAX = 0.2;
/** 主跨度下限（舞台坐标）：人挤成一团时不按团的大小算相对偏差。 */
const MIN_SPAN = 20;
/**
 * 没有校准 / 有校准时允许的纵横比（前后缩放 ÷ 左右缩放）范围。没有校准时多排类下限放到 0.4（三排的排距常被地面估计压扁，
 * test2-b、2026-11-12 真机的 2-1-2 都在 0.45 左右）；斜线、V 字等其它形状 0.55（再扁就成了别的角度）。
 */
export const ASPECT_RANGE_UNCALIBRATED: [number, number] = [0.55, 1.8];
export const ASPECT_RANGE_UNCALIBRATED_ROWS: [number, number] = [0.4, 1.8];
/**
 * 排结构与分排器一致的多排模板：前后分排已经由按人高归一的深度确认过（低机位、远机位时舞台坐标的前后距离被压得很扁，
 * 两排可能只差 2–3 格），纵横比下限放到 0.08，只要求「排得开」，不要求舞台上前后距离像模板。
 */
export const ASPECT_RANGE_CONFIRMED_ROWS: [number, number] = [0.08, 4];
export const ASPECT_RANGE_CALIBRATED: [number, number] = [0.75, 1.35];
/**
 * 圆形的纵横比单独收紧（2026-11-30 Fable 核对 test2-b 队形 10）：前 4 后 1 的松散一排被压扁的圆配上了，
 * 吸附后前排两人被拉到后半场。圆形压扁超过这个范围就不算圆。
 */
export const ASPECT_RANGE_RING: [number, number] = [0.7, 1.45];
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
/** 权重 ≥ 这个值才算「有把握的人」（参与单人最大偏差和顺序约束）。 */
export const SURE_WEIGHT = 0.5;

export interface MatchTemplateOptions {
  /** 每个人的权重（0..1）：被挡 / 蹲下 0.6，丢失 / 整段兜底 0.25；缺省都是 1。 */
  weights?: number[];
  /** 有手动舞台校准（前后比例可信）时为 true，纵横比范围收窄。 */
  calibrated?: boolean;
  /** 分排器给出的排结构（每排人数，从前排数起）；排结构与之一致的模板加分。 */
  rowPriors?: number[][];
  /** 门槛附近另一种分法（分开 / 合并）给出的排结构；一致的模板加一半分。 */
  rowVariants?: number[][];
  /**
   * 前后位置可靠（来自按人高归一的深度）时给：两个有把握的人前后差 ≥ 这么多（舞台格），吸附后不能站进同一排
   * （否则会把明显靠后的人拉到前排）。不给时不查。
   */
  sameRowDepthLimit?: number;
  /** 只在这些模板里选（测试 / 编辑器用）。 */
  templateIds?: string[];
}

export interface TemplateCandidateScore {
  templateId: string;
  cost: number;
  rms: number;
  max: number;
  aspect: number;
  /** 梯形 k（前后排宽窄差）。 */
  taper: number;
  rejected?: "order" | "rows";
}

export interface TemplateMatch {
  /** 命中的模板；confident = false 时仍是分最低的那个（上层按自由队形处理）。 */
  templateId: string;
  /** assignment[i] = 第 i 个人对应的槽位下标。 */
  assignment: number[];
  /** 总分（越低越像）。 */
  cost: number;
  /** 相对主跨度的加权均方根偏差 / 有把握的人单人最大偏差。 */
  rms: number;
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
 */
interface Fit { sx: number; sy: number; cx: number; cy: number; k: number }

const predictX = (fit: Fit, slot: TemplatePoint) => fit.cx + fit.sx * (slot.x - 50) * (1 + fit.k * (slot.y - 50) / 50);
const predictY = (fit: Fit, slot: TemplatePoint) => fit.cy + fit.sy * (slot.y - 50);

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
  px: number[], py: number[], slots: TemplatePoint[], w: number[], aspect: [number, number], allowTaper: boolean,
): Fit {
  const u = slots.map((slot) => slot.x - 50);
  const v = slots.map((slot) => slot.y - 50);
  const yFit = regress(py, v, w);
  // 先按梯形 k 网格（粗）找左右缩放，取误差最小的 k（k 只有一个参数，网格足够）。
  const taperGrid = allowTaper && regress(v, v, w) ? TAPER_GRID : [0];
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
  return {
    sx, sy, k,
    cx: weightedMean(px.map((x, i) => x - sx * qx[i]), w),
    cy: weightedMean(py.map((y, i) => y - sy * v[i]), w),
  };
}

interface EvaluatedCandidate extends TemplateCandidateScore { assignment: number[] }

function evaluateTemplate(
  id: string,
  slots: TemplatePoint[],
  px: number[], py: number[], w: number[], span: number,
  aspectRange: [number, number],
  aspectPenalty: number,
  complexity: number,
  prior: number,
  sameRowDepthLimit: number,
  /** 多排类（rows / triangle / grid / diamond）才允许梯形：V 字、弧线、圆加了梯形会互相混淆。 */
  taperable: boolean,
): EvaluatedCandidate {
  const sx0 = rangeOf(slots.map((slot) => slot.x));
  const sy0 = rangeOf(slots.map((slot) => slot.y));
  const hasBoth = sx0 > 1e-6 && sy0 > 1e-6;
  let fit: Fit;
  {
    let sx = sx0 > 1e-6 ? rangeOf(px) / sx0 : NaN;
    let sy = sy0 > 1e-6 ? rangeOf(py) / sy0 : NaN;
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
  let assignment: number[] = [];
  for (let iteration = 0; iteration < 6; iteration += 1) {
    const qx = slots.map((slot) => predictX(fit, slot));
    const qy = slots.map((slot) => predictY(fit, slot));
    const cost = px.map((x, i) => qx.map((_, j) => (x - qx[j]) ** 2 + (py[i] - qy[j]) ** 2));
    const next = hungarian(cost);
    const same = next.every((slot, i) => slot === assignment[i]);
    assignment = next;
    fit = fitTransform(px, py, assignment.map((j) => slots[j]), w, aspectRange, hasBoth && taperable);
    if (same) break;
  }
  const residuals = px.map((x, i) => Math.hypot(x - predictX(fit, slots[assignment[i]]), py[i] - predictY(fit, slots[assignment[i]])));
  // 偏差主要看有把握的人：丢失 / 整段兜底的人位置是旧的，按权重的平方计入（只参与配准、占一个槽位）。
  const sureIdx = w.map((value, i) => (value >= SURE_WEIGHT ? i : -1)).filter((i) => i >= 0);
  const maxIdx = sureIdx.length >= 2 ? sureIdx : w.map((_, i) => i);
  const w2 = w.map((value) => value * value);
  const totalW = w2.reduce((sum, value) => sum + value, 0);
  const rms = Math.sqrt(residuals.reduce((sum, r, i) => sum + w2[i] * r * r, 0) / Math.max(1e-9, totalW)) / span;
  const max = Math.max(...maxIdx.map((i) => residuals[i])) / span;
  const aspect = fit.sy / fit.sx;
  const cost = rms + 0.35 * max + (hasBoth ? aspectPenalty * Math.abs(Math.log(aspect)) + TAPER_PENALTY * Math.abs(fit.k) : 0) +
    complexity + prior;
  // 顺序约束：有把握的两个人，原始明显一左一右 / 一前一后，吸附后不能颠倒。
  let rejected: "order" | "rows" | undefined;
  outer: for (let a = 0; a < sureIdx.length; a += 1) {
    for (let b = a + 1; b < sureIdx.length; b += 1) {
      const i = sureIdx[a];
      const j = sureIdx[b];
      const rawDx = px[i] - px[j];
      const slotDx = slots[assignment[i]].x - slots[assignment[j]].x;
      if (Math.abs(rawDx) >= ORDER_DX && Math.abs(slotDx) > 0.5 && rawDx * slotDx < 0) { rejected = "order"; break outer; }
      // 左右明显分开、前后差不多的两个人，吸附后不能叠进同一列（test2-b 队形 10：最左两人被排成一前一后）。
      if (Math.abs(rawDx) >= ORDER_COLLAPSE_DX && Math.abs(py[i] - py[j]) < ORDER_DY && Math.abs(slotDx) <= 0.5) { rejected = "order"; break outer; }
      const rawDy = py[i] - py[j];
      const slotDy = slots[assignment[i]].y - slots[assignment[j]].y;
      if (Math.abs(rawDy) >= ORDER_DY && Math.abs(slotDy) > 0.5 && rawDy * slotDy < 0) { rejected = "order"; break outer; }
      if (Math.abs(rawDy) >= sameRowDepthLimit && Math.abs(slotDy) <= 0.5) { rejected = "rows"; break outer; }
    }
  }
  return { templateId: id, cost, rms, max, aspect, taper: fit.k, assignment, ...(rejected ? { rejected } : {}) };
}

/**
 * 在 n 人的模板库里找最像的标准队形。points 是舞台坐标（0–100，y 大 = 靠前）。
 * 少于 2 人、多于 15 人或坐标无效时返回 free / confident = false。
 */
export function matchTemplate(points: ReadonlyArray<{ x: number; y: number }>, options: MatchTemplateOptions = {}): TemplateMatch {
  const n = points.length;
  const none: TemplateMatch = { templateId: "free", assignment: points.map((_, i) => i), cost: Infinity, rms: Infinity, max: Infinity, confident: false, ranking: [] };
  if (n < MIN_TEMPLATE_PEOPLE || n > MAX_TEMPLATE_PEOPLE ||
    points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return none;
  const px = points.map((point) => point.x);
  const py = points.map((point) => point.y);
  const w = points.map((_, i) => {
    const value = options.weights?.[i];
    return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0.05, value)) : 1;
  });
  const span = Math.max(MIN_SPAN, rangeOf(px), rangeOf(py));
  const aspectRange = options.calibrated ? ASPECT_RANGE_CALIBRATED : ASPECT_RANGE_UNCALIBRATED;
  const priorKeys = new Set((options.rowPriors ?? []).map((rows) => rows.join("-")));
  const variantKeys = new Set((options.rowVariants ?? []).map((rows) => rows.join("-")));
  const ids = options.templateIds ?? templateLibrary(n);
  const evaluated: EvaluatedCandidate[] = [];
  for (const id of ids) {
    const slots = generateTemplate(id, n);
    const info = slots ? templateInfo(id, n) : null;
    if (!slots || !info) continue;
    const multiRow = info.shape === "rows" || info.shape === "triangle" || info.shape === "grid";
    const rowsKey = info.rows.join("-");
    const prior = priorKeys.has(rowsKey) ? -ROW_PRIOR_BONUS : variantKeys.has(rowsKey) ? -ROW_VARIANT_BONUS : 0;
    const rowLike = multiRow || info.shape === "diamond";
    const confirmedRow = rowLike && priorKeys.has(rowsKey) && info.rows.length >= 2;
    const range = info.shape === "circle" ? [Math.max(aspectRange[0], ASPECT_RANGE_RING[0]), Math.min(aspectRange[1], ASPECT_RANGE_RING[1])] as [number, number]
      : confirmedRow ? ASPECT_RANGE_CONFIRMED_ROWS
      : !options.calibrated && rowLike ? ASPECT_RANGE_UNCALIBRATED_ROWS : aspectRange;
    const aspectPenalty = confirmedRow ? ASPECT_PENALTY * CONFIRMED_ROW_ASPECT_PENALTY_SCALE : ASPECT_PENALTY;
    evaluated.push(evaluateTemplate(id, slots, px, py, w, span, range, aspectPenalty, info.complexity, prior,
      options.sameRowDepthLimit ?? Number.POSITIVE_INFINITY, rowLike));
  }
  const ranked = [...evaluated].sort((a, b) => a.cost - b.cost);
  const best = ranked.find((candidate) => !candidate.rejected);
  const ranking = ranked.slice(0, 5).map(({ assignment: _assignment, ...rest }) => rest);
  if (!best) return { ...none, ranking };
  const confident = best.rms <= TAU_RMS && best.max <= TAU_MAX;
  return {
    templateId: best.templateId,
    assignment: best.assignment,
    cost: best.cost,
    rms: best.rms,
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

/** 减人后不重排（留着空位）候选的中文形状名，供 formationRefit 使用，界面层负责翻译。 */
export function keepGapLabel(): string {
  return "留着空位";
}
