/** T-019: Project storage service — save, load, export, import. */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile } from "../types/project";
import type { ChoreographyState } from "../state/ChoreographyContext";
import type { EditorState } from "../types";
import type { Formation, FormationReviewIssue } from "../types/formation";
import { getProjectDancerCount } from "../utils/formationLayout";
import { normalizeNativePoseAnalysisResponse } from "../native/ChoreoPose";
import type { AutoFormationAnalysisRun, NativePoseEngine } from "../types/nativePose";
import { isSafeProjectVideoMediaPath } from "./projectVideoReference";

/* ─── Storage backend ────────────────────────────────────── */

const STORAGE_KEY = "choreostage.projects.v1";

const projectStore: Map<string, string> = new Map();
const projectList: SavedProjectEntry[] = [];
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

interface PersistedProjectStore {
  entries: SavedProjectEntry[];
  records: Record<string, string>;
}

async function hydrateStore() {
  if (hydrated) return;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const data = (raw === null ? { entries: [], records: {} } : JSON.parse(raw)) as PersistedProjectStore;
      if (
        !data || typeof data !== "object" ||
        !Array.isArray(data.entries) ||
        !data.entries.every((entry) => entry && typeof entry === "object" &&
          typeof entry.id === "string" && typeof entry.title === "string") ||
        !data.records || typeof data.records !== "object" || Array.isArray(data.records) ||
        !Object.values(data.records).every((json) => typeof json === "string")
      ) {
        throw new Error("Saved project storage is invalid; existing data has been preserved.");
      }

      projectList.splice(0, projectList.length, ...data.entries);
      projectStore.clear();
      Object.entries(data.records).forEach(([id, json]) => {
        projectStore.set(id, json);
      });
      hydrated = true;
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

async function persistStore(data: PersistedProjectStore) {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  projectList.splice(0, projectList.length, ...data.entries);
  projectStore.clear();
  Object.entries(data.records).forEach(([id, json]) => projectStore.set(id, json));
}

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(write);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

/* ─── Serialization ─────────────────────────────────────── */

export interface ProjectSerializationOptions {
  portable?: boolean;
}

export function stateToProjectFile(
  state: ChoreographyState,
  editor: EditorState,
  options: ProjectSerializationOptions = {},
): DanceProjectFile {
  const now = new Date().toISOString();
  const { choreography, confirmedIds, correctionPointsMap, correctedPathsMap,
    videoInfo, calibration, autoAnalysis, formationTransitions } = state;
  const analysisPreview = state.analysisPreview ??
    (autoAnalysis?.applicationStatus === "preview" ? autoAnalysis : null);

  return {
    version: "0.1.0",
    appVersion: "0.1.0",
    createdAt: state.projectCreatedAt ?? now,
    modifiedAt: now,
    project: {
      title: choreography.title,
      bpm: choreography.bpm,
      timeSignature: choreography.timeSignature,
      dancerCount: getProjectDancerCount({
        formations: choreography.formations,
        formationMarkers: choreography.formationMarkers,
        choreographyDancerCount: choreography.dancers.length,
      }),
    },
    video: videoInfo ? (() => {
      const mediaPath = !options.portable &&
        videoInfo.mediaPath &&
        isSafeProjectVideoMediaPath(videoInfo.mediaPath)
        ? videoInfo.mediaPath
        : undefined;

      return {
        duration: videoInfo.duration,
        format: videoInfo.format,
        fileSize: videoInfo.fileSize,
        width: videoInfo.width,
        height: videoInfo.height,
        selectedAt: videoInfo.selectedAt
          ? new Date(videoInfo.selectedAt).toISOString()
          : undefined,
        mediaPath,
        requiresRelink: options.portable || !mediaPath,
      };
    })() : state.videoMetadata ? {
      ...state.videoMetadata,
      uri: options.portable ? undefined : state.videoMetadata.uri,
      mediaPath: !options.portable && state.videoMetadata.mediaPath &&
        isSafeProjectVideoMediaPath(state.videoMetadata.mediaPath)
        ? state.videoMetadata.mediaPath : undefined,
      requiresRelink: true,
    } : null,
    calibration: calibration ? {
      calibrated: calibration.calibrated,
      corners: calibration.corners,
      targetRect: calibration.targetRect,
      sourceSize: calibration.sourceSize,
    } : null,
    recognition: null,
    formations: choreography.formations.map((f) => ({
      ...f,
      name: typeof f.name === 'string' ? f.name : `队形 (已修复)`,
    })),
    formationMarkers: choreography.formationMarkers,
    autoAnalysis: serializeAutoAnalysis(
      autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis,
      options.portable === true,
    ),
    analysisPreview: serializeAutoAnalysis(analysisPreview, options.portable === true),
    reviewSource: state.reviewSource === "current" || !analysisPreview ? "current" : "preview",
    formationTransitions: formationTransitions ?? [],
    editor: {
      confirmedIds,
      correctionPointsMap,
      correctedPathsMap,
      beatMarkers: choreography.beatMarkers,
      lastBeat: editor.beat,
      lastSegment: editor.segment,
      selectedId: editor.selectedId,
      editMode: editor.editMode,
      pathStrength: editor.pathStrength,
      visible: editor.visible,
      solo: editor.solo,
      currentTime: editor.currentTime,
      playbackSpeed: editor.playbackSpeed,
    },
  };
}

export function exportProjectJSON(
  state: ChoreographyState,
  editor: EditorState,
): string {
  return JSON.stringify(stateToProjectFile(state, editor, { portable: true }), null, 2);
}

/** 导出时补每帧 `frameIndex` 与顶层 `fps`（T1-4 一致性实验要求，研究侧 `convert_iphone_export()` 直接读这两个字段）。 */
export function withExplicitFrameIndices(
  analysis: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  const fps = Number.isFinite(analysis.sampleFps) && analysis.sampleFps > 0
    ? analysis.sampleFps
    : analysis.fps;
  const validFps = typeof fps === "number" && Number.isFinite(fps) && fps > 0;
  // fps 不可用时两个字段都不写：缺字段由研究侧按设计报错，绝不用数组下标冒充帧号。
  if (!validFps) {
    return analysis;
  }
  const frames = Array.isArray(analysis.frames)
    ? analysis.frames.map((frame) => {
        if (Number.isFinite(frame.frameIndex)) return frame;
        // 时间戳不是有限数时不写，避免序列化出 null 帧号。
        if (!Number.isFinite(frame.timestamp)) return frame;
        return { ...frame, frameIndex: Math.round(frame.timestamp * fps) };
      })
    : analysis.frames;
  return { ...analysis, fps, frames };
}

function serializeAutoAnalysis(
  analysis: AutoFormationAnalysisRun | null,
  portable: boolean,
): AutoFormationAnalysisRun | null {
  if (!analysis) {
    return null;
  }
  const withIndices = withExplicitFrameIndices(analysis);
  if (!portable || !withIndices.nativeDiagnostics) {
    return withIndices;
  }

  return {
    ...withIndices,
    nativeDiagnostics: {
      ...withIndices.nativeDiagnostics,
      inputUri: redactNativeDiagnosticsUri(withIndices.nativeDiagnostics.inputUri),
    },
  };
}

function redactNativeDiagnosticsUri(inputUri: string): string {
  const scheme = inputUri.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  const pathWithoutQuery = inputUri.split(/[?#]/, 1)[0];
  const pathParts = pathWithoutQuery.split(/[\\/]/).filter(Boolean);
  const fileName = pathParts[pathParts.length - 1];
  const prefix = scheme ? `${scheme}://` : "";
  return `${prefix}[device-path-redacted]${fileName ? `/${fileName}` : ""}`;
}

/* ─── Deserialization ───────────────────────────────────── */

export function importProjectJSON(
  json: string,
): DanceProjectFile | null {
  try {
    const parsed = JSON.parse(json) as DanceProjectFile;
    if (!parsed || !parsed.version || !parsed.project ||
      typeof parsed.project !== "object" || Array.isArray(parsed.project) ||
      (parsed.project.title != null && typeof parsed.project.title !== "string")) {
      return null;
    }
    // 清洗 formations：确保每个 name 是 string
    const importedEditor: Partial<DanceProjectFile["editor"]> = parsed.editor && typeof parsed.editor === "object"
      ? parsed.editor
      : {};
    parsed.editor = {
      confirmedIds: Array.isArray(importedEditor.confirmedIds) ? importedEditor.confirmedIds : [],
      correctionPointsMap: importedEditor.correctionPointsMap ?? {},
      correctedPathsMap: importedEditor.correctedPathsMap ?? {},
      beatMarkers: Array.isArray(importedEditor.beatMarkers) ? importedEditor.beatMarkers : [],
      lastBeat: importedEditor.lastBeat ?? 32,
      lastSegment: importedEditor.lastSegment ?? "Stage",
      selectedId: importedEditor.selectedId ?? 4,
      editMode: importedEditor.editMode ?? "Select",
      pathStrength: importedEditor.pathStrength ?? 80,
      visible: importedEditor.visible ?? true,
      solo: importedEditor.solo ?? false,
      currentTime: importedEditor.currentTime ?? 0,
      playbackSpeed: importedEditor.playbackSpeed ?? 1,
    };
    if (Array.isArray(parsed.formations)) {
      parsed.formations = parsed.formations.map((formation) => normalizeReviewable({
        ...formation,
        name: typeof formation.name === "string" ? formation.name : "队形 (已修复)",
        dancers: (formation.dancers || []).filter((dancer) =>
          typeof dancer.x === "number" && dancer.x >= 0 && dancer.x <= 100 &&
          typeof dancer.y === "number" && dancer.y >= 0 && dancer.y <= 100
        ),
      }, persistedReviewIssuesForFormation(formation)));
    } else {
      parsed.formations = [];
    }
    if (!Array.isArray(parsed.formationMarkers)) {
      parsed.formationMarkers = [];
    }
    parsed.formationMarkers = parsed.formationMarkers
      .filter((marker) =>
        marker &&
        typeof marker.markerId === "string" &&
        typeof marker.time === "number" &&
        Number.isFinite(marker.time),
      )
      .map((marker) => ({
        ...marker,
        label: typeof marker.label === "string" ? marker.label : "Marker",
        status: marker.status ?? "new",
        expectedPeople:
          typeof marker.expectedPeople === "number" && marker.expectedPeople > 0
            ? marker.expectedPeople
            : 4,
      }));
    const autoAnalysis = parsed.autoAnalysis && typeof parsed.autoAnalysis === "object"
      ? normalizePersistedAutoAnalysis(parsed.autoAnalysis)
      : null;
    const analysisPreview = parsed.analysisPreview && typeof parsed.analysisPreview === "object"
      ? normalizePersistedAutoAnalysis(parsed.analysisPreview)
      : autoAnalysis?.applicationStatus === "preview" ? autoAnalysis : null;
    parsed.autoAnalysis = autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis;
    parsed.analysisPreview = analysisPreview
      ? { ...analysisPreview, applicationStatus: "preview" }
      : null;
    parsed.reviewSource = parsed.reviewSource === "current" || !analysisPreview ? "current" : "preview";
    if (!Array.isArray(parsed.formationTransitions)) {
      parsed.formationTransitions = [];
    }
    parsed.formationTransitions = parsed.formationTransitions.filter(
      (transition) =>
        transition &&
        typeof transition.transitionId === "string" &&
        typeof transition.fromFormationId === "string" &&
        typeof transition.toFormationId === "string" &&
        typeof transition.startTime === "number" &&
        typeof transition.endTime === "number" &&
        Number.isFinite(transition.startTime) &&
        Number.isFinite(transition.endTime),
    );
    return parsed;
  } catch {
    return null;
  }
}

function normalizePersistedAutoAnalysis(
  analysis: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  const engine: NativePoseEngine = analysis.engine === "coreml"
    ? "coreml"
    : analysis.engine === "vision-2d" || analysis.model?.toLowerCase().includes("vision")
      ? "vision-2d"
      : "mediapipe";
  const normalizedResponse = normalizeNativePoseAnalysisResponse(analysis, engine);
  const segments = Array.isArray(analysis.segments)
    ? analysis.segments.map((segment) => normalizeReviewable(segment, persistedReviewIssuesForSegment(segment)))
    : [];
  const formations = Array.isArray(analysis.formations)
    ? analysis.formations.map((formation) => normalizeReviewable(formation, persistedReviewIssuesForFormation(formation)))
    : [];

  return {
    ...analysis,
    engine,
    applicationStatus: analysis.applicationStatus ?? "applied",
    frames: normalizedResponse.frames,
    segments,
    formations,
    formationMarkers: Array.isArray(analysis.formationMarkers)
      ? analysis.formationMarkers
      : [],
    formationTransitions: Array.isArray(analysis.formationTransitions)
      ? analysis.formationTransitions
      : [],
  };
}

function uniqueLegacyTrackIds(item: {
  identityBreaks?: Array<{ trackId: string }>;
  unassignedTracks?: Array<{ trackId: string }>;
}): string[] {
  return Array.from(new Set([
    ...(Array.isArray(item.identityBreaks)
      ? item.identityBreaks.map((event) => event.trackId)
      : []),
    ...(Array.isArray(item.unassignedTracks)
      ? item.unassignedTracks.map((candidate) => candidate.trackId)
      : []),
  ].filter((trackId) => typeof trackId === "string" && trackId.length > 0))).sort();
}

const REVIEW_REASONS = new Set<FormationReviewIssue["reason"]>([
  "missing-dancer",
  "identity-ambiguous",
  "low-confidence",
  "extra-detection",
  "legacy",
]);

function normalizePersistedReviewIssues(value: unknown): FormationReviewIssue[] {
  if (!Array.isArray(value)) return [];

  const validated = value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const issue = candidate as Record<string, unknown>;
    if (
      typeof issue.issueId !== "string" || issue.issueId.length === 0 ||
      typeof issue.startTime !== "number" || !Number.isFinite(issue.startTime) ||
      typeof issue.endTime !== "number" || !Number.isFinite(issue.endTime) ||
      typeof issue.confidence !== "number" || !Number.isFinite(issue.confidence) ||
      typeof issue.reason !== "string" ||
      !REVIEW_REASONS.has(issue.reason as FormationReviewIssue["reason"]) ||
      (issue.status !== "open" && issue.status !== "resolved") ||
      !Array.isArray(issue.sourceTrackIds)
    ) {
      return [];
    }

    const dancerId = Number.isInteger(issue.dancerId) &&
      (issue.dancerId as number) >= 1 &&
      (issue.dancerId as number) <= 8
      ? issue.dancerId as number
      : undefined;
    const candidateDancerIds = Array.isArray(issue.candidateDancerIds)
      ? Array.from(new Set(issue.candidateDancerIds.filter(
          (id): id is number => Number.isInteger(id) && id >= 1 && id <= 8,
        ))).sort((a, b) => a - b)
      : undefined;
    const sourceTrackIds = Array.from(new Set(issue.sourceTrackIds.filter(
      (trackId): trackId is string => typeof trackId === "string" && trackId.length > 0,
    ))).sort();

    return [{
      issueId: issue.issueId,
      ...(dancerId === undefined ? {} : { dancerId }),
      startTime: Math.min(issue.startTime, issue.endTime),
      endTime: Math.max(issue.startTime, issue.endTime),
      reason: issue.reason as FormationReviewIssue["reason"],
      confidence: Math.max(0, Math.min(1, issue.confidence)),
      ...(candidateDancerIds === undefined ? {} : { candidateDancerIds }),
      sourceTrackIds,
      status: issue.status,
    } satisfies FormationReviewIssue];
  });

  const merged = new Map<string, FormationReviewIssue>();
  for (const issue of validated) {
    const existing = merged.get(issue.issueId);
    if (!existing) {
      merged.set(issue.issueId, issue);
      continue;
    }

    const semanticSource = existing.status === "open"
      ? existing
      : issue.status === "open"
        ? issue
        : existing;
    const candidateDancerIds = existing.candidateDancerIds || issue.candidateDancerIds
      ? Array.from(new Set([
          ...(existing.candidateDancerIds ?? []),
          ...(issue.candidateDancerIds ?? []),
        ])).sort((a, b) => a - b)
      : undefined;
    merged.set(issue.issueId, {
      issueId: existing.issueId,
      ...(semanticSource.dancerId === undefined
        ? {}
        : { dancerId: semanticSource.dancerId }),
      startTime: Math.min(existing.startTime, issue.startTime),
      endTime: Math.max(existing.endTime, issue.endTime),
      reason: semanticSource.reason,
      confidence: Math.min(existing.confidence, issue.confidence),
      ...(candidateDancerIds === undefined ? {} : { candidateDancerIds }),
      sourceTrackIds: Array.from(new Set([
        ...existing.sourceTrackIds,
        ...issue.sourceTrackIds,
      ])).sort(),
      status: existing.status === "open" || issue.status === "open"
        ? "open"
        : "resolved",
    });
  }

  return Array.from(merged.values());
}

/** Fields a persisted formation or analysis segment may carry for review. */
interface PersistedReviewable {
  identityBreaks?: unknown;
  unassignedTracks?: unknown;
  reviewIssues?: unknown;
  needsReview?: boolean;
}

function hasRawDiagnostics(item: PersistedReviewable): boolean {
  return (Array.isArray(item.identityBreaks) && item.identityBreaks.length > 0) ||
    (Array.isArray(item.unassignedTracks) && item.unassignedTracks.length > 0);
}

/**
 * Coerce the review fields of a stored formation/segment to the in-memory shape:
 * arrays are always arrays, and needsReview is derived from the open issues.
 */
function normalizeReviewable<T extends PersistedReviewable>(
  item: T,
  reviewIssues: FormationReviewIssue[],
): T & {
  identityBreaks: NonNullable<Formation["identityBreaks"]>;
  unassignedTracks: NonNullable<Formation["unassignedTracks"]>;
  reviewIssues: FormationReviewIssue[];
  needsReview: boolean;
} {
  return {
    ...item,
    identityBreaks: Array.isArray(item.identityBreaks)
      ? (item.identityBreaks as NonNullable<Formation["identityBreaks"]>)
      : [],
    unassignedTracks: Array.isArray(item.unassignedTracks)
      ? (item.unassignedTracks as NonNullable<Formation["unassignedTracks"]>)
      : [],
    reviewIssues,
    needsReview: reviewIssues.some((issue) => issue.status === "open"),
  };
}

/**
 * Stored review issues, falling back to one synthesized "legacy" issue when the
 * file predates reviewIssues but still carries review flags or raw diagnostics.
 */
function persistedReviewIssues<T extends PersistedReviewable>(
  item: T,
  legacyFlag: boolean,
  legacyIssues: (item: T) => FormationReviewIssue[],
): FormationReviewIssue[] {
  const normalized = normalizePersistedReviewIssues(item.reviewIssues);
  const needsFallback = normalized.length === 0 && (
    item.needsReview === true || legacyFlag || hasRawDiagnostics(item)
  );
  return needsFallback ? [...normalized, ...legacyIssues(item)] : normalized;
}

function persistedReviewIssuesForSegment(
  segment: AutoFormationAnalysisRun["segments"][number],
): FormationReviewIssue[] {
  return persistedReviewIssues(segment, segment.lowConfidence === true, legacyReviewIssuesForSegment);
}

function persistedReviewIssuesForFormation(formation: Formation): FormationReviewIssue[] {
  return persistedReviewIssues(formation, false, legacyReviewIssuesForFormation);
}

function legacyReviewIssuesForSegment(
  segment: AutoFormationAnalysisRun["segments"][number],
): FormationReviewIssue[] {
  const hasLegacyReview =
    segment.needsReview === true ||
    segment.lowConfidence === true ||
    (Array.isArray(segment.identityBreaks) && segment.identityBreaks.length > 0) ||
    (Array.isArray(segment.unassignedTracks) && segment.unassignedTracks.length > 0);
  if (!hasLegacyReview) return [];

  return [{
    issueId: segment.linkedFormationId
      ? `legacy-review-${segment.linkedFormationId}`
      : `legacy-segment-${segment.segmentId}`,
    startTime: segment.startTime,
    endTime: segment.endTime,
    reason: "legacy",
    confidence: Number.isFinite(segment.confidence) ? segment.confidence : 0,
    sourceTrackIds: uniqueLegacyTrackIds(segment),
    status: "open",
  }];
}

function legacyReviewIssuesForFormation(formation: Formation): FormationReviewIssue[] {
  const identityBreaks = Array.isArray(formation.identityBreaks)
    ? formation.identityBreaks
    : [];
  const unassignedTracks = Array.isArray(formation.unassignedTracks)
    ? formation.unassignedTracks
    : [];
  if (!formation.needsReview && identityBreaks.length === 0 && unassignedTracks.length === 0) {
    return [];
  }

  const timestamps = identityBreaks
    .map((event) => event.timestamp)
    .filter((timestamp) => Number.isFinite(timestamp));
  const confidence = unassignedTracks.reduce(
    (lowest, candidate) => Math.min(lowest, candidate.identityConfidence),
    1,
  );
  return [{
    issueId: `legacy-review-${formation.formationId}`,
    startTime: timestamps.length > 0 ? Math.min(...timestamps) : formation.videoTime,
    endTime: timestamps.length > 0 ? Math.max(...timestamps) : formation.videoTime,
    reason: "legacy",
    confidence: unassignedTracks.length > 0 ? confidence : 0,
    sourceTrackIds: uniqueLegacyTrackIds(formation),
    status: "open",
  }];
}

/* ─── Persistence ────────────────────────────────────────── */

export interface SavedProjectEntry {
  id: string;
  title: string;
  savedAt: string;
  dancerCount: number;
  hasVideo: boolean;
  hasCalibration: boolean;
}

export interface SavedProjectListEntry extends SavedProjectEntry {
  summary: {
    formation: Formation | null;
    hasFormations: boolean;
    hasPreview: boolean;
    unreadable: boolean;
  };
}

export async function saveProject(
  state: ChoreographyState,
  editor: EditorState,
): Promise<string> {
  const id = state.projectId;
  // Freeze nested editor/formation data before hydration or another write can yield.
  const snapshot = JSON.stringify(stateToProjectFile(state, editor));
  return enqueueWrite(async () => {
    await hydrateStore();
    const projectFile = JSON.parse(snapshot) as DanceProjectFile;
    const existing = projectStore.get(id);
    if (existing) {
      const previous = JSON.parse(existing) as DanceProjectFile;
      projectFile.createdAt = previous.createdAt ?? projectFile.createdAt;
    }
    const entry: SavedProjectEntry = {
      id,
      title: projectFile.project.title,
      savedAt: projectFile.modifiedAt,
      dancerCount: projectFile.project.dancerCount,
      hasVideo: projectFile.video !== null,
      hasCalibration: projectFile.calibration?.calibrated ?? false,
    };
    await persistStore({
      entries: [entry, ...projectList.filter((project) => project.id !== id)],
      records: { ...Object.fromEntries(projectStore), [id]: JSON.stringify(projectFile) },
    });
    return id;
  });
}

export async function loadProject(id: string): Promise<DanceProjectFile | null> {
  await hydrateStore();

  const json = projectStore.get(id);
  if (!json) return null;
  return importProjectJSON(json);
}

export async function getProjectList(): Promise<SavedProjectListEntry[]> {
  await hydrateStore();
  return projectList.map((entry) => {
    const json = projectStore.get(entry.id);
    const file = json ? importProjectJSON(json) : null;
    const current = file?.formations ?? [];
    const preview = file?.analysisPreview?.formations ?? [];
    const formations = current.length > 0 ? current : preview;
    const formation = [...formations].sort((a, b) => a.videoTime - b.videoTime)[0] ?? null;
    return {
      ...entry,
      dancerCount: file ? getProjectDancerCount({ formations }) : entry.dancerCount,
      summary: {
        formation,
        hasFormations: current.length > 0,
        hasPreview: preview.length > 0,
        unreadable: file === null,
      },
    };
  });
}

export async function deleteProject(id: string): Promise<void> {
  return enqueueWrite(async () => {
    await hydrateStore();
    const records = Object.fromEntries(projectStore);
    delete records[id];
    await persistStore({
      entries: projectList.filter((project) => project.id !== id),
      records,
    });
  });
}
