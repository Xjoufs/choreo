import type { Formation, FormationDancer } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import {
  getDepthLayerForStageY,
  isCandidateDepthUncertain,
  type DepthCandidateLike,
} from "./depthUncertainty";

export function createFormationMarker(options: {
  time: number;
  expectedPeople: number;
  index: number;
}): FormationMarker {
  return {
    markerId: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    time: round2(options.time),
    label: `F${options.index}`,
    status: "new",
    expectedPeople: options.expectedPeople,
  };
}

export function getMarkerTimeFromLocation(
  locationX: number,
  trackWidth: number,
  duration: number,
): number {
  if (trackWidth <= 0 || duration <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, locationX / trackWidth));
  return round2(ratio * duration);
}

export function getMarkerTimeFromClientX(
  clientX: number,
  rect: { left: number; width: number },
  duration: number,
): number {
  return getMarkerTimeFromLocation(clientX - rect.left, rect.width, duration);
}

export function hasNearbyMarker(
  markers: ReadonlyArray<Pick<FormationMarker, "time">>,
  time: number,
  thresholdSec = 0.5,
): boolean {
  return markers.some((marker) => Math.abs(marker.time - time) <= thresholdSec);
}

export function markerCandidatesToFormationDancers(
  candidates: ReadonlyArray<DepthCandidateLike & { stagePoint: { x: number; y: number } }>,
): FormationDancer[] {
  return candidates.map((candidate, index) => ({
    id: index + 1,
    name: String(index + 1),
    x: round2(candidate.stagePoint.x),
    y: round2(candidate.stagePoint.y),
    depthLayer: getDepthLayerForStageY(candidate.stagePoint.y),
    depthUncertain: isCandidateDepthUncertain(candidate),
  }));
}

export function createDraftFormationFromMarker(options: {
  markerId: string;
  label: string;
  time: number;
  dancers: FormationDancer[];
}): Formation {
  return {
    formationId: `form-${options.markerId}`,
    name: options.label,
    videoTime: options.time,
    dancers: options.dancers,
    isAIGenerated: true,
    isManuallyEdited: false,
  };
}

export function sortMarkersByTime<T extends Pick<FormationMarker, "time">>(
  markers: ReadonlyArray<T>,
): T[] {
  return [...markers].sort((a, b) => a.time - b.time);
}

export function getFormationMarkerStats(
  markers: ReadonlyArray<FormationMarker>,
) {
  return {
    total: markers.length,
    pendingGeneration: markers.filter(
      (marker) => marker.status === "new" || marker.status === "error",
    ).length,
    running: markers.filter((marker) => marker.status === "running").length,
    pendingReview: markers.filter((marker) => marker.status === "draft").length,
    done: markers.filter((marker) => marker.status === "done").length,
    failed: markers.filter((marker) => marker.status === "error").length,
  };
}

export function getNextReviewMarker(
  markers: ReadonlyArray<FormationMarker>,
): FormationMarker | null {
  return (
    sortMarkersByTime(markers).find(
      (marker) => marker.status === "draft" && Boolean(marker.linkedFormationId),
    ) ?? null
  );
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
