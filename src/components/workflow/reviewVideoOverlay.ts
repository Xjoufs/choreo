import type { FormationDancer } from "../../types/formation";
import type { NativePoseFrameDetection } from "../../types/nativePose";

export interface ReviewVideoLabel {
  dancerId: number;
  trackId: string;
  normalizedX: number;
  normalizedY: number;
  highlighted: boolean;
}

export function buildReviewVideoLabels(input: {
  frames: NativePoseFrameDetection[];
  dancers: FormationDancer[];
  currentTime: number;
  sampleFps: number;
  highlightedTrackIds?: string[];
  reviewTrackLabels?: ReadonlyMap<string, number>;
}): ReviewVideoLabel[] {
  if (!Number.isFinite(input.currentTime)) return [];
  if (!Number.isFinite(input.sampleFps) || input.sampleFps <= 0) return [];

  const frame = nearestFrame(input.frames, input.currentTime);
  if (!frame || Math.abs(frame.timestamp - input.currentTime) > 0.55 / input.sampleFps) {
    return [];
  }
  if (
    !Number.isFinite(frame.imageSize.width) ||
    !Number.isFinite(frame.imageSize.height) ||
    frame.imageSize.width <= 0 ||
    frame.imageSize.height <= 0
  ) {
    return [];
  }

  const dancerByTrack = new Map(
    input.dancers.flatMap((dancer) =>
      dancer.trackId ? [[dancer.trackId, dancer.id] as const] : [],
    ),
  );
  const highlightedTracks = new Set(input.highlightedTrackIds ?? []);
  const labels = frame.persons.flatMap((person): ReviewVideoLabel[] => {
    if (person.trackingState === "lost" ||
        !Number.isFinite(person.confidence) || person.confidence <= 0 ||
        !Number.isFinite(person.identityConfidence) || person.identityConfidence <= 0) return [];
    const dancerId = dancerByTrack.get(person.trackId) ??
      input.reviewTrackLabels?.get(person.trackId);
    if (dancerId === undefined) return [];

    const { x1, y1, x2, y2 } = person.bbox;
    if (![x1, y1, x2, y2].every(Number.isFinite)) return [];
    if (x1 < 0 || y1 < 0 || x2 > frame.imageSize.width || y2 > frame.imageSize.height) {
      return [];
    }
    if (x2 <= x1 || y2 <= y1) return [];

    return [{
      dancerId,
      trackId: person.trackId,
      normalizedX: ((x1 + x2) / 2) / frame.imageSize.width,
      normalizedY: y1 / frame.imageSize.height,
      highlighted: highlightedTracks.has(person.trackId),
    }];
  });

  return labels.sort((left, right) =>
    left.dancerId - right.dancerId || left.trackId.localeCompare(right.trackId),
  );
}

function nearestFrame(
  frames: NativePoseFrameDetection[],
  currentTime: number,
): NativePoseFrameDetection | null {
  let nearest: NativePoseFrameDetection | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    if (!Number.isFinite(frame.timestamp)) continue;
    const candidateDistance = Math.abs(frame.timestamp - currentTime);
    if (candidateDistance < distance) {
      nearest = frame;
      distance = candidateDistance;
    }
  }
  return nearest;
}
