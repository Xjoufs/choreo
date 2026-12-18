import { HIST_BINS, HIST_REGIONS, type IdentityRawFrame } from "../cv/identity";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import type { NativePoseBBox, NativePoseEngine, NativePoseKeypoint, NativePosePoint } from "../types/nativePose";

declare const require: (name: string) => unknown;

/** 原生 `detectVideo` 的一行检测：[x1, y1, x2, y2, score, footX, footY, descriptorIndex]。 */
const ROW_WIDTH = 8;
/** 第 9 列起附带的关键点（与原生 `exportedKeypointNames` 同序），每点 x、y、分数；旧原生包没有这些列。 */
export const EXPORTED_KEYPOINTS = ["left_hip", "right_hip", "left_knee", "right_knee", "left_ankle", "right_ankle"] as const;
const KEYPOINT_ROW_WIDTH = ROW_WIDTH + EXPORTED_KEYPOINTS.length * 3;
const DESCRIPTOR_WIDTH = HIST_REGIONS + HIST_REGIONS * HIST_BINS;

export interface VideoDetection {
  bbox: NativePoseBBox;
  score: number;
  footPoint: NativePosePoint;
  /** 3 × 136 维颜色直方图（区域优先）；没有描述子时为 null。 */
  hist: Float32Array | null;
  valid: [boolean, boolean, boolean] | null;
  /** 髋、膝、踝 6 个关键点（像素，分数 0–1）；原生包没导出时没有这个字段。 */
  keypoints?: NativePoseKeypoint[];
  /**
   * 外观特征向量（可选）。原生 detectVideo 不出这个字段；目前只有电脑端评测（tools/pose-eval/app_replay.ts
   * 读 OSNet 旁路文件）会填。有它时认人外观改用特征余弦，见 src/cv/identity/appearance.ts。
   */
  embedding?: Float32Array;
}

export interface VideoDetectionFrame {
  timestamp: number;
  detections: VideoDetection[];
}

export interface VideoDetectionResult {
  source: "native" | "mock";
  engine: NativePoseEngine;
  platform: string;
  model: string;
  detectionFps: number;
  durationSeconds: number;
  imageSize: { width: number; height: number };
  processingTimeSeconds?: number;
  frames: VideoDetectionFrame[];
}

export interface VideoFrameImage {
  uri: string | null;
  timestamp: number;
  imageSize: { width: number; height: number };
}

export interface VideoDetectionNativeModule {
  detectVideo?(request: { uri: string; engine: NativePoseEngine; debug?: boolean }): Promise<unknown>;
  extractVideoFrame?(request: { uri: string; time: number; maxDimension?: number }): Promise<unknown>;
  getDetectionProgress?(): unknown;
  cancelDetection?(): void;
}

export function loadVideoDetectionModule(): VideoDetectionNativeModule | null {
  try {
    const core = require("expo-modules-core") as {
      requireNativeModule?: (name: string) => VideoDetectionNativeModule;
    };
    return core.requireNativeModule?.("ChoreoPose") ?? null;
  } catch {
    return null;
  }
}

export function isMockVideoDetectionEnabled(): boolean {
  const value = process.env.EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE;
  return value === "1" || value?.toLowerCase() === "true";
}

export function supportsVideoDetection(module: VideoDetectionNativeModule | null): boolean {
  return typeof module?.detectVideo === "function" && typeof module?.extractVideoFrame === "function";
}

export function readDetectionProgress(module: VideoDetectionNativeModule | null): number | null {
  const snapshot = asRecord(module?.getDetectionProgress?.());
  const processed = finite(snapshot.processed, NaN);
  const expected = finite(snapshot.expected, NaN);
  if (!Number.isFinite(processed) || !Number.isFinite(expected) || expected <= 0) return null;
  return Math.max(0, Math.min(1, processed / expected));
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
let base64Lookup: Uint8Array | null = null;

/** 不依赖 atob / Buffer（Hermes 与 Node 都可用）。 */
export function decodeBase64(text: string): Uint8Array {
  if (!base64Lookup) {
    base64Lookup = new Uint8Array(128).fill(255);
    for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
      base64Lookup[BASE64_ALPHABET.charCodeAt(index)] = index;
    }
  }
  const lookup = base64Lookup;
  let length = text.length;
  while (length > 0 && text.charCodeAt(length - 1) === 61) length -= 1;
  const output = new Uint8Array(Math.floor((length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (let index = 0; index < length; index += 1) {
    const code = text.charCodeAt(index);
    const value = code < 128 ? lookup[code] : 255;
    if (value === 255) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[written] = (buffer >> bits) & 255;
      written += 1;
    }
  }
  return written === output.length ? output : output.subarray(0, written);
}

/** 把原生返回值规范化；描述子由 UInt16（值 × 65535，小端）还原成 Float32。 */
export function normalizeVideoDetectionResponse(
  value: unknown,
  requestedEngine: NativePoseEngine,
): VideoDetectionResult {
  const response = asRecord(value);
  const rowWidth = finite(response.descriptorRowWidth, DESCRIPTOR_WIDTH);
  const bytes = typeof response.descriptors === "string" ? decodeBase64(response.descriptors) : new Uint8Array(0);
  const descriptorCount = rowWidth === DESCRIPTOR_WIDTH ? Math.floor(bytes.length / (2 * DESCRIPTOR_WIDTH)) : 0;
  const histograms = new Float32Array(descriptorCount * HIST_REGIONS * HIST_BINS);
  const validity = new Uint8Array(descriptorCount * HIST_REGIONS);
  for (let row = 0; row < descriptorCount; row += 1) {
    const base = row * DESCRIPTOR_WIDTH * 2;
    for (let region = 0; region < HIST_REGIONS; region += 1) {
      validity[row * HIST_REGIONS + region] = bytes[base + region * 2] | bytes[base + region * 2 + 1] ? 1 : 0;
    }
    const histBase = base + HIST_REGIONS * 2;
    const out = row * HIST_REGIONS * HIST_BINS;
    for (let index = 0; index < HIST_REGIONS * HIST_BINS; index += 1) {
      histograms[out + index] = (bytes[histBase + index * 2] | (bytes[histBase + index * 2 + 1] << 8)) / 65535;
    }
  }

  const imageSize = asRecord(response.imageSize);
  const rawFrames = Array.isArray(response.frames) ? response.frames : [];
  const frames: VideoDetectionFrame[] = [];
  for (const rawFrame of rawFrames) {
    const frame = asRecord(rawFrame);
    const timestamp = finite(frame.t, NaN);
    if (!Number.isFinite(timestamp) || timestamp < 0) continue;
    const rows = Array.isArray(frame.d) ? frame.d : [];
    const detections: VideoDetection[] = [];
    for (const rawRow of rows) {
      if (!Array.isArray(rawRow) || rawRow.length < ROW_WIDTH) continue;
      const row = rawRow as unknown[];
      const numbers = row.slice(0, ROW_WIDTH).map((item) => finite(item, NaN));
      if (numbers.slice(0, 7).some((item) => !Number.isFinite(item))) continue;
      const [x1, y1, x2, y2, score, footX, footY, descriptorIndex] = numbers;
      if (!(x2 > x1) || !(y2 > y1)) continue;
      const hasDescriptor = Number.isInteger(descriptorIndex) && descriptorIndex >= 0 && descriptorIndex < descriptorCount;
      const keypoints = row.length >= KEYPOINT_ROW_WIDTH ? EXPORTED_KEYPOINTS.flatMap((name, index) => {
        const [x, y, keyScore] = row.slice(ROW_WIDTH + index * 3, ROW_WIDTH + index * 3 + 3).map((item) => finite(item, NaN));
        return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(keyScore) && keyScore > 0
          ? [{ name, x, y, score: keyScore }] : [];
      }) : undefined;
      detections.push({
        ...(keypoints && keypoints.length > 0 ? { keypoints } : {}),
        bbox: { x1, y1, x2, y2 },
        score,
        footPoint: { x: footX, y: footY },
        hist: hasDescriptor
          ? histograms.subarray(descriptorIndex * HIST_REGIONS * HIST_BINS, (descriptorIndex + 1) * HIST_REGIONS * HIST_BINS)
          : null,
        valid: hasDescriptor
          ? [0, 1, 2].map((region) => validity[descriptorIndex * HIST_REGIONS + region] === 1) as [boolean, boolean, boolean]
          : null,
      });
    }
    frames.push({ timestamp, detections });
  }
  frames.sort((a, b) => a.timestamp - b.timestamp);

  const engine = response.engine === "vision-2d" || response.engine === "coreml"
    ? response.engine : requestedEngine;
  return {
    source: "native",
    engine,
    platform: typeof response.platform === "string" ? response.platform : "ios",
    model: typeof response.model === "string" ? response.model : `ios-${engine}`,
    detectionFps: Math.max(1, finite(response.detectionFps, 10)),
    durationSeconds: Math.max(0, finite(response.durationSeconds, frames.length ? frames[frames.length - 1].timestamp : 0)),
    imageSize: { width: Math.max(0, finite(imageSize.width, 0)), height: Math.max(0, finite(imageSize.height, 0)) },
    ...(Number.isFinite(response.processingTimeSeconds) ? { processingTimeSeconds: Number(response.processingTimeSeconds) } : {}),
    frames,
  };
}

export function normalizeVideoFrameImage(value: unknown, requestedTime: number): VideoFrameImage {
  const response = asRecord(value);
  const imageSize = asRecord(response.imageSize);
  return {
    uri: typeof response.uri === "string" && response.uri.length > 0 ? response.uri : null,
    timestamp: finite(response.timestamp, requestedTime),
    imageSize: { width: Math.max(0, finite(imageSize.width, 0)), height: Math.max(0, finite(imageSize.height, 0)) },
  };
}

export function toIdentityFrames(result: VideoDetectionResult): IdentityRawFrame[] {
  return result.frames.map((frame, frameIndex) => ({
    frameIndex,
    pts: frame.timestamp,
    detections: frame.detections.map((detection) => ({
      bbox: [detection.bbox.x1, detection.bbox.y1, detection.bbox.x2, detection.bbox.y2],
      score: detection.score,
      hist: detection.hist,
      valid: detection.valid,
      ...(detection.keypoints && detection.keypoints.length > 0 ? { keypoints: detection.keypoints } : {}),
      ...(detection.embedding && detection.embedding.length > 0 ? { embedding: detection.embedding } : {}),
    })),
  }));
}

/**
 * 浏览器 / mock 验证用：几名衣着颜色各不相同的舞者做缓慢横移，中途两两交叉一次。
 * 只在 EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE 打开且没有原生模块时使用，结果标 source = "mock"。
 */
export function createMockVideoDetection(
  engine: NativePoseEngine,
  expectedPeople: number,
  durationSeconds: number,
): VideoDetectionResult {
  const width = 1920;
  const height = 1080;
  const fps = 10;
  const duration = Math.max(6, Math.min(Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 30, 240));
  const people = Math.max(1, Math.min(MAX_EXPECTED_PEOPLE, Math.floor(expectedPeople)));
  const palettes = Array.from({ length: people }, (_, index) => {
    const hist = new Float32Array(HIST_REGIONS * HIST_BINS);
    for (let region = 0; region < HIST_REGIONS; region += 1) {
      hist[region * HIST_BINS + 8 + ((index * 17 + region * 5) % (HIST_BINS - 8))] = 0.8;
      hist[region * HIST_BINS + (index % 8)] = 0.2;
    }
    return hist;
  });
  const frames: VideoDetectionFrame[] = [];
  for (let step = 0; step * (1 / fps) < duration; step += 1) {
    const timestamp = step / fps;
    const phase = timestamp / duration;
    const detections: VideoDetection[] = [];
    for (let index = 0; index < people; index += 1) {
      const lane = (index + 0.5) / people;
      // 相邻两人在中段互换位置，制造一次交叉。
      const partner = index % 2 === 0 ? Math.min(index + 1, people - 1) : index - 1;
      const partnerLane = (partner + 0.5) / people;
      const blend = Math.max(0, Math.min(1, (phase - 0.4) / 0.2));
      const centreX = (lane + (partnerLane - lane) * blend) * width;
      const centreY = height * (0.55 + 0.08 * Math.sin(index + phase * 6) + (index % 2 === 0 ? 0 : 0.12));
      const boxHeight = 320;
      const boxWidth = 110;
      detections.push({
        bbox: { x1: centreX - boxWidth / 2, y1: centreY - boxHeight / 2, x2: centreX + boxWidth / 2, y2: centreY + boxHeight / 2 },
        score: 0.9,
        footPoint: { x: centreX, y: centreY + boxHeight / 2 },
        hist: palettes[index],
        valid: [true, true, true],
      });
    }
    frames.push({ timestamp, detections });
  }
  return {
    source: "mock", engine, platform: "ios", model: `mock-ios-${engine}`, detectionFps: fps,
    durationSeconds: duration, imageSize: { width, height }, frames,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
