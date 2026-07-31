import type { FocusAspectRatio, FocusBBox, FocusCropSample, FocusTargetSample } from "./types";

// ── Shared crop constants ────────────────────────────────────

/** Margin above the target body (fraction of body height). */
export const HEAD_MARGIN = 0.2;

/** Margin below the target body (fraction of body height). */
export const FOOT_MARGIN = 0.08;

/** Horizontal margin on each side (fraction of body width). */
export const SIDE_MARGIN = 0.35;

/** Maximum normalized crop-center movement per second. */
export const MAX_CENTER_MOVEMENT_PER_SECOND = 0.12;

/** Maximum scale change per second. */
export const MAX_SCALE_CHANGE_PER_SECOND = 0.18;

// ── Helpers ──────────────────────────────────────────────────

function bboxCenter(bbox: FocusBBox): { cx: number; cy: number } {
  return {
    cx: (bbox.x1 + bbox.x2) / 2,
    cy: (bbox.y1 + bbox.y2) / 2,
  };
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

/**
 * Return the normalized aspect ratio that, when expanded to pixel space,
 * produces the desired pixel ratio R.
 *
 *   pixelW / pixelH = R
 *   (normW * sourceWidth) / (normH * sourceHeight) = R
 *   normW / normH = R * sourceHeight / sourceWidth
 */
function normalizedTargetRatio(
  pixelRatio: number,
  sourceWidth: number,
  sourceHeight: number,
): number {
  return pixelRatio * sourceHeight / sourceWidth;
}

function targetPixelRatio(
  aspectRatio: FocusAspectRatio,
  sourceWidth: number,
  sourceHeight: number,
): number {
  if (aspectRatio === "9:16") return 9 / 16;
  return sourceWidth / sourceHeight;
}

function isValidBBox(bbox: FocusBBox): boolean {
  return (
    Number.isFinite(bbox.x1) &&
    Number.isFinite(bbox.y1) &&
    Number.isFinite(bbox.x2) &&
    Number.isFinite(bbox.y2) &&
    bbox.x1 >= 0 &&
    bbox.y1 >= 0 &&
    bbox.x2 <= 1 &&
    bbox.y2 <= 1 &&
    bbox.x2 > bbox.x1 &&
    bbox.y2 > bbox.y1
  );
}

// ── Expand + fit ─────────────────────────────────────────────

function expandAndFit(
  bbox: FocusBBox,
  aspectRatio: FocusAspectRatio,
  sourceWidth: number,
  sourceHeight: number,
): FocusBBox {
  const bodyW = bbox.x2 - bbox.x1;
  const bodyH = bbox.y2 - bbox.y1;

  // Expand using margins
  let x1 = bbox.x1 - bodyW * SIDE_MARGIN;
  let x2 = bbox.x2 + bodyW * SIDE_MARGIN;
  let y1 = bbox.y1 - bodyH * HEAD_MARGIN;
  let y2 = bbox.y2 + bodyH * FOOT_MARGIN;

  const centerX = (x1 + x2) / 2;
  const centerY = (y1 + y2) / 2;
  let cropW = x2 - x1;
  let cropH = y2 - y1;

  const pixelRatio = targetPixelRatio(aspectRatio, sourceWidth, sourceHeight);
  const targetNormRatio = normalizedTargetRatio(pixelRatio, sourceWidth, sourceHeight);

  // Fit to target aspect ratio by expanding from center
  const currentRatio = cropW / cropH;
  if (currentRatio > targetNormRatio) {
    // Too wide → grow height
    cropH = cropW / targetNormRatio;
  } else {
    // Too tall → grow width
    cropW = cropH * targetNormRatio;
  }

  // Never upscale beyond the full source frame [0, 0, 1, 1]
  if (cropW > 1) {
    cropH *= 1 / cropW;
    cropW = 1;
  }
  if (cropH > 1) {
    cropW *= 1 / cropH;
    cropH = 1;
  }

  // Position around center
  x1 = centerX - cropW / 2;
  x2 = centerX + cropW / 2;
  y1 = centerY - cropH / 2;
  y2 = centerY + cropH / 2;

  // Shift the fixed-size rectangle to stay within bounds — never independently truncate edges
  const dx = x1 < 0 ? -x1 : x2 > 1 ? 1 - x2 : 0;
  const dy = y1 < 0 ? -y1 : y2 > 1 ? 1 - y2 : 0;
  x1 += dx;
  x2 += dx;
  y1 += dy;
  y2 += dy;

  // Final clamp as safety net
  return {
    x1: clamp(x1, 0, 1),
    y1: clamp(y1, 0, 1),
    x2: clamp(x2, 0, 1),
    y2: clamp(y2, 0, 1),
  };
}

// ── Smoothing ────────────────────────────────────────────────

function smoothCrop(
  target: FocusBBox,
  previous: FocusBBox,
  elapsedSeconds: number,
): FocusBBox {
  if (elapsedSeconds <= 0) return { ...target };

  const prevCenter = bboxCenter(previous);
  const targetCenter = bboxCenter(target);
  const prevW = previous.x2 - previous.x1;
  const prevH = previous.y2 - previous.y1;
  const targetW = target.x2 - target.x1;
  const targetH = target.y2 - target.y1;

  const maxCenterMove = MAX_CENTER_MOVEMENT_PER_SECOND * elapsedSeconds;
  const centerDx = targetCenter.cx - prevCenter.cx;
  const centerDy = targetCenter.cy - prevCenter.cy;
  const centerDist = Math.sqrt(centerDx * centerDx + centerDy * centerDy);

  let limitedCx: number;
  let limitedCy: number;
  if (centerDist <= maxCenterMove) {
    limitedCx = targetCenter.cx;
    limitedCy = targetCenter.cy;
  } else {
    const ratio = maxCenterMove / centerDist;
    limitedCx = prevCenter.cx + centerDx * ratio;
    limitedCy = prevCenter.cy + centerDy * ratio;
  }

  const prevArea = Math.sqrt(prevW * prevH);
  const targetArea = Math.sqrt(targetW * targetH);
  const maxScaleChange = MAX_SCALE_CHANGE_PER_SECOND * elapsedSeconds;
  const scaleChange = Math.abs(targetArea - prevArea) / Math.max(prevArea, 0.001);
  let limitedArea: number;
  if (scaleChange <= maxScaleChange) {
    limitedArea = targetArea;
  } else {
    const direction = targetArea >= prevArea ? 1 : -1;
    limitedArea = prevArea + direction * maxScaleChange * prevArea;
  }

  const safeTargetArea = Math.max(targetArea, 0.001);
  const limitedW = limitedArea * (targetW / safeTargetArea);
  const limitedH = limitedArea * (targetH / safeTargetArea);

  // Build the limited rectangle
  let x1 = limitedCx - limitedW / 2;
  let x2 = limitedCx + limitedW / 2;
  let y1 = limitedCy - limitedH / 2;
  let y2 = limitedCy + limitedH / 2;

  // Shift fixed-size rectangle to stay in bounds; preserve aspect ratio
  const dx = x1 < 0 ? -x1 : x2 > 1 ? 1 - x2 : 0;
  const dy = y1 < 0 ? -y1 : y2 > 1 ? 1 - y2 : 0;
  x1 += dx;
  x2 += dx;
  y1 += dy;
  y2 += dy;

  return {
    x1: clamp(x1, 0, 1),
    y1: clamp(y1, 0, 1),
    x2: clamp(x2, 0, 1),
    y2: clamp(y2, 0, 1),
  };
}

// ── Main planner ─────────────────────────────────────────────

export interface PlanFocusCropSamplesInput {
  samples: FocusTargetSample[];
  sourceWidth: number;
  sourceHeight: number;
  aspectRatio: FocusAspectRatio;
}

export function planFocusCropSamples(input: PlanFocusCropSamplesInput): FocusCropSample[] {
  const { samples, sourceWidth, sourceHeight, aspectRatio } = input;

  // Validate inputs
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("crop planner: source dimensions must be positive finite numbers");
  }
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error("crop planner: samples must be a non-empty array");
  }
  if (aspectRatio !== "source" && aspectRatio !== "9:16") {
    throw new Error(`crop planner: invalid aspect ratio "${aspectRatio}"`);
  }

  // Sort by timeMs (deterministic, doesn't mutate input)
  const sorted = [...samples].sort((a, b) => a.timeMs - b.timeMs);

  // Validate individual samples
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    if (!Number.isFinite(s.timeMs) || s.timeMs < 0) {
      throw new Error(`crop planner: invalid timeMs at index ${i}`);
    }
    if (s.state !== "new" && s.state !== "tracked" && s.state !== "reacquired" && s.state !== "lost") {
      throw new Error(`crop planner: invalid state "${s.state}" at index ${i}`);
    }
    if (!isValidBBox(s.bbox)) {
      throw new Error(`crop planner: invalid bbox at index ${i}, timeMs=${s.timeMs}`);
    }
    if (i > 0 && s.timeMs <= sorted[i - 1].timeMs) {
      throw new Error(`crop planner: duplicate or out-of-order timeMs at index ${i}`);
    }
  }

  const result: FocusCropSample[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const sample = sorted[i];

    if (sample.state === "lost") {
      if (i === 0) {
        throw new Error(`crop planner: first sample at timeMs=${sample.timeMs} cannot be lost`);
      }
      // Copy previous crop byte-for-byte
      const prev = result[i - 1];
      result.push({ timeMs: sample.timeMs, crop: { ...prev.crop } });
      continue;
    }

    // Expand + fit
    const raw = expandAndFit(sample.bbox, aspectRatio, sourceWidth, sourceHeight);

    // Smooth against previous (only for tracked, not "new" or "reacquired")
    let finalCrop: FocusBBox;
    if (sample.state === "tracked" && i > 0) {
      const prev = result[i - 1];
      const elapsedSeconds = (sample.timeMs - prev.timeMs) / 1000;
      finalCrop = smoothCrop(raw, prev.crop, elapsedSeconds);
    } else {
      finalCrop = raw;
    }

    result.push({ timeMs: sample.timeMs, crop: finalCrop });
  }

  return result;
}

/** Given a planned crop box and source dimensions, return the pixel-space crop dimensions. */
export function pixelCropSize(
  crop: FocusBBox,
  sourceWidth: number,
  sourceHeight: number,
): { width: number; height: number; pixelRatio: number } {
  const width = (crop.x2 - crop.x1) * sourceWidth;
  const height = (crop.y2 - crop.y1) * sourceHeight;
  return { width, height, pixelRatio: width / height };
}
