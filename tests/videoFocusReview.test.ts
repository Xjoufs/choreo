import {
  mergeFocusReviewIntervals,
  resolveFocusReviewAt,
} from "../src/features/videoFocus/review";
import { canExportFocusJob } from "../src/features/videoFocus/jobState";
import type { FocusReviewInterval } from "../src/features/videoFocus/types";

const intervals: FocusReviewInterval[] = [
  {
    id: "later",
    startMs: 1250,
    endMs: 1400,
    reason: "target_lost",
    resolved: true,
    mandatory: false,
  },
  {
    id: "earlier",
    startMs: 1000,
    endMs: 1200,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
  },
];
const originalOrder = intervals.map((interval) => interval.id).join(",");
const merged = mergeFocusReviewIntervals(intervals, 100);

if (intervals.map((interval) => interval.id).join(",") !== originalOrder) {
  throw new Error("review merging must not mutate input order");
}
if (merged.length !== 1 || merged[0].startMs !== 1000 || merged[0].endMs !== 1400) {
  throw new Error("nearby equal-reason intervals must merge");
}
if (!merged[0].mandatory || merged[0].resolved) {
  throw new Error("merged reviews must OR mandatory and require every member resolved");
}

const justOverGap = mergeFocusReviewIntervals([
  {
    id: "before-gap",
    startMs: 2000,
    endMs: 2200,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
  },
  {
    id: "after-gap",
    startMs: 2301,
    endMs: 2400,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
  },
], 100);
if (justOverGap.length !== 2) {
  throw new Error("same-reason intervals just over one sample gap must not merge");
}

const fullyResolved = mergeFocusReviewIntervals([
  {
    id: "resolved-a",
    startMs: 3000,
    endMs: 3100,
    reason: "identity_uncertain",
    resolved: true,
    mandatory: false,
  },
  {
    id: "resolved-b",
    startMs: 3200,
    endMs: 3300,
    reason: "identity_uncertain",
    resolved: true,
    mandatory: true,
  },
], 100);
if (fullyResolved.length !== 1 || !fullyResolved[0].resolved || !fullyResolved[0].mandatory) {
  throw new Error("a merged interval resolves only when every member was already resolved");
}

const separateReasons = mergeFocusReviewIntervals([
  {
    id: "identity",
    startMs: 2000,
    endMs: 2200,
    reason: "identity_uncertain",
    resolved: false,
    mandatory: true,
  },
  {
    id: "privacy",
    startMs: 2100,
    endMs: 2300,
    reason: "face_track_gap",
    resolved: false,
    mandatory: true,
  },
], 100);
if (separateReasons.length !== 2) {
  throw new Error("overlapping reviews with different reasons must remain separate");
}

const correctionReviews: FocusReviewInterval[] = [
  {
    id: "lost",
    startMs: 1000,
    endMs: 1400,
    reason: "target_lost",
    resolved: false,
    mandatory: true,
  },
  {
    id: "identity",
    startMs: 1200,
    endMs: 1500,
    reason: "identity_uncertain",
    resolved: false,
    mandatory: true,
  },
  {
    id: "face-gap",
    startMs: 1250,
    endMs: 1350,
    reason: "face_track_gap",
    resolved: false,
    mandatory: true,
  },
  {
    id: "target-face",
    startMs: 1250,
    endMs: 1350,
    reason: "target_face_uncertain",
    resolved: false,
    mandatory: true,
  },
];
const resolved = resolveFocusReviewAt(correctionReviews, 1300);
if (!resolved[0].resolved || !resolved[1].resolved) {
  throw new Error("correction time inside identity reviews must resolve them");
}
if (resolved[2].resolved || resolved[3].resolved) {
  throw new Error("target correction must not resolve privacy reviews");
}
if (correctionReviews.some((interval) => interval.resolved)) {
  throw new Error("review resolution must not mutate input intervals");
}

const outside = resolveFocusReviewAt(correctionReviews, 1600);
if (outside.some((interval) => interval.resolved)) {
  throw new Error("correction outside a review must not silently resolve it");
}

const blocked = canExportFocusJob({
  status: "readyToExport",
  reviewIntervals: resolved,
});
if (blocked) {
  throw new Error("an unrelated unresolved mandatory privacy review must block export");
}
