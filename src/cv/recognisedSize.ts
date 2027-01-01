/**
 * 标准队形按模板对齐。多排在画面里明显错开时保留横向错位，整队宽深和左右、前后位置随视频。
 *
 * 模板槽位的大小是固定的（六人三角形宽 48、圆也宽 48）。每个队形都画成固定大小，前后两个队形的宽窄就和视频对不上，
 * 人会朝反方向走：三角形画窄、圆画大，视频里往里收的人在图上往外走。
 *
 * 只处理已经吸附到模板的站位。实测错层有左右两侧共同支持时同步自动排数名，不动合并、复核和手写名称。
 */
import type { AutoFormationAnalysisRun } from "../types/nativePose";
import type { Formation, FormationDancer } from "../types/formation";
import { round2 } from "../utils/collections";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { observedBoxes } from "./anonymousTransition";
import { observationScope } from "./slotOccupancy";
import { stagePositionX } from "./autoFormationAnalysis";
import { regularizeFormation, shapeLabelOf } from "./formationShape";
import { templateInfo } from "./formationTemplates";

const CENTRE = 50;
/** 画出来的人至少隔这么远（舞台格）：播放页的圆点直径是 8，再近就叠在一起、点不准，只好比真实的大一点。 */
const MIN_SPACING = 8;
/** 画出来最宽、最深（舞台格）：两边的圆点不出舞台。 */
const MAX_SPAN = 92;
const MIN_SCALE = 0.05;
/** 前后和左右的比例离模板太远、单看站位认不回这个队形时，分几步往模板的比例靠。 */
const SHAPE_STEPS = 4;

interface Spot { x: number; y: number }

/** 按加权最小二乘，识别到的站位在这个方向上是模板的几倍；模板在这个方向上没有宽度（一排的前后、一列的左右）时是 null。 */
function scaleAlong(slots: number[], seen: number[], weights: number[]): number | null {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const slotMean = slots.reduce((sum, value, i) => sum + weights[i] * value, 0) / total;
  const seenMean = seen.reduce((sum, value, i) => sum + weights[i] * value, 0) / total;
  let shared = 0;
  let spread = 0;
  slots.forEach((value, i) => {
    shared += weights[i] * (value - slotMean) * (seen[i] - seenMean);
    spread += weights[i] * (value - slotMean) ** 2;
  });
  return spread > 1e-6 ? Math.max(MIN_SCALE, shared / spread) : null;
}

const spanOf = (values: number[]) => Math.max(...values) - Math.min(...values);

function closest(points: Spot[]): number {
  let best = Number.POSITIVE_INFINITY;
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1)) best = Math.min(best, Math.hypot(a.x - b.x, a.y - b.y));
  });
  return best;
}

/** 把标准槽位缩放到识别宽深。前后距离不足时优先保留实测宽度。 */
function placed(slots: Spot[], across: number, deep: number, widthMeasured = false): Spot[] {
  const at = (sx: number, sy = sx) => slots.map((slot) => ({
    x: CENTRE + (slot.x - CENTRE) * across * sx, y: CENTRE + (slot.y - CENTRE) * deep * sy,
  }));
  const points = at(1);
  // 人多的模板本来就挤的，不撑得比模板还开。
  const target = Math.min(MIN_SPACING, closest(slots));
  const roomy = target / Math.max(1e-6, closest(points));
  const span = Math.max(spanOf(points.map((point) => point.x)), spanOf(points.map((point) => point.y)), 1e-6);
  // 同列两人太近时等比放大可能先撞上左右边界，两人依然重叠。
  // 只加深也能让所有人分开才采用。同排拥挤或过宽时仍按原比例处理。
  const hitsEdge = span * roomy > MAX_SPAN;
  if ((widthMeasured || hitsEdge) && roomy > 1 && span <= MAX_SPAN) {
    const deeper = at(1, roomy);
    if (spanOf(deeper.map(p => p.y)) <= MAX_SPAN && closest(deeper) >= target - 1e-6) return deeper;
  }
  return at(Math.min(Math.max(1, roomy), MAX_SPAN / span));
}

/**
 * 一个队形的标准站位换成识别到的大小。slots 是每个人的标准槽位，seen 是同一个人识别到的站位，
 * trusted 说这个人的站位是不是真看见的（丢失、整段没看清的不参与量大小）。
 */
function atRecognisedSize(slots: Spot[], seen: Spot[], trusted: boolean[], templateId: string): Spot[] {
  const enough = trusted.filter(Boolean).length >= 2;
  const weights = trusted.map((value) => (value || !enough ? 1 : 0));
  const across = scaleAlong(slots.map((slot) => slot.x), seen.map((point) => point.x), weights);
  const deep = scaleAlong(slots.map((slot) => slot.y), seen.map((point) => point.y), weights);
  if (across === null || deep === null) return placed(slots, across ?? 1, deep ?? 1);
  // 只有部分人能量宽时，除非等比缩放已无法分开圆点，否则保留原比例，留出按实框拆列的空间。
  const widthMeasured = trusted.every(Boolean);
  // 左右比前后准（前后靠脚点换算），所以宽度不动，只调深度：图上的样子要还是名字说的那个队形，
  // 之后拖一下、减一个人也认得回来。
  for (let step = 0; step < SHAPE_STEPS; step += 1) {
    const points = placed(slots, across, deep * (across / deep) ** (step / SHAPE_STEPS), widthMeasured);
    if (regularizeFormation(points.map((point, id) => ({ id, ...point }))).templateId === templateId) return points;
  }
  return placed(slots, across, across);
}

/**
 * 编辑页的「整理成标准」：按现在的站位认出形状，排整齐、摆到舞台正中，大小还是现在这么大。已经整齐的再点一次不变。
 * 不像任何常见队形时是 null。
 */
export function tidiedAtOwnSize(dancers: FormationDancer[]): { dancers: FormationDancer[]; label: string } | null {
  const fitted = regularizeFormation(dancers);
  if (!fitted.confident || fitted.shape === "free") return null;
  const spots = atRecognisedSize(fitted.points, dancers, dancers.map(() => true), fitted.templateId);
  return { label: fitted.label, dancers: dancers.map((dancer, i) => ({ ...dancer, ...spots[i] })) };
}

/** 代表时刻真看见了的人：丢失的、整段都没有干净画面的，站位是估的。 */
function seenIn(formation: Formation): (dancer: FormationDancer) => boolean {
  const guessed = new Set((formation.reviewReasons ?? []).flatMap((reason) =>
    reason.kind !== "occluded" && reason.kind !== "posture" ? [] : reason.wholeDancerIds ?? (reason.whole ? reason.dancerIds : [])));
  return (dancer) => dancer.trackingState !== "lost" && !guessed.has(dancer.id);
}

/** 同一个人实测位置与标准槽位的平均差。只平移整队，不能把可见的半队当作全队的中心。 */
function measuredShift(slots: Spot[], seen: Spot[], trusted: boolean[], axis: "x" | "y"): number {
  let sum = 0;
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < slots.length; i++) {
    const value = slots[i][axis];
    min = Math.min(min, value);
    max = Math.max(max, value);
    if (trusted[i]) {
      sum += seen[i][axis] - value;
      count++;
    }
  }
  if (!count) return 0;
  const radius = MAX_SPAN / 2;
  return Math.max(CENTRE - radius - min, Math.min(CENTRE + radius - max, sum / count));
}

/**
 * 模板的排数、各排人数都对，仍可能把前后错开的人吸成同一列。
 * 跨排相差四分之一个标记以上，吸附后却合列或反序，保留实际横向布局。
 * 同排深度差达到大半个标记时保留纵向起伏。其余照常对齐。
 * 丢失的人不能触发改排，也不能拿远处的旧位把这一组撑开。
 */
function keepStagger(slots: Spot[], seen: FormationDancer[], trusted: boolean[]): Spot[] {
  const observed = seen.map(d => d.trackingState !== "lost" || d.observedWhileLost);
  const supported = trusted.map((ok, i) => ok || seen[i].observedWhileLost);
  let conflict = false;
  let layered = false;
  let reversed = false;
  for (let i = 0; i < slots.length; i++) {
    for (let j = 0; j < i; j++) {
      if (!observed[i] || !observed[j]) continue;
      const dx = seen[i].x - seen[j].x;
      const fitted = slots[i].x - slots[j].x;
      if (slots[i].y === slots[j].y) {
        if (Math.abs(seen[i].y - seen[j].y) >= MIN_SPACING * 0.75) layered = true;
        if (dx * fitted <= 0) {
          // 失号者被排到剩余槽位时，模板可能把实测靠后的人送到另一人的外侧。
          // 只有另一人有可靠位置、两轴都有明显错位时才恢复实测层次。
          const [rear, front] = seen[i].observedWhileLost ? [i, j] : [j, i];
          if (!seen[rear].observedWhileLost || seen[rear].trackingState !== "lost" || !trusted[front] ||
              Math.abs(dx) < MIN_SPACING / 4 || seen[front].y - seen[rear].y < MIN_SPACING / 2) return slots;
          reversed = true;
          conflict = true;
          layered = true;
        }
      } else if (supported[i] && supported[j] && Math.abs(dx) >= MIN_SPACING / 4 && dx * fitted <= 0) {
        conflict = true;
      }
    }
  }
  if (!conflict) return slots;
  if (reversed && seen.some((d,i) => d.unidentified || !(d.observedWhileLost && d.trackingState === "lost" ||
      trusted[i] && d.trackingState === "tracked" && d.identityConfidence === 1))) return slots;
  const actual = slots.map((p, i) => observed[i] ? { x: seen[i].x, y: layered ? seen[i].y : p.y } : p);
  const scale = Math.max(1, Math.min(closest(slots), MIN_SPACING) / closest(actual));
  if (!Number.isFinite(scale) || Math.max(spanOf(actual.map(p => p.x)), spanOf(actual.map(p => p.y))) * scale > MAX_SPAN) return slots;
  const expanded = actual.map(p => ({ x: CENTRE + (p.x - CENTRE) * scale, y: CENTRE + (p.y - CENTRE) * scale }));
  if (reversed && !regularizeFormation(expanded.map((p,i) => ({...p, id:seen[i].id}))).confident) return slots;
  const dx = measuredShift(expanded, actual, trusted, "x");
  const dy = measuredShift(expanded, actual, trusted, "y");
  return expanded.map(p => ({ x: p.x + dx, y: p.y + dy }));
}

/** 蹲姿、前后遮挡会使地面深度不可靠，但左右分离仍可独立量到。
 * 只解开模板中确实合列的两人。要求同段连续三次采样，实框水平完全分开，
 * 框、身体和脚点都支持原位顺序。不能凭借来的位置或一次摆动挪动整队。 */
function separateColumns(run: AutoFormationAnalysisRun, formation: Formation, slots: Spot[], seen: FormationDancer[]): Spot[] {
  if (!run.frames?.length || !(run.sampleFps > 0)) return slots;
  const pairs: [number, number][] = [];
  const eligible = (d: FormationDancer) => !d.unidentified && d.trackId && d.trackingState === "tracked" && d.identityConfidence === 1;
  for (let i = 0; i < slots.length; i++) {
    for (let j = 0; j < i; j++) {
      if (slots[i].x === slots[j].x && slots[i].y !== slots[j].y && eligible(seen[i]) && eligible(seen[j]) &&
          Math.abs(seen[i].x - seen[j].x) >= MIN_SPACING / 4) pairs.push([i, j]);
    }
  }
  if (!pairs.length) return slots;
  const segment = run.segments.find(s => s.linkedFormationId === formation.formationId);
  if (!segment?.sourceFrameTimestamps?.length || segment.representativeTime !== formation.videoTime) return slots;
  const index = run.frames.findIndex(f => round2(f.timestamp) === formation.videoTime);
  if (index < 1 || index + 1 >= run.frames.length) return slots;
  const window = run.frames.slice(index - 1, index + 2);
  if (!window.every((f, i) => segment.sourceFrameTimestamps.includes(round2(f.timestamp)) &&
      (!i || (round2(f.timestamp) > round2(window[i - 1].timestamp) &&
        f.timestamp - window[i - 1].timestamp <= 1.5 / run.sampleFps)))) return slots;

  const cast = new Map(seen.map(d => [d.id, d]));
  const scope = observationScope(run);
  const groups = window.map(f => observedBoxes(f, cast, b => b.footPoint, scope));
  const inOrder = (left: FormationDancer, right: FormationDancer, requireGap: boolean) =>
    groups.every(group => {
      const a = group.find(o => o.dancer === left), b = group.find(o => o.dancer === right);
      if (!a || !b || a.foot.x >= b.foot.x || (requireGap && a.box.bbox.x2 >= b.box.bbox.x1)) return false;
      const leftX = stagePositionX(a.box), rightX = stagePositionX(b.box);
      return leftX !== undefined && leftX >= a.box.bbox.x1 && leftX <= a.box.bbox.x2 &&
        rightX !== undefined && rightX >= b.box.bbox.x1 && rightX <= b.box.bbox.x2 && leftX < rightX;
    });
  const move = new Set<number>();
  for (const [i, j] of pairs) {
    const [left, right] = seen[i].x < seen[j].x ? [seen[i], seen[j]] : [seen[j], seen[i]];
    if (inOrder(left, right, true)) { move.add(i); move.add(j); }
  }
  if (!move.size) return slots;
  const measured = slots.map((p, i) => move.has(i) ? { x: seen[i].x, y: p.y } : p);
  const safe = (result: Spot[]) => {
    // 其他舞者（包括暂时看不到的人）也占着位置。不能为拆开一列而在别处制造重叠、反序或新的近列。
    for (const i of move) {
      if (Math.abs(result[i].x - CENTRE) > MAX_SPAN / 2) return false;
      for (let j = 0; j < result.length; j++) {
        if (i === j) continue;
        const before = slots[i].x - slots[j].x, after = result[i].x - result[j].x;
        const dy = result[i].y - result[j].y, dx = seen[i].x - seen[j].x;
        // 跨过第三人或拆开同列时，每一对新顺序都要独立核实。两人都在第三人右边，彼此仍可能排反。
        if (after !== 0 && before * after <= 0) {
          const [left, right] = after < 0 ? [seen[i], seen[j]] : [seen[j], seen[i]];
          if (!eligible(left) || !eligible(right) || !inOrder(left, right, false)) return false;
        }
        if (Math.hypot(after, dy) < Math.min(MIN_SPACING, Math.hypot(before, dy)) ||
            (before * dx >= 0 && after * dx < 0) || (before * dx > 0 && after === 0) ||
            (Math.min(Math.abs(dx), Math.abs(before)) >= MIN_SPACING / 4 && Math.abs(after) < MIN_SPACING / 4)) return false;
      }
    }
    return true;
  };
  if (!safe(measured)) return slots;
  const result = editableStagger(formation, slots, measured);
  if (result !== measured && !safe(result)) return slots;
  return result;
}

/** 整理、增减人按当前坐标认形。仅在原模板本能认回、完全还原后反而认不回时，
 * 在模板和实测之间二分，按百分比保留通过同一识形检查的错位量。 */
function editableStagger(formation: Formation, slots: Spot[], measured: Spot[]): Spot[] {
  const matches = (points: Spot[], verifyStability: boolean) => {
    const dancers = points.map((p, i) => ({ ...formation.dancers[i], ...p }));
    const accepts = (list: FormationDancer[]) => {
      const fit = regularizeFormation(list);
      return fit.confident && fit.templateId === formation.templateId;
    };
    if (!accepts(dancers)) return false;
    // 模板临界时，不依赖同列的输入顺序或比原位更细的小数来认回。
    return !verifyStability || (accepts([...dancers].reverse()) &&
      accepts(dancers.map(d => ({ ...d, x: round2(d.x), y: round2(d.y) }))));
  };
  if (matches(measured, true) || !matches(slots, false)) return measured;
  let low = 0, high = 100, best = slots;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const attempt = slots.map((p, i) => ({ x: p.x + (measured[i].x - p.x) * mid / 100, y: p.y }));
    if (matches(attempt, true)) { low = mid; best = attempt; }
    else high = mid;
  }
  return best;
}

/** 恢复实测层次后，原模板「同排」的人可能分处前后。用左右成对的深度交叉核实，
 * 一侧独自蹲下、配对不对称或仍有无依据的位置时不重新分排。只订正描述，不再吸附坐标。 */
function measuredRows(formation: Formation, dancers: FormationDancer[]) {
  const sorted = [...dancers].sort((a,b) => a.x - b.x);
  const half = MIN_SPACING / 2;
  const mid = (sorted[0].x + sorted[sorted.length - 1].x) / 2;
  const pairs: { y: number; members: FormationDancer[] }[] = [];
  for (let i = 0, j = sorted.length - 1; i <= j; i++, j--) {
    const a = sorted[i], b = sorted[j];
    if (Math.abs((a.x + b.x) / 2 - mid) > half / 2 || Math.abs(a.y - b.y) > half) return;
    pairs.push({ y: (a.y + b.y) / 2, members: i === j ? [a] : [a,b] });
  }
  const rows: FormationDancer[][] = [];
  let previous = Infinity;
  for (const pair of pairs.sort((a,b) => b.y - a.y)) {
    if (previous - pair.y >= half) rows.push([]);
    rows[rows.length - 1].push(...pair.members);
    previous = pair.y;
  }
  if (rows.length < 2 || rows.length > 4 || rows.some(row => spanOf(row.map(p => p.y)) > half)) return;
  const shapeRows = rows.map(row => row.length);
  if (shapeRows.join() === formation.shapeRows?.join()) return;
  const templateId = "rows-" + shapeRows.join("-");
  const info = templateInfo(templateId, dancers.length);
  if (!info || info.shape !== "rows") return;
  const suffix = " · " + shapeLabelOf(formation);
  const name = !formation.nameEdited && formation.name.endsWith(suffix)
    ? formation.name.slice(0, -suffix.length) + " · " + info.label : formation.name;
  return { shapeRows, templateId, name };
}

/** 排内整理：同排可靠者的前后差收拢到这个比例（0 = 完全拉齐，1 = 不动）。不取 0：完全拉齐会把错开的前后层拉平。 */
const ROW_DEPTH_KEEP = 0.4;
/** 排内整理：同排三人以上时，左右向等距位置挪这个比例。两条同序递增序列的凸组合，排内左右次序不变。 */
const ROW_EVEN_PULL = 0.3;
/** 排内整理后单看站位认不回原模板时，最多分几步往模板站位靠（每步都要保住全部左右、前后关系）。 */
const PULL_STEPS = 10;
/**
 * 遮挡纵队 / 一列：看得见的人左右向本列中线收拢到这个比例（0 = 压成同一 x，1 = 原样）。
 * 纵队里被挡住的人（失跟、整段估位、占位）原始 x 是旧位置或占位，不是实测，仍站在中线上。
 */
const COLUMN_LATERAL_KEEP = 0.5;
/** 保留微差后单看站位认不回本卡模板时，分几档把微差收小；最后一档仍认不回就用标准站位（同一 x）。 */
const COLUMN_KEEP_STEPS = 5;

/** 单看站位（不论排列先后、取两位小数）能认回这张卡的模板。之后存此刻、拖动、增减人重认都只看站位。 */
function recognisedAgain(formation: Formation, templateId: string, points: Spot[]): boolean {
  const dancers = points.map((p, i) => ({ ...formation.dancers[i], x: p.x, y: p.y }));
  const same = (list: FormationDancer[]) => {
    const fit = regularizeFormation(list);
    return fit.confident && fit.templateId === templateId;
  };
  return same(dancers) && same([...dancers].reverse()) &&
    same(dancers.map((d) => ({ ...d, x: round2(d.x), y: round2(d.y) })));
}

/**
 * 遮挡纵队 / 一列卡的左右：名字和模板在这之前已经定好，这里只动可靠者的 x。
 * 前后仍按纵队顺序和标准间距（槽位 y 不动）；可靠的人保留原始左右微差，按 COLUMN_LATERAL_KEEP 向可靠者均值收拢
 * （对可靠者原始 x 是单调仿射，两两左右次序与原始一致）。保留后必须单看站位仍认得回本卡模板，
 * 认不回就分档收小，都认不回就照旧（全在中线）——微差不能让之后的重认把一列改判成斜排。
 * 可靠者不足两人、或标准站位本身就认不回时照旧。
 */
function keptAcross(formation: Formation, templateId: string, slots: Spot[], seen: Spot[], trusted: boolean[]): Spot[] {
  const sure = slots.map((_, i) => i).filter((i) => trusted[i]);
  if (sure.length < 2 || !recognisedAgain(formation, templateId, slots)) return slots;
  const centre = sure.reduce((sum, i) => sum + seen[i].x, 0) / sure.length;
  for (let step = 0; step < COLUMN_KEEP_STEPS; step++) {
    const keep = COLUMN_LATERAL_KEEP * (1 - step / COLUMN_KEEP_STEPS);
    const kept = slots.map((p, i) => (trusted[i] ? { x: p.x + keep * (seen[i].x - centre), y: p.y } : p));
    if (recognisedAgain(formation, templateId, kept)) return kept;
  }
  return slots;
}

/** 任意两人在这个方向上的先后与原始一致（原始相等的不管；被并成相等算不一致）。 */
function keepsOrder(seen: Spot[], points: Spot[], axis: "x" | "y"): boolean {
  for (let i = 0; i < seen.length; i++) {
    for (let j = i + 1; j < seen.length; j++) {
      const before = seen[i][axis] - seen[j][axis];
      if (Math.abs(before) >= 1e-9 && !(before * (points[i][axis] - points[j][axis]) > 0)) return false;
    }
  }
  return true;
}

/**
 * 自动分析的排内整理：模板只用来分排（同一槽位 y 为一排），坐标来自原始站位。
 * 同排可靠的人前后向本排均值适度收拢、左右向等距轻推；失跟、整段估位的人留在原始估计位置。
 * 全队两两核对：任一方向有一对左右或前后关系与原始不一致（含被并成同列、同排），该方向整卡退回原始。
 */
function tidiedWithinRows(slots: Spot[], seen: Spot[], trusted: boolean[]): Spot[] {
  const tidy = seen.map((p) => ({ x: p.x, y: p.y }));
  const rows = new Map<number, number[]>();
  slots.forEach((slot, i) => {
    const key = Math.round(slot.y * 1e6);
    rows.set(key, [...(rows.get(key) ?? []), i]);
  });
  for (const members of rows.values()) {
    const sure = members.filter((i) => trusted[i]);
    if (sure.length < 2) continue;
    const mean = sure.reduce((sum, i) => sum + seen[i].y, 0) / sure.length;
    for (const i of sure) tidy[i].y = mean + ROW_DEPTH_KEEP * (seen[i].y - mean);
    if (sure.length < 3) continue;
    const order = [...sure].sort((a, b) => seen[a].x - seen[b].x);
    const low = seen[order[0]].x;
    const high = seen[order[order.length - 1]].x;
    order.forEach((i, k) => {
      tidy[i].x = (1 - ROW_EVEN_PULL) * seen[i].x + ROW_EVEN_PULL * (low + (high - low) * k / (order.length - 1));
    });
  }
  const keepX = keepsOrder(seen, tidy, "x");
  const keepY = keepsOrder(seen, tidy, "y");
  return tidy.map((p, i) => ({ x: keepX ? p.x : seen[i].x, y: keepY ? p.y : seen[i].y }));
}

/**
 * 摆上舞台：圆点太近时先只加深前后（左右比前后准，宽度照实测），加深会超出舞台才整体等比放大；
 * 太宽太深时等比缩小；最后整体平移进舞台。都只是按中心缩放和平移，任意两人的左右、前后关系不变。
 */
function onStage(points: Spot[]): Spot[] {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const span = Math.max(spanOf(points.map((p) => p.x)), spanOf(points.map((p) => p.y)), 1e-6);
  const near = closest(points);
  let deeper = 1;
  points.forEach((a, i) => {
    for (const b of points.slice(i + 1)) {
      const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
      if (Math.hypot(dx, dy) >= MIN_SPACING || dx >= MIN_SPACING) continue;
      deeper = Math.max(deeper, dy > 1e-9 ? Math.sqrt(MIN_SPACING ** 2 - dx ** 2) / dy : Infinity);
    }
  });
  let scaled: Spot[];
  if (deeper > 1 && Number.isFinite(deeper) && span <= MAX_SPAN && spanOf(points.map((p) => p.y)) * deeper <= MAX_SPAN) {
    scaled = points.map((p) => ({ x: p.x, y: cy + (p.y - cy) * deeper }));
  } else {
    const fit = MAX_SPAN / span;
    const scale = near < MIN_SPACING && near > 1e-9 ? Math.min(MIN_SPACING / near, fit) : Math.min(1, fit);
    scaled = scale === 1 ? points : points.map((p) => ({ x: cx + (p.x - cx) * scale, y: cy + (p.y - cy) * scale }));
  }
  const shift = (axis: "x" | "y") => {
    const values = scaled.map((p) => p[axis]);
    const low = Math.min(...values), high = Math.max(...values);
    return low < CENTRE - MAX_SPAN / 2 ? CENTRE - MAX_SPAN / 2 - low : high > CENTRE + MAX_SPAN / 2 ? CENTRE + MAX_SPAN / 2 - high : 0;
  };
  const dx = shift("x");
  const dy = shift("y");
  return dx || dy ? scaled.map((p) => ({ x: p.x + dx, y: p.y + dy })) : scaled;
}

/**
 * 排内整理后的站位要能单看站位认回本卡的模板（之后点「整理成标准」、增减人、拖动重认都靠它）。
 * 认不回、而模板站位认得回时，分步往模板站位靠，取最少的一步；每一步都必须保住全部左右、前后关系，
 * 保不住就停在排内整理的结果（之后拖动重认时名字可能变化）。
 */
function recognisableTidy(formation: Formation, templateId: string, seen: Spot[], tidy: Spot[], standards: Spot[][]): Spot[] {
  const accepts = (points: Spot[]) => recognisedAgain(formation, templateId, points);
  const first = onStage(tidy);
  if (accepts(first)) return first;
  // 先靠纯模板站位（最规整、最容易认回），再靠保留了实测错位的模板站位。
  for (const standard of standards) {
    if (!accepts(standard)) continue;
    for (let step = 1; step < PULL_STEPS; step++) {
      const t = step / PULL_STEPS;
      const mixed = onStage(tidy.map((p, i) => ({ x: p.x + (standard[i].x - p.x) * t, y: p.y + (standard[i].y - p.y) * t })));
      if (!keepsOrder(seen, mixed, "x") || !keepsOrder(seen, mixed, "y")) break;
      if (accepts(mixed)) return mixed;
    }
  }
  return first;
}

/** 标准队形和站定段一起随视频移动。自由形已经是实测站位，遮挡纵队只跟随位置、保留标准前后间距，看得见的人保留认得回本模板的左右微差。
 * 其余模板卡用排内整理（tidiedWithinRows）出坐标；排数名仍按原来的模板站位核对，名字和模板不因此改变。 */
export function withRecognisedSize(run: AutoFormationAnalysisRun): AutoFormationAnalysisRun {
  const stacked = new Set(run.segments.filter((segment) => segment.stacked).map((segment) => segment.linkedFormationId));
  const sized = new Map<string, FormationDancer[]>();
  const formations = run.formations.map((formation) => {
    const { rawDancers, templateId } = formation;
    if (!rawDancers || !templateId || formation.shape === "free" || formation.isManuallyEdited) return formation;
    const rawOf = new Map(rawDancers.map((dancer) => [dancer.id, dancer]));
    const seen = formation.dancers.map((dancer) => rawOf.get(dancer.id));
    if (seen.some((dancer) => !dancer)) return formation;
    const points = seen as FormationDancer[];
    const trusted = points.map(seenIn(formation));
    const fitted = stacked.has(formation.formationId)
      ? formation.dancers
      : atRecognisedSize(formation.dancers, points, trusted, templateId);
    const dx = measuredShift(fitted, points, trusted, "x");
    const dy = measuredShift(fitted, points, trusted, "y");
    const placed = fitted.map(p => ({ x: p.x + dx, y: p.y + dy }));
    const staggered = formation.shape === "rows" && !stacked.has(formation.formationId)
      ? keepStagger(placed, points, trusted) : placed;
    const slots = staggered === placed && !stacked.has(formation.formationId) &&
      (formation.shape === "rows" || formation.shape === "diamond")
      ? separateColumns(run, formation, placed, points) : staggered;
    const drawnAs = (spots: Spot[]) => formation.dancers.map((dancer, i) => {
      const { x, y } = spots[i];
      return { ...dancer, x, y, ...(dancer.depthLayer !== undefined ? { depthLayer: getDepthLayerForStageY(y) } : {}) };
    });
    const standard = drawnAs(slots);
    // 排数名按模板站位核对（与排内整理之前一致），名字和模板不因坐标来源改变。
    // 同框遮挡但仍有完整实测编号的人可以参与左右核对，不改变其估位状态，也不能拿遮挡位置做整队的平移基准。
    const relayered = slots !== placed && slots.some((p, i) => p.y !== placed[i].y) &&
      points.every((p, i) => !p.unidentified && (trusted[i] || p.observedWhileLost ||
        (p.trackingState === "tracked" && p.identityConfidence === 1)));
    const named = relayered ? measuredRows(formation, standard) : undefined;
    // 纵队另有遮挡规则：前后仍按纵队顺序和标准间距，看得见的人保留认得回本模板的左右微差（keptAcross）；
    // 其余模板卡只分排，坐标来自原始站位。
    const dancers = stacked.has(formation.formationId) || formation.shape === "column"
      ? drawnAs(keptAcross(formation, named?.templateId ?? templateId, slots, points, trusted))
      : drawnAs(recognisableTidy(formation, named?.templateId ?? templateId, points,
        tidiedWithinRows(formation.dancers, points, trusted), slots === placed ? [placed] : [placed, slots]));
    sized.set(formation.formationId, dancers);
    return { ...formation, dancers, ...named };
  });
  return {
    ...run, formations,
    segments: run.segments.map((segment) => {
      const dancers = sized.get(segment.linkedFormationId);
      return dancers ? { ...segment, dancers } : segment;
    }),
  };
}
