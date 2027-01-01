/** 检测缓存的编码 / 解码（纯函数，不碰文件系统；测试直接用）。 */
import type { VideoDetectionFrame, VideoDetectionResult } from "../types/videoDetection";

// 3：记录模型内容版本并核对颜色文件。旧版来源不可验证，按未命中处理。
const VERSION = 3;

/** 前 11 列固定；有关键点时后面再跟 6 点 × (x, y, 分数)。 */
type Row = number[];
const KEYPOINT_NAMES = ["left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle"];

interface Stored {
  version: number;
  modelRevision?: string;
  histTag: number;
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
export function detectionCacheKey(video: { uri: string; mediaPath?: string; fileSize?: number }): string {
  const path = video.mediaPath ?? video.uri;
  return video.fileSize == null ? path : JSON.stringify([path, video.fileSize]);
}

// 同长度的另一次扫描也不能和这次的框配对。按字读取，无需再复制整个颜色文件。
function histTag(hist: Float32Array): number {
  const words = new Uint32Array(hist.buffer, hist.byteOffset, hist.length);
  let tag = 2166136261;
  for (let i = 0; i < words.length; i++) tag = Math.imul(tag ^ words[i], 16777619);
  return tag >>> 0;
}

/** 编码成可存的形状（纯函数，测试用）。 */
export function encodeDetection(key: string, detection: VideoDetectionResult, modelRevision?: string): { json: string; hist: Float32Array } {
  const { frames, ...meta } = detection;
  const histWidth = frames.flatMap((frame) => frame.detections).find((item) => item.hist)?.hist?.length ?? 0;
  const hists: Float32Array[] = [];
  const stored: Stored = {
    version: VERSION, key, meta, histWidth, modelRevision, histTag: 0,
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
  stored.histTag = histTag(hist);
  return { json: JSON.stringify(stored), hist };
}

export function decodeDetection(
  key: string, json: string, hist: Float32Array,
  matchesModel?: (meta: Stored["meta"], revision?: string) => boolean,
): VideoDetectionResult | null {
  let stored: Stored;
  try { stored = JSON.parse(json) as Stored; } catch { return null; }
  if (!stored || stored.version !== VERSION || stored.key !== key || !Array.isArray(stored.frames)) return null;
  if (matchesModel && !matchesModel(stored.meta, stored.modelRevision)) return null;
  const { imageSize, detectionFps, durationSeconds } = stored.meta ?? {};
  if (!imageSize || !Number.isFinite(imageSize.width) || !Number.isFinite(imageSize.height) ||
      imageSize.width < 0 || imageSize.height < 0 || !Number.isFinite(detectionFps) || detectionFps <= 0 ||
      !Number.isFinite(durationSeconds) || durationSeconds < 0) return null;
  const width = stored.histWidth;
  // -1 表示该框本来就没有颜色。其余索引必须按编码顺序连续且刚好用完整个文件，
  // 否则半截缓存会被误当成一次成功但缺少颜色的扫描。
  if (!Number.isSafeInteger(width) || width < 0) return null;
  let count = 0;
  let previousTime = -Infinity;
  for (const frame of stored.frames) {
    // 认人按严格递增的时间定位点名。不能跳过坏帧或重排它们，颜色索引也按这个顺序存放。
    if (!frame || !Number.isFinite(frame.t) || frame.t < 0 || frame.t <= previousTime || !Array.isArray(frame.d)) return null;
    previousTime = frame.t;
    for (const row of frame.d) {
      if (!Array.isArray(row) || (row.length !== 11 && row.length !== 11 + KEYPOINT_NAMES.length * 3) ||
          !row.every(Number.isFinite)) return null;
      if (row[7] === -1) continue;
      if (width === 0 || row[7] !== count) return null;
      count += 1;
    }
  }
  if (count * width !== hist.length || (count === 0 && width !== 0) || stored.histTag !== histTag(hist)) return null;
  // 等长的损坏文件也可能污染服装相似度；直接遍历当前视图，不复制整段颜色。
  for (let i = 0; i < hist.length; i++) {
    if (!Number.isFinite(hist[i])) return null;
  }
  const frames: VideoDetectionFrame[] = stored.frames.map((frame) => ({
    timestamp: frame.t,
    detections: frame.d.map((row) => ({
      bbox: { x1: row[0], y1: row[1], x2: row[2], y2: row[3] },
      score: row[4],
      footPoint: { x: row[5], y: row[6] },
      hist: row[7] === -1 ? null : hist.slice(row[7] * width, (row[7] + 1) * width),
      valid: row[10] < 0 ? null : [row[8] === 1, row[9] === 1, row[10] === 1],
      ...(row.length >= 11 + KEYPOINT_NAMES.length * 3 ? { keypoints: KEYPOINT_NAMES.flatMap((name, k) => row[11 + k * 3 + 2] > 0
        ? [{ name, x: row[11 + k * 3], y: row[11 + k * 3 + 1], score: row[11 + k * 3 + 2] }] : []) } : {}),
    })),
  }));
  return { ...stored.meta, frames };
}
