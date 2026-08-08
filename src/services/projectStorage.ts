/** T-019: Project storage service — save, load, export, import. */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile } from "../types/project";
import type { ChoreographyState } from "../state/ChoreographyContext";
import type { EditorState } from "../types";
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
      if (!raw) return;

      const data = JSON.parse(raw) as PersistedProjectStore;
      projectList.splice(0, projectList.length, ...(data.entries ?? []));
      projectStore.clear();
      Object.entries(data.records ?? {}).forEach(([id, json]) => {
        projectStore.set(id, json);
      });
    } catch {
      projectList.splice(0, projectList.length);
      projectStore.clear();
    } finally {
      hydrated = true;
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

async function persistStore() {
  const data: PersistedProjectStore = {
    entries: projectList,
    records: Object.fromEntries(projectStore.entries()),
  };
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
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

  return {
    version: "0.1.0",
    appVersion: "0.1.0",
    createdAt: now,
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
    })() : null,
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
    autoAnalysis: autoAnalysis ?? null,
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

/* ─── Deserialization ───────────────────────────────────── */

export function importProjectJSON(
  json: string,
): DanceProjectFile | null {
  try {
    const parsed = JSON.parse(json) as DanceProjectFile;
    if (!parsed || !parsed.version || !parsed.project) {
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
      parsed.formations = parsed.formations.map((f) => ({
        ...f,
        name: typeof f.name === 'string' ? f.name : `队形 (已修复)`,
        dancers: (f.dancers || []).filter((d) =>
          typeof d.x === 'number' && d.x >= 0 && d.x <= 100 &&
          typeof d.y === 'number' && d.y >= 0 && d.y <= 100
        ),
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
    if (!parsed.autoAnalysis || typeof parsed.autoAnalysis !== "object") {
      parsed.autoAnalysis = null;
    } else {
      parsed.autoAnalysis = normalizePersistedAutoAnalysis(parsed.autoAnalysis);
    }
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
  const engine: NativePoseEngine = analysis.engine === "vision-2d" ||
    analysis.model?.toLowerCase().includes("vision")
    ? "vision-2d"
    : "mediapipe";
  const normalizedResponse = normalizeNativePoseAnalysisResponse(analysis, engine);
  const segments = Array.isArray(analysis.segments)
    ? analysis.segments.map((segment) => ({
        ...segment,
        needsReview: segment.needsReview ?? segment.lowConfidence ?? false,
        identityBreaks: Array.isArray(segment.identityBreaks)
          ? segment.identityBreaks
          : [],
        unassignedTracks: Array.isArray(segment.unassignedTracks)
          ? segment.unassignedTracks
          : [],
      }))
    : [];

  return {
    ...analysis,
    engine,
    applicationStatus: analysis.applicationStatus ?? "applied",
    frames: normalizedResponse.frames,
    segments,
    formations: Array.isArray(analysis.formations) ? analysis.formations : [],
    formationMarkers: Array.isArray(analysis.formationMarkers)
      ? analysis.formationMarkers
      : [],
    formationTransitions: Array.isArray(analysis.formationTransitions)
      ? analysis.formationTransitions
      : [],
  };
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

export async function saveProject(
  state: ChoreographyState,
  editor: EditorState,
): Promise<string> {
  await hydrateStore();

  const projectFile = stateToProjectFile(state, editor);
  const id = `proj_${Date.now()}`;
  const json = JSON.stringify(projectFile);

  projectStore.set(id, json);
  projectList.unshift({
    id,
    title: projectFile.project.title,
    savedAt: projectFile.modifiedAt,
    dancerCount: projectFile.project.dancerCount,
    hasVideo: projectFile.video !== null,
    hasCalibration: projectFile.calibration?.calibrated ?? false,
  });
  await persistStore();

  return id;
}

export async function loadProject(id: string): Promise<DanceProjectFile | null> {
  await hydrateStore();

  const json = projectStore.get(id);
  if (!json) return null;
  return importProjectJSON(json);
}

export async function getProjectList(): Promise<SavedProjectEntry[]> {
  await hydrateStore();
  return [...projectList];
}

export async function deleteProject(id: string): Promise<void> {
  await hydrateStore();

  projectStore.delete(id);
  const idx = projectList.findIndex((p) => p.id === id);
  if (idx >= 0) projectList.splice(idx, 1);
  await persistStore();
}
