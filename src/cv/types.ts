/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

/** 单帧数据 */
export interface VideoFrame {
  /** 帧序号（0-based） */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 图像数据：base64 编码的 JPEG */
  imageBase64: string;
  /** 视频原始宽度 */
  width: number;
  /** 视频原始高度 */
  height: number;
}

/** 帧提取配置 */
export interface FrameExtractionConfig {
  /** 采样率（每秒提取帧数），默认 4fps */
  samplingRate: number;
  /** 每批最大帧数，防止 OOM，默认 120（即 4fps 下 30 秒一批） */
  batchSize: number;
  /** 视频起始偏移（秒），默认 0 */
  startTime: number;
  /** 视频结束偏移（秒），默认视频总时长 */
  endTime?: number;
  /** 缩略图最大宽度（像素），用于控制图像大小。默认 640 */
  maxThumbnailWidth?: number;
}

/** 提取进度回调 */
export type ExtractionProgressCallback = (current: number, total: number) => void;

// -------------------------------------------------------------------------
// 姿态检测类型
// -------------------------------------------------------------------------

/** MediaPipe 标准 33 个关键点之一 */
export interface PoseKeypoint {
  /** 关键点索引 (0–32，对齐 MediaPipe PoseLandmark) */
  index: number;
  /** 归一化 x 坐标 (0–1) */
  x: number;
  /** 归一化 y 坐标 (0–1) */
  y: number;
  /** 归一化 z 坐标（深度，相对值） */
  z: number;
  /** 关键点可见性 (0–1) */
  visibility: number;
}

/** 单帧中检测到的一个人 */
export interface PersonKeypoints {
  /** 该人在这帧中的临时索引（0-based，仅本帧内有效） */
  personIndex: number;
  /** 33 个关键点（可能部分缺失，缺失时 visibility = 0） */
  keypoints: PoseKeypoint[];
  /** 整体检测置信度 */
  overallConfidence: number;
}

/** 一帧的检测结果 */
export interface FramePose {
  /** 帧序号 */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 该帧检测到的人 */
  persons: PersonKeypoints[];
  /** 该帧是否有任何人被检出 */
  hasDetections: boolean;
}

/** 姿态检测器配置 */
export interface PoseDetectorConfig {
  /** 最大检测人数，默认 5 */
  maxPoses: number;
  /** 检测置信度阈值 (0–1)，默认 0.5 */
  minDetectionConfidence: number;
  /** 跟踪置信度阈值 (0–1)，默认 0.5 */
  minTrackingConfidence: number;
  /** 单帧检测超时（毫秒），默认 10000 */
  detectionTimeoutMs: number;
}

/** 姿态检测进度回调 */
export type PoseDetectionProgressCallback = (current: number, total: number) => void;

// -------------------------------------------------------------------------
// 多目标追踪类型
// -------------------------------------------------------------------------

/** 追踪后的单帧位置数据 */
export interface TrackedFrame {
  /** 帧序号 */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 髋部中心在像素空间的坐标（基于原始视频尺寸） */
  hipCenter: { x: number; y: number };
  /** 左踝像素坐标 */
  leftAnkle: { x: number; y: number };
  /** 右踝像素坐标 */
  rightAnkle: { x: number; y: number };
  /** 该帧关键点（每个关键点坐标已是像素空间） */
  keypoints: { index: number; x: number; y: number; visibility: number }[];
  /** 该帧整体置信度 */
  confidence: number;
}

/** 追踪到的单个舞者 */
export interface TrackedPerson {
  /** 稳定舞者编号（跨帧不变） */
  dancerId: number;
  /** 按帧序号排序的位置数据 */
  frames: TrackedFrame[];
  /** 首次出现的帧序号 */
  firstSeenFrame: number;
  /** 最后出现的帧序号 */
  lastSeenFrame: number;
  /** 出场后已连续缺席的帧数 */
  absentFrames: number;
}

/** 追踪器配置 */
export interface TrackerConfig {
  /** IoU 匹配阈值 (0–1)，低于此值认为不是同一人，默认 0.3 */
  iouThreshold: number;
  /** 距离匹配阈值（归一化空间 0–1），IoU 无法匹配时的 fallback，默认 0.15 */
  distanceThreshold: number;
  /** 舞者消失超时帧数，超过后视为永久离场，默认 30 */
  disappearanceTimeout: number;
}

/** 追踪统计信息 */
export interface TrackingStats {
  /** 追踪到的总人数 */
  totalPersons: number;
  /** 发生 ID 切换的次数 */
  idSwitches: number;
  /** 追踪丢失的帧数（无人匹配到 tracker） */
  lostFrames: number;
}
