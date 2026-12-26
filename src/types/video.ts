/**
 * T-016 — 视频导入类型定义
 *
 * VideoInfo: 视频文件的引用路径 + 元数据结构
 * VideoStatus: 视频加载生命周期
 * VideoError: 视频错误信息
 * MOCK_VIDEO_INFO: 无真实视频时的模拟数据
 */

/** 导入后的视频元数据 */
export interface VideoInfo {
  /** 本地文件 URI（由 expo-image-picker 返回） */
  uri: string;

  /** App-owned relative media path for durable project reopening. */
  mediaPath?: string;

  /** 视频时长（秒），由 picker 返回或后端计算 */
  duration: number;

  /** 视频格式（小写，如 "mp4"、"mov"） */
  format: string;

  /** 文件大小（字节），可选 */
  fileSize?: number;

  /** 视频宽度（像素），可选 */
  width?: number;

  /** 视频高度（像素），可选 */
  height?: number;

  /** 导入时间戳（ms），用于作品显示 */
  selectedAt: number;

  /**
   * 这段视频已经逐帧找完人（结果在本机缓存里）。有它，只导入了视频的作品也算有内容、会存下来：
   * 退出再回来接着填人数和点名，不用重新导入、重新等（主人 2026-12-25）。旧作品没有这个字段。
   */
  scanned?: boolean;
}

/** 视频加载生命周期 */
export type VideoStatus = "none" | "loading" | "loaded" | "error";

/** 视频错误信息 */
export interface VideoError {
  code: "PERMISSION_DENIED" | "CANCELLED" | "UNSUPPORTED_FORMAT" | "LOAD_FAILED" | "VIDEO_MISSING" | "PLAYBACK_FAILED";
  message: string;
}

/** 视频渲染区域（object-fit: contain 换算结果） */
export interface VideoRect {
  /** 渲染宽度（像素） */
  renderedW: number;
  /** 渲染高度（像素） */
  renderedH: number;
  /** 横向偏移（像素，黑边宽度） */
  offsetX: number;
  /** 纵向偏移（像素，黑边高度） */
  offsetY: number;
}

/** 无真实视频时的模拟数据 */
export const MOCK_VIDEO_INFO: VideoInfo = {
  uri: "mock://placeholder",
  duration: 120, // 2 分钟模拟时长
  format: "mp4",
  selectedAt: Date.now(),
};
