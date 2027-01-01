import type { FormationDancer } from "../types";
import { generateTemplate } from "./formationTemplates";

type Spot = { x: number; y: number };
type Placed = Pick<FormationDancer, "id" | "x" | "y">;

export type FormationPreset = "line" | "column" | "circle";

const CENTRE = 50;
/** 模板库没有这个人数的圆时（2–4 人）用的半径，和模板库里 5 人的圆差不多大。 */
const SMALL_RING_RADIUS = 25;
/** 全选时横排 / 竖排铺开的范围。 */
const FULL_FROM = 20;
const FULL_TO = 80;
/** 只选了一部分人时：离舞台边至少这么远（和模板库最宽的一排一样），相邻两个人至少隔这么远（圆点不叠在一起）。 */
export const EDGE = 8;
export const MIN_STEP = 10;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const extent = (values: number[]) => Math.max(...values) - Math.min(...values);
/** 围着某一点的方位：从正右起，朝观众那边（y 变大）转一圈。 */
const bearing = (x: number, y: number) => (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);

/** 这个人数的圆上的落位点（圆心在舞台正中），按方位排好。 */
function ringSpots(count: number): Spot[] {
  const spots: Spot[] = generateTemplate(`circle-${count}`, count)?.map(({ x, y }) => ({ x, y })) ??
    Array.from({ length: count }, (_, index) => ({
      x: CENTRE + Math.cos(index * 2 * Math.PI / count) * SMALL_RING_RADIUS,
      y: CENTRE + Math.sin(index * 2 * Math.PI / count) * SMALL_RING_RADIUS,
    }));
  return spots.sort((a, b) => bearing(a.x - CENTRE, a.y - CENTRE) - bearing(b.x - CENTRE, b.y - CENTRE));
}

/** 这几个人自己占的地方：中心，和左右、前后里较大的那个跨度。 */
function footprint(selection: ReadonlyArray<Placed>) {
  const xs = selection.map((dancer) => dancer.x);
  const ys = selection.map((dancer) => dancer.y);
  return { cx: mean(xs), cy: mean(ys), size: Math.max(extent(xs), extent(ys)) };
}

/** 横排（along = "x"）/ 竖排（along = "y"）：按现在的左右（前后）顺序排成等距的一条线。 */
function linePlacement(selection: ReadonlyArray<Placed>, along: "x" | "y", everyone: boolean): Map<number, Spot> {
  const across = along === "x" ? "y" : "x";
  const count = selection.length;
  const ordered = [...selection].sort((a, b) => a[along] - b[along] || a[across] - b[across]);
  let from = FULL_FROM;
  let to = FULL_TO;
  let level = CENTRE;
  if (!everyone) {
    const { cx, cy, size } = footprint(selection);
    const length = Math.min(100 - 2 * EDGE, Math.max(size, (count - 1) * MIN_STEP));
    const middle = clamp(along === "x" ? cx : cy, EDGE + length / 2, 100 - EDGE - length / 2);
    from = middle - length / 2;
    to = middle + length / 2;
    level = clamp(along === "x" ? cy : cx, EDGE, 100 - EDGE);
  }
  const step = (to - from) / Math.max(1, count - 1);
  return new Map(ordered.map((dancer, index) => {
    const at = from + index * step;
    return [dancer.id, along === "x" ? { x: at, y: level } : { x: level, y: at }];
  }));
}

/**
 * 圆用模板库的圆（generateTemplate 的 circle-N），和识别、换摆法认的是同一个：全选排完名字才是「圆形」。
 * 原来预设自己有一套算法（横半径 25、竖半径 35，是舞台还是宽矩形时留下的），舞台改成方的以后
 * 摆出来是竖的椭圆，6 个人还被认成「方阵」（盲测第 4 轮）。
 *
 * 各人按现在围着这几个人中心的方位依次落位，从哪一个点排起取大家一共走得最少的那一种，
 * 所以谁在哪个方位排完还在那个方位。
 */
function circlePlacement(selection: ReadonlyArray<Placed>, everyone: boolean): Map<number, Spot> {
  const count = selection.length;
  const { cx, cy, size } = footprint(selection);
  let spots = ringSpots(count);
  if (!everyone) {
    // 圆的大小跟这几个人原来占的地方走，太挤时放大到相邻两人隔得开，太大时收到舞台里；圆心是他们的中心，贴边时往里让。
    const libraryRadius = Math.max(...spots.map((spot) => Math.hypot(spot.x - CENTRE, spot.y - CENTRE)));
    const apart = MIN_STEP / (2 * Math.sin(Math.PI / Math.max(2, count)));
    const radius = Math.min((100 - 2 * EDGE) / 2, Math.max(size / 2, apart));
    const centreX = clamp(cx, EDGE + radius, 100 - EDGE - radius);
    const centreY = clamp(cy, EDGE + radius, 100 - EDGE - radius);
    const scale = radius / libraryRadius;
    spots = spots.map((spot) => ({ x: centreX + (spot.x - CENTRE) * scale, y: centreY + (spot.y - CENTRE) * scale }));
  }
  const ringX = everyone ? CENTRE : mean(spots.map((spot) => spot.x));
  const ringY = everyone ? CENTRE : mean(spots.map((spot) => spot.y));
  const ordered = [...selection].sort((a, b) => bearing(a.x - cx, a.y - cy) - bearing(b.x - cx, b.y - cy));
  // 比的是方位：两边都以各自的中心为准，再看每一种排法一共要走多远。
  const cost = (shift: number) => ordered.reduce((sum, dancer, index) => {
    const spot = spots[(index + shift) % count];
    return sum + (dancer.x - cx - (spot.x - ringX)) ** 2 + (dancer.y - cy - (spot.y - ringY)) ** 2;
  }, 0);
  let best = 0;
  for (let shift = 1; shift < count; shift += 1) if (cost(shift) < cost(best) - 1e-9) best = shift;
  return new Map(ordered.map((dancer, index) => [dancer.id, spots[(index + best) % count]]));
}

/**
 * 编辑页「横排 / 竖排 / 圆形」三个预设：返回选中的每个人的新位置。
 *
 * 预设是「把这几个人排整齐」，不是按编号重排：谁在左谁在右、谁在哪个方位，排完不变。
 *
 * 摆在哪（2026-12-25 主人定）：
 * - 全选（everyone）：摆在舞台正中，横排 / 竖排铺在 20–80，圆用模板库的圆。
 * - 只选了一部分人：围着这几个人原来的位置摆，免得和没选的人挤在一起。中心是他们的中心，
 *   大小是他们原来占的地方（左右、前后跨度里较大的那个）；原来挤成一团的拉开到相邻两人至少隔 MIN_STEP，
 *   贴着舞台边的整体往里让，不出 EDGE。
 */
export function presetPlacement(kind: FormationPreset, selection: ReadonlyArray<Placed>, everyone: boolean): Map<number, Spot> {
  if (selection.length === 0) return new Map();
  if (kind === "circle") return circlePlacement(selection, everyone);
  return linePlacement(selection, kind === "line" ? "x" : "y", everyone);
}
