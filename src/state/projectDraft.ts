import { isDefaultProjectTitle } from "../services/projectIdentity";
import { isSafeProjectVideoMediaPath } from "../services/projectVideoReference";
import { hasWatchableVideo } from "../utils/addFormation";
import type { ProjectRestoreData } from "../types/project";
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
    reviewSource: state.reviewSource,
    replacedWork: state.replacedWork ?? null,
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
 * 导入 .dance 时只有待重新关联的视频描述，时长为 0 表示选片时还没量出来。
 * 空白作品、只有检测用的 mock 地址或损坏的视频描述都不单独入库。
 */
export function hasProjectContent(state: ChoreographyState | ProjectRestoreData): boolean {
  const title = ("choreography" in state ? state.choreography.title : state.project?.title)?.trim() ?? "";
  const formations = "choreography" in state ? state.choreography.formations : state.formations;
  const hasCustomTitle = title.length > 0 && !isDefaultProjectTitle(title);
  const video = state.videoMetadata;
  // 本机文件也可能在保存之后才丢失，存档里的 requiresRelink 还没来得及变。
  const awaitingRelink = !state.videoInfo && video &&
    (video.requiresRelink === true || state.videoError?.code === "VIDEO_MISSING") &&
    (video.mediaPath == null || (typeof video.mediaPath === "string" && isSafeProjectVideoMediaPath(video.mediaPath))) &&
    (video.uri == null || (typeof video.uri === "string" && hasWatchableVideo(video.uri.trim()))) &&
    Number.isFinite(video.duration) && video.duration >= 0 &&
    typeof video.format === "string" && video.format.trim().length > 0;
  return Boolean(
    formations.length ||
    state.replacedWork?.formations.length ||
    state.analysisPreview ||
    state.autoAnalysis ||
    state.calibration ||
    hasWatchableVideo(state.videoInfo?.uri) ||
    awaitingRelink ||
    state.unfinishedNaming ||
    hasCustomTitle,
  );
}
