import {
  applyFormationEditSnapshot,
  confirmationStep,
  type FormationEditSnapshot,
  type FormationEditStateSlice,
  formationChangePart,
  formationHistoryStep,
  onlyConfirmedSince,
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
const shot = (formations: Formation[], selectedFormationId: string | null): FormationEditSnapshot =>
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

// 哪几步只是在检查页点「正确」（盲审第九轮 3.9）：站位、时间、名字、编号、增删都没变，只有待确认的那几项变了。
const doubtful: Formation = { ...at("q", 40), needsReview: true, reviewReasons: ["shape_low_confidence"] as unknown as Formation["reviewReasons"],
  dancers: [{ id: 1, name: "1", x: 30, y: 40, depthUncertain: true }, { id: 2, name: "2", x: 60, y: 40 }] };
const settled: Formation = { ...doubtful, needsReview: false, reviewReasons: undefined, confirmed: true,
  dancers: [{ id: 1, name: "1", x: 30, y: 40 }, doubtful.dancers[1]] };
const open = { ...current.formationTransitions[0], needsReview: true };
const closed = { ...open, needsReview: false };
const step = (formations: Formation[], formationTransitions = [open], extra: Partial<ReturnType<typeof shot>> = {}) => ({ ...shot(formations, "a"), formationTransitions, ...extra });
const said = (result: ReturnType<typeof confirmationStep>) => result && `${ids(result.formations)}|${result.transitions.map((item) => item.transitionId).join(",")}`;

assertEqual(said(confirmationStep(step([a, doubtful]), step([a, settled]))), "q|", "marking a formation correct is a confirmation, its orange rings included");
assertEqual(said(confirmationStep(step([a, doubtful]), step([a, doubtful], [closed]))), "|auto-transition", "marking a transition correct is one");
assertEqual(said(confirmationStep(step([a, doubtful]), { ...step([a, settled]), selectedFormationId: "q" })), "q|", "which formation was selected does not matter");
for (const [what, after] of [
  ["a move", { ...settled, dancers: [{ ...settled.dancers[0], x: 31 }, settled.dancers[1]] }],
  ["a new time", { ...settled, videoTime: 41 }],
  ["a new name", { ...settled, name: "副歌" }],
  ["a new number", { ...settled, dancers: [{ ...settled.dancers[0], id: 7 }, settled.dancers[1]] }],
  ["one dancer less", { ...settled, dancers: settled.dancers.slice(1) }],
] as [string, Formation][]) assertEqual(confirmationStep(step([a, doubtful]), step([a, after])), null, `${what} is a real change even when it settles the formation too`);
assertEqual(confirmationStep(step([a, doubtful]), step([doubtful])), null, "a deleted formation is a real change");
assertEqual(confirmationStep(step([a, doubtful]), step([a, doubtful], [{ ...closed, endTime: 2 }])), null, "a retimed transition is a real change");

// 识别结果那两份也一样看：作品里没变、结果换了一批，不算确认。
const run = (formations: Formation[], frames: unknown[]) => ({ frames, segments: [], formations, formationTransitions: [] }) as unknown as NonNullable<FormationEditStateSlice["autoAnalysis"]>;
const frames: unknown[] = [];
assertEqual(said(confirmationStep(step([a], [], { analysisPreview: run([doubtful], frames) }), step([a], [], { analysisPreview: run([settled], frames) }))), "q|", "confirmed in a result that has not been adopted yet");
assertEqual(confirmationStep(step([a], [], { analysisPreview: run([doubtful], frames) }), step([a], [], { analysisPreview: run([settled], []) })), null, "another recognition run is a real change");

// 一连几步：全是确认才算；一步都没有也算。
const [s0, s1, s2, s3] = [step([a, doubtful]), step([moved, doubtful]), step([moved, settled]), step([moved, settled], [closed])];
assertEqual(onlyConfirmedSince([s0, s1, s2], 1, s3), true, "two confirmations after the drag");
assertEqual(onlyConfirmedSince([s0, s1, s2], 0, s3), false, "the drag itself is not one");
assertEqual(onlyConfirmedSince([s0], 1, s1), true, "nothing happened since");
