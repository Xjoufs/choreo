/**
 * 从舞者自己估计地面透视，把画面里的脚点换算成俯视位置（不需要用户校准）。
 *
 * 固定机位、镜头大致水平时，站在地上的人满足：人框高 h = s ×（脚的纵坐标 y − 地平线 y0）。
 * s 是「人高 ÷ 机位高」。越远的人脚越靠近地平线、人也越矮，所以全片的（y, h）落在一条直线上，
 * 拟合出这条线就知道每个脚点离镜头多远、偏左右多少（都以人高为单位）：
 *   左右 X =（x − 画面中线）÷ 该处的人高像素；前后 Z = 焦距像素 ÷ 该处的人高像素。
 *
 * 局限（都如实带在结果里，界面要告诉用户）：
 * - 焦距不知道，按手机主摄录像的视角假设（0.8 × 画面长边）。镜头更广或更长时前后间距整体偏小或偏大，
 *   但谁在前谁在后、左右的比例不受影响。
 * - 舞者全片前后几乎不动时拟合不出地平线，退回「镜头水平，地平线在画面正中」的假设（source = "assumed"）。
 * - 蹲、跪时人框变矮：拟合取每个高度上偏高的人框（第 75 百分位），位置本身只看脚点，不受影响。
 * - 起跳时脚离地，会被算得偏远；队形取站定段里多帧的平均，影响有限。
 */

import type { NativePoseFrameDetection } from "../types/nativePose";

export interface GroundPlane {
  /** 地平线的像素纵坐标。 */
  horizonY: number;
  /** 人高 ÷ 机位高：脚每低 1 像素，人框高多这么多像素。 */
  slope: number;
  /** 画面中线的像素横坐标。 */
  centreX: number;
  /** 假设的焦距（像素）。 */
  focal: number;
  /** fitted = 从全片拟合；assumed = 前后变化太小，按镜头水平假设。 */
  source: "fitted" | "assumed";
  /** 舞台坐标：每个人高占多少格，以及舞台正中对应的前后距离（人高）。 */
  unitsPerBody: number;
  middleDepth: number;
}

/** 假设的焦距 ÷ 画面长边（手机主摄录像约 26–30 毫米等效）。 */
export const ASSUMED_FOCAL_RATIO = 0.8;
/** 一个人高最多占舞台这么多格（舞者活动范围很小时不把他们放大到占满舞台）。 */
export const MAX_UNITS_PER_BODY = 16;
/** 全片舞者的活动范围占舞台这么多格。 */
const STAGE_SPAN = 70;
/** 至少要这么多个有编号的人框才估计。 */
const MIN_SAMPLES = 30;
/** 拟合时按脚的纵坐标分档：每档宽度（占画面高）、每档至少几个样本、至少几档、各档至少跨多高。 */
const BIN_HEIGHT = 0.01;
const BIN_MIN_SAMPLES = 5;
const MIN_BINS = 4;
const MIN_FIT_SPAN = 0.05;
/** 机位高在 0.4–4 个人高之外的拟合不可信。 */
const SLOPE_RANGE = { min: 0.25, max: 2.5 };
/** 脚点离地平线至少按这么远算（占画面高），免得靠近地平线时距离爆掉。 */
const MIN_BELOW_HORIZON = 0.02;

interface Sample { x: number; y: number; height: number }

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

function samplesOf(frames: NativePoseFrameDetection[]): { samples: Sample[]; width: number; height: number } {
  const samples: Sample[] = [];
  let width = 0;
  let height = 0;
  for (const frame of frames) {
    if (!(frame.imageSize.width > 0) || !(frame.imageSize.height > 0)) continue;
    width = frame.imageSize.width;
    height = frame.imageSize.height;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined || person.trackingState === "lost" || !person.bbox) continue;
      const { x1, y1, x2, y2 } = person.bbox;
      const x = person.footPoint?.x ?? (x1 + x2) / 2;
      const y = Math.max(person.footPoint?.y ?? y2, y2);
      if (![x, y, y1, y2].every(Number.isFinite) || !(y2 - y1 > 0)) continue;
      samples.push({ x, y, height: y2 - y1 });
    }
  }
  return { samples, width, height };
}

/** 按脚的纵坐标分档，每档取偏高的人框，加权最小二乘拟合 h = a + b·y。拟合不出来或不可信返回 null。 */
function fitLine(samples: Sample[], imageHeight: number): { horizonY: number; slope: number } | null {
  const bins = new Map<number, Sample[]>();
  for (const sample of samples) {
    const key = Math.floor(sample.y / (BIN_HEIGHT * imageHeight));
    const list = bins.get(key) ?? [];
    list.push(sample);
    bins.set(key, list);
  }
  const points = [...bins.values()].filter((list) => list.length >= BIN_MIN_SAMPLES).map((list) => ({
    y: list.reduce((sum, sample) => sum + sample.y, 0) / list.length,
    h: quantile(list.map((sample) => sample.height), 0.75),
    w: Math.sqrt(list.length),
  }));
  if (points.length < MIN_BINS) return null;
  const ys = points.map((point) => point.y);
  if (Math.max(...ys) - Math.min(...ys) < MIN_FIT_SPAN * imageHeight) return null;
  const total = points.reduce((sum, point) => sum + point.w, 0);
  const my = points.reduce((sum, point) => sum + point.w * point.y, 0) / total;
  const mh = points.reduce((sum, point) => sum + point.w * point.h, 0) / total;
  const den = points.reduce((sum, point) => sum + point.w * (point.y - my) ** 2, 0);
  if (!(den > 0)) return null;
  const slope = points.reduce((sum, point) => sum + point.w * (point.y - my) * (point.h - mh), 0) / den;
  if (!(slope >= SLOPE_RANGE.min && slope <= SLOPE_RANGE.max)) return null;
  const horizonY = my - mh / slope;
  // 地平线必须在所有脚点上方，并且不能离谱地高出画面。
  if (!(horizonY < Math.min(...samples.map((sample) => sample.y)) - MIN_BELOW_HORIZON * imageHeight) || horizonY < -imageHeight) return null;
  return { horizonY, slope };
}

/**
 * 从有编号的人框估计地面透视和舞台比例尺；样本太少（或没有画面尺寸）时返回 null，调用方退回按画面比例的换算。
 * 结果只由 frames 决定，所以同一份识别结果重算（对调编号、存此刻）时位置不会变。
 */
export function estimateGroundPlane(frames: NativePoseFrameDetection[]): GroundPlane | null {
  const { samples, width, height } = samplesOf(frames);
  if (samples.length < MIN_SAMPLES || !(width > 0) || !(height > 0)) return null;
  const fitted = fitLine(samples, height);
  let line = fitted;
  if (!line) {
    // 镜头水平：地平线在画面正中（脚点太高时放到最高的脚点上方一点）；比例取全片的中位数。
    const highestFoot = Math.min(...samples.map((sample) => sample.y));
    const horizonY = Math.min(height / 2, highestFoot - 2 * MIN_BELOW_HORIZON * height);
    const below = quantile(samples.map((sample) => sample.y), 0.5) - horizonY;
    const slope = quantile(samples.map((sample) => sample.height), 0.75) / below;
    if (!(below > 0) || !(slope > 0) || !Number.isFinite(slope)) return null;
    line = { horizonY, slope };
  }
  const base = {
    horizonY: line.horizonY, slope: line.slope, centreX: width / 2,
    focal: ASSUMED_FOCAL_RATIO * Math.max(width, height),
    minBelow: MIN_BELOW_HORIZON * height,
  };
  const points = samples.map((sample) => bodyUnits(base, sample.x, sample.y));
  const lateral = points.map((point) => Math.abs(point.x));
  const depths = points.map((point) => point.z);
  const near = quantile(depths, 0.02);
  const far = quantile(depths, 0.98);
  const span = Math.max(2 * quantile(lateral, 0.98), far - near, 1e-6);
  return {
    horizonY: line.horizonY, slope: line.slope, centreX: base.centreX, focal: base.focal,
    source: fitted ? "fitted" : "assumed",
    unitsPerBody: Math.min(MAX_UNITS_PER_BODY, STAGE_SPAN / span),
    middleDepth: (near + far) / 2,
  };
}

function bodyUnits(
  plane: { horizonY: number; slope: number; centreX: number; focal: number; minBelow: number },
  x: number, y: number,
): { x: number; z: number } {
  const bodyPixels = plane.slope * Math.max(y - plane.horizonY, plane.minBelow);
  return { x: (x - plane.centreX) / bodyPixels, z: plane.focal / bodyPixels };
}

/** 画面里的一个脚点（像素）离镜头多远、偏左右多少，单位是人高；imageHeight 用来给靠近地平线的点兜底。 */
export function groundPosition(plane: GroundPlane, x: number, y: number, imageHeight: number): { x: number; z: number } {
  return bodyUnits({ ...plane, minBelow: MIN_BELOW_HORIZON * imageHeight }, x, y);
}

/**
 * 画面里的一个脚点 → 舞台坐标（0..100，y 越大越靠前）。镜头正对的方向是舞台中线，
 * 前后左右用同一把尺（一个人高 = unitsPerBody 格），所以队形不会被压扁或拉长。
 */
export function groundToStage(plane: GroundPlane, x: number, y: number, imageHeight: number): { x: number; y: number } {
  const at = groundToStageUnclamped(plane, x, y, imageHeight);
  const clamp = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
  return { x: clamp(at.x), y: clamp(at.y) };
}

/** 同 groundToStage，但不夹边、不取整。 */
export function groundToStageUnclamped(plane: GroundPlane, x: number, y: number, imageHeight: number): { x: number; y: number } {
  const at = groundPosition(plane, x, y, imageHeight);
  return { x: 50 + at.x * plane.unitsPerBody, y: 50 - (at.z - plane.middleDepth) * plane.unitsPerBody };
}

/**
 * 每位舞者在这些抽样帧上的前后位置（人高为单位，越大越靠近镜头；各帧取中位数）。
 * 给分排用：同样是「前后差半步」，机位低而远时在画面里只有几个像素，用实际距离才不随机位变。
 */
export function groundDepths(plane: GroundPlane, frames: NativePoseFrameDetection[], timestamps: number[]): Map<number, number> {
  const depths = new Map<number, number[]>();
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined || !person.bbox) continue;
      const y = Math.max(person.footPoint?.y ?? person.bbox.y2, person.bbox.y2);
      const x = person.footPoint?.x ?? (person.bbox.x1 + person.bbox.x2) / 2;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const list = depths.get(person.targetDancerId) ?? [];
      list.push(-groundPosition(plane, x, y, frame.imageSize.height).z);
      depths.set(person.targetDancerId, list);
    }
  }
  return new Map([...depths].map(([dancer, list]) => [dancer, quantile(list, 0.5)]));
}
