import {
  evaluateFromConfig,
  evaluateSingleFrame,
  type EvalConfig,
  type EvalFrameConfig,
  type EvalVideoConfig,
  type EvaluationSetResult,
  type FrameAnnotation,
  type MatchDetail,
  type Point2D,
  type SingleFrameInput,
  type SingleFrameResult,
  type VideoEvalResult,
} from "../cv/recognitionEvaluation";

export {
  evaluateFromConfig,
  evaluateSingleFrame,
  type EvalConfig,
  type EvalFrameConfig,
  type EvalVideoConfig,
  type EvaluationSetResult,
  type FrameAnnotation,
  type MatchDetail,
  type Point2D,
  type SingleFrameInput,
  type SingleFrameResult,
  type VideoEvalResult,
};

/** @deprecated Use `Point2D` from `src/cv/recognitionEvaluation`. */
export type RecognitionEvalPoint = Point2D;

/** @deprecated Use `SingleFrameInput` from `src/cv/recognitionEvaluation`. */
export interface RecognitionEvalSampleInput {
  sampleId: string;
  videoId: string;
  timestampSec: number;
  expectedImagePoints: Point2D[];
  aiImagePoints: Point2D[];
  confirmedImagePoints?: Point2D[];
  maxMatchDistancePx?: number;
}

/** @deprecated Use `SingleFrameResult` from `src/cv/recognitionEvaluation`. */
export interface RecognitionEvalSampleMetrics {
  sampleId: string;
  videoId: string;
  timestampSec: number;
  expectedCount: number;
  predictedCount: number;
  matchedCount: number;
  recall: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
}

/** @deprecated Use `EvaluationSetResult` from `src/cv/recognitionEvaluation`. */
export interface RecognitionEvalSetMetrics {
  sampleCount: number;
  averageRecall: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
  samples: RecognitionEvalSampleMetrics[];
}

/** @deprecated Use `evaluateSingleFrame` from `src/cv/recognitionEvaluation`. */
export function evaluateRecognitionSample(
  input: RecognitionEvalSampleInput,
): RecognitionEvalSampleMetrics {
  const result = evaluateSingleFrame(input);
  return {
    sampleId: input.sampleId,
    videoId: input.videoId,
    timestampSec: input.timestampSec,
    expectedCount: result.expectedCount,
    predictedCount: result.predictedCount,
    matchedCount: result.matchedCount,
    recall: result.recall,
    averagePixelError: result.averagePixelError,
    averageConfirmedPixelError: result.averageConfirmedPixelError,
  };
}

/** @deprecated Use `evaluateFromConfig` or `evaluateSingleFrame`. */
export function evaluateRecognitionSet(
  samples: RecognitionEvalSampleInput[],
): RecognitionEvalSetMetrics {
  const metrics = samples.map(evaluateRecognitionSample);
  return {
    sampleCount: metrics.length,
    averageRecall: averageNumber(metrics.map((m) => m.recall)) ?? 0,
    averagePixelError: averageNullable(metrics.map((m) => m.averagePixelError)),
    averageConfirmedPixelError: averageNullable(
      metrics.map((m) => m.averageConfirmedPixelError),
    ),
    samples: metrics,
  };
}

function averageNullable(values: Array<number | null>): number | null {
  return averageNumber(values.filter((value): value is number => value !== null));
}

function averageNumber(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
