import {
  applyFormationEditSnapshot,
  type FormationEditStateSlice,
  formationChangePart,
  formationHistoryStep,
  takeFormationEditSnapshot,
} from "../src/state/formationEditHistory";
import type { Formation } from "../src/types/formation";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const manualFormation: Formation = {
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
  },
  selectedFormationId: "manual-1",
  autoAnalysis: null,
  formationTransitions: [],
};
const snapshot = takeFormationEditSnapshot(before);
const current: FormationEditStateSlice = {
    choreography: { formations: [] },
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
assertEqual(restored.selectedFormationId, "manual-1", "undo restores selection");
assertEqual(restored.formationTransitions.length, 0, "undo restores transitions");
assertEqual(restored.autoAnalysis, null, "undo restores analysis metadata");

// 撤销 / 重做一步后停在哪、哪些队形没了或回来了（2026-12-23 盲审 3.3）。
const at = (formationId: string, videoTime: number) => ({ ...manualFormation, formationId, videoTime });
const [a, b, c, d] = [at("a", 0), at("b", 10), at("c", 20), at("d", 30)];
const shot = (formations: typeof a[], selectedFormationId: string | null) =>
  ({ formations, selectedFormationId, autoAnalysis: null, formationTransitions: [] });
const ids = (list: { formationId: string }[]) => list.map((item) => item.formationId).join(",");

// 重做：快照里记的选中（a）是按下撤销那一刻的，不作数；眼前的队形还在就留着。
const redoOther = formationHistoryStep("redo", [a, b, c, d], shot([a, b, d], "a"), "b");
assertEqual(redoOther.landing?.formationId, "b", "redo stays on the formation in view");
assertEqual(ids(redoOther.removed), "c", "redo reports the formation it removed");
assertEqual(ids(redoOther.restored), "", "nothing came back");
// 眼前的队形没了：时间上挨着它的后一个，没有就前一个。
assertEqual(formationHistoryStep("redo", [a, b, c, d], shot([a, b, d], "a"), "c").landing?.formationId, "d", "next in time when the one in view is gone");
assertEqual(formationHistoryStep("redo", [a, b, c, d], shot([a, b, c], "a"), "d").landing?.formationId, "c", "previous when nothing follows");
// 撤销：回到做那一步时所在的队形；快照里的选中已经不在了（或没记）就留在眼前，不去队形 1。
const undoDelete = formationHistoryStep("undo", [a, b, d], shot([d, c, b, a], "c"), "d");
assertEqual(undoDelete.landing?.formationId, "c", "undo returns to where the step was made");
assertEqual(ids(undoDelete.restored), "c", "undo reports the formation it brought back");
assertEqual(formationHistoryStep("undo", [a, b, c], shot([a, b, c], "gone"), "b").landing?.formationId, "b", "a stale selection never sends the user to formation 1");
assertEqual(formationHistoryStep("undo", [a, b, c], shot([a, b, c], null), "c").landing?.formationId, "c", "no recorded selection: stay");
assertEqual(formationHistoryStep("redo", [a], shot([], null), "a").landing, undefined, "nothing left to land on");
// 重做把一个队形加回来：打开它，和当初「添加」一样；一步里换了好几个就不猜，留在眼前。
assertEqual(formationHistoryStep("redo", [a, b, d], shot([a, b, c, d], "a"), "d").landing?.formationId, "c", "redo opens the formation it brought back");
const rebuilt = formationHistoryStep("redo", [a, b, c, d], shot([a, b, at("x", 21), at("y", 33)], "a"), "b");
assertEqual(rebuilt.landing?.formationId, "b", "several changed at once: stay");
assertEqual(`${ids(rebuilt.removed)}|${ids(rebuilt.restored)}`, "c,d|x,y", "reports both sides, in time order");

// 只改了内容（盲审第八轮 3.3）：说得出是哪几个队形，停在改到的那个上。没动的队形是同一个对象。
const moved = { ...c, dancers: [{ id: 1, name: "1", x: 10, y: 10 }] };
const undoMove = formationHistoryStep("undo", [a, b, moved], shot([a, b, c], "c"), "b");
assertEqual(`${ids(undoMove.changed)}|${undoMove.landing?.formationId}`, "c|c", "undo opens the formation it changed");
assertEqual(formationHistoryStep("redo", [a, b, c], shot([a, b, moved], "a"), "b").landing?.formationId, "c", "redo opens the formation it changed");
assertEqual(formationHistoryStep("undo", [a, b, moved], shot([a, b, c], "a"), "c").landing?.formationId, "c", "undoing a redone step stays on what it changed");
assertEqual(formationChangePart(c, moved), "places", "positions");
assertEqual(formationChangePart(moved, { ...moved, dancers: [{ ...moved.dancers[0], color: "#EB5757" }] }), "look", "colour only");
assertEqual(formationChangePart(c, { ...c, name: "x" }), "name", "name");
assertEqual(formationChangePart(c, { ...c, name: "x", endTime: 25 }), "time", "time, even when the automatic name follows");
