const MAX_STAGE_SIZE = 760;
const HORIZONTAL_MARGIN = 24;
const MAX_HEIGHT_RATIO = 0.72;

export function getFormationStageSize(
  windowWidth: number,
  windowHeight: number,
): number {
  return Math.max(
    0,
    Math.min(
      MAX_STAGE_SIZE,
      windowWidth - HORIZONTAL_MARGIN,
      windowHeight * MAX_HEIGHT_RATIO,
    ),
  );
}
