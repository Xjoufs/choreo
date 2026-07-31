import type { FocusAspectRatio, FocusImageSize, FocusPoint } from "./types";

export interface FocusPressMappingInput {
  pressX: number;
  pressY: number;
  viewWidth: number;
  viewHeight: number;
  videoWidth: number;
  videoHeight: number;
}

export function mapPressToVideoPoint(input: FocusPressMappingInput): FocusPoint | null {
  const {
    pressX,
    pressY,
    viewWidth,
    viewHeight,
    videoWidth,
    videoHeight,
  } = input;
  if (
    ![pressX, pressY, viewWidth, viewHeight, videoWidth, videoHeight].every(Number.isFinite) ||
    viewWidth <= 0 ||
    viewHeight <= 0 ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  const scale = Math.min(viewWidth / videoWidth, viewHeight / videoHeight);
  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;
  const offsetX = (viewWidth - renderedWidth) / 2;
  const offsetY = (viewHeight - renderedHeight) / 2;

  if (
    pressX < offsetX ||
    pressX > offsetX + renderedWidth ||
    pressY < offsetY ||
    pressY > offsetY + renderedHeight
  ) {
    return null;
  }

  return {
    x: (pressX - offsetX) / renderedWidth,
    y: (pressY - offsetY) / renderedHeight,
  };
}

export function calculateFocusOutputSize(
  sourceWidth: number,
  sourceHeight: number,
  aspectRatio: FocusAspectRatio,
): FocusImageSize {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("Source dimensions must be positive");
  }

  if (aspectRatio === "9:16") {
    return { width: 1440, height: 2560 };
  }

  const scale = Math.min(1, 2560 / Math.max(sourceWidth, sourceHeight));
  return {
    width: evenAtMost(sourceWidth * scale),
    height: evenAtMost(sourceHeight * scale),
  };
}

function evenAtMost(value: number): number {
  return Math.floor(value / 2) * 2;
}
