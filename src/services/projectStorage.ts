import { anonymousIdRegistry } from "../cv/anonymousIds";
import { withPicturedWedgeName } from "../cv/formationTemplates";
import { buildFormationTimeline, ownRangeOf, timelineDuration } from "../cv/formationTimeline";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import { normalizeVacated } from "../cv/vacatedSpots";
/** T-019: Project storage service — save, load, export, import (v2 per-project keys + v1 all-or-nothing migration). */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile, ProjectDraft, UnfinishedNaming } from "../types/project";
import type { EditorState, MirrorExclusion } from "../types";
import type { Formation } from "../types/formation";
import { getProjectDancerCount } from "../utils/formationLayout";
import { pendingReviewWork } from "../utils/reviewPending";
import {
  normalizeNativePoseAnalysisResponse, normalizeReviewReasons, normalizeStoredCorrections,
  normalizeStoredMergeEvents, normalizeStoredRemovedSpans, normalizeStoredTimes,
} from "./storedAnalysisNormalization";
import type { AutoFormationAnalysisRun, AutoFormationSegment, FormationTransition, NativePoseEngine, NativePoseFrameDetection } from "../types/nativePose";
import { isSafeProjectVideoMediaPath } from "./projectVideoReference";
import { holdDraftMediaForSave } from "./activeDraftMedia";

async function runOrphanVideoCleanup(referencedMediaPaths: Iterable<string>): Promise<string[]> {
  // 类型只写用到的这一个函数；typeof import(...) 会把 expo-file-system 带进测试和回放的编译。
  let videoStorage: { cleanupOrphanProjectVideos: (paths: Iterable<string>) => Promise<string[]> };
  try {
    // Lazy load so pure-Node tests importing serialization helpers do not load expo-file-system.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    videoStorage = require("./projectVideoStorage");
  } catch {
    return [];
  }
  return videoStorage.cleanupOrphanProjectVideos(referencedMediaPaths);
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

/**
 * 这支作品多长（秒），和编排谱上写的是同一个算法。说不准就不写：有视频却不知道视频多长；
 * 或者只有一个手工队形、没定过起止，时间线给它的一秒只是占位。
 */
function projectDuration(
  formations: Formation[],
  run: AutoFormationAnalysisRun | null | undefined,
  video: DanceProjectFile["video"],
): number | undefined {
  if (video && !(video.duration > 0)) return undefined;
  const timeline = buildFormationTimeline(formations, run?.segments, video?.duration);
  if (!video && timeline.length === 1 && timeline[0].estimated) return undefined;
  return timelineDuration(timeline, video?.duration) || undefined;
}

/** 还有几个队形、几段过渡等着点「正确」，和一览标题下面数的是同一份。只看现在这一份，还没换上的新结果不算。 */
function pendingCounts(formations: Formation[], transitions: FormationTransition[]): NonNullable<SavedProjectListEntry["summary"]["pending"]> {
  const { formations: count, transitionsAlone } = pendingReviewWork(formations, transitions);
  return { formations: count, transitionsAlone };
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
  const duration = projectDuration(formations, current.length > 0 ? file.autoAnalysis : file.analysisPreview, file.video);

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
      // 「有新识别结果」只在人还没看过、没决定时提：选了「保留现在的」、停在现在的那一份上，就不再催（盲审第七轮 3.4）。
      hasPreview: preview.length > 0 && (current.length === 0 || file.reviewSource !== "current"),
      unreadable: false,
      recognized: Boolean(file.autoAnalysis || file.analysisPreview),
      ...(current.length > 0 ? { pending: pendingCounts(current, file.formationTransitions ?? []) } : {}),
      ...(duration === undefined ? {} : { duration }),
      ...(file.unfinishedNaming ? { naming: { rounds: file.unfinishedNaming.clicks.length, people: file.unfinishedNaming.expectedPeople } } : {}),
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
      ...(entry.summary.naming ? { naming: entry.summary.naming } : {}),
      ...(entry.summary.duration === undefined ? {} : { duration: entry.summary.duration }),
      ...(entry.summary.recognized === undefined ? {} : { recognized: entry.summary.recognized }),
      ...(entry.summary.pending ? { pending: entry.summary.pending } : {}),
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

/** 文件里「逐帧数据」这一格放什么：真正的帧（补好帧号），或者拼文本时用的占位记号。 */
type FramesWriter = (frames: NativePoseFrameDetection[], fps: number | null) => NativePoseFrameDetection[];

export function stateToProjectFile(
  state: ProjectDraft,
  editor: EditorState,
  options: ProjectSerializationOptions = {},
): DanceProjectFile {
  return buildProjectFile(state, editor, options, framesWithExplicitIndices);
}

function buildProjectFile(
  state: ProjectDraft,
  editor: EditorState,
  options: ProjectSerializationOptions,
  writeFrames: FramesWriter,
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
        // 逐帧结果只在这台手机的缓存里，发给别人的文件不带这个记号。
        ...(videoInfo.scanned && !options.portable ? { scanned: true } : {}),
      };
    })() : state.videoMetadata ? {
      ...state.videoMetadata,
      uri: options.portable ? undefined : state.videoMetadata.uri,
      mediaPath: !options.portable && state.videoMetadata.mediaPath &&
        isSafeProjectVideoMediaPath(state.videoMetadata.mediaPath)
        ? state.videoMetadata.mediaPath : undefined,
      requiresRelink: true,
      ...(options.portable ? { scanned: undefined } : {}),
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
      writeFrames,
    ),
    analysisPreview: serializeAutoAnalysis(analysisPreview, options.portable === true, writeFrames),
    reviewSource: state.reviewSource === "current" || !analysisPreview ? "current" : "preview",
    formationTransitions: formationTransitions ?? [],
    // 换下来的那一份只在自己手机上留着，发给别人的副本只有现在的作品。
    ...(state.replacedWork && !options.portable ? { replacedWork: {
      ...state.replacedWork,
      autoAnalysis: serializeAutoAnalysis(state.replacedWork.autoAnalysis, false, writeFrames),
    } } : {}),
    // 点到一半的点名要配着自己手机上的那段视频，发给别人的副本不带。
    ...(state.unfinishedNaming && !options.portable ? { unfinishedNaming: state.unfinishedNaming } : {}),
    editor: {
      ...LEGACY_EDITOR_FIELDS,
      currentTime: editor.currentTime,
      playbackSpeed: editor.playbackSpeed,
    },
  };
}

/**
 * 逐帧数据的 JSON 文本，按帧数组本身记住。存档里 99% 是这一段，而改队形、改名、挪人都不换这个数组：
 * 一份帧数组只序列化一次，之后每次保存直接拼进去，普通修改的保存只花几毫秒。
 * 帧数组被丢掉（换项目、重新识别）时文本跟着回收。
 */
const framesJsonByArray = new WeakMap<object, { fps: number | null; length: number; json: string }>();

/** 一份存档：json 是写盘的全文；outline 是同一份内容去掉逐帧数据后的独立副本（列表摘要从它取，不再碰调用方的对象）。 */
interface ProjectRecord {
  json: string;
  outline: DanceProjectFile;
}

function serializeProjectFile(
  state: ProjectDraft,
  editor: EditorState,
  options: ProjectSerializationOptions,
): { json: string; outlineJson: string; slots: string[] } {
  const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const slots: Array<{ token: string; json: string }> = [];
  const file = buildProjectFile(state, editor, options, (frames, fps) => {
    let cached = framesJsonByArray.get(frames);
    // 约定：帧数组只整个换、不就地改（reducer 和算法都这样）。长度对不上说明有人就地增删过，重新序列化。
    if (!cached || cached.fps !== fps || cached.length !== frames.length) {
      cached = { fps, length: frames.length, json: JSON.stringify(framesWithExplicitIndices(frames, fps)) };
      framesJsonByArray.set(frames, cached);
    }
    const token = `choreo-frames:${nonce}:${slots.length}`;
    slots.push({ token, json: cached.json });
    return token as unknown as NativePoseFrameDetection[];
  });
  // 先把去帧的小文件序列化（帧的位置是带引号的记号），再把记住的帧文本拼到记号的位置上：
  // 结果和整份直接 JSON.stringify 逐字节相同。
  const outlineJson = JSON.stringify(file);
  const parts: string[] = [];
  let from = 0;
  for (const slot of slots) {
    const quoted = `"${slot.token}"`;
    const at = outlineJson.indexOf(quoted, from);
    // 记号必须按顺序各出现一次；不是这样（项目内容里恰好有同样的字）就老老实实整份序列化。
    if (at < 0 || outlineJson.indexOf(quoted, at + quoted.length) >= 0) {
      const json = JSON.stringify(stateToProjectFile(state, editor, options));
      return { json, outlineJson: json, slots: [] };
    }
    parts.push(outlineJson.slice(from, at), slot.json);
    from = at + quoted.length;
  }
  parts.push(outlineJson.slice(from));
  return { json: parts.join(""), outlineJson, slots: slots.map((slot) => slot.token) };
}

/** 调用当时的项目内容定稿成一份存档：全程只序列化一次，之后调用方再改 state 也不影响它。 */
export function serializeProjectRecord(
  state: ProjectDraft,
  editor: EditorState,
  options: ProjectSerializationOptions = {},
): ProjectRecord {
  const { json, outlineJson, slots } = serializeProjectFile(state, editor, options);
  const outline = JSON.parse(outlineJson) as DanceProjectFile;
  for (const analysis of [outline.autoAnalysis, outline.analysisPreview, outline.replacedWork?.autoAnalysis]) {
    if (analysis && slots.includes(analysis.frames as unknown as string)) analysis.frames = [];
  }
  return { json, outline };
}

/** 本 App 写的存档开头固定是这三个字段：创建时间不用解析整份存档就能读、能换。 */
const RECORD_HEAD = /^(\{"version":"[^"\\]*","appVersion":"[^"\\]*","createdAt":)"([^"\\]*)"/;
const RECORD_HEAD_SCAN = 256;

/** 存档原文里的创建时间；读不出来返回 undefined。开头不是本 App 的写法才整份解析。 */
function readStoredCreatedAt(json: string): unknown {
  const head = json.slice(0, RECORD_HEAD_SCAN).match(RECORD_HEAD);
  if (head) return head[2];
  try {
    return (JSON.parse(json) as { createdAt?: unknown } | null)?.createdAt ?? undefined;
  } catch {
    return undefined;
  }
}

/** 把存档全文里的创建时间换成 createdAt（同一个作品反复保存，创建时间以第一次存下的为准）。 */
function recordJsonWithCreatedAt(json: string, createdAt: unknown): string {
  const head = json.slice(0, RECORD_HEAD_SCAN).match(RECORD_HEAD);
  if (!head) {
    const file = JSON.parse(json) as { createdAt?: unknown };
    file.createdAt = createdAt;
    return JSON.stringify(file);
  }
  return head[2] === createdAt ? json : head[1] + JSON.stringify(createdAt) + json.slice(head[0].length);
}

export function exportProjectJSON(
  state: ProjectDraft,
  editor: EditorState,
): string {
  // 不带缩进：文件几乎全是逐帧数字，带缩进会大一倍多，分享、上传、对方打开都跟着变慢。
  return serializeProjectFile(state, editor, { portable: true }).json;
}

/** 有效的导出帧率（优先 sampleFps）；不可用返回 null。 */
function explicitFps(analysis: AutoFormationAnalysisRun): number | null {
  const fps = Number.isFinite(analysis.sampleFps) && analysis.sampleFps > 0
    ? analysis.sampleFps
    : analysis.fps;
  return typeof fps === "number" && Number.isFinite(fps) && fps > 0 ? fps : null;
}

const framesWithExplicitIndices: FramesWriter = (frames, fps) => fps === null
  ? frames
  : frames.map((frame) => {
      if (Number.isFinite(frame.frameIndex)) return frame;
      // 时间戳不是有限数时不写，避免序列化出 null 帧号。
      if (!Number.isFinite(frame.timestamp)) return frame;
      return { ...frame, frameIndex: Math.round(frame.timestamp * fps) };
    });

function analysisWithFrames(
  analysis: AutoFormationAnalysisRun,
  writeFrames: FramesWriter,
): AutoFormationAnalysisRun {
  const fps = explicitFps(analysis);
  const frames = Array.isArray(analysis.frames) ? writeFrames(analysis.frames, fps) : analysis.frames;
  // fps 不可用时两个字段都不写：缺字段由研究侧按设计报错，绝不用数组下标冒充帧号。
  if (fps === null) return frames === analysis.frames ? analysis : { ...analysis, frames };
  return { ...analysis, fps, frames };
}

/** 导出时补每帧 `frameIndex` 与顶层 `fps`（T1-4 一致性实验要求，研究侧 `convert_iphone_export()` 直接读这两个字段）。 */
export function withExplicitFrameIndices(
  analysis: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  return analysisWithFrames(analysis, framesWithExplicitIndices);
}

function serializeAutoAnalysis(
  analysis: AutoFormationAnalysisRun | null,
  portable: boolean,
  writeFrames: FramesWriter,
): AutoFormationAnalysisRun | null {
  if (!analysis) {
    return null;
  }
  const withIndices = analysisWithFrames(analysis, writeFrames);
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

/** 存着的队形读进来：名字一定是字符串，站位都在舞台里；不是列表就是没有。 */
function storedFormations(stored: unknown): Formation[] {
  return Array.isArray(stored) ? (stored as Formation[]).filter(isStoredObject).map((formation) => normalizeReviewable(withTemplateFields({
    ...formation,
    name: typeof formation.name === "string" ? formation.name : "队形 (已修复)",
    dancers: keepDancersOnStage(formation.dancers),
  }))) : [];
}

function isStoredObject(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 存着的过渡读进来：缺编号、缺起止时间的丢掉。 */
function storedTransitions(stored: unknown): FormationTransition[] {
  return Array.isArray(stored) ? (stored as FormationTransition[]).filter(
    (transition) =>
      transition &&
      typeof transition.transitionId === "string" &&
      typeof transition.fromFormationId === "string" &&
      typeof transition.toFormationId === "string" &&
      typeof transition.startTime === "number" &&
      typeof transition.endTime === "number" &&
      Number.isFinite(transition.startTime) &&
      Number.isFinite(transition.endTime),
  ) : [];
}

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
    parsed.formations = storedFormations(parsed.formations);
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
    parsed.formationTransitions = storedTransitions(parsed.formationTransitions);
    const ids = anonymousIdRegistry();
    parsed.formations = ids.formations(parsed.formations);
    if (parsed.autoAnalysis) parsed.autoAnalysis = ids.analysis(parsed.autoAnalysis);
    if (parsed.analysisPreview) parsed.analysisPreview = ids.analysis(parsed.analysisPreview);
    const replaced = parsed.replacedWork;
    const replacedFormations = replaced && typeof replaced === "object" ? storedFormations(replaced.formations) : [];
    if (replaced && replacedFormations.length > 0) {
      const own = anonymousIdRegistry();
      const analysis = replaced.autoAnalysis && typeof replaced.autoAnalysis === "object" ? normalizePersistedAutoAnalysis(replaced.autoAnalysis) : null;
      parsed.replacedWork = {
        formations: own.formations(replacedFormations),
        autoAnalysis: analysis && own.analysis(analysis),
        formationTransitions: storedTransitions(replaced.formationTransitions),
      };
    } else delete parsed.replacedWork;
    const naming = normalizeUnfinishedNaming(parsed.unfinishedNaming);
    if (naming) parsed.unfinishedNaming = naming;
    else delete parsed.unfinishedNaming;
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

/** 存着的镜子线：三个点都在画面里才算数。 */
function normalizeMirrorLine(value: unknown): MirrorExclusion | null {
  const line = value as MirrorExclusion | null | undefined;
  return line && [line.a, line.b, line.sidePoint].every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
    p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) ? line : null;
}

/** 点到一半的点名：人数、每次点名都得是好的才接着点；坏了就当没点过，不能拿半对的点去认人。 */
function normalizeUnfinishedNaming(value: unknown): UnfinishedNaming | null {
  if (!value || typeof value !== "object") return null;
  const { expectedPeople, clicks, skipped, mirrorExclusion, finished } = value as Partial<Record<keyof UnfinishedNaming, unknown>>;
  if (typeof expectedPeople !== "number" || !Number.isInteger(expectedPeople) || expectedPeople < 1 || expectedPeople > MAX_EXPECTED_PEOPLE) return null;
  const stored = normalizeStoredClicks(clicks);
  if (!stored || stored.some((click) => click.points.some((point) => point.dancer > expectedPeople))) return null;
  return {
    expectedPeople,
    clicks: stored,
    skipped: Array.isArray(skipped) ? skipped.filter((time): time is number => typeof time === "number" && Number.isFinite(time)) : [],
    mirrorExclusion: normalizeMirrorLine(mirrorExclusion),
    finished: finished === true,
  };
}

function normalizePersistedAutoAnalysis(
  analysis: AutoFormationAnalysisRun,
): AutoFormationAnalysisRun {
  // 2026-11 起只有 coreml 和 vision-2d；更早的 MediaPipe 记录不再支持，按正式引擎标。
  const engine: NativePoseEngine = analysis.engine === "vision-2d" || (typeof analysis.model === "string" && analysis.model.toLowerCase().includes("vision"))
    ? "vision-2d"
    : "coreml";
  const normalizedResponse = normalizeNativePoseAnalysisResponse(analysis, engine);
  const segments = Array.isArray(analysis.segments)
    ? analysis.segments.filter(isStoredObject).map(normalizePersistedSegment)
    : [];

  // 旧存档的分析里还带着时间条标记（formationMarkers），丢掉。
  const { formationMarkers: _droppedMarkers, ...rest } = analysis as AutoFormationAnalysisRun & { formationMarkers?: unknown };
  // 再次分享时要脱敏，不能把损坏的路径交给字符串处理。
  if (!isStoredObject(rest.nativeDiagnostics)) delete rest.nativeDiagnostics;
  else if (rest.nativeDiagnostics && typeof rest.nativeDiagnostics.inputUri !== "string") {
    rest.nativeDiagnostics = { ...rest.nativeDiagnostics, inputUri: "" };
  }
  // 人数参与数组分配和逐人循环。坏值按未知处理，保留原站位与逐帧编号，停用依赖准确人数的重算。
  const count = analysis.expectedPeople;
  const validCount = Number.isInteger(count) && count >= 1 && count <= MAX_EXPECTED_PEOPLE;
  // 点位按下标对应编号，不能滤掉中间一项让后面的人串号。旧版允许空数组。
  if (!validCount || !Array.isArray(rest.targetPoints) ||
      !rest.targetPoints.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))) {
    delete rest.targetPoints;
  }
  // 点名记录（补点名用）：形状不对的整条丢掉，补点名就不可用，但不会读坏（审查 41 建议 9）。
  if (!isStoredObject(rest.identity)) delete rest.identity;
  const identity = rest.identity ? { ...rest.identity } : undefined;
  if (identity && identity.clicks !== undefined) {
    const clicks = normalizeStoredClicks(identity.clicks);
    if (clicks && validCount) identity.clicks = clicks;
    else delete identity.clicks;
  }
  // 对调记录（可带终点 endTime）与并框事件（2026-11-30 起）：形状不对的条目丢掉；旧项目没有这两样照常打开。
  if (identity) {
    identity.anchorTimes = normalizeStoredTimes(identity.anchorTimes);
    const removed = normalizeStoredRemovedSpans(identity.removedSpans);
    if (removed.length > 0) identity.removedSpans = removed;
    else delete identity.removedSpans;
    identity.mirrorExclusion = normalizeMirrorLine(identity.mirrorExclusion);
    identity.corrections = normalizeStoredCorrections((identity as { corrections?: unknown }).corrections);
    // 「只在这个队形里对调」的记录（2026-12-25 起）：形状和对调记录一样；没有或清完为空就不留这个字段。
    const scopedSwaps = normalizeStoredCorrections((identity as { scopedSwaps?: unknown }).scopedSwaps);
    if (scopedSwaps.length > 0) identity.scopedSwaps = scopedSwaps;
    else delete identity.scopedSwaps;
    const mergeEvents = normalizeStoredMergeEvents((identity as { mergeEvents?: unknown }).mergeEvents);
    if (mergeEvents) identity.mergeEvents = mergeEvents;
    else delete identity.mergeEvents;
  }
  return {
    ...rest,
    ...(identity ? { identity } : {}),
    engine,
    model: normalizedResponse.model,
    expectedPeople: validCount ? count : 0,
    applicationStatus: analysis.applicationStatus ?? "applied",
    frames: normalizedResponse.frames,
    segments,
    formations: storedFormations(analysis.formations),
    formationTransitions: storedTransitions(analysis.formationTransitions),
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
      // 一览、编辑和采用新结果都要读姓名。坏名字只回退为编号，不连带更改站位或深度提示。
      const named = typeof dancer.name === "string" ? dancer
        : { ...dancer, name: dancer.unidentified || !Number.isFinite(dancer.id) ? "?" : String(dancer.id) };
      return x === dancer.x && y === dancer.y ? named : { ...named, x, y, depthUncertain: true };
    });
}

/**
 * 标准队形的两个字段（2026-11-30）：rawDancers（归整前的原始站位）同样收进舞台、丢掉读不出数字的人；
 * 不是数组或清洗后一个人都没有就去掉（视为与 dancers 相同）。templateId 不是非空字符串就去掉（按 shape 推）。
 * 旧项目没有这两个字段，原样打开。自动名里两种 V 的旧叫法顺手换成现在的（见 withPicturedWedgeName）。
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
  // 亲手定的起止时间（2026-12-25）：两个都是数、结束晚于开始才留，否则一起去掉（按识别 / 推算的起止）。
  if (!ownRangeOf(formation as Pick<Formation, "startTime" | "endTime">)) { delete out.startTime; delete out.endTime; }
  // 去掉人时记下的站位（2026-12-25）：形状不对就不留，加人时按没有记录处理。
  const vacated = normalizeVacated((formation as { vacated?: unknown }).vacated);
  if (vacated) out.vacated = vacated;
  else delete out.vacated;
  return withPicturedWedgeName(out);
}

/**
 * 存档里的队形 / 分析段：needsReview 总是布尔；不待确认（needsReview !== true）的项清空 reviewReasons（C-10）。
 * confirmed（有人点过「正确」，2026-12-26 起）只在写明是 true、又不待确认时留；旧存档没有，分不出来就不补。
 * 已删掉的字段读进来时丢掉，不再随项目存回去：复核问题（reviewIssues、unassignedTracks，2026-11-19）
 * 和旧跟踪器的身份断裂记录（identityBreaks，2026-11-25）。
 */
function normalizeReviewable<T extends { needsReview?: unknown; reviewReasons?: unknown; confirmed?: unknown }>(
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
  if (needsReview || item.confirmed !== true) delete normalized.confirmed;
  delete normalized.reviewIssues;
  delete normalized.unassignedTracks;
  delete normalized.identityBreaks;
  return normalized as T & { needsReview: boolean };
}

/** 来源帧是复核必读的列表；缺少位置帧时仍走旧版回退。 */
function normalizePersistedSegment(segment: AutoFormationSegment): AutoFormationSegment {
  const normalized = normalizeReviewable(segment);
  normalized.dancers = keepDancersOnStage(segment.dancers);
  normalized.sourceFrameTimestamps = normalizeStoredTimes(segment.sourceFrameTimestamps);
  const positions = normalizeStoredTimes(segment.positionFrameTimestamps);
  if (positions.length > 0) normalized.positionFrameTimestamps = positions;
  else delete normalized.positionFrameTimestamps;
  const rawHoldSource = normalized.holdSource;
  if (rawHoldSource !== "core" && rawHoldSource !== "loose" && rawHoldSource !== "stack") {
    delete normalized.holdSource;
  }
  return normalized;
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
    /** 点名点到一半的作品：已经点完几次、按几位舞者点的。首页的卡片照着写「点开接着点」。 */
    naming?: { rounds: number; people: number };
    /** 多长（秒）、有没有识别结果。2026-12-25 起记；更早存的、之后没再存过的作品没有，也不为了它们去读整份存档。 */
    duration?: number;
    recognized?: boolean;
    /** 有队形的作品还有几个队形、几段过渡待确认。2026-12-26 起记；更早存的由 fillPendingCounts 补。 */
    pending?: { formations: number; transitionsAlone: number };
  };
}

export async function saveProject(
  state: ProjectDraft,
  editor: EditorState,
): Promise<string> {
  const id = state.projectId;
  // 调用当时就定稿（唯一一次序列化）：之后排队、读盘期间调用方再改 state 也不影响这次保存。
  const record = serializeProjectRecord(state, editor);
  // 先保护这次快照，连排在它前面的清理也不能删掉它的视频。写成功后由索引接手。
  const release = holdDraftMediaForSave(extractSafeMediaPath(record.outline));
  return enqueueWrite(async () => {
    await hydrateStore();
    const projectFile = record.outline;
    const previousEntry = projectIndex.find((project) => project.id === id);
    const previousMediaPath = previousEntry?.mediaPath ?? null;

    // 旧存档只留原文：索引写失败时原样放回去，创建时间从它的开头读，不解析。
    const existingRaw = activeMode === "v1"
      ? (legacyRecords.get(id) ?? null)
      : await AsyncStorage.getItem(projectRecordKey(id));
    const storedCreatedAt = existingRaw ? readStoredCreatedAt(existingRaw) : undefined;
    const finalJson = storedCreatedAt === undefined
      ? record.json
      : recordJsonWithCreatedAt(record.json, storedCreatedAt);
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
  }).finally(release);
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

/** 这次打开 App 已经试过、读不出来的存档：不每回到一次首页就再读一遍。 */
const unreadablePending = new Set<string>();

/**
 * 给旧摘要补上「还有几个待确认」。它不像长度那样可以不写：不补的话，还没检查完的旧作品照旧亮着绿点写「可继续编辑」。
 * 一份存档有几兆，所以列表先出来，再一份一份读；补上就写回摘要，每支作品只读这一次。
 * 只看队形和过渡两样，不把逐帧数据也整理一遍。读不出来的不写，照旧说法。返回有没有补上什么。
 */
export async function fillPendingCounts(): Promise<boolean> {
  await hydrateStore();
  if (activeMode === "v1") return false;
  const missing = (entry: PersistedV2IndexEntry) => entry.summary.hasFormations && !entry.summary.pending && !unreadablePending.has(entry.id);
  const found = new Map<string, NonNullable<SavedProjectListEntry["summary"]["pending"]>>();
  for (const { id } of projectIndex.filter(missing)) {
    try {
      const file = JSON.parse(await AsyncStorage.getItem(projectRecordKey(id)) ?? "null") as Partial<DanceProjectFile> | null;
      const formations = storedFormations(file?.formations);
      if (formations.length > 0) found.set(id, pendingCounts(formations, storedTransitions(file?.formationTransitions)));
      else unreadablePending.add(id);
    } catch { unreadablePending.add(id); }
  }
  if (found.size === 0) return false;
  return enqueueWrite(async () => {
    // 读的这一会儿里又存过的，摘要已经是新的，不拿旧的盖上去。
    const nextEntries = projectIndex.map((entry) => {
      const pending = missing(entry) ? found.get(entry.id) : undefined;
      return pending ? { ...entry, summary: { ...entry.summary, pending } } : entry;
    });
    projectIndex.splice(0, projectIndex.length, ...nextEntries);
    // 写不进去也不要紧：这次先照补好的显示，下次再补。
    await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries)).catch(() => undefined);
    return true;
  });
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
