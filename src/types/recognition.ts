/**
 * T-017 — 自动识别结果契约类型
 *
 * 定义 RecognitionDataSource 接口及相关数据结构。
 * UI 层和 ChoreographyContext 只通过此接口获取识别数据。
 * 未来真实 CV pipeline 只需实现 RecognitionDataSource 即可替换 mock 适配器。
 */

/* ─── 识别结果生命周期 ───────────────────────────────── */

/** 识别结果生命周期状态 */
export type RecognitionStatus = "idle" | "loading" | "success" | "failed" | "no_data";

/* ─── 数据结构定义 ───────────────────────────────────── */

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
