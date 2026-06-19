export interface RecognitionEvalPoint {
  x: number;
  y: number;
}

export interface RecognitionEvalSampleInput {
  sampleId: string;
  videoId: string;
  timestampSec: number;
  expectedImagePoints: RecognitionEvalPoint[];
  aiImagePoints: RecognitionEvalPoint[];
  confirmedImagePoints?: RecognitionEvalPoint[];
  maxMatchDistancePx?: number;
}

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

export interface RecognitionEvalSetMetrics {
  sampleCount: number;
  averageRecall: number;
  averagePixelError: number | null;
  averageConfirmedPixelError: number | null;
  samples: RecognitionEvalSampleMetrics[];
}

const DEFAULT_MAX_MATCH_DISTANCE_PX = 80;

export function evaluateRecognitionSample(
  input: RecognitionEvalSampleInput,
): RecognitionEvalSampleMetrics {
  const maxDistance = input.maxMatchDistancePx ?? DEFAULT_MAX_MATCH_DISTANCE_PX;
  const aiMatches = greedyMatchPoints(
    input.expectedImagePoints,
    input.aiImagePoints,
    maxDistance,
  );
  const confirmedMatches = input.confirmedImagePoints
    ? greedyMatchPoints(input.expectedImagePoints, input.confirmedImagePoints, maxDistance)
    : [];

  return {
    sampleId: input.sampleId,
    videoId: input.videoId,
    timestampSec: input.timestampSec,
    expectedCount: input.expectedImagePoints.length,
    predictedCount: input.aiImagePoints.length,
    matchedCount: aiMatches.length,
    recall:
      input.expectedImagePoints.length > 0
        ? aiMatches.length / input.expectedImagePoints.length
        : 0,
    averagePixelError: averageDistance(aiMatches),
    averageConfirmedPixelError: input.confirmedImagePoints
      ? averageDistance(confirmedMatches)
      : null,
  };
}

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

interface PointMatch {
  expectedIndex: number;
  predictedIndex: number;
  distance: number;
}

function greedyMatchPoints(
  expected: RecognitionEvalPoint[],
  predicted: RecognitionEvalPoint[],
  maxDistance: number,
): PointMatch[] {
  const pairs: PointMatch[] = [];
  for (let e = 0; e < expected.length; e++) {
    for (let p = 0; p < predicted.length; p++) {
      const distance = pointDistance(expected[e], predicted[p]);
      if (distance <= maxDistance) {
        pairs.push({ expectedIndex: e, predictedIndex: p, distance });
      }
    }
  }

  pairs.sort((a, b) => a.distance - b.distance);

  const usedExpected = new Set<number>();
  const usedPredicted = new Set<number>();
  const matches: PointMatch[] = [];

  for (const pair of pairs) {
    if (
      usedExpected.has(pair.expectedIndex) ||
      usedPredicted.has(pair.predictedIndex)
    ) {
      continue;
    }
    usedExpected.add(pair.expectedIndex);
    usedPredicted.add(pair.predictedIndex);
    matches.push(pair);
  }

  return matches;
}

function pointDistance(a: RecognitionEvalPoint, b: RecognitionEvalPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function averageDistance(matches: PointMatch[]): number | null {
  return averageNumber(matches.map((m) => m.distance));
}

function averageNullable(values: Array<number | null>): number | null {
  return averageNumber(values.filter((v): v is number => v !== null));
}

function averageNumber(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
