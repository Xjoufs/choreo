/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

import { getThumbnailAsync } from "expo-video-thumbnails";
import { Audio } from "expo-av";

import type {
  VideoFrame,
  FrameExtractionConfig,
  ExtractionProgressCallback,
} from "./types";

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_CONFIG: FrameExtractionConfig = {
  samplingRate: 4,
  batchSize: 120,
  startTime: 0,
  maxThumbnailWidth: 640,
};

/** Max concurrent getThumbnailAsync calls within a batch. */
const CONCURRENCY = 3;

/** JPEG quality passed to getThumbnailAsync (0–1). */
const THUMBNAIL_QUALITY = 0.8;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Probe the video file to get its duration in milliseconds.
 * Uses expo-av's Audio.Sound, which reads metadata without playback.
 */
async function getVideoDurationMillis(videoUri: string): Promise<number> {
  const result = await Audio.Sound.createAsync(
    { uri: videoUri },
    { shouldPlay: false },
    null,
    false,
  );
  try {
    const status = await result.sound.getStatusAsync();
    if (!status.isLoaded) {
      throw new Error("Video file could not be loaded");
    }
    return status.durationMillis ?? 0;
  } finally {
    try {
      await result.sound.unloadAsync();
    } catch {
      // Best-effort cleanup
    }
  }
}

/**
 * Read a local file URI and return its content as a raw base64 string
 * (without the data: URL prefix).
 */
async function thumbnailUriToBase64(uri: string): Promise<string> {
  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result as string;
      const commaIndex = dataUrl.indexOf(",");
      const base64 = commaIndex !== -1 ? dataUrl.slice(commaIndex + 1) : dataUrl;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error("Failed to convert thumbnail to base64"));
    reader.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------------
// Batch worker
// ---------------------------------------------------------------------------

/**
 * Extract a batch of frames with limited concurrency.
 *
 * Returns collected frames and the count of skipped (failed) frames so the
 * caller can decide whether the overall extraction failed.
 */
async function extractBatch(
  videoUri: string,
  timestampsMs: number[],
  frameIndexOffset: number,
  onProgress: ExtractionProgressCallback | undefined,
  totalFrames: number,
): Promise<{ frames: VideoFrame[]; failedCount: number }> {
  if (timestampsMs.length === 0) {
    return { frames: [], failedCount: 0 };
  }

  const frames: VideoFrame[] = [];
  let failedCount = 0;

  // Pre‑compute entries so each worker uses a deterministic frame index.
  const entries = timestampsMs.map((t, i) => ({
    timeMs: t,
    frameIndex: frameIndexOffset + i,
  }));

  const queue = [...entries];

  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const entry = queue.shift()!;
      try {
        const result = await getThumbnailAsync(videoUri, {
          time: entry.timeMs,
          quality: THUMBNAIL_QUALITY,
        });
        const imageBase64 = await thumbnailUriToBase64(result.uri);
        frames.push({
          frameIndex: entry.frameIndex,
          timestamp: entry.timeMs / 1000,
          imageBase64,
          width: result.width,
          height: result.height,
        });
      } catch (err) {
        failedCount++;
        console.warn(
          `[VideoFrameExtractor] Failed to extract frame at ${entry.timeMs}ms: ${
            (err as Error).message ?? String(err)
          }`,
        );
      }

      const completedSoFar = frameIndexOffset + entries.length - queue.length;
      onProgress?.(Math.min(completedSoFar, totalFrames), totalFrames);
    }
  };

  const workerCount = Math.min(CONCURRENCY, entries.length);
  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);

  return { frames, failedCount };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * 从视频中按采样率提取帧。
 *
 * 视频时长通过 `expo-av` 探测获得。采样时间点从 `startTime` 开始，
 * 以 `1 / samplingRate` 为步长，直到 `endTime`（默认视频末尾）。
 *
 * 提取按 `batchSize` 分批进行，批次间释放内存；批次内最多 3 个并发请求。
 * 单帧提取失败会跳过并记录 warn，不会阻塞整体流程。
 *
 * @param videoUri  本地视频文件 URI
 * @param config    提取配置（可选，缺失参数使用默认值）
 * @param onProgress 可选进度回调，每帧完成后调用 `(current, total)`
 * @returns VideoFrame[] 按帧序号排序
 * @throws 如果视频文件无法访问、采样率 ≤ 0、或全部帧提取失败
 */
export class VideoFrameExtractor {
  static async extract(
    videoUri: string,
    config?: Partial<FrameExtractionConfig>,
    onProgress?: ExtractionProgressCallback,
  ): Promise<VideoFrame[]> {
    const merged: FrameExtractionConfig = { ...DEFAULT_CONFIG, ...config };

    // ── 参数校验 ──────────────────────────────────────────────────
    if (!videoUri) {
      throw new Error("videoUri is required");
    }
    if (merged.samplingRate <= 0) {
      throw new Error("samplingRate must be greater than 0");
    }

    // ── 获取视频时长 ───────────────────────────────────────────────
    let durationMs: number;
    try {
      durationMs = await getVideoDurationMillis(videoUri);
    } catch (err) {
      throw new Error(
        `Cannot access video file: ${videoUri}. ${(err as Error).message}`,
      );
    }

    if (!durationMs || durationMs <= 0) {
      throw new Error(`Video file has no duration: ${videoUri}`);
    }

    const durationSec = durationMs / 1000;
    const endTime = merged.endTime ?? durationSec;

    // ── 生成时间点 ──────────────────────────────────────────────────
    const step = 1 / merged.samplingRate;
    const timestampsMs: number[] = [];
    for (let t = merged.startTime; t < endTime; t += step) {
      timestampsMs.push(Math.round(t * 1000));
    }

    if (timestampsMs.length === 0) {
      return [];
    }

    const totalFrames = timestampsMs.length;

    // ── 分批提取 ────────────────────────────────────────────────────
    const allFrames: VideoFrame[] = [];
    let totalFailed = 0;

    for (let batchStart = 0; batchStart < totalFrames; batchStart += merged.batchSize) {
      const batchEnd = Math.min(batchStart + merged.batchSize, totalFrames);
      const batchTimestamps = timestampsMs.slice(batchStart, batchEnd);

      // The frame index reflects the position in the full timestamp array,
      // not the position in the successful-frames list.
      const { frames, failedCount } = await extractBatch(
        videoUri,
        batchTimestamps,
        batchStart,
        onProgress,
        totalFrames,
      );
      allFrames.push(...frames);
      totalFailed += failedCount;
    }

    // ── 判断是否全失败 ──────────────────────────────────────────────
    if (allFrames.length === 0) {
      throw new Error(
        "Failed to extract any frames from the video. " +
          "Check that the video file is valid and contains a supported codec.",
      );
    }

    return allFrames;
  }
}
