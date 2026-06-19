/**
 * T-017 — 自动识别结果契约类型
 *
 * 定义 RecognitionDataSource 接口及相关数据结构。
 * UI 层和 ChoreographyContext 只通过此接口获取识别数据。
 * 未来真实 CV pipeline 只需实现 RecognitionDataSource 即可替换 mock 适配器。
 *
 * T-047G: 增加 landmarkCount/bbox/rawKeypoints/quality/metadata。
 */

/* ─── Crop test experiment types (T-047J) ──────────── */

/**
 * T-047J: 固定 crop 区域定义（像素坐标，相对原始视频尺寸）。
 */
export interface CropRegion {
  /** 区域标识，如 "centerStage", "leftStage", "rightStage" */
  label: string;
  /** crop 区域左上角 x（像素） */
  x: number;
  /** crop 区域左上角 y（像素） */
  y: number;
  /** crop 区域宽度（像素） */
  w: number;
  /** crop 区域高度（像素） */
  h: number;
}

/**
 * T-047J: 单个 crop 区域的识别实验结果。
 * persons 中的关键点已映射回原图的归一化坐标空间。
 */
export interface CropTestResult {
  /** 当前 crop 区域定义 */
  region: CropRegion;
  /** 该 crop 中检测到的最大人数（去重前原始检测数） */
  maxDetections: number;
  /** 该 crop 中所有检测的平均置信度 */
  avgConfidence: number;
  /**
   * T-047J: 该 crop 检测到的人物列表（关键点已映射回原图归一化坐标）。
   * 使用 Keypoint 结构兼容而非引入 PersonPose 类型依赖。
   */
  persons: Array<{
    keypoints: Array<{ x: number; y: number; z: number; visibility: number }>;
    score: number;
  }>;
  /** crop 区域的 JPEG data URL，用于缩略图显示 */
  thumbnailDataUrl: string;
}

/* ─── 识别结果生命周期 ───────────────────────────────── */

/** 识别结果生命周期状态 */
export type RecognitionStatus = "idle" | "loading" | "success" | "failed" | "no_data" | "low_confidence";

/* ─── 数据结构定义 ───────────────────────────────────── */

/** Raw MediaPipe keypoint (normalized 0–1) for debug overlay display */
export interface RawKeypoint {
  x: number;
  y: number;
  visibility?: number;
}

/** Bounding box in normalized coordinates (0–1) */
export interface NormalizedBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 一帧中某个舞者的识别数据 */
export interface DancerFrame {
  /** 舞者编号，与 Dancer.id 对齐 */
  dancerId: number;
  /** 帧序号（0-based） */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 舞台坐标 (0–100 空间) */
  position: { x: number; y: number };
  /** 检测置信度 0–1，1 为最高 */
  confidence: number;
  /** T-047G: 该帧检测到的关键点数量 */
  landmarkCount?: number;
  /** T-047G: 该帧舞者 bounding box（归一化坐标），从 keypoints min/max 计算 */
  bbox?: NormalizedBBox;
  /** T-047G: raw MediaPipe keypoints 用于 debug overlay 渲染 */
  rawKeypoints?: RawKeypoint[];
}

/**
 * T-047H：原始视频帧的 debug snapshot。
 * 包含 MediaPipe 实际输入的 canvas dataURL、像素统计和 checksum，
 * 用于诊断黑帧、重复帧、尺寸异常等问题。
 */
export interface FrameDebugSnapshot {
  /** 帧序号（0-based） */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 视频原始宽度（像素） */
  videoWidth: number;
  /** canvas 宽度（像素），通常与 videoWidth 相同 */
  canvasWidth: number;
  /** 视频原始高度（像素） */
  videoHeight: number;
  /** canvas 高度（像素），通常与 videoHeight 相同 */
  canvasHeight: number;
  /** 帧图像 JPEG data URL */
  dataUrl: string;
  /** 检测到的舞者数量（由 MediaPipe 产出后回填） */
  rawDetectionCount?: number;
  /** 平均亮度 0–255 */
  averageBrightness?: number;
  /** 非黑像素占比 0–1（亮度 > 10 视为非黑） */
  nonBlackPixelRatio?: number;
  /** 采样像素的简单 checksum，用于重复帧检测 */
  checksum?: string;
  /** T-047I: Raw MediaPipe landmarks per detected person for canvas overlay on thumbnails */
  rawLandmarks?: Array<Array<{ x: number; y: number; visibility?: number }>>;
}

/** 单个舞者的完整识别结果 */
export interface DancerRecognition {
  /** 舞者编号，与 Dancer.id 对齐 */
  dancerId: number;
  /** 显示标签 */
  label: string;
  /** 按时间排序的逐帧位置数据 */
  frames: DancerFrame[];
  /**
   * 从 frames 插值生成的 SVG 路径字符串。
   * 对应 Dancer.aiPath。
   */
  aiPath: string;
  /** 所有帧的平均置信度 */
  averageConfidence: number;
  /**
   * 检测质量标记。
   * - excellent: 全部帧 confidence ≥ 0.9
   * - good: 全部帧 confidence ≥ 0.7
   * - fair: 多数帧 confidence ≥ 0.5
   * - poor: 大量低置信度或跟踪丢失
   * - unrecognized: 完全未能识别
   */
  qualityMark: "excellent" | "good" | "fair" | "poor" | "unrecognized";
  /** T-047G: 舞者识别元数据 */
  metadata?: {
    /** 该舞者所有帧累计关键点总数 */
    totalLandmarks: number;
  };
}

/** 视频识别的完整产出 */
export interface RecognitionResult {
  /** 源视频标识 */
  videoSource: string;
  /** 视频时长（秒） */
  duration: number;
  /** 视频帧率 */
  fps: number;
  /** 总帧数 */
  totalFrames: number;
  /** 识别成功的舞者列表 */
  dancers: DancerRecognition[];
  /** 检测失败的帧占比 (%) */
  undetectedRate: number;
  /** 元数据 */
  metadata: RecognitionMetadata;
  /** T-047G: 整体识别质量报告 */
  quality?: import("../utils/recognitionQuality").QualityReport;
  /** T-047H: 原始帧 debug snapshot 数组（最多 12 张） */
  debugSnapshots?: FrameDebugSnapshot[];
  /** T-047J: Crop 识别实验的结果数组 */
  cropTest?: CropTestResult[];
}

/** 识别 pipeline 执行元数据（不进入 UI 渲染逻辑） */
export interface RecognitionMetadata {
  /** 原始视频宽度（像素） */
  sourceWidth: number;
  /** 原始视频高度（像素） */
  sourceHeight: number;
  /** 实际检测帧率（fps，可能低于视频帧率） */
  detectionRate: number;
  /** 模型版本信息（如 "mediapipe-pose-v0.1"） */
  modelVersion: string;
  /** 识别完成时间戳 */
  processedAt: string;
}

/* ─── 数据源接口 ─────────────────────────────────────── */

/**
 * 识别数据源接口。
 * UI 层和 ChoreographyContext 只通过此接口获取数据。
 */
export interface RecognitionDataSource {
  /** 加载识别结果 */
  load(): Promise<RecognitionResult>;
  /** 数据源标识，用于日志和 debug */
  readonly sourceName: string;
  /** 是否可用（mock 永远 true，CV 视 pipeline 状态而定） */
  isAvailable(): boolean;
}
