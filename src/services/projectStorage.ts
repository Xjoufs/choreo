/** T-019: Project storage service — save, load, export, import. */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile } from "../types/project";
import type { ChoreographyState } from "../state/ChoreographyContext";
import type { EditorState } from "../types";
import type { Formation } from "../types/formation";
import { getProjectDancerCount } from "../utils/formationLayout";
import { normalizeNativePoseAnalysisResponse } from "./storedAnalysisNormalization";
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
        dancers: keepDancersOnStage(formation.dancers),
      }));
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
  // 2026-11 起只有 coreml 和 vision-2d；更早的 MediaPipe 记录不再支持，按正式引擎标。
  const engine: NativePoseEngine = analysis.engine === "vision-2d" || analysis.model?.toLowerCase().includes("vision")
    ? "vision-2d"
    : "coreml";
  const normalizedResponse = normalizeNativePoseAnalysisResponse(analysis, engine);
  const segments = Array.isArray(analysis.segments)
    ? analysis.segments.map(normalizeReviewable)
    : [];
  const formations = Array.isArray(analysis.formations)
    ? analysis.formations.map((formation) => normalizeReviewable({ ...formation, dancers: keepDancersOnStage(formation.dancers) }))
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

/**
 * 存档里的舞者位置收到舞台范围内（0–100）。旧版本识别出的人可以落在舞台外：画不出来、点不到，
 * 用户看到的是一块空舞台。收到边上并标成「前后位置不确定」，人一个都不少；只有读不出数字的才丢。
 */
function keepDancersOnStage(dancers: Formation["dancers"] | undefined): Formation["dancers"] {
  return (Array.isArray(dancers) ? dancers : [])
    .filter((dancer) => dancer && Number.isFinite(dancer.x) && Number.isFinite(dancer.y))
    .map((dancer) => {
      const x = Math.min(100, Math.max(0, dancer.x));
      const y = Math.min(100, Math.max(0, dancer.y));
      return x === dancer.x && y === dancer.y ? dancer : { ...dancer, x, y, depthUncertain: true };
    });
}

/**
 * 存档里的队形 / 分析段：identityBreaks 总是数组，needsReview 总是布尔。
 * 2026-11 删掉的复核问题字段（reviewIssues、unassignedTracks）读进来时丢掉，不再随项目存回去。
 */
function normalizeReviewable<T extends { identityBreaks?: unknown; needsReview?: unknown }>(
  item: T,
): T & { identityBreaks: NonNullable<Formation["identityBreaks"]>; needsReview: boolean } {
  const normalized: Record<string, unknown> = {
    ...item,
    identityBreaks: Array.isArray(item.identityBreaks) ? item.identityBreaks : [],
    needsReview: item.needsReview === true,
  };
  delete normalized.reviewIssues;
  delete normalized.unassignedTracks;
  return normalized as T & { identityBreaks: NonNullable<Formation["identityBreaks"]>; needsReview: boolean };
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
