import type { Formation } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type {
  AutoFormationAnalysisRun,
  FormationTransition,
} from "../types/nativePose";

export interface FormationEditSnapshot {
  previewOnly?: boolean;
  formations: Formation[];
  formationMarkers: FormationMarker[];
  selectedFormationId: string | null;
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: "current" | "preview";
  formationTransitions: FormationTransition[];
}

export interface FormationEditStateSlice {
  choreography: {
    formations: Formation[];
    formationMarkers: FormationMarker[];
  };
  selectedFormationId: string | null;
  autoAnalysis: AutoFormationAnalysisRun | null;
  analysisPreview?: AutoFormationAnalysisRun | null;
  reviewSource?: "current" | "preview";
  formationTransitions: FormationTransition[];
}

export function takeFormationEditSnapshot(
  state: FormationEditStateSlice,
): FormationEditSnapshot {
  return {
    formations: state.choreography.formations,
    formationMarkers: state.choreography.formationMarkers,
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
      formationMarkers: snapshot.formationMarkers,
    },
    selectedFormationId: snapshot.selectedFormationId,
    autoAnalysis: snapshot.autoAnalysis,
    analysisPreview: snapshot.analysisPreview ?? null,
    reviewSource: snapshot.reviewSource ?? "current",
    formationTransitions: snapshot.formationTransitions,
  };
}
