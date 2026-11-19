import type { FormationReviewObservation } from "./formationReviewIssues";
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
  unassignedDetections: StableDancerDetection[];
  reviewObservations: FormationReviewObservation[];
}

/**
 * 身份置信度门槛。离线身份路径给点名认出的人 1、排除法补的人 0.6（identityAnalysis.ts 的
 * GUESSED_IDENTITY_CONFIDENCE），都在门槛之上；低于它的检测这一帧不进槽位。
 * 0.55 原本来自已删除的 Vision 在线跟踪器；改这个数或 0.6 时两边一起看。
 */
export const IDENTITY_SLOT_THRESHOLD = 0.55;

/**
 * 按编号把每帧的检测放进固定槽位。检测已经由离线身份阶段带上了编号（targetDancerId）：
 * 一个编号恰好一个检测、没丢、分数够、身份置信度 ≥ IDENTITY_SLOT_THRESHOLD 才进槽位，否则这一帧这个编号空着。
 */
export function buildStableDancerFrames(
  frames: StableDancerInputFrame[],
  expectedPeople: number,
  targetMinimumConfidence = 0.5,
): StableDancerOutputFrame[] {
  if (!Number.isInteger(expectedPeople) || expectedPeople < 1 || expectedPeople > 8) {
    throw new Error("Stable dancer assignment supports 1 through 8 dancers.");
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
      unassignedDetections: [],
      reviewObservations: [],
    }));
}

function cloneDetection(detection: StableDancerDetection): StableDancerDetection {
  return {
    ...detection,
    bbox: { ...detection.bbox },
  };
}
