import type { FormationDancer } from "../types/formation";

export type DancerDepthLayer = "back" | "middle" | "front";

export type DepthUncertaintyReason =
  | "missing_feet"
  | "projection_degraded"
  | "overlap"
  | "vertical_compression";

export interface DepthCandidateLike {
  source?:
    | "ankle_midpoint"
    | "bbox_bottom_center"
    | "fallback_center"
    | "head_assisted_floor_estimate";
  reason?:
    | "calibrated_homography"
    | "uncalibrated_linear"
    | "calibrated_out_of_bounds_clamped"
    | "invalid_coords";
  stagePoint?: { x: number; y: number };
}

export interface DepthUncertaintyAnalysis {
  uncertain: boolean;
  reasons: DepthUncertaintyReason[];
}

export function getDepthLayerForStageY(y: number): DancerDepthLayer {
  if (y < 40) return "back";
  if (y < 72) return "middle";
  return "front";
}

export function isCandidateDepthUncertain(
  candidate: DepthCandidateLike,
): boolean {
  return (
    candidate.source === "bbox_bottom_center" ||
    candidate.source === "head_assisted_floor_estimate" ||
    candidate.reason === "calibrated_out_of_bounds_clamped"
  );
}

export function analyzeDepthUncertainty(
  candidates: ReadonlyArray<DepthCandidateLike>,
): DepthUncertaintyAnalysis {
  const reasons = new Set<DepthUncertaintyReason>();

  for (const candidate of candidates) {
    if (
      candidate.source === "bbox_bottom_center" ||
      candidate.source === "head_assisted_floor_estimate"
    ) {
      reasons.add("missing_feet");
    }
    if (candidate.reason === "calibrated_out_of_bounds_clamped") {
      reasons.add("projection_degraded");
    }
  }

  const points = candidates
    .map((candidate) => candidate.stagePoint)
    .filter(
      (point): point is { x: number; y: number } =>
        Boolean(point) &&
        Number.isFinite(point!.x) &&
        Number.isFinite(point!.y),
    );

  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[i].x - points[j].x;
      const dy = points[i].y - points[j].y;
      if (Math.sqrt(dx * dx + dy * dy) < 7) {
        reasons.add("overlap");
      }
    }
  }

  if (points.length >= 3) {
    const ys = points.map((point) => point.y);
    if (Math.max(...ys) - Math.min(...ys) < 6) {
      reasons.add("vertical_compression");
    }
  }

  return {
    uncertain: reasons.size > 0,
    reasons: Array.from(reasons),
  };
}

export function applyDancerDepthLayer(
  dancers: ReadonlyArray<FormationDancer>,
  dancerId: number,
  layer: DancerDepthLayer,
): FormationDancer[] {
  return dancers.map((dancer) =>
    dancer.id === dancerId
      ? { ...dancer, depthLayer: layer, depthUncertain: false }
      : dancer,
  );
}

/**
 * 识别底稿（autoAnalysis 里同一张卡）有这个人、且前后层和现在不同时，才可以撤回手设的前后层。
 * 旧档的识别结果可能没有 depthLayer，这时撤回的目标就是「缺省」（审查 D10k 第 2 轮建议 1）。
 */
export function canRevertDepthLayer(
  dancer: Pick<FormationDancer, "id" | "depthLayer">,
  recognised: ReadonlyArray<FormationDancer> | undefined,
): boolean {
  const source = recognised?.find((item) => item.id === dancer.id);
  return !!source && source.depthLayer !== dancer.depthLayer;
}

/**
 * 只撤回一个人手设的前后层，回到识别底稿的值；底稿缺省就去掉 depthLayer 键，存档后与原档一致。
 * 坐标和「深度待定」不动。没有可撤回的内容时原样返回同一个数组。
 */
export function revertDancerDepthLayer<T extends FormationDancer>(
  dancers: T[],
  dancerId: number,
  recognised: ReadonlyArray<FormationDancer> | undefined,
): T[] {
  const target = dancers.find((dancer) => dancer.id === dancerId);
  if (!target || !canRevertDepthLayer(target, recognised)) return dancers;
  const layer = recognised!.find((item) => item.id === dancerId)!.depthLayer;
  return dancers.map((dancer) => {
    if (dancer.id !== dancerId) return dancer;
    const { depthLayer: _manual, ...rest } = dancer;
    return (layer === undefined ? rest : { ...rest, depthLayer: layer }) as T;
  });
}

/** 位置差超过这么多（舞台百分比）才算人挪过；取整带来的零头不算。 */
const PLACED_BY_HAND_EPS = 0.25;

/**
 * 主人 2026-12-25（盲审第六轮 1.3、4.11）：点过「正确」的队形，「前后位置没把握」的圈全部去掉，不管人有没有被手动摆过。
 * 这里只管把一组站位上的标记去掉；什么时候算确认由调用的地方定（cv/runCorrections 的 confirmedFormation）。没有圈时原样返回。
 */
export function withoutDepthDoubts<T extends { depthUncertain?: boolean }>(dancers: T[]): T[] {
  return dancers.some((dancer) => dancer.depthUncertain)
    ? dancers.map((dancer) => dancer.depthUncertain ? { ...dancer, depthUncertain: false } : dancer) : dancers;
}

/**
 * 不用确认的队形（识别时就没标待确认，或老作品里早就确认过的）里，人去挪了谁，谁就不再标「前后位置没把握」
 *（主人 2026-12-25，盲审第五轮 4.6：人亲手摆过、队形也确认了）。点「正确」那一下不走这里，那时圈全部去掉（withoutDepthDoubts）。
 * 现在的位置和 reference（拖之前的站位）里不一样的人算摆过；里面没有这个人就不算。没有人要改时原样返回。
 */
export function withoutSettledDepthDoubts(
  dancers: FormationDancer[],
  reference: ReadonlyArray<Pick<FormationDancer, "id" | "x" | "y" | "unidentified">> | undefined,
): FormationDancer[] {
  if (!reference || !dancers.some((dancer) => dancer.depthUncertain)) return dancers;
  const was = new Map(reference.filter((dancer) => !dancer.unidentified).map((dancer) => [dancer.id, dancer]));
  return dancers.map((dancer) => {
    const from = dancer.depthUncertain && !dancer.unidentified ? was.get(dancer.id) : undefined;
    return from && Math.hypot(dancer.x - from.x, dancer.y - from.y) > PLACED_BY_HAND_EPS
      ? { ...dancer, depthUncertain: false } : dancer;
  });
}
