/**
 * 基于关键点的地面脚点与身高（髋到踝像素长度）纯函数。
 * 旧原生包没有导出 keypoints 时，严格退回现有框底 / 框高规则（结果逐字节一致）。
 */
import type { NativePoseBBox, NativePoseKeypoint, NativePosePoint } from "../types/nativePose";

/** 关键点采信分数下限（与检测分数下限 IDENTITY_MIN_DETECTION_SCORE 对齐）。 */
export const KEYPOINT_MIN_SCORE = 0.3;

/**
 * 标准人体全身站高 ÷ 髋到踝长度的比例因子，用于在 holdSegmentation 中把髋到踝长度
 * 换算到与人框高度同一量纲，保持既有 CROUCH_RATIO / 速度门限 / 深度辅助逻辑口径一致，
 * 并允许同一帧里「有关键点」与「无关键点」舞者混用而不产生量纲跳变。
 */
export const BODY_LENGTH_TO_HEIGHT_RATIO = 2.1;

export interface BodyPointInput {
  keypoints?: ReadonlyArray<NativePoseKeypoint> | null;
  footPoint?: NativePosePoint | null;
  bbox: NativePoseBBox;
}

export interface BodyLengthInput {
  keypoints?: ReadonlyArray<NativePoseKeypoint> | null;
}

/** 这个名字的关键点里坐标有效、分数 ≥ KEYPOINT_MIN_SCORE 且最高的那个；没有可信的返回 null。 */
export function reliableKeypoint(
  keypoints: ReadonlyArray<NativePoseKeypoint> | null | undefined,
  name: string,
): NativePoseKeypoint | null {
  if (!keypoints || keypoints.length === 0) return null;
  let best: NativePoseKeypoint | null = null;
  for (const kp of keypoints) {
    if (kp.name !== name) continue;
    if (!Number.isFinite(kp.x) || !Number.isFinite(kp.y) || !Number.isFinite(kp.score)) continue;
    if (kp.score < KEYPOINT_MIN_SCORE) continue;
    if (!best || kp.score > best.score) best = kp;
  }
  return best;
}

/**
 * 支撑脚地面点（画面像素坐标）：
 * - 左右踝分数都 ≥ 0.3 时，取画面里更靠下（y 更大）的那只作为支撑脚，x 与 y 均取同一只脚；
 * - 只有一只踝点分数 ≥ 0.3 时，取那只；
 * - 两只都不可信（或无关键点）时，退回现有规则：x 取 footPoint.x（缺失则框中心），y 取 max(footPoint.y, bbox.y2)。
 */
export function groundPointOf(person: BodyPointInput): NativePosePoint {
  const leftAnkle = reliableKeypoint(person.keypoints, "left_ankle");
  const rightAnkle = reliableKeypoint(person.keypoints, "right_ankle");
  if (leftAnkle && rightAnkle) {
    const support = leftAnkle.y >= rightAnkle.y ? leftAnkle : rightAnkle;
    return { x: support.x, y: support.y };
  }
  if (leftAnkle) return { x: leftAnkle.x, y: leftAnkle.y };
  if (rightAnkle) return { x: rightAnkle.x, y: rightAnkle.y };
  const fallbackX = person.footPoint ? person.footPoint.x : (person.bbox.x1 + person.bbox.x2) / 2;
  const fallbackY = person.footPoint ? Math.max(person.footPoint.y, person.bbox.y2) : person.bbox.y2;
  return { x: fallbackX, y: fallbackY };
}

/**
 * 髋中点到踝中点的像素长度（不受举手、甩发、帽子影响）：
 * - 髋（left_hip / right_hip）与踝（left_ankle / right_ankle）各至少有一侧分数 ≥ 0.3；
 * - 任一端两边都可信时取中点，仅一侧可信时取该侧；
 * - 不可信或长度非正时返回 null。
 */
export function bodyLengthOf(person: BodyLengthInput): number | null {
  const leftHip = reliableKeypoint(person.keypoints, "left_hip");
  const rightHip = reliableKeypoint(person.keypoints, "right_hip");
  if (!leftHip && !rightHip) return null;
  const leftAnkle = reliableKeypoint(person.keypoints, "left_ankle");
  const rightAnkle = reliableKeypoint(person.keypoints, "right_ankle");
  if (!leftAnkle && !rightAnkle) return null;

  const hipX = leftHip && rightHip ? (leftHip.x + rightHip.x) / 2 : (leftHip ?? rightHip)!.x;
  const hipY = leftHip && rightHip ? (leftHip.y + rightHip.y) / 2 : (leftHip ?? rightHip)!.y;
  const ankleX = leftAnkle && rightAnkle ? (leftAnkle.x + rightAnkle.x) / 2 : (leftAnkle ?? rightAnkle)!.x;
  const ankleY = leftAnkle && rightAnkle ? (leftAnkle.y + rightAnkle.y) / 2 : (leftAnkle ?? rightAnkle)!.y;

  const length = Math.hypot(ankleX - hipX, ankleY - hipY);
  return Number.isFinite(length) && length > 0 ? length : null;
}

/**
 * 站高估计（像素）：有可信髋/踝关键点时优先用 bodyLengthOf × BODY_LENGTH_TO_HEIGHT_RATIO，
 * 否则严格退回人框高 bbox.y2 - bbox.y1。
 */
export function estimatedHeightOf(person: BodyPointInput): number {
  const bodyLen = bodyLengthOf(person);
  if (bodyLen !== null) return bodyLen * BODY_LENGTH_TO_HEIGHT_RATIO;
  return person.bbox.y2 - person.bbox.y1;
}
