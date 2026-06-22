import {
  createDraftFormationFromMarker,
  createFormationMarker,
  getMarkerTimeFromClientX,
  getMarkerTimeFromLocation,
  getFormationMarkerStats,
  getNextReviewMarker,
  hasNearbyMarker,
  markerCandidatesToFormationDancers,
} from "../src/utils/formationMarkers";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const marker = createFormationMarker({
  time: 12.345,
  expectedPeople: 5,
  index: 2,
});

assertEqual(marker.time, 12.35, "rounded marker time");
assertEqual(marker.label, "F2", "marker label");
assertEqual(marker.status, "new", "marker status");
assertEqual(marker.expectedPeople, 5, "expected people");

assertEqual(getMarkerTimeFromLocation(50, 200, 120), 30, "time from location");
assertEqual(getMarkerTimeFromLocation(-5, 200, 120), 0, "clamped left");
assertEqual(getMarkerTimeFromLocation(300, 200, 120), 120, "clamped right");
assertEqual(
  getMarkerTimeFromClientX(180, { left: 80, width: 200 }, 120),
  60,
  "time from client x",
);

assertEqual(
  hasNearbyMarker([{ ...marker, time: 10 }], 10.2, 0.5),
  true,
  "nearby marker",
);
assertEqual(
  hasNearbyMarker([{ ...marker, time: 10 }], 11, 0.5),
  false,
  "not nearby marker",
);

const dancers = markerCandidatesToFormationDancers([
  { stagePoint: { x: 10.111, y: 90.222 }, source: "ankle_midpoint" },
  { stagePoint: { x: 20.555, y: 80.444 }, source: "bbox_bottom_center" },
]);
assertEqual(dancers[0].name, "1", "first dancer name");
assertEqual(dancers[0].x, 10.11, "rounded x");
assertEqual(dancers[1].y, 80.44, "rounded y");
assertEqual(dancers[0].depthLayer, "front", "front layer");
assertEqual(dancers[1].depthUncertain, true, "bbox depth uncertainty");

const draft = createDraftFormationFromMarker({
  markerId: "marker-a",
  label: "F1",
  time: 12,
  dancers,
});
assertEqual(draft.formationId, "form-marker-a", "draft formation id");
assertEqual(draft.isAIGenerated, true, "draft generated flag");

const stats = getFormationMarkerStats([
  { ...marker, markerId: "m1", status: "new" },
  { ...marker, markerId: "m2", time: 3, status: "draft", linkedFormationId: "f2" },
  { ...marker, markerId: "m3", time: 2, status: "done" },
  { ...marker, markerId: "m4", status: "error" },
]);
assertEqual(stats.total, 4, "marker total");
assertEqual(stats.pendingGeneration, 2, "pending generation");
assertEqual(stats.pendingReview, 1, "pending review");
assertEqual(stats.done, 1, "done count");
assertEqual(getNextReviewMarker([
  { ...marker, markerId: "m2", time: 3, status: "draft", linkedFormationId: "f2" },
  { ...marker, markerId: "m1", time: 1, status: "draft", linkedFormationId: "f1" },
])?.linkedFormationId, "f1", "next review marker by time");
