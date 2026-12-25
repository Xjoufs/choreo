import type { Formation } from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  FormationTransition,
} from "../types/nativePose";
import type { ReplacedWork, ReviewSource } from "../types/project";

export interface FormationEditSnapshot {
  previewOnly?: boolean;
  formations: Formation[];
  selectedFormationId: string | null;
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: ReviewSource;
  formationTransitions: FormationTransition[];
  replacedWork?: ReplacedWork | null;
}

export interface FormationEditStateSlice {
  choreography: {
    formations: Formation[];
  };
  selectedFormationId: string | null;
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: ReviewSource;
  formationTransitions: FormationTransition[];
  replacedWork?: ReplacedWork | null;
}

export function takeFormationEditSnapshot(
  state: FormationEditStateSlice,
): FormationEditSnapshot {
  return {
    formations: state.choreography.formations,
    selectedFormationId: state.selectedFormationId,
    autoAnalysis: state.autoAnalysis,
    analysisPreview: state.analysisPreview,
    reviewSource: state.reviewSource,
    formationTransitions: state.formationTransitions,
    replacedWork: state.replacedWork,
  };
}

/**
 * 撤销 / 重做一步以后，编辑页要说什么、停在哪：这一步让哪些队形没了（removed）、哪些回来了（restored），
 * 做完停在哪个队形（landing，从 snapshot 里取，所以时间是恢复后的）。
 *
 * 停在哪：撤销回到做那一步时所在的队形，快照里记着，改回去的东西就在眼前。
 * 重做不能照快照：它记的是「按下撤销那一刻选中的队形」，和这一步没有关系；在检查页撤销过的步骤里它一直是队形 1，
 * 用户在队形 5 点重做会被甩到队形 1（2026-12-23 盲审 3.3）。重做按当初那一步的样子来：
 * 加回来一个队形就打开它（和「添加」一样）；别的情况留在眼前的队形；眼前的队形没了，
 * 去时间上挨着它的后一个、没有就前一个（和编辑页删除队形后停的位置是同一条）。
 */
export function formationHistoryStep(
  direction: "undo" | "redo",
  before: readonly Formation[],
  snapshot: FormationEditSnapshot,
  viewingId: string | null | undefined,
): { removed: Formation[]; restored: Formation[]; changed: Formation[]; landing: Formation | undefined } {
  const byTime = (a: Formation, b: Formation) => a.videoTime - b.videoTime;
  const find = (list: readonly Formation[], id: string | null | undefined) =>
    list.find((formation) => formation.formationId === id);
  const after = [...snapshot.formations].sort(byTime);
  const removed = [...before].sort(byTime).filter((formation) => !find(after, formation.formationId));
  const restored = after.filter((formation) => !find(before, formation.formationId));
  // reducer 只换掉动过的队形，没动的还是同一个对象。
  const changed = after.filter((formation) => {
    const old = find(before, formation.formationId);
    return old !== undefined && old !== formation;
  });
  const viewing = find(before, viewingId);
  const owner = direction === "undo"
    ? find(after, snapshot.selectedFormationId)
    : restored.length === 1 && removed.length === 0 ? restored[0] : undefined;
  // 队形没有增减、只是改了内容：一定停在改到的队形上。重做过的步骤再撤销时，快照里记的是按「重做」那一刻的选中，不一定是它。
  const edited = removed.length + restored.length === 0 ? changed : [];
  return {
    removed,
    restored,
    changed,
    landing:
      find(edited, owner?.formationId) ??
      find(edited, viewingId) ??
      edited[0] ??
      owner ??
      find(after, viewingId) ??
      (viewing && after.find((formation) => formation.videoTime >= viewing.videoTime)) ??
      after[after.length - 1],
  };
}

/** 撤销 / 重做只动了一个队形时，动的是它的哪一样。改时间时自动起的名字会跟着变，所以先看时间。 */
type FormationChangePart = "time" | "name" | "places" | "look";
export function formationChangePart(before: Formation, after: Formation): FormationChangePart {
  if (before.videoTime !== after.videoTime || before.startTime !== after.startTime || before.endTime !== after.endTime) return "time";
  if (before.dancers === after.dancers) return "name";
  const samePlaces = before.dancers.length === after.dancers.length && before.dancers.every((dancer, index) => {
    const other = after.dancers[index];
    return dancer.id === other.id && dancer.x === other.x && dancer.y === other.y;
  });
  return samePlaces ? "look" : "places";
}

export function applyFormationEditSnapshot<T extends FormationEditStateSlice>(
  state: T,
  snapshot: FormationEditSnapshot,
): T {
  return {
    ...state,
    choreography: {
      ...state.choreography,
      formations: snapshot.formations,
    },
    selectedFormationId: snapshot.selectedFormationId,
    autoAnalysis: snapshot.autoAnalysis,
    analysisPreview: snapshot.analysisPreview ?? null,
    reviewSource: snapshot.reviewSource ?? "current",
    formationTransitions: snapshot.formationTransitions,
    replacedWork: snapshot.replacedWork ?? null,
  };
}
