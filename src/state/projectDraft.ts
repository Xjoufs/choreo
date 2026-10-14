import type { ChoreographyState } from "./ChoreographyContext";

/** Only saved content participates: selection and playback are not edits. */
export function projectDraftFingerprint(state: ChoreographyState): string {
  const { choreography } = state;
  return JSON.stringify({
    title: choreography.title,
    bpm: choreography.bpm,
    timeSignature: choreography.timeSignature,
    beatMarkers: choreography.beatMarkers,
    formations: choreography.formations,
    formationMarkers: choreography.formationMarkers,
    video: state.videoInfo ?? state.videoMetadata ?? null,
    calibration: state.calibration,
    confirmedIds: state.confirmedIds,
    correctionPointsMap: state.correctionPointsMap,
    correctedPathsMap: state.correctedPathsMap,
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
  return Boolean(state.choreography.formations.length ||
    state.choreography.formationMarkers.length || state.videoInfo || state.videoMetadata ||
    state.autoAnalysis || state.analysisPreview || state.calibration ||
    Object.keys(state.correctionPointsMap).length || Object.keys(state.correctedPathsMap).length);
}
