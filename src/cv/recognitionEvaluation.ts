// =========================================================================
// 识别验收评估脚本
// 对比 AI 候选点与人工标注，输出 recall / averagePixelError /
// confirmedPixelError。支持 JSON 配置驱动。
// =========================================================================

// -------------------------------------------------------------------------
// 类型定义
// -------------------------------------------------------------------------

/** 二维坐标点 */
export interface Point2D {
  x: number;
  y: number;
}

/** 单帧评估输入 */
export interface SingleFrameInput {
  /** 帧标识 */
  frameId?: string;
  /** 人工标注的真实坐标（像素或归一化） */
  expectedImagePoints: Point2D[];
  /** AI 检测出的候选坐标 */
  aiImagePoints: Point2D[];
  /** 人工修正后的确认坐标（可选） */
  confirmedImagePoints?: Point2D[];
  /** 匹配距离阈值（像素空间），默认 80 */
  maxMatchDistancePx?: number;
}

/** 单帧评估结果 */
export interface SingleFrameResult {
  /** 人工标注总人数 */
  expectedCount: number;
  /** AI 输出候选点数量 */
  predictedCount: number;
  /** 成功匹配到人工标注的 AI 候选点数 */
  matchedCount: number;
  /** AI points that did not match any expected annotation. */
  falsePositiveCount: number;
  /** predictedCount - expectedCount; positive means over-detected. */
  countError: number;
  /** matchedCount / predictedCount; 0 when there are no AI points. */
  precision: number;
  /** 召回率 = matchedCount / expectedCount */
  recall: number;
  /** AI 候选点到最近人工标注点的平均像素误差（仅 matched 点） */
  averagePixelError: number | null;
  /** 人工修正点到最近人工标注点的平均像素误差 */
  averageConfirmedPixelError: number | null;
  /** 每对匹配的详细误差 */
  matchDetails?: MatchDetail[];
}

/** 单对匹配详情 */
export interface MatchDetail {
  /** 匹配的 AI 坐标 */
  aiPoint: Point2D;
  /** 匹配的人工标注坐标 */
  expectedPoint: Point2D;
  /** 二者间欧几里得距离 */
  distance: number;
}

/** 验收集（多个样本）评估结果 */
export interface EvaluationSetResult {
  /** 样本数量 */
  sampleCount: number;
  /** 平均召回率 */
  averageRecall: number;
  /** Average precision across samples. */
  averagePrecision: number;
  /** Sum of unmatched AI points across samples. */
  totalFalsePositiveCount: number;
  /** Sum of predictedCount - expectedCount across samples. */
  totalCountError: number;
  /** 平均像素误差（AI 到标注） */
  averagePixelError: number | null;
  /** 平均确认后像素误差 */
  averageConfirmedPixelError: number | null;
  /** 每个样本的结果（可选） */
  samples?: SingleFrameResult[];
}

// -------------------------------------------------------------------------
// 遗留兼容类型：与 tests/recognitionEvaluation.test.ts 对齐
// -------------------------------------------------------------------------

/** @deprecated 请使用 SingleFrameInput */
export interface LegacySampleInput {
  sampleId: string;
  videoId: string;
  timestampSec: number;
  maxMatchDistancePx?: number;
  expectedImagePoints: Point2D[];
  aiImagePoints: Point2D[];
  confirmedImagePoints?: Point2D[];
}

/** @deprecated 请使用 SingleFrameResult */
export interface LegacySampleResult {
  expectedCount: number;
  predictedCount: number;
  matchedCount: number;
  falsePositiveCount: number;
  countError: number;
  precision: number;
  recall: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
}

// -------------------------------------------------------------------------
// 核心评估函数
// -------------------------------------------------------------------------

/**
 * 欧几里得距离
 */
function euclidean(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * 贪心匹配：将 AI 候选点匹配到人工标注点。
 *
 * 算法：
 * 1. 计算所有 AI 点到所有标注点的距离
 * 2. 按距离升序排列
 * 3. 贪心匹配：每次取最近且两者均未匹配的对
 *
 * @returns 匹配对数组 [{ aiIdx, expectedIdx, distance }]
 */
function greedyMatch(
  aiPoints: Point2D[],
  expectedPoints: Point2D[],
  maxDistance: number,
): { aiIdx: number; expectedIdx: number; distance: number }[] {
  // 生成所有候选对
  const pairs: { aiIdx: number; expectedIdx: number; distance: number }[] = [];
  for (let a = 0; a < aiPoints.length; a++) {
    for (let e = 0; e < expectedPoints.length; e++) {
      const d = euclidean(aiPoints[a], expectedPoints[e]);
      if (d <= maxDistance) {
        pairs.push({ aiIdx: a, expectedIdx: e, distance: d });
      }
    }
  }

  // 按距离升序排列
  pairs.sort((a, b) => a.distance - b.distance);

  // 贪心匹配
  const usedAi = new Set<number>();
  const usedExpected = new Set<number>();
  const matches: { aiIdx: number; expectedIdx: number; distance: number }[] = [];

  for (const pair of pairs) {
    if (usedAi.has(pair.aiIdx) || usedExpected.has(pair.expectedIdx)) {
      continue;
    }
    usedAi.add(pair.aiIdx);
    usedExpected.add(pair.expectedIdx);
    matches.push(pair);
  }

  return matches;
}

/**
 * 评估单帧识别质量：对比 AI 候选点与人工标注点。
 *
 * @param input - 单帧评估输入（坐标可像素可归一化，保持一致即可）
 * @returns 评估结果
 *
 * @example
 * ```ts
 * const result = evaluateSingleFrame({
 *   frameId: "frame-001",
 *   expectedImagePoints: [{ x: 100, y: 200 }, { x: 300, y: 400 }],
 *   aiImagePoints: [{ x: 105, y: 202 }],
 *   confirmedImagePoints: [{ x: 101, y: 201 }, { x: 298, y: 402 }],
 *   maxMatchDistancePx: 80,
 * });
 * console.log(result.recall); // 0.5
 * console.log(result.averagePixelError); // 5.39... (|105-100,202-200|)
 * ```
 */
export function evaluateSingleFrame(input: SingleFrameInput): SingleFrameResult {
  const {
    expectedImagePoints: expected,
    aiImagePoints: ai,
    confirmedImagePoints: confirmed,
    maxMatchDistancePx = 80,
  } = input;

  const expectedCount = expected.length;
  const predictedCount = ai.length;

  // 空标注：无基准可对比
  if (expectedCount === 0) {
    return {
      expectedCount: 0,
      predictedCount,
      matchedCount: 0,
      falsePositiveCount: predictedCount,
      countError: predictedCount,
      precision: 0,
      recall: 0,
      averagePixelError: null,
      averageConfirmedPixelError: null,
    };
  }

  // 无 AI 候选点
  if (predictedCount === 0) {
    return {
      expectedCount,
      predictedCount: 0,
      matchedCount: 0,
      falsePositiveCount: 0,
      countError: -expectedCount,
      precision: 0,
      recall: 0,
      averagePixelError: null,
      averageConfirmedPixelError: null,
    };
  }

  // 贪心匹配
  const matches = greedyMatch(ai, expected, maxMatchDistancePx);
  const matchedCount = matches.length;
  const falsePositiveCount = predictedCount - matchedCount;
  const countError = predictedCount - expectedCount;
  const precision = predictedCount > 0 ? matchedCount / predictedCount : 0;

  // 计算平均像素误差（匹配到的 AI 点到其对应标注点的平均距离）
  let averagePixelError: number | null = null;
  if (matchedCount > 0) {
    const sumError = matches.reduce((sum, m) => sum + m.distance, 0);
    averagePixelError = sumError / matchedCount;
  }

  // 计算修正后平均像素误差
  // 对每个确认点，找最近的人工标注点（不限已匹配/未匹配）
  let averageConfirmedPixelError: number | null = null;
  if (confirmed && confirmed.length > 0) {
    let totalConfirmedError = 0;
    let confirmedMatched = 0;

    for (const cp of confirmed) {
      let minDist = Infinity;
      for (let e = 0; e < expected.length; e++) {
        const d = euclidean(cp, expected[e]);
        if (d < minDist) minDist = d;
      }
      if (minDist < maxMatchDistancePx) {
        totalConfirmedError += minDist;
        confirmedMatched++;
      }
    }

    if (confirmedMatched > 0) {
      averageConfirmedPixelError = totalConfirmedError / confirmedMatched;
    }
  }

  // 匹配详情
  const matchDetails: MatchDetail[] = matches.map((m) => ({
    aiPoint: ai[m.aiIdx],
    expectedPoint: expected[m.expectedIdx],
    distance: m.distance,
  }));

  return {
    expectedCount,
    predictedCount,
    matchedCount,
    falsePositiveCount,
    countError,
    precision,
    recall: matchedCount / expectedCount,
    averagePixelError,
    averageConfirmedPixelError,
    matchDetails,
  };
}

// -------------------------------------------------------------------------
// 遗留兼容 API：evaluateRecognitionSample / evaluateRecognitionSet
// -------------------------------------------------------------------------

/**
 * @deprecated 使用 evaluateSingleFrame 替代
 */
export function evaluateRecognitionSample(
  input: LegacySampleInput,
): LegacySampleResult {
  const result = evaluateSingleFrame({
    expectedImagePoints: input.expectedImagePoints,
    aiImagePoints: input.aiImagePoints,
    confirmedImagePoints: input.confirmedImagePoints,
    maxMatchDistancePx: input.maxMatchDistancePx ?? 80,
  });
  return {
    expectedCount: result.expectedCount,
    predictedCount: result.predictedCount,
    matchedCount: result.matchedCount,
    falsePositiveCount: result.falsePositiveCount,
    countError: result.countError,
    precision: result.precision,
    recall: result.recall,
    averagePixelError: result.averagePixelError,
    averageConfirmedPixelError: result.averageConfirmedPixelError,
  };
}

/**
 * @deprecated 使用 evaluateFromConfig 替代
 */
export function evaluateRecognitionSet(
  samples: LegacySampleInput[],
): EvaluationSetResult {
  const results = samples.map(evaluateRecognitionSample);

  const sampleCount = results.length;
  const totalRecall = results.reduce((sum, r) => sum + r.recall, 0);
  const averageRecall = sampleCount > 0 ? totalRecall / sampleCount : 0;
  const totalPrecision = results.reduce((sum, r) => sum + r.precision, 0);
  const averagePrecision = sampleCount > 0 ? totalPrecision / sampleCount : 0;
  const totalFalsePositiveCount = results.reduce(
    (sum, r) => sum + r.falsePositiveCount,
    0,
  );
  const totalCountError = results.reduce((sum, r) => sum + r.countError, 0);

  // 平均像素误差（有值的样本取平均）
  const pixelErrors = results
    .filter((r) => r.averagePixelError !== null)
    .map((r) => r.averagePixelError as number);
  const averagePixelError =
    pixelErrors.length > 0
      ? pixelErrors.reduce((s, v) => s + v, 0) / pixelErrors.length
      : null;

  const confirmedErrors = results
    .filter((r) => r.averageConfirmedPixelError !== null)
    .map((r) => r.averageConfirmedPixelError as number);
  const averageConfirmedPixelError =
    confirmedErrors.length > 0
      ? confirmedErrors.reduce((s, v) => s + v, 0) / confirmedErrors.length
      : null;

  return {
    sampleCount,
    averageRecall,
    averagePrecision,
    totalFalsePositiveCount,
    totalCountError,
    averagePixelError,
    averageConfirmedPixelError,
  };
}

// -------------------------------------------------------------------------
// 配置驱动评估
// -------------------------------------------------------------------------

/** 单帧标注（验收配置中标注点的 0‑1 归一化坐标） */
export interface FrameAnnotation {
  /** 舞者编号 */
  id: number;
  /** 归一化 x 坐标 (0–1) */
  x: number;
  /** 归一化 y 坐标 (0–1) */
  y: number;
}

/** 单帧验收配置 */
export interface EvalFrameConfig {
  /** 帧时间戳（秒） */
  time: number;
  /** 该帧期望舞者人数 */
  expectedPeople: number;
  /** 人工标注点（归一化坐标 0–1） */
  annotations: FrameAnnotation[];
}

/** 单个视频的验收配置 */
export interface EvalVideoConfig {
  /** 视频名称 */
  name: string;
  /** 视频文件路径 */
  path: string;
  /** 该视频的帧列表 */
  frames: EvalFrameConfig[];
}

/** 完整验收配置 */
export interface EvalConfig {
  videos: EvalVideoConfig[];
}

/** 单视频评估结果 */
export interface VideoEvalResult {
  name: string;
  totalExpected: number;
  totalPredicted: number;
  totalMatched: number;
  totalFalsePositiveCount: number;
  totalCountError: number;
  recall: number;
  precision: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
  frameResults: SingleFrameResult[];
}

/**
 * 从验收配置运行完整评估。
 *
 * @param config - 验收配置
 * @param videoWidth - 视频宽度（像素），用于归一化坐标转像素
 * @param videoHeight - 视频高度（像素）
 * @param maxMatchDistancePx - 匹配阈值（像素），默认 80
 * @returns 每个视频的评估结果
 */
export function evaluateFromConfig(
  config: EvalConfig,
  videoWidth: number,
  videoHeight: number,
  maxMatchDistancePx = 80,
): VideoEvalResult[] {
  return config.videos.map((video) => {
    const frameResults: SingleFrameResult[] = video.frames.map((frame) => {
      // 归一化坐标 → 像素坐标
      const expectedPoints: Point2D[] = frame.annotations.map((a) => ({
        x: a.x * videoWidth,
        y: a.y * videoHeight,
      }));

      // 这里没有真实的 AI 候选点 — 由外部传入或 mock
      // evaluateFromConfig 只负责配置驱动的编排框架
      return evaluateSingleFrame({
        frameId: `${video.name}@${frame.time}s`,
        expectedImagePoints: expectedPoints,
        aiImagePoints: [],
        maxMatchDistancePx,
      });
    });

    const totalExpected = frameResults.reduce((s, r) => s + r.expectedCount, 0);
    const totalPredicted = frameResults.reduce((s, r) => s + r.predictedCount, 0);
    const totalMatched = frameResults.reduce((s, r) => s + r.matchedCount, 0);
    const totalFalsePositiveCount = frameResults.reduce(
      (s, r) => s + r.falsePositiveCount,
      0,
    );
    const totalCountError = frameResults.reduce((s, r) => s + r.countError, 0);
    const recall = totalExpected > 0 ? totalMatched / totalExpected : 0;
    const precision = totalPredicted > 0 ? totalMatched / totalPredicted : 0;

    const pixelErrors = frameResults
      .filter((r) => r.averagePixelError !== null)
      .map((r) => r.averagePixelError as number);
    const averagePixelError =
      pixelErrors.length > 0
        ? pixelErrors.reduce((s, v) => s + v, 0) / pixelErrors.length
        : null;

    const confirmedErrors = frameResults
      .filter((r) => r.averageConfirmedPixelError !== null)
      .map((r) => r.averageConfirmedPixelError as number);
    const averageConfirmedPixelError =
      confirmedErrors.length > 0
        ? confirmedErrors.reduce((s, v) => s + v, 0) / confirmedErrors.length
        : null;

    return {
      name: video.name,
      totalExpected,
      totalPredicted,
      totalMatched,
      totalFalsePositiveCount,
      totalCountError,
      recall,
      precision,
      averagePixelError,
      averageConfirmedPixelError,
      frameResults,
    };
  });
}

// -------------------------------------------------------------------------
// 真实验收运行记录评估
// -------------------------------------------------------------------------

export interface RecognitionRunRejectedItem {
  reason: string;
  count?: number;
}

export interface RecognitionRunRecord {
  videoName: string;
  time: number;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected?: RecognitionRunRejectedItem[];
  manualAdjusted?: boolean;
  aiImagePoints?: Point2D[];
  confirmedImagePoints?: Point2D[];
  failureReason?: string;
}

export interface RecognitionRunEvaluationOptions {
  videoWidth: number;
  videoHeight: number;
  maxMatchDistancePx?: number;
  pointsAreNormalized?: boolean;
}

export type RecognitionRunFrameStatus = "evaluated" | "missing_run" | "failed";

export interface RecognitionRunFrameResult {
  videoName: string;
  time: number;
  expectedPeople: number;
  status: RecognitionRunFrameStatus;
  failureReason?: string;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected: number;
  manualAdjusted: boolean;
  metrics: SingleFrameResult | null;
}

export interface RecognitionRunEvaluationSummary {
  totalFrames: number;
  evaluatedFrames: number;
  missingFrames: number;
  failedFrames: number;
  rawDetected: number;
  accepted: number;
  degraded: number;
  rejected: number;
  manualAdjusted: number;
  averageRecall: number;
  averagePrecision: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
}

export interface RecognitionRunEvaluationReport {
  frames: RecognitionRunFrameResult[];
  summary: RecognitionRunEvaluationSummary;
}

export function evaluateRecognitionRunRecords(
  config: EvalConfig,
  records: ReadonlyArray<RecognitionRunRecord>,
  options: RecognitionRunEvaluationOptions,
): RecognitionRunEvaluationReport {
  const pointsAreNormalized = options.pointsAreNormalized ?? true;
  const maxMatchDistancePx = options.maxMatchDistancePx ?? 80;

  const frames: RecognitionRunFrameResult[] = [];

  for (const video of config.videos) {
    for (const frame of video.frames) {
      const record = records.find(
        (item) =>
          item.videoName === video.name && Math.abs(item.time - frame.time) < 0.01,
      );

      if (!record) {
        frames.push({
          videoName: video.name,
          time: frame.time,
          expectedPeople: frame.expectedPeople,
          status: "missing_run",
          failureReason: "missing_run",
          rawDetected: 0,
          accepted: 0,
          degraded: 0,
          rejected: 0,
          manualAdjusted: false,
          metrics: null,
        });
        continue;
      }

      const expectedPoints = frame.annotations.map((annotation) =>
        scalePoint(annotation, options.videoWidth, options.videoHeight),
      );
      const aiPoints = (record.aiImagePoints ?? []).map((point) =>
        pointsAreNormalized
          ? scalePoint(point, options.videoWidth, options.videoHeight)
          : point,
      );
      const confirmedPoints = record.confirmedImagePoints?.map((point) =>
        pointsAreNormalized
          ? scalePoint(point, options.videoWidth, options.videoHeight)
          : point,
      );

      const failed = Boolean(record.failureReason);
      const metrics = failed
        ? null
        : evaluateSingleFrame({
            frameId: `${video.name}@${frame.time}s`,
            expectedImagePoints: expectedPoints,
            aiImagePoints: aiPoints,
            confirmedImagePoints: confirmedPoints,
            maxMatchDistancePx,
          });

      frames.push({
        videoName: video.name,
        time: frame.time,
        expectedPeople: frame.expectedPeople,
        status: failed ? "failed" : "evaluated",
        failureReason: record.failureReason,
        rawDetected: record.rawDetected,
        accepted: record.accepted,
        degraded: record.degraded,
        rejected: sumRejected(record.rejected),
        manualAdjusted: record.manualAdjusted === true,
        metrics,
      });
    }
  }

  return {
    frames,
    summary: summarizeRecognitionRunFrames(frames),
  };
}

function summarizeRecognitionRunFrames(
  frames: ReadonlyArray<RecognitionRunFrameResult>,
): RecognitionRunEvaluationSummary {
  const evaluated = frames.filter((frame) => frame.status === "evaluated");
  const pixelErrors = evaluated
    .map((frame) => frame.metrics?.averagePixelError)
    .filter((value): value is number => value !== null && value !== undefined);
  const confirmedErrors = evaluated
    .map((frame) => frame.metrics?.averageConfirmedPixelError)
    .filter((value): value is number => value !== null && value !== undefined);

  return {
    totalFrames: frames.length,
    evaluatedFrames: evaluated.length,
    missingFrames: frames.filter((frame) => frame.status === "missing_run").length,
    failedFrames: frames.filter((frame) => frame.status === "failed").length,
    rawDetected: frames.reduce((sum, frame) => sum + frame.rawDetected, 0),
    accepted: frames.reduce((sum, frame) => sum + frame.accepted, 0),
    degraded: frames.reduce((sum, frame) => sum + frame.degraded, 0),
    rejected: frames.reduce((sum, frame) => sum + frame.rejected, 0),
    manualAdjusted: frames.filter((frame) => frame.manualAdjusted).length,
    averageRecall: average(evaluated.map((frame) => frame.metrics?.recall ?? 0)),
    averagePrecision: average(
      evaluated.map((frame) => frame.metrics?.precision ?? 0),
    ),
    averagePixelError: averageNullable(pixelErrors),
    averageConfirmedPixelError: averageNullable(confirmedErrors),
  };
}

function scalePoint(
  point: Point2D,
  videoWidth: number,
  videoHeight: number,
): Point2D {
  return {
    x: point.x * videoWidth,
    y: point.y * videoHeight,
  };
}

function sumRejected(
  rejected: ReadonlyArray<RecognitionRunRejectedItem> | undefined,
): number {
  return (rejected ?? []).reduce((sum, item) => sum + (item.count ?? 1), 0);
}

function average(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function averageNullable(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  return average(values);
}
