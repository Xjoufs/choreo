/**
 * 标准队形照真实大小画（主人 2026-12-25 定）：排法照模板（对齐、左右对称、居中到舞台正中，2026-11-30 定的不变），
 * 但整个队形的宽和深照识别到的来，标了舞台地面以后也跟着变。
 *
 * 模板槽位的大小是固定的（六人三角形宽 48、圆也宽 48）。每个队形都画成固定大小，前后两个队形的宽窄就和视频对不上，
 * 人会朝反方向走：三角形画窄、圆画大，视频里往里收的人在图上往外走。
 *
 * 只改识别结果里已经吸附到模板的站位；认形状、起名字、合并、待确认都在这之前做完，不受影响。
 */
import type { AutoFormationAnalysisRun } from "../types/nativePose";
import type { Formation, FormationDancer } from "../types/formation";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { regularizeFormation } from "./formationShape";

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

/** 把居中的标准槽位左右放大 across 倍、前后放大 deep 倍；太挤的整体放大到圆点不叠，太大的整体缩回舞台里。 */
function placed(slots: Spot[], across: number, deep: number): Spot[] {
  const at = (scale: number) => slots.map((slot) => ({
    x: CENTRE + (slot.x - CENTRE) * across * scale, y: CENTRE + (slot.y - CENTRE) * deep * scale,
  }));
  const points = at(1);
  // 人多的模板本来就挤的，不撑得比模板还开。
  const roomy = Math.min(MIN_SPACING, closest(slots)) / Math.max(1e-6, closest(points));
  const span = Math.max(spanOf(points.map((point) => point.x)), spanOf(points.map((point) => point.y)), 1e-6);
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
  // 左右比前后准（前后靠脚点换算），所以宽度不动，只调深度：图上的样子要还是名字说的那个队形，
  // 之后拖一下、减一个人也认得回来。
  for (let step = 0; step < SHAPE_STEPS; step += 1) {
    const points = placed(slots, across, deep * (across / deep) ** (step / SHAPE_STEPS));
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

/**
 * 识别结果里每个标准队形换成真实大小（段上的站位一起换）。认不出形状的本来就照识别到的画，不动；
 * 一路纵队不动：前面的人挡住后面的，后面几个人的站位是推出来的，量不出多长。
 */
export function withRecognisedSize(run: AutoFormationAnalysisRun): AutoFormationAnalysisRun {
  const stacked = new Set(run.segments.filter((segment) => segment.stacked).map((segment) => segment.linkedFormationId));
  const sized = new Map<string, FormationDancer[]>();
  const formations = run.formations.map((formation) => {
    const { rawDancers, templateId } = formation;
    if (!rawDancers || !templateId || formation.shape === "free" || stacked.has(formation.formationId)) return formation;
    const rawOf = new Map(rawDancers.map((dancer) => [dancer.id, dancer]));
    const seen = formation.dancers.map((dancer) => rawOf.get(dancer.id));
    if (seen.some((dancer) => !dancer)) return formation;
    const points = seen as FormationDancer[];
    const spots = atRecognisedSize(formation.dancers, points, points.map(seenIn(formation)), templateId);
    const dancers = formation.dancers.map((dancer, i) => ({
      ...dancer, ...spots[i], ...(dancer.depthLayer !== undefined ? { depthLayer: getDepthLayerForStageY(spots[i].y) } : {}),
    }));
    sized.set(formation.formationId, dancers);
    return { ...formation, dancers };
  });
  return {
    ...run, formations,
    segments: run.segments.map((segment) => {
      const dancers = sized.get(segment.linkedFormationId);
      return dancers ? { ...segment, dancers } : segment;
    }),
  };
}
