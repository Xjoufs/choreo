import type {
  NativePoseBBox,
  NativePoseTrackingState,
} from "../types/nativePose";

export interface StableDancerDetection {
  targetDancerId?: number;
  trackId: string;
  x: number;
  y: number;
  bbox: NativePoseBBox;
  confidence: number;
  identityConfidence: number;
  trackingState: NativePoseTrackingState;
  needsReview: boolean;
}

export interface StableDancerInputFrame {
  timestamp: number;
  detections: StableDancerDetection[];
}

export interface StableDancerSlotSample {
  dancerId: number;
  detection?: StableDancerDetection;
  trackingState: NativePoseTrackingState;
  identityConfidence: number;
}

export interface StableDancerOutputFrame {
  timestamp: number;
  slots: StableDancerSlotSample[];
}

/**
 * 身份置信度门槛。离线身份路径给点名认出的人 1、排除法补的人 0.6（identityAnalysis.ts 的
 * GUESSED_IDENTITY_CONFIDENCE），都在门槛之上；低于它的检测这一帧不进槽位。
 * 0.55 原本来自已删除的 Vision 在线跟踪器；改这个数或 0.6 时两边一起看。
 */
export const IDENTITY_SLOT_THRESHOLD = 0.55;

/**
 * 一次分析最多给几位舞者编号。2026-11-19 由 8 放到 15（研究目标「15 人 / 5 分钟」）；
 * 9 人以上只在桌面研究里跑过一段 12 人视频（studio-06），15 人没有验证过。
 */
export const MAX_EXPECTED_PEOPLE = 15;

/**
 * 按编号把每帧的检测放进固定槽位。检测已经由离线身份阶段带上了编号（targetDancerId）：
 * 一个编号恰好一个检测、没丢、分数够、身份置信度 ≥ IDENTITY_SLOT_THRESHOLD 才进槽位，否则这一帧这个编号空着。
 */
export function buildStableDancerFrames(
  frames: StableDancerInputFrame[],
  expectedPeople: number,
  targetMinimumConfidence = 0.5,
): StableDancerOutputFrame[] {
  if (!Number.isInteger(expectedPeople) || expectedPeople < 1 || expectedPeople > MAX_EXPECTED_PEOPLE) {
    throw new Error(`Stable dancer assignment supports 1 through ${MAX_EXPECTED_PEOPLE} dancers.`);
  }

  return frames
    .map((frame) => ({
      timestamp: frame.timestamp,
      detections: frame.detections.map(cloneDetection),
    }))
    .sort((first, second) => first.timestamp - second.timestamp)
    .map((frame) => ({
      timestamp: frame.timestamp,
      slots: Array.from({ length: expectedPeople }, (_, index) => {
        const dancerId = index + 1;
        const matches = frame.detections.filter((detection) => detection.targetDancerId === dancerId);
        const candidate = matches.length === 1 ? matches[0] : undefined;
        const detection = candidate && candidate.trackingState !== "lost" &&
          candidate.confidence >= targetMinimumConfidence && candidate.identityConfidence >= IDENTITY_SLOT_THRESHOLD &&
          !candidate.needsReview ? candidate : undefined;
        return { dancerId, detection, trackingState: detection?.trackingState ?? "lost",
          identityConfidence: detection?.identityConfidence ?? 0 };
      }),
    }));
}

function cloneDetection(detection: StableDancerDetection): StableDancerDetection {
  return {
    ...detection,
    bbox: { ...detection.bbox },
  };
}
