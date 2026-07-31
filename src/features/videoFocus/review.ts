import type {
  FocusReviewInterval,
  FocusReviewReason,
} from "./types";

const identityReviewReasons = new Set<FocusReviewReason>([
  "target_lost",
  "identity_uncertain",
]);

export function mergeFocusReviewIntervals(
  intervals: readonly FocusReviewInterval[],
  sampleIntervalMs: number,
): FocusReviewInterval[] {
  const maximumGapMs = Number.isFinite(sampleIntervalMs)
    ? Math.max(0, sampleIntervalMs)
    : 0;
  const grouped = new Map<FocusReviewReason, FocusReviewInterval[]>();

  for (const interval of intervals) {
    const group = grouped.get(interval.reason) ?? [];
    group.push({ ...interval });
    grouped.set(interval.reason, group);
  }

  const merged: FocusReviewInterval[] = [];
  for (const group of grouped.values()) {
    group.sort(byTimeline);
    for (const interval of group) {
      const current = merged[merged.length - 1];
      if (
        current?.reason === interval.reason &&
        interval.startMs - current.endMs <= maximumGapMs
      ) {
        merged[merged.length - 1] = {
          ...current,
          endMs: Math.max(current.endMs, interval.endMs),
          mandatory: current.mandatory || interval.mandatory,
          resolved: current.resolved && interval.resolved,
        };
      } else {
        merged.push(interval);
      }
    }
  }

  return merged.sort(byTimeline);
}

export function resolveFocusReviewAt(
  intervals: readonly FocusReviewInterval[],
  timeMs: number,
): FocusReviewInterval[] {
  return intervals.map((interval) => ({
    ...interval,
    resolved:
      interval.resolved ||
      (Number.isFinite(timeMs) &&
        identityReviewReasons.has(interval.reason) &&
        timeMs >= interval.startMs &&
        timeMs <= interval.endMs),
  }));
}

function byTimeline(a: FocusReviewInterval, b: FocusReviewInterval): number {
  return a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id);
}
