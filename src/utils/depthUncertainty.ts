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
