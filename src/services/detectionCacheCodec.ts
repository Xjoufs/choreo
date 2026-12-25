/** 检测缓存的编码 / 解码（纯函数，不碰文件系统；测试直接用）。 */
import type { VideoDetectionFrame, VideoDetectionResult } from "../types/videoDetection";

// 2：每行带髋、膝、踝关键点（认人第 2 步）。旧缓存没有关键点，当作没命中、重新检测一次。
const VERSION = 2;

/** 前 11 列固定；有关键点时后面再跟 6 点 × (x, y, 分数)。 */
type Row = number[];
const KEYPOINT_NAMES = ["left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle"];

interface Stored {
  version: number;
  key: string;
  meta: Omit<VideoDetectionResult, "frames">;
  histWidth: number;
  frames: Array<{ t: number; d: Row[] }>;
}

export function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * 按视频文件认；不带内存里的版本号，重开项目也认得（审查 41-2）。作品里的视频有相对路径（mediaPath）就按它认：
 * 应用升级后完整路径会变，相对路径不变（和重开作品找视频是同一个道理）；没有相对路径的才按完整路径。
 */
export function detectionCacheKey(video: { uri: string; mediaPath?: string }): string {
  return video.mediaPath ?? video.uri;
}

/** 编码成可存的形状（纯函数，测试用）。 */
export function encodeDetection(key: string, detection: VideoDetectionResult): { json: string; hist: Float32Array } {
  const { frames, ...meta } = detection;
  const histWidth = frames.flatMap((frame) => frame.detections).find((item) => item.hist)?.hist?.length ?? 0;
  const hists: Float32Array[] = [];
  const stored: Stored = {
    version: VERSION, key, meta, histWidth,
    frames: frames.map((frame) => ({
      t: frame.timestamp,
      d: frame.detections.map((item): Row => {
        let index = -1;
        if (item.hist && item.hist.length === histWidth) { index = hists.length; hists.push(item.hist); }
        const valid = item.valid ?? [false, false, false];
        const base = [item.bbox.x1, item.bbox.y1, item.bbox.x2, item.bbox.y2, item.score, item.footPoint.x, item.footPoint.y, index,
          valid[0] ? 1 : 0, valid[1] ? 1 : 0, item.valid ? (valid[2] ? 1 : 0) : -1];
        if (!item.keypoints || item.keypoints.length === 0) return base;
        return [...base, ...KEYPOINT_NAMES.flatMap((name) => {
          const point = item.keypoints!.find((kp) => kp.name === name);
          return point ? [point.x, point.y, point.score] : [0, 0, 0];
        })];
      }),
    })),
  };
  const hist = new Float32Array(hists.length * histWidth);
  hists.forEach((item, index) => hist.set(item, index * histWidth));
  return { json: JSON.stringify(stored), hist };
}

export function decodeDetection(key: string, json: string, hist: Float32Array): VideoDetectionResult | null {
  let stored: Stored;
  try { stored = JSON.parse(json) as Stored; } catch { return null; }
  if (!stored || stored.version !== VERSION || stored.key !== key || !Array.isArray(stored.frames)) return null;
  const width = stored.histWidth;
  const frames: VideoDetectionFrame[] = stored.frames.map((frame) => ({
    timestamp: frame.t,
    detections: frame.d.map((row) => ({
      bbox: { x1: row[0], y1: row[1], x2: row[2], y2: row[3] },
      score: row[4],
      footPoint: { x: row[5], y: row[6] },
      hist: row[7] >= 0 && width > 0 && (row[7] + 1) * width <= hist.length ? hist.slice(row[7] * width, (row[7] + 1) * width) : null,
      valid: row[10] < 0 ? null : [row[8] === 1, row[9] === 1, row[10] === 1],
      ...(row.length >= 11 + KEYPOINT_NAMES.length * 3 ? { keypoints: KEYPOINT_NAMES.flatMap((name, k) => row[11 + k * 3 + 2] > 0
        ? [{ name, x: row[11 + k * 3], y: row[11 + k * 3 + 1], score: row[11 + k * 3 + 2] }] : []) } : {}),
    })),
  }));
  return { ...stored.meta, frames };
}

