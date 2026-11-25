import type { ChoreographyState } from "./ChoreographyContext";

/** Only saved content participates: selection and playback are not edits. */
export function projectDraftFingerprint(state: ChoreographyState): string {
  const { choreography } = state;
  return JSON.stringify({
    title: choreography.title,
    formations: choreography.formations,
    formationMarkers: choreography.formationMarkers,
    video: state.videoInfo ?? state.videoMetadata ?? null,
    calibration: state.calibration,
    autoAnalysis: state.autoAnalysis,
    analysisPreview: state.analysisPreview,
    formationTransitions: state.formationTransitions,
  });
}

export function hasUnsavedProjectChanges(state: ChoreographyState): boolean {
  if (state.savedDraftFingerprint === null) return true;
  if (state.savedDraftFingerprint != null) {
    return projectDraftFingerprint(state) !== state.savedDraftFingerprint;
  }
  return hasProjectContent(state);
}

/** 有没有值得存的东西：空白新项目不自动存，免得作品库里堆满空项目。 */
export function hasProjectContent(state: ChoreographyState): boolean {
  return Boolean(state.choreography.formations.length ||
    state.choreography.formationMarkers.length || state.videoInfo || state.videoMetadata ||
    state.autoAnalysis || state.analysisPreview || state.calibration);
}
