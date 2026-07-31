import {
  applyFormationEditSnapshot,
  type FormationEditStateSlice,
  takeFormationEditSnapshot,
} from "../src/state/formationEditHistory";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const manualFormation = {
  formationId: "manual-1",
  name: "Manual",
  videoTime: 0,
  dancers: [],
  isAIGenerated: false,
  isManuallyEdited: true,
};
const before: FormationEditStateSlice = {
  choreography: {
    formations: [manualFormation],
    formationMarkers: [{ markerId: "manual-marker", time: 0, label: "M", status: "done" as const, expectedPeople: 1 }],
  },
  selectedFormationId: "manual-1",
  autoAnalysis: null,
  formationTransitions: [],
};
const snapshot = takeFormationEditSnapshot(before);
const current: FormationEditStateSlice = {
    choreography: { formations: [], formationMarkers: [] },
    selectedFormationId: "auto-1",
    autoAnalysis: null,
    formationTransitions: [{
      transitionId: "auto-transition",
      fromFormationId: "auto-1",
      toFormationId: "auto-2",
      startTime: 0,
      endTime: 1,
      duration: 1,
      confidence: 0.9,
    }],
};
const restored = applyFormationEditSnapshot(current, snapshot);

assertEqual(restored.choreography.formations[0].formationId, "manual-1", "undo restores formations");
assertEqual(restored.choreography.formationMarkers[0].markerId, "manual-marker", "undo restores markers");
assertEqual(restored.selectedFormationId, "manual-1", "undo restores selection");
assertEqual(restored.formationTransitions.length, 0, "undo restores transitions");
assertEqual(restored.autoAnalysis, null, "undo restores analysis metadata");
