import type { FormationDancer } from "../types";
import { generateTemplate } from "./formationTemplates";

type Spot = { x: number; y: number };

const CENTRE = 50;
/** 模板库没有这个人数的圆时（2–4 人）用的半径，和模板库里 5 人的圆差不多大。 */
const SMALL_RING_RADIUS = 25;

/** 围着某一点的方位：从正右起，朝观众那边（y 变大）转一圈。 */
const bearing = (x: number, y: number) => (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);

/** 这个人数的圆上的落位点，按围着舞台中心的方位排好。 */
function ringSpots(count: number): Spot[] {
  const spots: Spot[] = generateTemplate(`circle-${count}`, count)?.map(({ x, y }) => ({ x, y })) ??
    Array.from({ length: count }, (_, index) => ({
      x: CENTRE + Math.cos(index * 2 * Math.PI / count) * SMALL_RING_RADIUS,
      y: CENTRE + Math.sin(index * 2 * Math.PI / count) * SMALL_RING_RADIUS,
    }));
  return spots.sort((a, b) => bearing(a.x - CENTRE, a.y - CENTRE) - bearing(b.x - CENTRE, b.y - CENTRE));
}

/**
 * 编辑页「圆形」预设：把选中的这几个人排到舞台中间的一个圆上，返回每个人的新位置。
 *
 * 圆用模板库的圆（generateTemplate 的 circle-N），和识别、换摆法认的是同一个：排完名字才是「圆形」。
 * 原来预设自己有一套算法（横半径 25、竖半径 35，是舞台还是宽矩形时留下的），舞台改成方的以后
 * 摆出来是竖的椭圆，6 个人还被认成「方阵」（盲测第 4 轮）。
 *
 * 预设是「把这几个人排整齐」，不是按编号重排：各人按现在围着这几个人中心的方位依次落位，
 * 从哪一个点排起取大家一共走得最少的那一种，所以谁在哪个方位排完还在那个方位。
 */
export function circlePresetPlacement(selection: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y">>): Map<number, Spot> {
  const count = selection.length;
  if (count === 0) return new Map();
  const cx = selection.reduce((sum, dancer) => sum + dancer.x, 0) / count;
  const cy = selection.reduce((sum, dancer) => sum + dancer.y, 0) / count;
  const ordered = [...selection].sort((a, b) => bearing(a.x - cx, a.y - cy) - bearing(b.x - cx, b.y - cy));
  const spots = ringSpots(count);
  // 比的是方位：先把这几个人的中心挪到舞台中间，再看每一种排法一共要走多远。
  const cost = (shift: number) => ordered.reduce((sum, dancer, index) => {
    const spot = spots[(index + shift) % count];
    return sum + (dancer.x - cx + CENTRE - spot.x) ** 2 + (dancer.y - cy + CENTRE - spot.y) ** 2;
  }, 0);
  let best = 0;
  for (let shift = 1; shift < count; shift += 1) if (cost(shift) < cost(best) - 1e-9) best = shift;
  return new Map(ordered.map((dancer, index) => [dancer.id, spots[(index + best) % count]]));
}
