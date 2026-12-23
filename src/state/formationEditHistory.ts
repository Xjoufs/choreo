import type { Formation } from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  FormationTransition,
} from "../types/nativePose";
import type { ReviewSource } from "../types/project";

export interface FormationEditSnapshot {
  previewOnly?: boolean;
  formations: Formation[];
  selectedFormationId: string | null;
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: ReviewSource;
  formationTransitions: FormationTransition[];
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
  };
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
  };
}
