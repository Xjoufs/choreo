/**
 * T-027 — 技术验证 demo 共享类型
 *
 * 定义 MediaPipe 姿态检测 demo 的跨平台统一输出格式。
 */

/** 单个关键点（归一化坐标 0–1） */
export interface Keypoint {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

/** 一个人的全部 33 个关键点 */
export interface PersonPose {
  /** 0=鼻子, 11=左肩, 12=右肩, 23=左髋, 24=右髋, 27=左踝, 28=右踝 等 */
  keypoints: Keypoint[];
  /** 整体置信度 */
  score: number;
}

/** 单帧检测结果 */
export interface PoseDetectionResult {
  /** 检测到的人列表 */
  persons: PersonPose[];
  /** 推理耗时（ms） */
  inferenceTimeMs: number;
  /** 图像宽度（像素） */
  imageWidth: number;
  /** 图像高度（像素） */
  imageHeight: number;
}

/** Demo 状态 */
export type DemoStatus =
  | "loading-model"
  | "model-ready"
  | "detecting"
  | "done"
  | "error";

/** Demo 事件回调 */
export interface DemoCallbacks {
  onResult: (result: PoseDetectionResult) => void;
  onStatus: (status: DemoStatus, message?: string) => void;
  onError: (error: Error) => void;
}

/**
 * 33个关键点索引常量（MediaPipe Pose 标准）
 * https://developers.google.com/mediapipe/solutions/vision/pose_landmarker
 */
export const POSE_LANDMARKS = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_THUMB: 21,
  RIGHT_THUMB: 22,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
  LEFT_HEEL: 29,
  RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31,
  RIGHT_FOOT_INDEX: 32,
} as const;

/** 舞者核心关键点（追踪用的） */
export const DANCER_KEY_LANDMARKS = [
  POSE_LANDMARKS.LEFT_ANKLE,    // 左踝
  POSE_LANDMARKS.RIGHT_ANKLE,   // 右踝
  POSE_LANDMARKS.LEFT_HIP,      // 左髋
  POSE_LANDMARKS.RIGHT_HIP,     // 右髋
] as const;

/** 髋部中心（左右髋中点）辅助索引（非 MediaPipe 标准关键点） */
export const HIP_CENTER_INDEX = 33; // 虚拟关键点索引
