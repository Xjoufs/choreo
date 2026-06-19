/**
 * T-027 — MediaPipe 直接集成（Web 平台）
 *
 * 直接在浏览器 JavaScript 上下文中运行 @mediapipe/tasks-vision。
 * WASM 在浏览器中完全可用，性能最优。
 *
 * 注意：此模块仅在 Web 平台（react-native-web）可用。
 *      在 Hermes（Expo Go iOS/Android）中因无 WASM 支持会报错。
 */

import type {
  PoseDetectionResult,
  PersonPose,
  Keypoint,
  BenchmarkResult,
} from "./DemoTypes";

/* ─── 类型 ──────────────────────────────────────────── */

/**
 * PoseLandmarker 实例被提取成 any 类型以避免
 * 在非 Web 平台加载 TS 类型时出现模块解析错误。
 */
let PoseLandmarkerClass: any = null;
let FilesetResolverClass: any = null;
let poseLandmarkerInstance: any = null;
let isInitialized = false;
let initError: Error | null = null;

/* ─── 常量 ──────────────────────────────────────────── */

const MODEL_ASSET_PATH =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

/** Version-pinned CDN for the ESM bundle (avoids Metro bundler) */
const TASKS_VISION_CDN =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/vision_bundle.mjs";

/** WASM files directory on CDN (must match the version above) */
const WASM_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm";

/**
 * T-047I: Exported MediaPipe config constants.
 * Used by RecognitionDebugPanel to display current config and by
 * initMediaPipePoseDetector() to configure the PoseLandmarker.
 */
export const MP_CONFIG = {
  numPoses: 8,
  minPoseDetectionConfidence: 0.35,
  minPosePresenceConfidence: 0.35,
  minTrackingConfidence: 0.35,
  runningMode: "IMAGE" as const,
};

/** 默认测试图片 URL（舞者群像） */
const DEFAULT_TEST_IMAGE =
  "https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?w=800&h=600&fit=crop";

/**
 * 浏览器原生 ES module import——绕过 Metro bundler 的静态分析。
 * 只在浏览器环境有效。new Function 使 import(url) 不被 bundler 捕获。
 */
async function nativeImport(url: string): Promise<any> {
  const importer = new Function("url", "return import(url)");
  return importer(url);
}

/* ─── 初始化 ────────────────────────────────────────── */

/**
 * 初始化 MediaPipe WASM 运行时和 PoseLandmarker。
 * 仅在浏览器环境中可用。
 */
export async function initMediaPipePoseDetector(): Promise<void> {
  if (isInitialized) return;
  if (initError) throw initError;

  try {
    const visionModule = await nativeImport(TASKS_VISION_CDN);
    PoseLandmarkerClass = visionModule.PoseLandmarker;
    FilesetResolverClass = visionModule.FilesetResolver;

    const vision = await FilesetResolverClass.forVisionTasks(WASM_CDN);

    poseLandmarkerInstance = await PoseLandmarkerClass.createFromOptions(
      vision,
      {
        baseOptions: {
          modelAssetPath: MODEL_ASSET_PATH,
          delegate: "GPU",
        },
        // T-047I: Use exported config constants
        runningMode: MP_CONFIG.runningMode,
        numPoses: MP_CONFIG.numPoses,
        minPoseDetectionConfidence: MP_CONFIG.minPoseDetectionConfidence,
        minPosePresenceConfidence: MP_CONFIG.minPosePresenceConfidence,
        minTrackingConfidence: MP_CONFIG.minTrackingConfidence,
      },
    );

    isInitialized = true;
  } catch (err) {
    initError = err instanceof Error ? err : new Error(String(err));
    throw initError;
  }
}

/**
 * 检测单张图片。
 *
 * @param imageSource HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
 * @returns 检测结果
 */
export function detectPose(imageSource: any): PoseDetectionResult {
  if (!isInitialized || !poseLandmarkerInstance) {
    throw new Error("PoseLandmarker not initialized. Call initMediaPipePoseDetector() first.");
  }

  const start = performance.now();
  const result = poseLandmarkerInstance.detect(imageSource);
  const elapsed = performance.now() - start;

  const landmarks = result.landmarks as any[][];
  const persons: PersonPose[] = (landmarks || []).map(
    (personLandmarks: any[]) => ({
      keypoints: personLandmarks.map(
        (lm: any): Keypoint => ({
          x: lm.x,
          y: lm.y,
          z: lm.z,
          visibility: lm.visibility,
        }),
      ),
      score:
        personLandmarks.reduce((s: number, lm: any) => s + lm.visibility, 0) /
        personLandmarks.length,
    }),
  );

  return {
    persons,
    inferenceTimeMs: Math.round(elapsed * 10) / 10,
    imageWidth: imageSource.naturalWidth || imageSource.width || 0,
    imageHeight: imageSource.naturalHeight || imageSource.height || 0,
  };
}

/**
 * 加载测试图片并运行基准测试。
 *
 * @param imageUrl 可选，默认使用 Unsplash 舞者图片
 * @param iterations 基准测试迭代次数，默认 5
 * @returns 基准测试结果
 */
export async function benchmarkPoseDetection(
  imageUrl?: string,
  iterations: number = 5,
): Promise<BenchmarkResult> {
  if (typeof document === "undefined") {
    throw new Error("benchmarkPoseDetection only available in browser/web environment");
  }

  await initMediaPipePoseDetector();

  // 加载图片
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to load test image"));
    img.src = imageUrl || DEFAULT_TEST_IMAGE;
  });

  // Warmup
  const WARMUP = 2;
  for (let i = 0; i < WARMUP; i++) {
    poseLandmarkerInstance.detect(img);
  }

  // Benchmark
  const times: number[] = [];
  let lastLandmarksCount = 0;

  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const result = poseLandmarkerInstance.detect(img);
    const elapsed = performance.now() - start;
    times.push(elapsed);
    lastLandmarksCount = result.landmarks ? result.landmarks.length : 0;
  }

  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const min = Math.min(...times);
  const max = Math.max(...times);

  return {
    iterations,
    avgInferenceTimeMs: Math.round(avg * 10) / 10,
    minInferenceTimeMs: Math.round(min * 10) / 10,
    maxInferenceTimeMs: Math.round(max * 10) / 10,
    personsDetected: lastLandmarksCount,
    platform: "web-direct",
    simdSupported: true,
    modelVersion: "pose_landmarker_lite (float16)",
  };
}

/** 检查当前环境是否支持直接 MediaPipe 集成 */
export function isWebDirectSupported(): boolean {
  return typeof window !== "undefined" && typeof WebAssembly !== "undefined";
}
