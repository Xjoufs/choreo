/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

import { Platform } from "react-native";
import * as VideoThumbnails from "expo-video-thumbnails";
import * as FileSystem from "expo-file-system";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FrameExtractionResult {
  /** 帧图像 base64 data URL (含 data:image/jpeg;base64, 前缀) */
  imageBase64: string;
  /** 帧宽度（像素） */
  width: number;
  /** 帧高度（像素） */
  height: number;
  /** 请求的视频时间点（秒） */
  timestamp: number;
  /** 实际提取耗时（毫秒） */
  extractionTimeMs: number;
  /** T-047G: 帧序号（0-based） */
  frameIndex: number;
}

// ---------------------------------------------------------------------------
// Web 端：HTMLVideoElement + Canvas
// ---------------------------------------------------------------------------

/**
 * 在 Web 平台使用 HTMLVideoElement + Canvas 抽取单帧。
 *
 * 流程：
 * 1. 创建 video 元素，设置 src，等待 metadata 加载以获取宽高
 * 2. 设置 currentTime 到目标时间点，等待 seeked 事件
 * 3. 用 canvas drawImage 截取当前帧画面
 * 4. 通过 toDataURL 输出 JPEG base64
 *
 * @throws 如果浏览器不支持 Canvas、视频加载失败、或 seek 超时
 */
async function extractFrameOnWeb(
  videoUri: string,
  timestamp: number,
  frameIndex: number,
): Promise<FrameExtractionResult> {
  const startTime = performance.now();

  return new Promise<FrameExtractionResult>((resolve, reject) => {
    const video = document.createElement("video");

    // 静音 + 跨域处理（避免 CORS 阻塞）
    video.muted = true;
    video.playsInline = true;
    if (videoUri.startsWith("http")) {
      video.crossOrigin = "anonymous";
    }

    // ── 元数据加载完成，确定视频宽高 ──────────────────────────────
    const onLoadedMetadata = () => {
      video.removeEventListener("loadedmetadata", onLoadedMetadata);

      console.log(
        `[frameExtraction] idx=${frameIndex} uri=${videoUri.substring(videoUri.lastIndexOf("/") + 1)}` +
        ` timestamp=${timestamp}s` +
        ` vW=${video.videoWidth} vH=${video.videoHeight}`,
      );

      // 验证视频尺寸
      if (!video.videoWidth || !video.videoHeight) {
        reject(new Error(`Video has no valid dimensions: ${video.videoWidth}x${video.videoHeight}`));
        return;
      }

      // 触发 seek
      video.currentTime = timestamp;
    };

    // ── seek 完成，绘制帧 ─────────────────────────────────────────
    const onSeeked = () => {
      video.removeEventListener("seeked", onSeeked);

      try {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        // T-047C: Validate canvas dimensions before drawing
        if (canvas.width <= 0 || canvas.height <= 0) {
          reject(new Error(`Canvas has invalid dimensions: ${canvas.width}x${canvas.height}`));
          return;
        }

        const ctx = canvas.getContext("2d");

        if (!ctx) {
          reject(new Error("Failed to get 2D rendering context from canvas"));
          return;
        }

        ctx.drawImage(video, 0, 0);

        console.log(
          `[frameExtraction] idx=${frameIndex} seeked timestamp=${timestamp}s` +
          ` cW=${canvas.width} cH=${canvas.height}`,
        );

        const imageBase64 = canvas.toDataURL("image/jpeg", 0.8);
        const extractionTimeMs = performance.now() - startTime;

        resolve({
          imageBase64,
          width: video.videoWidth,
          height: video.videoHeight,
          timestamp,
          extractionTimeMs,
          frameIndex,
        });
      } catch (err) {
        reject(new Error(`Canvas drawImage failed: ${(err as Error).message}`));
      }
    };

    // ── seek 超时保护 ─────────────────────────────────────────
    const onSeekError = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onSeekError);
      reject(new Error(`Video seek timed out or failed at timestamp ${timestamp}s`));
    };

    // ── 视频加载错误 ─────────────────────────────────────────────
    const onVideoError = () => {
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("seeked", onSeeked);
      const errorMsg = video.error?.message ?? `Video load error (code: ${video.error?.code})`;
      reject(new Error(`Failed to load video: ${errorMsg}`));
    };

    // ── 绑定事件 ─────────────────────────────────────────────────
    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onVideoError);
    video.addEventListener("ended", onSeekError); // seek 超时 fallback

    // 开始加载视频
    try {
      video.src = videoUri;
      video.load();
    } catch (err) {
      reject(new Error(`Failed to set video source: ${(err as Error).message}`));
    }
  });
}

// ---------------------------------------------------------------------------
// Native 端：expo-video-thumbnails
// ---------------------------------------------------------------------------

/**
 * 在 Native 平台（Android/iOS）使用 expo-video-thumbnails 抽取单帧。
 *
 * 流程：
 * 1. 调用 getThumbnailAsync 获取 JPEG 缩略图本地 URI
 * 2. 通过 expo-file-system 读取为 base64
 * 3. 拼接 data URL 前缀
 *
 * @throws 如果 getThumbnailAsync 失败或文件读取失败
 */
async function extractFrameOnNative(
  videoUri: string,
  timestamp: number,
  frameIndex: number,
): Promise<FrameExtractionResult> {
  const startTime = Date.now();

  // ── 获取缩略图 ──────────────────────────────────────────────────
  const { uri, width, height } = await VideoThumbnails.getThumbnailAsync(videoUri, {
    time: timestamp * 1000, // 秒 → 毫秒
    quality: 0.8,
  });

  // ── 读取为 base64 ──────────────────────────────────────────────
  const base64Content = await FileSystem.readAsStringAsync(uri, {
    encoding: "base64" as const,
  });
  const imageBase64 = `data:image/jpeg;base64,${base64Content}`;

  const extractionTimeMs = Date.now() - startTime;

  return {
    imageBase64,
    width,
    height,
    timestamp,
    extractionTimeMs,
    frameIndex,
  };
}

// ---------------------------------------------------------------------------
// 统一入口
// ---------------------------------------------------------------------------

/**
 * 从视频指定时间点抽取一帧图像。
 *
 * - **Web 端**：使用 HTMLVideoElement + Canvas，通过 `drawImage` + `toDataURL` 输出 JPEG base64
 * - **Native 端**：使用 `expo-video-thumbnails` 的 `getThumbnailAsync` 获取缩略图，
 *   再通过 `expo-file-system` 读取为 base64
 *
 * @param videoUri  视频文件 URI（本地文件路径或远程 URL）
 * @param timestamp 目标时间点（秒）
 * @param frameIndex 帧序号（0-based），用于审计日志
 * @returns FrameExtractionResult
 * @throws 如果视频无法加载、抽帧失败、或平台不支持
 */
export async function extractFrame(
  videoUri: string,
  timestamp: number,
  frameIndex: number = 0,
): Promise<FrameExtractionResult> {
  if (!videoUri || typeof videoUri !== "string" || videoUri.trim().length === 0) {
    throw new Error("videoUri is required and must be a non-empty string");
  }
  if (typeof timestamp !== "number" || timestamp < 0) {
    throw new Error("timestamp must be a non-negative number (seconds)");
  }

  // 统一 try/catch 确保失败信息明确
  try {
    if (Platform.OS === "web") {
      return await extractFrameOnWeb(videoUri, timestamp, frameIndex);
    }
    return await extractFrameOnNative(videoUri, timestamp, frameIndex);
  } catch (err) {
    throw new Error(
      `[extractFrame] Failed to extract frame at ${timestamp}s from "${videoUri}": ${
        (err as Error).message ?? String(err)
      }`,
    );
  }
}

// ---------------------------------------------------------------------------
// T-047H: 像素分析工具
// ---------------------------------------------------------------------------

/**
 * 分析帧图像的像素统计：平均亮度、非黑像素占比。
 * 在 32×24 缩略采样画布上进行计算以提高性能。
 */
export function analyzeFramePixels(dataUrl: string): Promise<{
  averageBrightness: number;
  nonBlackPixelRatio: number;
}> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 24;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Failed to get 2D context for pixel analysis"));
          return;
        }
        ctx.drawImage(img, 0, 0, 32, 24);
        const data = ctx.getImageData(0, 0, 32, 24).data;
        let totalBrightness = 0;
        let nonBlackPixels = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const brightness = (r + g + b) / 3;
          totalBrightness += brightness;
          if (brightness > 10) nonBlackPixels++;
        }
        const pixelCount = data.length / 4;
        resolve({
          averageBrightness: totalBrightness / pixelCount,
          nonBlackPixelRatio: nonBlackPixels / pixelCount,
        });
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () =>
      reject(new Error("Failed to load image for pixel analysis"));
    img.src = dataUrl;
  });
}

/**
 * 对帧图像的 32×24 采样像素数据计算简单累加 checksum。
 * 用于快速判断两帧是否完全相同（重复帧检测）。
 */
export function computeSimpleChecksum(dataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 24;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Failed to get 2D context for checksum"));
          return;
        }
        ctx.drawImage(img, 0, 0, 32, 24);
        const data = ctx.getImageData(0, 0, 32, 24).data;
        let hash = 0;
        for (let i = 0; i < data.length; i += 4) {
          // 只取 R+G+B 的简单累加
          hash = ((hash << 5) - hash + data[i]) | 0;
          hash = ((hash << 5) - hash + data[i + 1]) | 0;
          hash = ((hash << 5) - hash + data[i + 2]) | 0;
        }
        resolve(hash.toString(16));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () =>
      reject(new Error("Failed to load image for checksum"));
    img.src = dataUrl;
  });
}
