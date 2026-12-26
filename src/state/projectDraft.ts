import { isDefaultProjectTitle } from "../services/projectIdentity";
import { hasWatchableVideo } from "../utils/addFormation";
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
 * 选好真实视频就要能从作品库重新打开。scanned 只表示找完人了，不用它判断有没有草稿。
 * 没选视频、或只有检测用的 mock 地址，仍等到用户实际编辑过再入库。
 */
export function hasProjectContent(state: ChoreographyState): boolean {
  const title = state.choreography.title?.trim() ?? "";
  const hasCustomTitle = title.length > 0 && !isDefaultProjectTitle(title);
  return Boolean(
    state.choreography.formations.length ||
    state.analysisPreview ||
    state.autoAnalysis ||
    state.calibration ||
    hasWatchableVideo(state.videoInfo?.uri) ||
    state.unfinishedNaming ||
    hasCustomTitle,
  );
}
