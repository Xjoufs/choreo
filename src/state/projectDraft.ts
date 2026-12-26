import { DEFAULT_PROJECT_TITLE } from "../services/projectIdentity";
import type { ChoreographyState } from "./ChoreographyContext";

/**
 * Legacy structural fingerprint retained for callers outside the reducer (e.g. app/index.tsx)
 * and fallback compatibility with partial test states that omit revision counters.
 */
export function projectDraftFingerprint(state: ChoreographyState): string {
  const { choreography } = state;
  return JSON.stringify({
    title: choreography.title,
    formations: choreography.formations,
    video: state.videoInfo ?? state.videoMetadata ?? null,
    calibration: state.calibration,
    autoAnalysis: state.autoAnalysis,
    analysisPreview: state.analysisPreview,
    formationTransitions: state.formationTransitions,
    unfinishedNaming: state.unfinishedNaming ?? null,
  });
}

export function hasUnsavedProjectChanges(state: ChoreographyState): boolean {
  if (typeof state.revision === "number") {
    if (state.savedRevision === null) return true;
    if (typeof state.savedRevision === "number") {
      return state.revision !== state.savedRevision;
    }
  }
  if (state.savedDraftFingerprint === null) return true;
  if (state.savedDraftFingerprint != null) {
    return projectDraftFingerprint(state) !== state.savedDraftFingerprint;
  }
  return hasProjectContent(state);
}

/**
 * Compare whether two states still represent the same draft revision without stringifying.
 * Falls back to fingerprint comparison only for synthetic test states missing `revision`.
 */
export function isSameDraftRevision(
  baseline: ChoreographyState,
  current: ChoreographyState,
  expectedProjectId: string = baseline.projectId,
  fallbackFingerprint?: string,
): boolean {
  if (current.projectId !== expectedProjectId || current.sourceRevision !== baseline.sourceRevision) {
    return false;
  }
  if (typeof baseline.revision === "number" && typeof current.revision === "number") {
    return current.revision === baseline.revision;
  }
  if (fallbackFingerprint !== undefined) {
    return projectDraftFingerprint(current) === fallbackFingerprint;
  }
  return projectDraftFingerprint(current) === projectDraftFingerprint(baseline);
}

/**
 * 有没有值得存的东西：只有「没有队形、没有分析预览、没有校准、没改过名」的纯空项目在退出时不入库。
 * 视频逐帧找完人以后就不算空了（主人 2026-12-25）：那是等了几分钟换来的，退出再回来要能接着填人数和点名。
 */
export function hasProjectContent(state: ChoreographyState): boolean {
  const title = state.choreography.title?.trim() ?? "";
  const hasCustomTitle = title.length > 0 && title !== DEFAULT_PROJECT_TITLE;
  return Boolean(
    state.choreography.formations.length ||
    state.analysisPreview ||
    state.autoAnalysis ||
    state.calibration ||
    state.videoInfo?.scanned ||
    state.unfinishedNaming ||
    hasCustomTitle,
  );
}
