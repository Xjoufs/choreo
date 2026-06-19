/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

export { VideoFrameExtractor } from "./VideoFrameExtractor";
export { PoseDetector, POSE_DETECTOR_HTML } from "./PoseDetector";
export { MultiPersonTracker } from "./MultiPersonTracker";
export { ResultAssembler } from "./ResultAssembler";
export type { ResultAssemblerConfig } from "./ResultAssembler";
export { CVPipelineSource } from "./CVPipelineSource";
export type { CVPipelineOptions } from "./CVPipelineSource";

export type {
  VideoFrame,
  FrameExtractionConfig,
  ExtractionProgressCallback,
  PoseKeypoint,
  PersonKeypoints,
  FramePose,
  PoseDetectorConfig,
  PoseDetectionProgressCallback,
  TrackedFrame,
  TrackedPerson,
  TrackerConfig,
  TrackingStats,
} from "./types";
