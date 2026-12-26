// 整段视频检测结果的数据约定：原生层产出，检测缓存存取，cv 层消费。
import type { NativePoseBBox, NativePoseEngine, NativePoseKeypoint, NativePosePoint } from "./nativePose";

/** 颜色描述子的形状：身体 3 个区域 × 每区 136 个颜色格。 */
export const HIST_REGIONS = 3;
export const HIST_BINS = 136;

export interface VideoDetection {
  bbox: NativePoseBBox;
  score: number;
  footPoint: NativePosePoint;
  /** 3 × 136 维颜色直方图（区域优先）；没有描述子时为 null。 */
  hist: Float32Array | null;
  valid: [boolean, boolean, boolean] | null;
  /** 髋、膝、踝 6 个关键点（像素，分数 0–1）；原生包没导出时没有这个字段。 */
  keypoints?: NativePoseKeypoint[];
  /**
   * 外观特征向量（可选）。原生 detectVideo 不出这个字段；目前只有电脑端评测（tools/pose-eval/app_replay.ts
   * 读 OSNet 旁路文件）会填。有它时认人外观改用特征余弦，见 src/cv/identity/appearance.ts。
   */
  embedding?: Float32Array;
}

export interface VideoDetectionFrame {
  timestamp: number;
  detections: VideoDetection[];
}

export interface VideoDetectionResult {
  source: "native" | "mock";
  engine: NativePoseEngine;
  platform: string;
  model: string;
  /** 这份 iPad 扫描已经过支持同帧对照的新流程，单人结果可直接复用。 */
  checkedOnPad?: true;
  detectionFps: number;
  durationSeconds: number;
  imageSize: { width: number; height: number };
  processingTimeSeconds?: number;
  frames: VideoDetectionFrame[];
}
