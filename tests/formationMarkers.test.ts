import {
  createDraftFormationFromMarker,
  createFormationMarker,
  getMarkerTimeFromClientX,
  getMarkerTimeFromLocation,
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
  { stagePoint: { x: 10.111, y: 90.222 } },
  { stagePoint: { x: 20.555, y: 80.444 } },
]);
assertEqual(dancers[0].name, "1", "first dancer name");
assertEqual(dancers[0].x, 10.11, "rounded x");
assertEqual(dancers[1].y, 80.44, "rounded y");

const draft = createDraftFormationFromMarker({
  markerId: "marker-a",
  label: "F1",
  time: 12,
  dancers,
});
assertEqual(draft.formationId, "form-marker-a", "draft formation id");
assertEqual(draft.isAIGenerated, true, "draft generated flag");
