/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-044 — CVPipelineSource：单帧 MediaPipe 多人识别数据源
 *
 * 实现 RecognitionDataSource 接口，串联三条前置能力：
 *   T-042 videoToStagePoint()    — 坐标映射（视频像素 → 舞台 0-100）
 *   T-043 extractFrame()         — 从视频抽一帧
 *   T-027 MediaPipeWebDirect     — 真实 MediaPipe PoseLandmarker 检测
 *
 * 流程：
 *   1. extractFrame(videoUri, timestamp) 抽一帧 → base64 image
 *   2. MediaPipe PoseLandmarker 多人姿态检测
 *   3. 对每人的髋部中心用 videoToStagePoint() 转换为舞台坐标
 *   4. 装配为 RecognitionResult
 *
 * 平台限制：仅在 Web 平台可用（MediaPipe WASM 依赖）。
 *           在 native 平台 isAvailable() 返回 false，load() 抛出错误。
 *
 * 使用方式：
 *   ```ts
 *   const source = new CVPipelineSource({
 *     videoUri: "file:///...",
 *     videoDuration: 120,
 *     videoFps: 30,
 *     calibration: calibrationData,
 *   });
 *   const result = await source.load();
 *   ```
 */

import type {
  RecognitionDataSource,
  RecognitionResult,
  DancerRecognition,
  DancerFrame,
  RawKeypoint,
  NormalizedBBox,
  FrameDebugSnapshot,
  CropRegion,
  CropTestResult,
} from "../types/recognition";
import { assessQuality, type AssessQualityOptions } from "../utils/recognitionQuality";
import type { StageCalibration } from "../types";
import { extractFrame, analyzeFramePixels, computeSimpleChecksum } from "./frameExtraction";
import { videoToStagePoint } from "../utils/stageCoords";
import {
  initMediaPipePoseDetector,
  detectPose,
  isWebDirectSupported,
} from "./demo/MediaPipeWebDirect";
import { trackPersonsAcrossFrames } from "./tracking";
import type { FrameDetection } from "./tracking";

// ---------------------------------------------------------------------------
// MediaPipe PoseLandmarker 关键点索引常量
// https://developers.google.com/mediapipe/solutions/vision/pose_landmarker
// ---------------------------------------------------------------------------

const KP_LEFT_HIP = 23;
const KP_RIGHT_HIP = 24;
const KP_LEFT_SHOULDER = 11;
const KP_RIGHT_SHOULDER = 12;

/** 可见性阈值：高于此值视为关键点可见 */
const VISIBILITY_THRESHOLD = 0.5;

/**
 * 多帧采样数量（均匀分布在整个视频中）。
 * 数量越少速度越快，但跟踪精度越低。
 * 取 min(8, floor(videoDuration)) 确保不超帧。
 */
const SAMPLE_COUNT = 8;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface CVPipelineOptions {
  /** 视频文件 URI */
  videoUri: string;
  /** 视频时长（秒） */
  videoDuration: number;
  /** 视频帧率，默认 30。仅用于 RecognitionResult 的 totalFrames 计算 */
  videoFps?: number;
  /** 舞台校准数据（可选），用于视频→舞台坐标映射 */
  calibration?: StageCalibration | null;
  /** Optional expected people count used for quality under-detection checks. */
  expectedPeople?: number;
}

// ---------------------------------------------------------------------------
// CVPipelineSource
// ---------------------------------------------------------------------------

/**
 * 单帧 MediaPipe 多人识别数据源。
 *
 * 只在 Web 平台可用。初始化 MediaPipe WASM 是静态操作——多个实例共享
 * 同一个 PoseLandmarker 实例，仅首次调用时加载模型。
 */
export class CVPipelineSource implements RecognitionDataSource {
  readonly sourceName = "CVPipelineSource";

  private readonly videoUri: string;
  private readonly videoDuration: number;
  private readonly videoFps: number;
  private readonly calibration: StageCalibration | null;
  private readonly expectedPeople: number | undefined;

  /** 静态初始化状态（跨实例共享，只需加载一次 WASM 模型） */
  private static initPromise: Promise<void> | null = null;
  private static initialized = false;

  constructor(options: CVPipelineOptions) {
    this.videoUri = options.videoUri;
    this.videoDuration = options.videoDuration;
    this.videoFps = options.videoFps ?? 30;
    this.calibration = options.calibration ?? null;
    this.expectedPeople = options.expectedPeople;
  }

  // -----------------------------------------------------------------------
  // RecognitionDataSource 接口
  // -----------------------------------------------------------------------

  /**
   * 检查当前环境是否支持 MediaPipe WASM 直接集成。
   * Web 平台且有 WebAssembly 支持时返回 true。
   */
  isAvailable(): boolean {
    try {
      return isWebDirectSupported();
    } catch {
      return false;
    }
  }

  /**
   * 执行多帧 MediaPipe 多人识别 + 跨帧 ID 跟踪。
   *
   * 流程：
   * 1. 初始化 MediaPipe WASM 运行时（仅首次）
   * 2. 均匀采样 SAMPLE_COUNT 个时间点
   * 3. 逐帧：抽帧 → base64 → Image → PoseLandmarker 检测
   * 4. trackPersonsAcrossFrames() 跨帧匹配 dancerId
   * 5. 为每个 tracked person 做坐标映射 → 舞台 0-100 空间
   * 6. 装配 RecognitionResult
   *
   * @throws 如果 videoUri 为空、MediaPipe 初始化失败、帧提取失败
   *         （Native 平台因 WASM 不可用也会失败）
   */
  async load(): Promise<RecognitionResult> {
    if (!this.videoUri) {
      throw new Error("[CVPipelineSource] videoUri is required");
    }

    // ── 1. 初始化 MediaPipe（静态跨实例共享） ──────────────────────
    await this.ensureMediaPipeInitialized();

    // ── 2. 采样时间点（均匀分布在整个视频中） ────────────────────
    const effectiveCount = Math.min(SAMPLE_COUNT, Math.floor(this.videoDuration));
    const sampleTimestamps: number[] = Array.from(
      { length: effectiveCount },
      (_, i) => (i + 1) * this.videoDuration / (effectiveCount + 1),
    );

    // ── 3. 逐帧检测 ────────────────────────────────────────────────
    const detections: FrameDetection[] = [];
    const debugSnapshots: FrameDebugSnapshot[] = [];

    for (let i = 0; i < sampleTimestamps.length; i++) {
      const t = sampleTimestamps[i];

      // 3a. 抽帧
      let frame: import("./frameExtraction").FrameExtractionResult;
      try {
        frame = await extractFrame(this.videoUri, t, /* frameIndex */ i);
      } catch (err) {
        console.log(
          `[CVPipelineSource] frame t=${t.toFixed(2)}s reason=no_frame error=${(err as Error).message}`,
        );
        continue;
      }

      // 3b. base64 → HTMLImageElement
      const image = await this.base64ToImage(frame.imageBase64);

      // Check if image has valid dimensions
      if (!image.naturalWidth || !image.naturalHeight) {
        console.log(
          `[CVPipelineSource] frame t=${t.toFixed(2)}s reason=empty_canvas`,
        );
        continue;
      }

      // 3c. MediaPipe 姿态检测
      const detectionResult = detectPose(image);

      const personsCount = detectionResult.persons.length;
      const avgConf =
        personsCount > 0
          ? detectionResult.persons.reduce((s, p) => s + p.score, 0) /
            personsCount
          : 0;
      const landmarkCount =
        personsCount > 0 ? detectionResult.persons[0].keypoints.length : 0;

      // T-047C: Per-frame debug log
      console.log(
        `[CVPipelineSource] frame t=${t.toFixed(2)}s` +
        ` personsDetected=${personsCount}` +
        ` avgConf=${avgConf.toFixed(3)}` +
        ` landmarks=${landmarkCount}`,
      );

      if (personsCount === 0) {
        console.log(
          `[CVPipelineSource] frame t=${t.toFixed(2)}s reason=mediapipe_zero_landmarks`,
        );
        // T-047H: 零检测帧也保留 snapshot
        if (debugSnapshots.length < 12) {
          debugSnapshots.push({
            frameIndex: i,
            timestamp: t,
            videoWidth: frame.width,
            videoHeight: frame.height,
            canvasWidth: frame.width,
            canvasHeight: frame.height,
            dataUrl: frame.imageBase64,
            rawDetectionCount: 0,
            rawLandmarks: [],
          });
        }

        detections.push({
          timestamp: t,
          poses: [],
          imageWidth: frame.width,
          imageHeight: frame.height,
        });
        continue;
      }

      // Check for low-confidence persons
      const allLowConfidence = detectionResult.persons.every(
        (p) => p.score < 0.3,
      );
      if (allLowConfidence) {
        console.log(
          `[CVPipelineSource] frame t=${t.toFixed(2)}s reason=filtered_by_confidence`,
        );
      }

      // Check coordinate bounds
      for (const person of detectionResult.persons) {
        for (const kp of person.keypoints) {
          if (kp.x < 0 || kp.x > 1 || kp.y < 0 || kp.y > 1) {
            console.log(
              `[CVPipelineSource] frame t=${t.toFixed(2)}s reason=coordinate_out_of_bounds`,
            );
            break;
          }
        }
      }

      // T-047H: 收集 debug snapshot（最多 12 张）
      if (debugSnapshots.length < 12) {
        debugSnapshots.push({
          frameIndex: i,
          timestamp: frame.timestamp,
          videoWidth: frame.width,
          videoHeight: frame.height,
          canvasWidth: frame.width,
          canvasHeight: frame.height,
          dataUrl: frame.imageBase64,
          rawDetectionCount: detectionResult.persons.length,
          // T-047I: Store raw landmarks for canvas overlay on thumbnails
          rawLandmarks: detectionResult.persons.map((p) =>
            p.keypoints.map((kp) => ({
              x: kp.x,
              y: kp.y,
              visibility: kp.visibility,
            })),
          ),
        });
      }

      detections.push({
        timestamp: frame.timestamp,
        poses: detectionResult.persons,
        imageWidth: detectionResult.imageWidth || frame.width,
        imageHeight: detectionResult.imageHeight || frame.height,
      });
    }

    // ── 4. 跨帧 dancerId 跟踪 ──────────────────────────────────────
    const trackedPersons = trackPersonsAcrossFrames(detections);

    // T-047H: 异步分析 debug snapshot 像素统计（不阻塞主流程）
    this.augmentSnapshotsWithPixelAnalysis(debugSnapshots);

    // ── 5. 计算 raw detection 统计 ───────────────────────────────
    // T-047I: 从原始 MediaPipe 输出（tracking 之前）计算 max/avg/zero 帧
    const rawCounts = detections.map((d) => d.poses.length);
    const maxRawDetectionsPerFrame = rawCounts.length > 0 ? Math.max(...rawCounts) : 0;
    const avgDetectionsPerFrame =
      rawCounts.length > 0
        ? rawCounts.reduce((s, c) => s + c, 0) / rawCounts.length
        : 0;
    const framesWithZeroDetections = rawCounts.filter((c) => c === 0).length;

    // ── 6. 组装 RecognitionResult ─────────────────────────────────
    const result = this.assembleMultiFrameResult(detections, trackedPersons);

    // T-047G/I: 调用质量审计，传入 raw detection 统计和 expectedPeople
    result.quality = assessQuality(result, {
      maxDetectionsPerFrame: maxRawDetectionsPerFrame,
      avgDetectionsPerFrame,
      framesWithZeroDetections,
      expectedPeople: this.expectedPeople,
    });

    // T-047H: 附加 debug snapshots
    result.debugSnapshots = debugSnapshots;

    // ── 7. Crop test（仅 Web，作为实验诊断） ──────────────────
    // T-047J: 在视频中段抽取一帧，运行固定 crop 区域放大识别，
    // 用于检测全帧远景人物因尺寸过小被漏检的情况。
    if (typeof document !== "undefined") {
      try {
        // 取视频中段时间点做 crop test
        const cropTestTimestamp = this.videoDuration * 0.5;
        const cropTestFrame = await extractFrame(
          this.videoUri,
          cropTestTimestamp,
          /* frameIndex */ -1,
        );
        const cropResults = await this.runCropTest(
          cropTestFrame.imageBase64,
          cropTestFrame.width,
          cropTestFrame.height,
        );
        result.cropTest = cropResults;
        console.log(
          `[CVPipelineSource] cropTest regions=${cropResults.length}` +
          ` bestRegion="${cropResults.reduce((a, b) => a.maxDetections > b.maxDetections ? a : b).region.label}"`,
        );
      } catch (err) {
        // Crop test 是实验性功能，失败不阻塞主流程
        console.log(
          `[CVPipelineSource] cropTest error=${(err as Error).message} skip`,
        );
      }
    }

    return result;
  }

  // -----------------------------------------------------------------------
  // 内部：MediaPipe 初始化
  // -----------------------------------------------------------------------
  // T-047H: Debug snapshot 像素分析
  // -----------------------------------------------------------------------

  /**
   * 对 debug snapshots 异步执行像素统计和 checksum 计算。
   * 不阻塞主流程——分析完成后原地修改 snapshot 对象。
   * 如果分析失败（例如浏览器不支持 Canvas），静默忽略。
   */
  private augmentSnapshotsWithPixelAnalysis(snapshots: FrameDebugSnapshot[]): void {
    for (const snap of snapshots) {
      analyzeFramePixels(snap.dataUrl)
        .then(({ averageBrightness, nonBlackPixelRatio }) => {
          snap.averageBrightness = averageBrightness;
          snap.nonBlackPixelRatio = nonBlackPixelRatio;
        })
        .catch((err) =>
          console.log(`[CVPipelineSource] pixelAnalysis frame=${snap.frameIndex} error=${(err as Error).message}`),
        );

      computeSimpleChecksum(snap.dataUrl)
        .then((checksum) => {
          snap.checksum = checksum;
        })
        .catch((err) =>
          console.log(`[CVPipelineSource] checksum frame=${snap.frameIndex} error=${(err as Error).message}`),
        );
    }
  }

  // -----------------------------------------------------------------------
  // T-047J: Crop 识别实验
  // -----------------------------------------------------------------------

  /**
   * 固定 crop 区域定义（相对原始视频尺寸的像素坐标）。
   * 三个区域覆盖舞台的不同部分，通过放大局部来检测小尺寸人物。
   */
  private static readonly CROP_REGIONS: Array<{
    label: string;
    xRatio: number;
    yRatio: number;
    wRatio: number;
    hRatio: number;
  }> = [
    { label: "centerStage", xRatio: 0.15, yRatio: 0.20, wRatio: 0.70, hRatio: 0.70 },
    { label: "leftStage",   xRatio: 0.00, yRatio: 0.20, wRatio: 0.55, hRatio: 0.70 },
    { label: "rightStage",  xRatio: 0.45, yRatio: 0.20, wRatio: 0.55, hRatio: 0.70 },
  ];

  /**
   * T-047J: 在全帧图像上的固定 crop 区域执行多人识别。
   *
   * 流程：
   *   1. 对每个固定 crop 区域：canvas drawImage 裁剪 → base64 → new Image() → detectPose()
   *   2. 将检测到的关键点从 crop 局部归一化坐标映射回原图归一化坐标
   *   3. 返回每个 crop 的检测结果，含缩略图、检测数量、置信度
   *
   * @param imageBase64  全帧图像的 JPEG/PNG data URL
   * @param videoW       原始视频宽度（像素）
   * @param videoH       原始视频高度（像素）
   * @returns CropTestResult 数组，每人 1 个，按原区域组织
   */
  private async runCropTest(
    imageBase64: string,
    videoW: number,
    videoH: number,
  ): Promise<CropTestResult[]> {
    const sourceImage = await this.base64ToImage(imageBase64);
    const results: CropTestResult[] = [];

    for (const def of CVPipelineSource.CROP_REGIONS) {
      // ── 1. 计算像素坐标 ──────────────────────────────────────
      const region: CropRegion = {
        label: def.label,
        x: Math.round(def.xRatio * videoW),
        y: Math.round(def.yRatio * videoH),
        w: Math.round(def.wRatio * videoW),
        h: Math.round(def.hRatio * videoH),
      };

      // 边界裁剪
      if (region.x + region.w > videoW) region.w = videoW - region.x;
      if (region.y + region.h > videoH) region.h = videoH - region.y;
      if (region.w <= 0 || region.h <= 0) continue;

      // ── 2. Canvas 裁剪 ────────────────────────────────────────
      const canvas = document.createElement("canvas");
      canvas.width = region.w;
      canvas.height = region.h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        console.log(`[CVPipelineSource] cropTest region=${def.label} reason=no_canvas_context`);
        continue;
      }
      ctx.drawImage(sourceImage, region.x, region.y, region.w, region.h, 0, 0, region.w, region.h);

      const cropBase64 = canvas.toDataURL("image/jpeg", 0.9);
      const cropImage = await this.base64ToImage(cropBase64);

      // ── 3. MediaPipe 检测 ──────────────────────────────────────
      let detection: import("./demo/DemoTypes").PoseDetectionResult;
      try {
        detection = detectPose(cropImage);
      } catch (err) {
        console.log(
          `[CVPipelineSource] cropTest region=${def.label}` +
          ` error=${(err as Error).message}`,
        );
        continue;
      }

      // ── 4. 关键点映射回原图归一化坐标 ───────────────────────
      // 映射公式：
      //   globalNormX = (region.x / videoW) + localX * (region.w / videoW)
      //   globalNormY = (region.y / videoH) + localY * (region.h / videoH)
      const xNormOffset = region.x / videoW;
      const yNormOffset = region.y / videoH;
      const xNormScale = region.w / videoW;
      const yNormScale = region.h / videoH;

      const globalPersons = detection.persons.map((p) => ({
        keypoints: p.keypoints.map((kp) => ({
          x: xNormOffset + kp.x * xNormScale,
          y: yNormOffset + kp.y * yNormScale,
          z: kp.z,
          visibility: kp.visibility,
        })),
        score: p.score,
      }));

      const maxDetections = globalPersons.length;
      const avgConfidence =
        globalPersons.length > 0
          ? globalPersons.reduce((s, p) => s + p.score, 0) / globalPersons.length
          : 0;

      console.log(
        `[CVPipelineSource] cropTest region=${def.label}` +
        ` persons=${maxDetections} avgConf=${avgConfidence.toFixed(3)}`,
      );

      results.push({
        region,
        maxDetections,
        avgConfidence,
        persons: globalPersons,
        thumbnailDataUrl: cropBase64,
      });
    }

    // ── 5. 跨 crop 区域去重 ─────────────────────────────────────
    // IoU > 0.4 视为同一人，保留高置信度检测
    const mergedResults = this.deduplicateCropResults(results);

    console.log(
      `[CVPipelineSource] cropTest` +
      ` rawRegions=${results.reduce((s, r) => s + r.maxDetections, 0)}` +
      ` merged=${mergedResults.reduce((s, r) => s + r.maxDetections, 0)}`,
    );

    return mergedResults;
  }

  /**
   * T-047J: 跨 crop 区域去重。
   *
   * 对每个 crop 中检测到的人，计算其在原图归一化空间的 bbox，
   * 与所有其他区域的人计算 IoU。IoU > 0.4 视为同一人，
   * 保留置信度较高者，移除另一人。
   */
  private deduplicateCropResults(
    results: CropTestResult[],
  ): CropTestResult[] {
    // 扁平化所有 persons 并记录其来源 region 索引
    interface FlatEntry {
      resultIdx: number;
      personIdx: number;
      score: number;
      bbox: { x: number; y: number; w: number; h: number };
      removed: boolean;
    }

    const entries: FlatEntry[] = [];

    for (let ri = 0; ri < results.length; ri++) {
      for (let pi = 0; pi < results[ri].persons.length; pi++) {
        const p = results[ri].persons[pi];
        entries.push({
          resultIdx: ri,
          personIdx: pi,
          score: p.score,
          bbox: this.computePersonBbox(p.keypoints),
          removed: false,
        });
      }
    }

    // 两两比较：IoU > 0.4 → 低置信度标记为 removed
    const IOU_THRESHOLD = 0.4;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].removed) continue;
      for (let j = i + 1; j < entries.length; j++) {
        if (entries[j].removed) continue;
        const iou = this.computeIoU(entries[i].bbox, entries[j].bbox);
        if (iou > IOU_THRESHOLD) {
          // 保留高置信度
          if (entries[i].score >= entries[j].score) {
            entries[j].removed = true;
          } else {
            entries[i].removed = true;
            break; // 跳出内层循环，i 已被标记
          }
        }
      }
    }

    // 重新构建 results，移除被标记的 person
    const deduped: CropTestResult[] = [];
    for (let ri = 0; ri < results.length; ri++) {
      const region = results[ri].region;
      const persons = results[ri].persons.filter(
        (_, pi) => !entries.some(
          (e) => e.resultIdx === ri && e.personIdx === pi && e.removed,
        ),
      );

      const maxDetections = persons.length;
      const avgConfidence =
        persons.length > 0
          ? persons.reduce((s, p) => s + p.score, 0) / persons.length
          : 0;

      deduped.push({
        region,
        maxDetections,
        avgConfidence,
        persons,
        thumbnailDataUrl: results[ri].thumbnailDataUrl,
      });
    }

    return deduped;
  }

  /**
   * T-047J: 从归一化关键点数组计算该人的 bbox。
   */
  private computePersonBbox(
    keypoints: Array<{ x: number; y: number; visibility: number }>,
  ): { x: number; y: number; w: number; h: number } {
    const visible = keypoints.filter((kp) => kp.visibility >= VISIBILITY_THRESHOLD);
    const candidates = visible.length > 0 ? visible : keypoints;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const kp of candidates) {
      if (kp.x < minX) minX = kp.x;
      if (kp.y < minY) minY = kp.y;
      if (kp.x > maxX) maxX = kp.x;
      if (kp.y > maxY) maxY = kp.y;
    }

    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  /**
   * T-047J: 计算两个归一化 bbox 的 IoU。
   */
  private computeIoU(
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
  ): number {
    const ax1 = a.x, ay1 = a.y, ax2 = a.x + a.w, ay2 = a.y + a.h;
    const bx1 = b.x, by1 = b.y, bx2 = b.x + b.w, by2 = b.y + b.h;

    const ix1 = Math.max(ax1, bx1);
    const iy1 = Math.max(ay1, by1);
    const ix2 = Math.min(ax2, bx2);
    const iy2 = Math.min(ay2, by2);

    const iw = Math.max(0, ix2 - ix1);
    const ih = Math.max(0, iy2 - iy1);
    const intersection = iw * ih;

    const areaA = a.w * a.h;
    const areaB = b.w * b.h;
    const union = areaA + areaB - intersection;

    return union > 0 ? intersection / union : 0;
  }

  // -----------------------------------------------------------------------

  /**
   * 确保 MediaPipe PoseLandmarker 已初始化。
   * 使用静态字段实现跨实例共享——无论创建多少个 CVPipelineSource，
   * WASM 模型只会加载一次。
   */
  private async ensureMediaPipeInitialized(): Promise<void> {
    if (CVPipelineSource.initialized) return;

    if (!CVPipelineSource.initPromise) {
      CVPipelineSource.initPromise = initMediaPipePoseDetector()
        .then(() => {
          CVPipelineSource.initialized = true;
        })
        .catch((err: Error) => {
          // 失败后重置 promise，允许调用方重试
          CVPipelineSource.initPromise = null;
          throw new Error(
            `[CVPipelineSource] MediaPipe initialization failed: ${
              err.message ?? String(err)
            }`,
          );
        });
    }

    await CVPipelineSource.initPromise;
  }

  // -----------------------------------------------------------------------
  // 内部：base64 → HTMLImageElement
  // -----------------------------------------------------------------------

  /**
   * 将 base64 data URL 解码为 HTMLImageElement。
   * MediaPipe detectPose() 需要 HTMLImageElement / HTMLVideoElement /
   * HTMLCanvasElement 作为输入。
   */
  private base64ToImage(base64Url: string): Promise<HTMLImageElement> {
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () =>
        reject(
          new Error(
            "[CVPipelineSource] Failed to decode extracted frame image for MediaPipe detection",
          ),
        );
      img.src = base64Url;
    });
  }

  // -----------------------------------------------------------------------
  // 内部：组装 RecognitionResult
  // -----------------------------------------------------------------------

  /**
   * 将跨帧跟踪结果装配为 RecognitionResult。
   *
   * 对每个 TrackedPerson：
   *   1. 遍历各帧，对每帧做 hipCenter → videoToStagePoint 坐标映射
   *   2. 所有帧置信度的平均值 → averageConfidence
   *   3. 根据平均置信度确定 qualityMark
   *   4. 生成 aiPath（按时间排序的轨迹路径）
   */
  private assembleMultiFrameResult(
    detections: FrameDetection[],
    trackedPersons: import("./tracking").TrackedPerson[],
  ): RecognitionResult {
    const sourceWidth =
      detections.length > 0 ? detections[0].imageWidth : 640;
    const sourceHeight =
      detections.length > 0 ? detections[0].imageHeight : 480;

    const dancers: DancerRecognition[] = [];

    for (const tracked of trackedPersons) {
      const frames: DancerFrame[] = [];
      let confidenceSum = 0;
      let lastKnownPosition = { x: 50, y: 50 }; // 默认舞台中心

      for (let fIdx = 0; fIdx < tracked.frames.length; fIdx++) {
        const pose = tracked.frames[fIdx];
        const frameInfo = detections[fIdx];

        if (pose.score > 0 && frameInfo) {
          // 正常检测帧：计算 body center → 舞台坐标
          const bodyCenterPx = this.computeBodyCenterPixel(
            pose.keypoints,
            frameInfo.imageWidth,
            frameInfo.imageHeight,
          );
          const stagePosition = videoToStagePoint(
            bodyCenterPx.x,
            bodyCenterPx.y,
            frameInfo.imageWidth,
            frameInfo.imageHeight,
            this.calibration,
          );
          lastKnownPosition = stagePosition;
          confidenceSum += pose.score;

          // T-047G: 计算 bbox / landmarkCount / rawKeypoints
          const bbox = this.computeNormalizedBbox(pose.keypoints);
          const rawKeypoints: RawKeypoint[] = pose.keypoints.map((kp) => ({
            x: kp.x,
            y: kp.y,
            visibility: kp.visibility,
          }));

          frames.push({
            dancerId: tracked.dancerId,
            frameIndex: fIdx,
            timestamp: frameInfo.timestamp,
            position: { x: stagePosition.x, y: stagePosition.y },
            confidence: pose.score,
            landmarkCount: pose.keypoints.length,
            bbox,
            rawKeypoints,
          });
        } else {
          // 丢失帧：使用上次已知位置，confidence=0
          frames.push({
            dancerId: tracked.dancerId,
            frameIndex: fIdx,
            timestamp: frameInfo ? frameInfo.timestamp : 0,
            position: { x: lastKnownPosition.x, y: lastKnownPosition.y },
            confidence: 0,
          });
        }
      }

      const averageConfidence =
        frames.length > 0
          ? Math.round((confidenceSum / frames.length) * 100) / 100
          : 0;

      // 生成 aiPath：所有非零置信度帧的位置组成 SVG path
      const aiPath = this.buildTrackingPath(frames);

      // T-047G: 计算该 dancer 的 totalLandmarks
      const totalLandmarks = frames.reduce(
        (sum, f) => sum + (f.landmarkCount ?? 0),
        0,
      );

      dancers.push({
        dancerId: tracked.dancerId,
        label: tracked.label,
        frames,
        aiPath,
        averageConfidence,
        qualityMark: this.determineQualityMark(averageConfidence),
        metadata: { totalLandmarks },
      });
    }

    // 计算 undetectedRate：所有帧中 confidence=0 的比例
    const zeroConfidenceCount = dancers.reduce(
      (sum, d) => sum + d.frames.filter((f) => f.confidence === 0).length,
      0,
    );
    const totalDancerFrames = dancers.reduce(
      (sum, d) => sum + d.frames.length,
      0,
    );
    const undetectedRate =
      totalDancerFrames > 0
        ? Math.round((zeroConfidenceCount / totalDancerFrames) * 100) / 100
        : 1.0;

    return {
      videoSource: this.videoUri,
      duration: this.videoDuration,
      fps: this.videoFps,
      totalFrames: Math.ceil(this.videoDuration * this.videoFps),
      dancers,
      undetectedRate,
      metadata: {
        sourceWidth,
        sourceHeight,
        detectionRate: SAMPLE_COUNT / this.videoDuration,
        modelVersion: "mediapipe-pose-landmarker-lite-float16",
        processedAt: new Date().toISOString(),
      },
    };
  }

  // -----------------------------------------------------------------------
  // 内部：髋部/身体中心计算
  // -----------------------------------------------------------------------

  /**
   * 在像素空间中计算身体中心点，用于后续 videoToStagePoint 坐标映射。
   *
   * 优先级降序（可见性 > 0.5 视为可见）：
   *   1. 髋部中心：(左髋 + 右髋) / 2
   *   2. 肩部中心：(左肩 + 右肩) / 2
   *   3. 全部可见关键点的平均坐标
   *   4. 图像中心
   *
   * @param keypoints   MediaPipe 返回的 33 个关键点（归一化 0-1）
   * @param imageWidth  图像宽度（像素）
   * @param imageHeight 图像高度（像素）
   * @returns 身体中心点的像素坐标
   */
  private computeBodyCenterPixel(
    keypoints: ReadonlyArray<{
      x: number;
      y: number;
      z: number;
      visibility: number;
    }>,
    imageWidth: number,
    imageHeight: number,
  ): { x: number; y: number } {
    // ── Priority 1：髋部中心 ──────────────────────────────────────
    const leftHip = keypoints[KP_LEFT_HIP];
    const rightHip = keypoints[KP_RIGHT_HIP];

    if (
      leftHip &&
      rightHip &&
      leftHip.visibility > VISIBILITY_THRESHOLD &&
      rightHip.visibility > VISIBILITY_THRESHOLD
    ) {
      return {
        x: ((leftHip.x + rightHip.x) / 2) * imageWidth,
        y: ((leftHip.y + rightHip.y) / 2) * imageHeight,
      };
    }

    // ── Priority 2：肩部中心 ──────────────────────────────────────
    const leftShoulder = keypoints[KP_LEFT_SHOULDER];
    const rightShoulder = keypoints[KP_RIGHT_SHOULDER];

    if (
      leftShoulder &&
      rightShoulder &&
      leftShoulder.visibility > VISIBILITY_THRESHOLD &&
      rightShoulder.visibility > VISIBILITY_THRESHOLD
    ) {
      return {
        x: ((leftShoulder.x + rightShoulder.x) / 2) * imageWidth,
        y: ((leftShoulder.y + rightShoulder.y) / 2) * imageHeight,
      };
    }

    // ── Priority 3：所有可见关键点的平均坐标 ─────────────────────
    let sumX = 0;
    let sumY = 0;
    let count = 0;

    for (const kp of keypoints) {
      if (kp.visibility > VISIBILITY_THRESHOLD) {
        sumX += kp.x;
        sumY += kp.y;
        count++;
      }
    }

    if (count > 0) {
      return {
        x: (sumX / count) * imageWidth,
        y: (sumY / count) * imageHeight,
      };
    }

    // ── Priority 4：降级到图像中心 ────────────────────────────────
    return {
      x: imageWidth / 2,
      y: imageHeight / 2,
    };
  }

  // -----------------------------------------------------------------------
  // 内部：质量标记判定
  // -----------------------------------------------------------------------

  /**
   * 根据多帧平均置信度判定质量标记。
   *
   * 规则：
   * - excellent: 平均置信度 ≥ 0.9
   * - good: 平均置信度 ≥ 0.7
   * - fair: 平均置信度 ≥ 0.5
   * - poor: 平均置信度 > 0
   * - unrecognized: 平均置信度 = 0（全部丢失）
   */
  private determineQualityMark(
    averageConfidence: number,
  ): DancerRecognition["qualityMark"] {
    if (averageConfidence >= 0.9) return "excellent";
    if (averageConfidence >= 0.7) return "good";
    if (averageConfidence >= 0.5) return "fair";
    if (averageConfidence > 0) return "poor";
    return "unrecognized";
  }

  /**
   * 从多帧 DancerFrame 数组生成 SVG path 字符串。
   * 只使用 confidence > 0 的有效帧。
   * 如果无有效帧，返回舞台中心的单点路径。
   */
  /**
   * 从 keypoint 数组计算归一化 bbox（仅包含 visibility ≥ 0.5 的关键点）。
   * 如果无可见关键点，fallback 到所有关键点。
   */
  private computeNormalizedBbox(
    keypoints: ReadonlyArray<{ x: number; y: number; visibility: number }>,
  ): NormalizedBBox {
    const visible = keypoints.filter((kp) => kp.visibility >= VISIBILITY_THRESHOLD);
    const candidates = visible.length > 0 ? visible : keypoints;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const kp of candidates) {
      if (kp.x < minX) minX = kp.x;
      if (kp.y < minY) minY = kp.y;
      if (kp.x > maxX) maxX = kp.x;
      if (kp.y > maxY) maxY = kp.y;
    }

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  private buildTrackingPath(frames: DancerFrame[]): string {
    const validFrames = frames.filter((f) => f.confidence > 0);

    if (validFrames.length === 0) {
      return "M50 50";
    }

    let path = `M${validFrames[0].position.x} ${validFrames[0].position.y}`;
    for (let i = 1; i < validFrames.length; i++) {
      path += ` L${validFrames[i].position.x} ${validFrames[i].position.y}`;
    }

    return path;
  }
}
