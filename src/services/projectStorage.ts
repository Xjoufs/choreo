import { anonymousIdRegistry } from "../cv/anonymousIds";
/** T-019: Project storage service — save, load, export, import (v2 per-project keys + v1 all-or-nothing migration). */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile } from "../types/project";
import type { ChoreographyState } from "../state/ChoreographyContext";
import type { EditorState } from "../types";
import type { Formation } from "../types/formation";
import { getProjectDancerCount } from "../utils/formationLayout";
import { normalizeNativePoseAnalysisResponse, normalizeReviewReasons, normalizeStoredCorrections, normalizeStoredMergeEvents } from "./storedAnalysisNormalization";
import type { AutoFormationAnalysisRun, NativePoseEngine } from "../types/nativePose";
import { isSafeProjectVideoMediaPath } from "./projectVideoReference";
import { getOrphanVideoCleaner } from "../state/activeDraftMedia";

async function runOrphanVideoCleanup(referencedMediaPaths: Iterable<string>): Promise<string[]> {
  let cleaner = getOrphanVideoCleaner();
  if (!cleaner) {
    try {
      // Lazy load so pure-Node tests importing serialization helpers do not load expo-file-system.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("./projectVideoStorage") as {
        cleanupOrphanProjectVideos?: (paths: Iterable<string>) => Promise<string[]>;
      };
      cleaner = mod.cleanupOrphanProjectVideos ?? getOrphanVideoCleaner();
    } catch {
      return [];
    }
  }
  return cleaner ? cleaner(referencedMediaPaths) : [];
}

/* ─── Storage backend ────────────────────────────────────── */

const LEGACY_STORAGE_KEY = "choreostage.projects.v1";
const PROJECT_INDEX_KEY = "choreostage.projects.index.v2";
const PROJECT_RECORD_KEY_PREFIX = "choreostage.project.";
const PROJECT_RECORD_KEY_SUFFIX = ".v2";

export type StorageMigrationStatus = "none" | "migrated" | "pending-retry";

function projectRecordKey(id: string): string {
  return `${PROJECT_RECORD_KEY_PREFIX}${id}${PROJECT_RECORD_KEY_SUFFIX}`;
}

interface PersistedProjectStore {
  entries: SavedProjectEntry[];
  records: Record<string, string>;
}

interface PersistedV2IndexEntry extends SavedProjectEntry {
  formationCount: number;
  thumbnailPath: string | null;
  mediaPath?: string | null;
  summary: SavedProjectListEntry["summary"];
}

interface PersistedV2Index {
  version: 2;
  entries: PersistedV2IndexEntry[];
}

const projectIndex: PersistedV2IndexEntry[] = [];
const legacyRecords: Map<string, string> = new Map();
let activeMode: "v2" | "v1" = "v2";
let migrationStatus: StorageMigrationStatus = "none";
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function extractSafeMediaPath(file: DanceProjectFile | null, rawJson?: string): string | null {
  const fromFile = file?.video?.mediaPath;
  if (typeof fromFile === "string" && isSafeProjectVideoMediaPath(fromFile)) {
    return fromFile;
  }
  if (!file && typeof rawJson === "string") {
    const match = rawJson.match(/choreostage-media\/video-\d+\.(?:mp4|mov|m4v)/i);
    if (match && isSafeProjectVideoMediaPath(match[0])) {
      return match[0];
    }
  }
  return null;
}

function buildIndexEntryFromFile(
  id: string,
  file: DanceProjectFile | null,
  fallback?: SavedProjectEntry,
  rawJson?: string,
): PersistedV2IndexEntry {
  if (!file) {
    return {
      id,
      title: fallback?.title ?? "",
      savedAt: fallback?.savedAt ?? new Date().toISOString(),
      dancerCount: fallback?.dancerCount ?? 0,
      hasVideo: fallback?.hasVideo ?? false,
      hasCalibration: fallback?.hasCalibration ?? false,
      formationCount: 0,
      thumbnailPath: null,
      mediaPath: extractSafeMediaPath(null, rawJson),
      summary: {
        formation: null,
        hasFormations: false,
        hasPreview: false,
        unreadable: true,
      },
    };
  }

  const current = file.formations ?? [];
  const preview = file.analysisPreview?.formations ?? [];
  const formations = current.length > 0 ? current : preview;
  const formation = [...formations].sort((a, b) => a.videoTime - b.videoTime)[0] ?? null;

  return {
    id,
    title: file.project.title,
    savedAt: file.modifiedAt ?? fallback?.savedAt ?? new Date().toISOString(),
    dancerCount: getProjectDancerCount({ formations }),
    hasVideo: file.video !== null,
    hasCalibration: file.calibration?.calibrated ?? false,
    formationCount: formations.length,
    thumbnailPath: null,
    mediaPath: extractSafeMediaPath(file),
    summary: {
      formation,
      hasFormations: current.length > 0,
      hasPreview: preview.length > 0,
      unreadable: false,
    },
  };
}

function buildIndexEntryFromRaw(entry: SavedProjectEntry, rawJson: string | undefined): PersistedV2IndexEntry {
  const file = typeof rawJson === "string" ? importProjectJSON(rawJson) : null;
  if (!file) {
    return buildIndexEntryFromFile(entry.id, null, entry, rawJson);
  }
  const built = buildIndexEntryFromFile(entry.id, file, entry, rawJson);
  return {
    ...built,
    title: entry.title || built.title,
    savedAt: entry.savedAt ?? built.savedAt,
  };
}

function toLegacyEntry(entry: PersistedV2IndexEntry): SavedProjectEntry {
  return {
    id: entry.id,
    title: entry.title,
    savedAt: entry.savedAt,
    dancerCount: entry.dancerCount,
    hasVideo: entry.hasVideo,
    hasCalibration: entry.hasCalibration,
  };
}

function toPublicListEntry(entry: PersistedV2IndexEntry): SavedProjectListEntry {
  return {
    id: entry.id,
    title: entry.title,
    savedAt: entry.savedAt,
    dancerCount: entry.dancerCount,
    hasVideo: entry.hasVideo,
    hasCalibration: entry.hasCalibration,
    formationCount: entry.formationCount,
    thumbnailPath: entry.thumbnailPath,
    summary: {
      formation: entry.summary.formation,
      hasFormations: entry.summary.hasFormations,
      hasPreview: entry.summary.hasPreview,
      unreadable: entry.summary.unreadable,
    },
  };
}

function parseLegacyStore(raw: string): PersistedProjectStore {
  const data = JSON.parse(raw) as PersistedProjectStore;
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
  return data;
}

function parseV2Index(raw: string): PersistedV2Index {
  const data = JSON.parse(raw) as PersistedV2Index;
  if (
    !data || typeof data !== "object" ||
    data.version !== 2 ||
    !Array.isArray(data.entries) ||
    !data.entries.every((entry) =>
      entry && typeof entry === "object" &&
      typeof entry.id === "string" &&
      typeof entry.title === "string" &&
      entry.summary && typeof entry.summary === "object")
  ) {
    throw new Error("Saved project storage is invalid; existing data has been preserved.");
  }
  return data;
}

function serializeV2Index(entries: PersistedV2IndexEntry[]): string {
  const payload: PersistedV2Index = { version: 2, entries };
  return JSON.stringify(payload);
}

async function removeStorageKey(key: string): Promise<void> {
  if (typeof AsyncStorage.removeItem === "function") {
    await AsyncStorage.removeItem(key);
  }
}

async function attemptMigrateV1ToV2(
  legacyData: PersistedProjectStore,
): Promise<{ ok: true; entries: PersistedV2IndexEntry[] } | { ok: false }> {
  const entries = legacyData.entries.map((entry) =>
    buildIndexEntryFromRaw(entry, legacyData.records[entry.id]),
  );
  const writtenKeys: string[] = [];

  try {
    for (const [id, rawJson] of Object.entries(legacyData.records)) {
      const key = projectRecordKey(id);
      await AsyncStorage.setItem(key, rawJson);
      writtenKeys.push(key);
      const readBack = await AsyncStorage.getItem(key);
      if (readBack !== rawJson) {
        throw new Error(`Migration verification failed for project ${id}`);
      }
    }

    const indexJson = serializeV2Index(entries);
    await AsyncStorage.setItem(PROJECT_INDEX_KEY, indexJson);
    writtenKeys.push(PROJECT_INDEX_KEY);
    const verifiedIndex = await AsyncStorage.getItem(PROJECT_INDEX_KEY);
    if (verifiedIndex !== indexJson) {
      throw new Error("Migration verification failed for project index");
    }

    if (typeof AsyncStorage.removeItem !== "function") {
      throw new Error("AsyncStorage.removeItem is unavailable");
    }
    await AsyncStorage.removeItem(LEGACY_STORAGE_KEY);
    return { ok: true, entries };
  } catch {
    for (const key of writtenKeys) {
      try {
        await removeStorageKey(key);
      } catch {
        // Best-effort rollback; v1 remains authoritative on next boot.
      }
    }
    return { ok: false };
  }
}

async function hydrateStore(): Promise<void> {
  if (hydrated) return;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const legacyRaw = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacyRaw !== null) {
        const legacyData = parseLegacyStore(legacyRaw);
        const migrated = await attemptMigrateV1ToV2(legacyData);
        if (migrated.ok) {
          projectIndex.splice(0, projectIndex.length, ...migrated.entries);
          legacyRecords.clear();
          activeMode = "v2";
          migrationStatus = "migrated";
          hydrated = true;
          return;
        }

        const fallbackEntries = legacyData.entries.map((entry) =>
          buildIndexEntryFromRaw(entry, legacyData.records[entry.id]),
        );
        projectIndex.splice(0, projectIndex.length, ...fallbackEntries);
        legacyRecords.clear();
        Object.entries(legacyData.records).forEach(([id, json]) => {
          legacyRecords.set(id, json);
        });
        activeMode = "v1";
        migrationStatus = "pending-retry";
        hydrated = true;
        return;
      }

      const indexRaw = await AsyncStorage.getItem(PROJECT_INDEX_KEY);
      if (indexRaw === null) {
        projectIndex.splice(0, projectIndex.length);
        legacyRecords.clear();
        activeMode = "v2";
        migrationStatus = "none";
        hydrated = true;
        return;
      }

      const parsedIndex = parseV2Index(indexRaw);
      projectIndex.splice(0, projectIndex.length, ...parsedIndex.entries);
      legacyRecords.clear();
      activeMode = "v2";
      migrationStatus = "none";
      hydrated = true;
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(write);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function collectReferencedVideoMediaPathsLocked(): Set<string> {
  const referenced = new Set<string>();
  for (const entry of projectIndex) {
    if (typeof entry.mediaPath === "string" && isSafeProjectVideoMediaPath(entry.mediaPath)) {
      referenced.add(entry.mediaPath);
    }
  }
  return referenced;
}

export function getStorageMigrationStatus(): StorageMigrationStatus {
  return migrationStatus;
}

export async function retryStorageMigration(): Promise<boolean> {
  return enqueueWrite(async () => {
    try {
      if (!hydrated) {
        await hydrateStore();
      }
      if (migrationStatus !== "pending-retry" || activeMode !== "v1") {
        return true;
      }
      const legacyRaw = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacyRaw === null) {
        activeMode = "v2";
        migrationStatus = "migrated";
        legacyRecords.clear();
        return true;
      }
      const legacyData = parseLegacyStore(legacyRaw);
      const migrated = await attemptMigrateV1ToV2(legacyData);
      if (!migrated.ok) {
        return false;
      }
      projectIndex.splice(0, projectIndex.length, ...migrated.entries);
      legacyRecords.clear();
      activeMode = "v2";
      migrationStatus = "migrated";
      return true;
    } catch {
      return false;
    }
  });
}

export async function getAllReferencedVideoMediaPaths(): Promise<Set<string>> {
  await hydrateStore();
  return collectReferencedVideoMediaPathsLocked();
}

export async function cleanupUnusedProjectVideos(
  extraKeepMediaPaths?: Iterable<string>,
): Promise<string[]> {
  const extraKeep = extraKeepMediaPaths ? [...extraKeepMediaPaths] : undefined;
  return enqueueWrite(async () => {
    await hydrateStore();
    const referenced = collectReferencedVideoMediaPathsLocked();
    if (extraKeep) {
      for (const path of extraKeep) {
        if (typeof path === "string" && isSafeProjectVideoMediaPath(path)) {
          referenced.add(path);
        }
      }
    }
    return runOrphanVideoCleanup(referenced);
  });
}

/* ─── Serialization ─────────────────────────────────────── */

export interface ProjectSerializationOptions {
  portable?: boolean;
}

/**
 * 轨迹时代留在 0.1.0 文件格式里的字段：现在没有任何功能，写文件时填这些固定值，读文件时不看。
 * 保留它们只为旧版 App 还能打开新存的文件；升文件格式时删掉。
 */
const LEGACY_EDITOR_FIELDS = {
  confirmedIds: [] as number[],
  correctionPointsMap: {},
  correctedPathsMap: {},
  beatMarkers: [] as number[],
  lastBeat: 32,
  lastSegment: "Stage",
  selectedId: 4,
  editMode: "Select",
  pathStrength: 80,
  visible: true,
  solo: false,
};

export function stateToProjectFile(
  state: ChoreographyState,
  editor: EditorState,
  options: ProjectSerializationOptions = {},
): DanceProjectFile {
  const now = new Date().toISOString();
  const { choreography, videoInfo, calibration, autoAnalysis, formationTransitions } = state;
  const analysisPreview = state.analysisPreview ??
    (autoAnalysis?.applicationStatus === "preview" ? autoAnalysis : null);

  return {
    version: "0.1.0",
    appVersion: "0.1.0",
    createdAt: state.projectCreatedAt ?? now,
    modifiedAt: now,
    project: {
      title: choreography.title,
      bpm: 120,
      timeSignature: "4/4",
      dancerCount: getProjectDancerCount({ formations: choreography.formations }),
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
    autoAnalysis: serializeAutoAnalysis(
      autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis,
      options.portable === true,
    ),
    analysisPreview: serializeAutoAnalysis(analysisPreview, options.portable === true),
    reviewSource: state.reviewSource === "current" || !analysisPreview ? "current" : "preview",
    formationTransitions: formationTransitions ?? [],
    editor: {
      ...LEGACY_EDITOR_FIELDS,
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
      ...LEGACY_EDITOR_FIELDS,
      currentTime: importedEditor.currentTime ?? 0,
      playbackSpeed: importedEditor.playbackSpeed ?? 1,
    };
    if (Array.isArray(parsed.formations)) {
      parsed.formations = parsed.formations.map((formation) => normalizeReviewable(withTemplateFields({
        ...formation,
        name: typeof formation.name === "string" ? formation.name : "队形 (已修复)",
        dancers: keepDancersOnStage(formation.dancers),
      })));
    } else {
      parsed.formations = [];
    }
    // 旧文件里的时间条标记（formationMarkers）早就没有界面了，读进来直接丢掉。
    delete (parsed as { formationMarkers?: unknown }).formationMarkers;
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
    const ids = anonymousIdRegistry();
    parsed.formations = ids.formations(parsed.formations);
    if (parsed.autoAnalysis) parsed.autoAnalysis = ids.analysis(parsed.autoAnalysis);
    if (parsed.analysisPreview) parsed.analysisPreview = ids.analysis(parsed.analysisPreview);
    return parsed;
  } catch {
    return null;
  }
}

function normalizeStoredClicks(value: unknown): NonNullable<NonNullable<AutoFormationAnalysisRun["identity"]>["clicks"]> | null {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { pts, points } = item as { pts?: unknown; points?: unknown };
    if (typeof pts !== "number" || !Number.isFinite(pts) || !Array.isArray(points)) return null;
    const clean = points.flatMap((point) => {
      const { dancer, x, y } = (point ?? {}) as { dancer?: unknown; x?: unknown; y?: unknown };
      return typeof dancer === "number" && Number.isInteger(dancer) && dancer >= 1 &&
        typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y) ? [{ dancer, x, y }] : [];
    });
    out.push({ pts, points: clean });
  }
  return out.length > 0 ? out : null;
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
    ? analysis.segments.map(normalizePersistedSegment)
    : [];
  const formations = Array.isArray(analysis.formations)
    ? analysis.formations.map((formation) => normalizeReviewable(withTemplateFields({ ...formation, dancers: keepDancersOnStage(formation.dancers) })))
    : [];

  // 旧存档的分析里还带着时间条标记（formationMarkers），丢掉。
  const { formationMarkers: _droppedMarkers, ...rest } = analysis as AutoFormationAnalysisRun & { formationMarkers?: unknown };
  // 点名记录（补点名用）：形状不对的整条丢掉，补点名就不可用，但不会读坏（审查 41 建议 9）。
  const identity = rest.identity ? { ...rest.identity } : undefined;
  if (identity && identity.clicks !== undefined) {
    const clicks = normalizeStoredClicks(identity.clicks);
    if (clicks) identity.clicks = clicks;
    else delete identity.clicks;
  }
  // 对调记录（可带终点 endTime）与并框事件（2026-11-30 起）：形状不对的条目丢掉；旧项目没有这两样照常打开。
  if (identity) {
    const line = identity.mirrorExclusion;
    const valid = line && [line.a,line.b,line.sidePoint].every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1);
    identity.mirrorExclusion = valid ? line : null;
    identity.corrections = normalizeStoredCorrections((identity as { corrections?: unknown }).corrections);
    const mergeEvents = normalizeStoredMergeEvents((identity as { mergeEvents?: unknown }).mergeEvents);
    if (mergeEvents) identity.mergeEvents = mergeEvents;
    else delete identity.mergeEvents;
  }
  return {
    ...rest,
    ...(identity ? { identity } : {}),
    engine,
    applicationStatus: analysis.applicationStatus ?? "applied",
    frames: normalizedResponse.frames,
    segments,
    formations,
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
 * 标准队形的两个字段（2026-11-30）：rawDancers（归整前的原始站位）同样收进舞台、丢掉读不出数字的人；
 * 不是数组或清洗后一个人都没有就去掉（视为与 dancers 相同）。templateId 不是非空字符串就去掉（按 shape 推）。
 * 旧项目没有这两个字段，原样打开。
 */
function withTemplateFields<T extends Formation>(formation: T): T {
  const out = { ...formation } as T & Record<string, unknown>;
  const raw = (formation as { rawDancers?: unknown }).rawDancers;
  if (Array.isArray(raw)) {
    const clean = keepDancersOnStage(raw as Formation["dancers"]);
    if (clean.length > 0) out.rawDancers = clean;
    else delete out.rawDancers;
  } else {
    delete out.rawDancers;
  }
  const templateId = (formation as { templateId?: unknown }).templateId;
  if (typeof templateId !== "string" || templateId.length === 0) delete out.templateId;
  return out;
}

/**
 * 存档里的队形 / 分析段：needsReview 总是布尔；已确认（needsReview !== true）的项清空 reviewReasons（C-10）。
 * 已删掉的字段读进来时丢掉，不再随项目存回去：复核问题（reviewIssues、unassignedTracks，2026-11-19）
 * 和旧跟踪器的身份断裂记录（identityBreaks，2026-11-25）。
 */
function normalizeReviewable<T extends { needsReview?: unknown; reviewReasons?: unknown }>(
  item: T,
): T & { needsReview: boolean } {
  const needsReview = item.needsReview === true;
  const reviewReasons = needsReview ? normalizeReviewReasons(item.reviewReasons) : undefined;
  const normalized: Record<string, unknown> = {
    ...item,
    needsReview,
  };
  if (reviewReasons) normalized.reviewReasons = reviewReasons;
  else delete normalized.reviewReasons;
  delete normalized.reviewIssues;
  delete normalized.unassignedTracks;
  delete normalized.identityBreaks;
  return normalized as T & { needsReview: boolean };
}

/** 清洗存档里的站定段：除了复核字段外，还校验 positionFrameTimestamps（仅留有限数值数组）与 holdSource（C-10）。 */
function normalizePersistedSegment<
  T extends { needsReview?: unknown; reviewReasons?: unknown; positionFrameTimestamps?: unknown; holdSource?: unknown },
>(segment: T): T & { needsReview: boolean } {
  const normalized = normalizeReviewable(segment) as Record<string, unknown>;
  const rawPos = normalized.positionFrameTimestamps;
  if (Array.isArray(rawPos)) {
    const cleanPos = rawPos.filter((ts): ts is number => typeof ts === "number" && Number.isFinite(ts));
    if (cleanPos.length > 0) normalized.positionFrameTimestamps = cleanPos;
    else delete normalized.positionFrameTimestamps;
  } else {
    delete normalized.positionFrameTimestamps;
  }
  const rawHoldSource = normalized.holdSource;
  if (rawHoldSource !== "core" && rawHoldSource !== "loose" && rawHoldSource !== "stack") {
    delete normalized.holdSource;
  }
  return normalized as T & { needsReview: boolean };
}

/* ─── Persistence ────────────────────────────────────────── */

export interface SavedProjectEntry {
  id: string;
  title: string;
  savedAt: string;
  dancerCount: number;
  hasVideo: boolean;
  hasCalibration: boolean;
  formationCount?: number;
  thumbnailPath?: string | null;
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
    const previousEntry = projectIndex.find((project) => project.id === id);
    const previousMediaPath = previousEntry?.mediaPath ?? null;

    const existingRaw = activeMode === "v1"
      ? (legacyRecords.get(id) ?? null)
      : await AsyncStorage.getItem(projectRecordKey(id));
    if (existingRaw) {
      try {
        const previous = JSON.parse(existingRaw) as DanceProjectFile;
        projectFile.createdAt = previous.createdAt ?? projectFile.createdAt;
      } catch {
        // Previous record was unreadable; keep current createdAt.
      }
    }

    const finalJson = JSON.stringify(projectFile);
    const indexEntry = buildIndexEntryFromFile(id, projectFile);
    const nextEntries = [indexEntry, ...projectIndex.filter((project) => project.id !== id)];

    if (activeMode === "v1") {
      const nextRecords = { ...Object.fromEntries(legacyRecords), [id]: finalJson };
      const payload: PersistedProjectStore = {
        entries: nextEntries.map(toLegacyEntry),
        records: nextRecords,
      };
      await AsyncStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(payload));
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
      legacyRecords.set(id, finalJson);
    } else {
      const recKey = projectRecordKey(id);
      await AsyncStorage.setItem(recKey, finalJson);
      try {
        await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries));
      } catch (error) {
        try {
          if (existingRaw !== null) {
            await AsyncStorage.setItem(recKey, existingRaw);
          } else {
            await removeStorageKey(recKey);
          }
        } catch {
          // Best-effort rollback of per-project record.
        }
        throw error;
      }
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
    }

    const nextMediaPath = indexEntry.mediaPath ?? null;
    if (previousMediaPath && previousMediaPath !== nextMediaPath) {
      try {
        await runOrphanVideoCleanup(collectReferencedVideoMediaPathsLocked());
      } catch {
        // Never fail a completed save due to orphan cleanup.
      }
    }

    return id;
  });
}

export async function loadProject(id: string): Promise<DanceProjectFile | null> {
  await hydrateStore();

  const json = activeMode === "v1"
    ? (legacyRecords.get(id) ?? null)
    : await AsyncStorage.getItem(projectRecordKey(id));
  if (!json) return null;
  return importProjectJSON(json);
}

export async function getProjectList(): Promise<SavedProjectListEntry[]> {
  await hydrateStore();
  return projectIndex.map(toPublicListEntry);
}

export async function deleteProject(id: string): Promise<void> {
  return enqueueWrite(async () => {
    await hydrateStore();
    const nextEntries = projectIndex.filter((project) => project.id !== id);

    if (activeMode === "v1") {
      const records = Object.fromEntries(legacyRecords);
      delete records[id];
      const payload: PersistedProjectStore = {
        entries: nextEntries.map(toLegacyEntry),
        records,
      };
      await AsyncStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(payload));
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
      legacyRecords.delete(id);
    } else {
      await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries));
      try {
        await removeStorageKey(projectRecordKey(id));
      } catch (error) {
        try {
          await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(projectIndex));
        } catch {
          // Best-effort rollback of index on record removal failure.
        }
        throw error;
      }
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
    }

    try {
      await runOrphanVideoCleanup(collectReferencedVideoMediaPathsLocked());
    } catch {
      // Never fail deleteProject due to orphan video cleanup.
    }
  });
}
