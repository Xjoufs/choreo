import type { FormationDancer } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";

export interface FormationLayoutAnalysis {
  avgX: number;
  avgY: number;
  minY: number;
  maxY: number;
  yRange: number;
  tooFarForward: boolean;
  compressedFrontBand: boolean;
  shouldWarn: boolean;
}

export function getProjectDancerCount(options: {
  formations: ReadonlyArray<{ dancers: ReadonlyArray<unknown> }>;
  formationMarkers?: ReadonlyArray<Pick<FormationMarker, "expectedPeople">>;
  choreographyDancerCount?: number;
}): number {
  const formationMax = Math.max(
    0,
    ...options.formations.map((formation) => formation.dancers.length),
  );
  const markerMax = Math.max(
    0,
    ...(options.formationMarkers ?? []).map((marker) =>
      Number.isFinite(marker.expectedPeople) ? marker.expectedPeople : 0,
    ),
  );
  return Math.max(
    options.choreographyDancerCount ?? 0,
    formationMax,
    markerMax,
  );
}

export function analyzeFormationLayout(
  dancers: ReadonlyArray<Pick<FormationDancer, "x" | "y">>,
): FormationLayoutAnalysis {
  if (dancers.length === 0) {
    return {
      avgX: 50,
      avgY: 50,
      minY: 50,
      maxY: 50,
      yRange: 0,
      tooFarForward: false,
      compressedFrontBand: false,
      shouldWarn: false,
    };
  }

  const sum = dancers.reduce(
    (acc, dancer) => ({
      x: acc.x + dancer.x,
      y: acc.y + dancer.y,
    }),
    { x: 0, y: 0 },
  );
  const avgX = sum.x / dancers.length;
  const avgY = sum.y / dancers.length;
  const ys = dancers.map((dancer) => dancer.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const yRange = maxY - minY;
  const tooFarForward = avgY > 82;
  const compressedFrontBand = dancers.length >= 3 && minY >= 68 && yRange <= 12;

  return {
    avgX,
    avgY,
    minY,
    maxY,
    yRange,
    tooFarForward,
    compressedFrontBand,
    shouldWarn: tooFarForward || compressedFrontBand,
  };
}

export function centerFormationDancers(
  dancers: ReadonlyArray<FormationDancer>,
  options: { targetX?: number; targetY?: number; padding?: number } = {},
): FormationDancer[] {
  if (dancers.length === 0) return [];

  const targetX = options.targetX ?? 50;
  const targetY = options.targetY ?? 62;
  const padding = options.padding ?? 5;
  const layout = analyzeFormationLayout(dancers);
  const xs = dancers.map((dancer) => dancer.x);
  const ys = dancers.map((dancer) => dancer.y);

  const shiftX = clampShift(
    targetX - layout.avgX,
    Math.min(...xs),
    Math.max(...xs),
    padding,
  );
  const shiftY = clampShift(
    targetY - layout.avgY,
    Math.min(...ys),
    Math.max(...ys),
    padding,
  );

  return dancers.map((dancer) => ({
    ...dancer,
    x: round2(clamp(dancer.x + shiftX, 0, 100)),
    y: round2(clamp(dancer.y + shiftY, 0, 100)),
  }));
}

function clampShift(
  desiredShift: number,
  minValue: number,
  maxValue: number,
  padding: number,
): number {
  const minShift = padding - minValue;
  const maxShift = 100 - padding - maxValue;
  return clamp(desiredShift, minShift, maxShift);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
