import { anonymousIdRegistry } from "../cv/anonymousIds";
import { withPicturedWedgeName } from "../cv/formationTemplates";
import { buildFormationTimeline, ownRangeOf, timelineDuration } from "../cv/formationTimeline";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import { canonicalRemovedSpans, framesCarryBoxSource, sanitizeDancerOrigins } from "../cv/slotOccupancy";
import { normalizeVacated } from "../cv/vacatedSpots";
/** T-019: Project storage service — save, load, export, import (v2 per-project keys + v1 all-or-nothing migration). */

import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DanceProjectFile, ProjectDraft, UnfinishedNaming } from "../types/project";
import type { EditorState, MirrorExclusion } from "../types";
import type { Formation } from "../types/formation";
import { getProjectDancerCount } from "../utils/formationLayout";
import { PLAYBACK_SPEED_CYCLE } from "../utils/playbackSpeed";
import { pendingReviewWork } from "../utils/reviewPending";
import { readableCalibration } from "../utils/stageCoords";
import {
  normalizeNativePoseAnalysisResponse, normalizeReviewReasons, normalizeStoredCorrections,
  normalizeStoredMergeEvents, normalizeStoredRemovedSpans, normalizeStoredTimes, normalizeRouteEvidence,
} from "./storedAnalysisNormalization";
import type { AutoFormationAnalysisRun, AutoFormationSegment, FormationTransition, NativePoseEngine, NativePoseFrameDetection } from "../types/nativePose";
import { isSafeProjectVideoMediaPath } from "./projectVideoReference";
import { holdDraftMediaForSave } from "./activeDraftMedia";
import { createLocalProjectIdentity, DEFAULT_PROJECT_TITLE } from "./projectIdentity";
import { portableAnalysis, portableCalibration, portableFormation, portableVideo } from "./portableProject";

async function runOrphanVideoCleanup(referencedMediaPaths: Iterable<string>): Promise<string[]> {
  // 类型只写用到的这一个函数；typeof import(...) 会把 expo-file-system 带进测试和回放的编译。
  let videoStorage: {
    cleanupOrphanProjectVideos: (paths: Iterable<string>, verify: typeof recordMediaPathsLocked) => Promise<string[]>;
  };
  try {
    // Lazy load so pure-Node tests importing serialization helpers do not load expo-file-system.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    videoStorage = require("./projectVideoStorage");
  } catch {
    return [];
  }
  return videoStorage.cleanupOrphanProjectVideos(referencedMediaPaths, recordMediaPathsLocked);
}

/* ─── Storage backend ────────────────────────────────────── */

const LEGACY_STORAGE_KEY = "choreostage.projects.v1";
const PROJECT_INDEX_KEY = "choreostage.projects.index.v2";
const PENDING_WRITE_KEY = "choreostage.projects.pending.v2";
const PROJECT_RECORD_KEY_PREFIX = "choreostage.project.";
const PROJECT_RECORD_KEY_SUFFIX = ".v2";

export type StorageMigrationStatus = "none" | "migrated" | "pending-retry";

function projectRecordKey(id: string): string {
  return `${PROJECT_RECORD_KEY_PREFIX}${id}${PROJECT_RECORD_KEY_SUFFIX}`;
}

/** 网页的并发版本只属于本机索引，不写进作品文件和公开列表。 */
type StoredEntry = SavedProjectEntry & { writeId?: string };

interface PersistedProjectStore {
  entries: StoredEntry[];
  records: Record<string, string>;
}

interface PersistedV2IndexEntry extends StoredEntry {
  formationCount: number;
  thumbnailPath: string | null;
  mediaPath?: string | null;
  /** 索引和正文写入中断时，旧视频留到这支作品下次成功保存或明确删除。 */
  recoveryMediaPaths?: string[];
  summary: SavedProjectListEntry["summary"];
}

interface PersistedV2Index {
  version: 2;
  entries: PersistedV2IndexEntry[];
  deleting?: PendingDelete;
}

const projectIndex: PersistedV2IndexEntry[] = [];
const legacyRecords: Map<string, string> = new Map();
// 只在 iOS 旧库仍内联时留一份原文（最多 1024 字符），用于首次转为外部文件失败时恢复清单。
let inlineLegacyJSON: string | null = null;
let activeMode: "v2" | "v1" = "v2";
let migrationStatus: StorageMigrationStatus = "none";
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let writeQueue: Promise<void> = Promise.resolve();
// 分开记住编辑器实际打开的版本。回首页刷新摘要或读取另一支作品不能授权旧草稿覆盖新内容。
const openedWebVersions = new Map<string, string>();
function entryVersion(entry: StoredEntry): string {
  return entry.writeId ?? `legacy:${entry.savedAt}`;
}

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
  if (video && (!Number.isFinite(video.duration) || video.duration <= 0)) return undefined;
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
      savedAt: fallback?.savedAt ?? "",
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
  const mediaPath = extractSafeMediaPath(file);
  const cleanupPath = videoPathForCleanup(file);

  return {
    id,
    title: file.project.title ?? DEFAULT_PROJECT_TITLE,
    savedAt: file.modifiedAt ?? fallback?.savedAt ?? "",
    dancerCount: getProjectDancerCount({ formations }),
    hasVideo: file.video != null,
    hasCalibration: file.calibration?.calibrated ?? false,
    formationCount: formations.length,
    thumbnailPath: null,
    mediaPath,
    ...(cleanupPath && cleanupPath !== mediaPath ? { recoveryMediaPaths: [cleanupPath] } : {}),
    summary: {
      formation,
      hasFormations: current.length > 0,
      // 「有新识别结果」只在人还没看过、没决定时提：选了「保留现在的」、停在现在的那一份上，就不再催（盲审第七轮 3.4）。
      hasPreview: preview.length > 0 && (current.length === 0 || file.reviewSource !== "current"),
      unreadable: false,
      recognized: Boolean(file.autoAnalysis || file.analysisPreview),
      ...(file.replacedWork?.formations.length ? { replacedCount: file.replacedWork.formations.length } : {}),
      ...(current.length > 0 ? { pending: pendingCounts(current, file.formationTransitions ?? []) } : {}),
      ...(duration === undefined ? {} : { duration }),
      ...(file.unfinishedNaming ? { naming: { rounds: file.unfinishedNaming.clicks.length, people: file.unfinishedNaming.expectedPeople } } : {}),
    },
  };
}

function buildIndexEntryFromRaw(entry: StoredEntry, rawJson: string | undefined): PersistedV2IndexEntry {
  const file = typeof rawJson === "string" ? importProjectJSON(rawJson) : null;
  if (!file) {
    return buildIndexEntryFromFile(entry.id, null, entry, rawJson);
  }
  const built = buildIndexEntryFromFile(entry.id, file, entry, rawJson);
  return {
    ...built,
    ...(entry.writeId && { writeId: entry.writeId }),
    title: entry.title || built.title,
    savedAt: entry.savedAt ?? built.savedAt,
  };
}

function toLegacyEntry(entry: PersistedV2IndexEntry): StoredEntry {
  return {
    ...(entry.writeId && { writeId: entry.writeId }),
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
      ...(Number.isSafeInteger(entry.summary.replacedCount) && (entry.summary.replacedCount ?? 0) > 0
        ? { replacedCount: entry.summary.replacedCount } : {}),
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

async function parseV2Index(raw: string, saving?: PendingSave): Promise<PersistedV2Index> {
  const data = JSON.parse(raw) as PersistedV2Index;
  if (
    !data || typeof data !== "object" ||
    data.version !== 2 ||
    !Array.isArray(data.entries) ||
    !data.entries.every((entry) =>
      entry && typeof entry === "object" &&
      typeof entry.id === "string" &&
      (typeof entry.title === "string" || entry.title == null) &&
      entry.summary && typeof entry.summary === "object" && !Array.isArray(entry.summary))
  ) {
    throw new Error("Saved project storage is invalid; existing data has been preserved.");
  }
  // 旧版从 v1 迁移时，索引标题是空串、正文也没有标题，会写出缺标题的 v2 项。
  // 只核实这几份正文。列表先在内存里恢复，下次正常保存再写回，不改原文。
  for (const entry of data.entries) {
    if (entry.title != null) continue;
    const record = await AsyncStorage.getItem(projectRecordKey(entry.id));
    const file = record ? importProjectJSON(record) : null;
    const resuming = saving?.id === entry.id && saving.savedAt === file?.modifiedAt;
    if (!file || (file.project.title != null && !resuming)) {
      throw new Error("Saved project storage is invalid; existing data has been preserved.");
    }
    entry.title = DEFAULT_PROJECT_TITLE;
    entry.hasVideo = file.video != null;
  }
  return data;
}

// iOS AsyncStorage 2.2 把 <= 1024 字符写进清单。外部文件缩回清单时先删文件才写清单，
// 在这两步之间退出会丢整份数据。给旧库、本机索引和已在文件里的正文补 JSON 尾部空白。
const IOS_INLINE_LIMIT = 1024;
function externalJSON(json: string): string {
  return process.env.EXPO_OS === "ios" ? json.padEnd(IOS_INLINE_LIMIT + 1, " ") : json;
}

function serializeV2Index(entries: PersistedV2IndexEntry[], deleting?: PendingDelete): string {
  const payload: PersistedV2Index = { version: 2, entries, deleting };
  return externalJSON(JSON.stringify(payload));
}

async function writeLegacyStore(payload: PersistedProjectStore): Promise<void> {
  const json = externalJSON(JSON.stringify(payload));
  try {
    await AsyncStorage.setItem(LEGACY_STORAGE_KEY, json);
    inlineLegacyJSON = null;
  } catch (error) {
    // 清单写失败时，原生内存可能已改为引用新文件。先还原，否则写任何偏好都会连带提交失败的修改。
    if (inlineLegacyJSON !== null) {
      try { await AsyncStorage.setItem(LEGACY_STORAGE_KEY, inlineLegacyJSON); } catch { /* 保留原始写入错误 */ }
    }
    throw error;
  }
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
  const rollback = new Map<string, { prior: string | null; json: string }>();
  const ios = process.env.EXPO_OS === "ios";
  let removingLegacy = false;

  try {
    // iOS 在清单落盘前就能读到新值，即使 setItem 最终拒绝，也必须能撤销这次写入。
    // 旧库仍可用时，不能把之前就存在的另一份正文当成临时文件删掉。
    const existing = typeof AsyncStorage.getAllKeys === "function"
      ? new Set(await AsyncStorage.getAllKeys()) : null;
    async function writePart(key: string, json: string, label: string) {
      const prior = existing && !existing.has(key) ? null : await AsyncStorage.getItem(key);
      if (prior && prior.length > IOS_INLINE_LIMIT) json = externalJSON(json);
      if (ios) rollback.set(key, { prior, json });
      await AsyncStorage.setItem(key, json);
      if (!ios) rollback.set(key, { prior, json });
      if (await AsyncStorage.getItem(key) !== json) {
        throw new Error(`Migration verification failed for ${label}`);
      }
    }
    for (const [id, rawJson] of Object.entries(legacyData.records)) {
      await writePart(projectRecordKey(id), rawJson, `project ${id}`);
    }

    const indexJson = serializeV2Index(entries);
    await writePart(PROJECT_INDEX_KEY, indexJson, "project index");
    // 字节相同仍可能是下次启动读不了的索引。按冷启动的规则验证后再移除旧库。
    await parseV2Index(indexJson);

    if (typeof AsyncStorage.removeItem !== "function") {
      throw new Error("AsyncStorage.removeItem is unavailable");
    }
    removingLegacy = true;
    await AsyncStorage.removeItem(LEGACY_STORAGE_KEY);
    return { ok: true, entries };
  } catch {
    // iOS 可能先移除外部文件，最后写清单才失败。若旧库已经不在，V2 是唯一核验过的副本。
    // 只有能读回旧库才撤销这次迁移；读失败时不清理，下一次从存储重新判定。
    if (removingLegacy) {
      let remaining: string | null;
      try { remaining = await AsyncStorage.getItem(LEGACY_STORAGE_KEY); }
      catch (error) { hydrated = false; throw error; }
      if (remaining === null) return { ok: true, entries };
    }
    // 先腾出临时副本占用的空间，再还原原有键。连续拒绝时停止重试，仍以旧库为准。
    for (const [key, { prior, json }] of rollback) {
      if (prior !== null) continue;
      try { await removeStorageKey(key); }
      catch {
        // iOS 内存里已删、清单落盘失败时，直接再删会跳过清单写入。
        // 仅对本次内联临时稿重建该键，让第二次删除确实刷新清单。
        if (ios && json.length <= IOS_INLINE_LIMIT) {
          await AsyncStorage.setItem(key, json).catch(() => undefined);
        }
        await removeStorageKey(key).catch(() => undefined);
      }
    }
    for (const [key, { prior, json }] of rollback) {
      if (prior === null) continue;
      // 目标写入前就已拒绝时，内联原件仍在，不需要改变其存储形式。
      if (ios && prior.length <= IOS_INLINE_LIMIT && await AsyncStorage.getItem(key).catch(() => null) === prior) continue;
      const restore = () => AsyncStorage.setItem(key, json.length > IOS_INLINE_LIMIT ? externalJSON(prior) : prior);
      try { await restore(); } catch { await restore().catch(() => undefined); }
    }
    return { ok: false };
  }
}

type PendingSave = { id: string; op: "save"; savedAt: string; recoveryMediaPaths?: string[]; writeId?: string };
type PendingDelete = {
  id: string; op: "delete"; recoveryMediaPaths?: string[]; writeId?: string;
  title?: string; savedAt?: string;
};
let recoveryNeedsWrite = false;

/** 第二处没写成就撤销第一处。两处都失败时下次先从磁盘恢复，不能拿旧索引继续写。 */
async function commitProjectChange(
  first: () => Promise<void>, second: () => Promise<void>, undoFirst: () => Promise<void>, undoSecond: () => Promise<void>,
): Promise<void> {
  let firstComplete = false;
  try {
    await first();
    firstComplete = true;
    await second();
  } catch (error) {
    // iOS 的清单落盘失败时，内存清单和独立文件可能已经被改写，拒绝的那一步也要还原。
    if (firstComplete && process.env.EXPO_OS === "ios") {
      try { await undoSecond(); } catch { hydrated = false; }
    }
    if (firstComplete || process.env.EXPO_OS === "ios") {
      try { await undoFirst(); } catch { hydrated = false; }
    }
    throw error;
  }
}

function keepPreviousMedia(entry: PersistedV2IndexEntry, previous?: Pick<PersistedV2IndexEntry, "mediaPath" | "recoveryMediaPaths">): void {
  if (!previous) return;
  const paths = new Set(entry.recoveryMediaPaths);
  if (Array.isArray(previous.recoveryMediaPaths)) {
    for (const path of previous.recoveryMediaPaths) {
      if (typeof path === "string" && isSafeProjectVideoMediaPath(path)) paths.add(path);
    }
  }
  if (typeof previous.mediaPath === "string" && isSafeProjectVideoMediaPath(previous.mediaPath) && previous.mediaPath !== entry.mediaPath) {
    paths.add(previous.mediaPath.split("/").filter(part => part && part !== ".").join("/"));
  }
  if (paths.size) entry.recoveryMediaPaths = [...paths];
}

async function readV2Entries(indexRaw: string | null): Promise<PersistedV2IndexEntry[]> {
  const marker = await AsyncStorage.getItem(PENDING_WRITE_KEY);
  const saving: PendingSave | undefined = marker === null ? undefined : JSON.parse(marker);
  if (saving !== undefined && (saving?.op !== "save" || typeof saving.id !== "string" || typeof saving.savedAt !== "string")) {
    throw new Error("Invalid pending project save");
  }
  const index = indexRaw === null ? { entries: [], version: 2 as const } : await parseV2Index(indexRaw, saving);
  let { entries } = index;
  const pending = index.deleting ?? saving;
  if (!pending) return entries;
  if (typeof pending.id !== "string" || (index.deleting && pending.op !== "delete")) throw new Error("Invalid pending project deletion");
  const { id } = pending;
  const old = entries.find(entry => entry.id === id);
  const key = projectRecordKey(id);
  verifiedMediaByKey.delete(key);
  const raw = await AsyncStorage.getItem(key);
  const file = raw ? importProjectJSON(raw) : null;
  // 删除先写索引再删正文，正文还在就还原该行。保存先写正文，只恢复本次新写的版本。
  const restore = pending.op === "delete" ? !old && raw !== null
    : file && typeof pending.savedAt === "string" && file.modifiedAt === pending.savedAt;
  if (restore) {
    const actual = buildIndexEntryFromFile(id, file, old, raw ?? undefined);
    if (pending.writeId) actual.writeId = pending.writeId;
    if (pending.op === "delete") {
      if (file?.project.title == null && typeof pending.title === "string") actual.title = pending.title;
      if (file?.modifiedAt == null && typeof pending.savedAt === "string") actual.savedAt = pending.savedAt;
    }
    keepPreviousMedia(actual, old);
    keepPreviousMedia(actual, pending);
    entries = [actual, ...entries.filter(entry => entry.id !== id)];
  }
  if (restore || index.deleting) {
    try {
      await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(entries));
    } catch {
      // 空间仍不足时，先让用户看见作品，下次写入前重试，不覆盖恢复标记。
      recoveryNeedsWrite = true;
      return entries;
    }
  }
  if (saving) await removeStorageKey(PENDING_WRITE_KEY).catch(() => undefined);
  return entries;
}

async function hydrateStore(): Promise<void> {
  if (hydrated && process.env.EXPO_OS !== "web") return;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      // 其他标签页可以在两次操作之间修改列表。锁内重读小索引，无需预读所有正文。
      if (hydrated) verifiedMediaByKey.clear();
      const legacyRaw = hydrated && activeMode === "v2" ? null : await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacyRaw !== null) {
        const legacyData = parseLegacyStore(legacyRaw);
        const migrated = hydrated ? null : await attemptMigrateV1ToV2(legacyData);
        if (migrated?.ok) {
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
        inlineLegacyJSON = process.env.EXPO_OS === "ios" && legacyRaw.length <= IOS_INLINE_LIMIT ? legacyRaw : null;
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
      recoveryNeedsWrite = false;
      const entries = await readV2Entries(indexRaw);
      projectIndex.splice(0, projectIndex.length, ...entries);
      legacyRecords.clear();
      activeMode = "v2";
      if (!hydrated) migrationStatus = "none";
      else if (migrationStatus === "pending-retry") migrationStatus = "migrated";
      hydrated = true;
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  // 恢复中断写入也会改磁盘，冷启动和普通读必须和写共用同一把跨页锁。
  const result = writeQueue.then(() => {
    if (process.env.EXPO_OS === "web" && typeof navigator !== "undefined" && navigator.locks?.request) {
      return navigator.locks.request(PROJECT_INDEX_KEY, write);
    }
    return write();
  });
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function readCurrent<T>(read: () => Promise<T>): Promise<T> {
  return process.env.EXPO_OS === "web" ? enqueueWrite(read) : read();
}

function collectReferencedVideoMediaPathsLocked(): Set<string> {
  const referenced = new Set<string>();
  for (const entry of projectIndex) {
    if (typeof entry.mediaPath === "string" && isSafeProjectVideoMediaPath(entry.mediaPath)) {
      referenced.add(entry.mediaPath);
    }
    for (const path of Array.isArray(entry.recoveryMediaPaths) ? entry.recoveryMediaPaths : []) {
      if (typeof path === "string" && isSafeProjectVideoMediaPath(path)) referenced.add(path);
    }
  }
  return referenced;
}

// 正文和索引分两次写。中途退出或回滚失败，索引可能仍指向旧视频，甚至没有这支作品。
// 只在确实要删文件时逐份核实正文。写队列内只缓存路径，写正文之前失效，失败也不沿用旧值。
const verifiedMediaByKey = new Map<string, string | null>();

/** 旧作可能只存了本机 URI。只保护相应的文件名，不把它写回索引或当作可播放的 mediaPath。 */
function videoPathForCleanup(file: DanceProjectFile): string | null {
  const path = extractSafeMediaPath(file);
  // Expo 拼相对路径时会折叠 ./ 和重复的 /；只有 URI 需要解码，目录枚举给出的是文件名。
  const hasName = (part: string) => part !== "" && part !== ".";
  if (path) return path.split("/").filter(hasName).join("/");
  const uri = file.video?.uri;
  const local = typeof uri === "string" && uri.match(/^file:\/\/\/([^/?#][^?#]*)/i)?.[1];
  if (!local) return null;
  try {
    const parts = local.split("/").map(decodeURIComponent);
    if (parts.some(part => part === ".." || /[\\/]/.test(part))) return null;
    const relative = parts.filter(hasName).slice(-2).join("/");
    return isSafeProjectVideoMediaPath(relative) ? relative : null;
  } catch {
    return null; // 损坏的百分号编码。
  }
}

function verifyRecordVideoPath(raw: string | null): string | null {
  const file = raw ? JSON.parse(raw) as DanceProjectFile : null;
  if (!file || !isStoredObject(file)) throw new Error("Cannot verify project video references.");
  return videoPathForCleanup(file);
}

async function recordMediaPathsLocked(): Promise<Set<string>> {
  const paths = new Set<string>();
  if (activeMode === "v1") {
    // 迁移失败时仍可按 id 打开没有列在 entries 中的旧正文。重试迁移前不共用 v2 的缓存。
    for (const raw of legacyRecords.values()) {
      const path = verifyRecordVideoPath(raw);
      if (path) paths.add(path);
    }
    return paths;
  }
  for (const key of await AsyncStorage.getAllKeys()) {
    if (!key.startsWith(PROJECT_RECORD_KEY_PREFIX) || !key.endsWith(PROJECT_RECORD_KEY_SUFFIX)) continue;
    let path = verifiedMediaByKey.get(key);
    if (path === undefined) {
      path = verifyRecordVideoPath(await AsyncStorage.getItem(key));
      verifiedMediaByKey.set(key, path);
    }
    if (path) paths.add(path);
  }
  return paths;
}

export function getStorageMigrationStatus(): StorageMigrationStatus {
  return migrationStatus;
}

export async function retryStorageMigration(): Promise<boolean> {
  return enqueueWrite(async () => {
    try {
      if (!hydrated || process.env.EXPO_OS === "web") {
        await hydrateStore();
      }
      if (migrationStatus !== "pending-retry" || activeMode !== "v1") {
        return true;
      }
      // iOS 的写入即使失败也可能先更新原生缓存。只迁移本次成功载入或保存过的数据。
      // 网页仍从跨页锁内重读的旧库取最新版本。
      let legacyData: PersistedProjectStore;
      if (process.env.EXPO_OS === "ios") {
        legacyData = { entries: projectIndex.map(toLegacyEntry), records: Object.fromEntries(legacyRecords) };
      } else {
        const legacyRaw = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacyRaw === null) {
          activeMode = "v2";
          migrationStatus = "migrated";
          legacyRecords.clear();
          return true;
        }
        legacyData = parseLegacyStore(legacyRaw);
      }
      const migrated = await attemptMigrateV1ToV2(legacyData);
      if (!migrated.ok) {
        return false;
      }
      projectIndex.splice(0, projectIndex.length, ...migrated.entries);
      legacyRecords.clear();
      inlineLegacyJSON = null;
      activeMode = "v2";
      migrationStatus = "migrated";
      return true;
    } catch {
      return false;
    }
  });
}

export async function getAllReferencedVideoMediaPaths(): Promise<Set<string>> {
  return enqueueWrite(async () => {
    await hydrateStore();
    const paths = collectReferencedVideoMediaPathsLocked();
    for (const path of await recordMediaPathsLocked()) paths.add(path);
    return paths;
  });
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

function previewForFile(state: ProjectDraft): AutoFormationAnalysisRun | null {
  return state.analysisPreview ?? (state.autoAnalysis?.applicationStatus === "preview" ? state.autoAnalysis : null);
}

function buildProjectFile(
  state: ProjectDraft,
  editor: EditorState,
  options: ProjectSerializationOptions,
  writeFrames: FramesWriter,
): DanceProjectFile {
  const now = new Date().toISOString();
  const { choreography, videoInfo, calibration, autoAnalysis, formationTransitions } = state;
  const analysisPreview = previewForFile(state);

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
    })() : state.videoMetadata ? options.portable ? portableVideo(state.videoMetadata) : {
      ...state.videoMetadata,
      mediaPath: state.videoMetadata.mediaPath &&
        isSafeProjectVideoMediaPath(state.videoMetadata.mediaPath)
        ? state.videoMetadata.mediaPath : undefined,
      requiresRelink: true,
    } : null,
    calibration: calibration ? options.portable ? portableCalibration(calibration) : {
      calibrated: calibration.calibrated,
      corners: calibration.corners,
      targetRect: calibration.targetRect,
      sourceSize: calibration.sourceSize,
    } : null,
    recognition: null,
    formations: choreography.formations.map((f) => ({
      ...(options.portable ? portableFormation(f, autoAnalysis?.expectedPeople ?? analysisPreview?.expectedPeople) : f),
      name: typeof f.name === 'string' ? f.name : `队形 (已修复)`,
    })),
    autoAnalysis: serializeAutoAnalysis(
      autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis,
      options.portable === true,
      writeFrames,
      choreography.formations,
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
  appliedTo?: Formation[],
): AutoFormationAnalysisRun | null {
  if (!analysis) {
    return null;
  }
  return analysisWithFrames(portable ? portableAnalysis(analysis, appliedTo) : analysis, writeFrames);
}

/* ─── Deserialization ───────────────────────────────────── */

/** 单卡改号的来源只可用于原卡。不修复损坏的时段，缺证时保留手改。 */
function storedScopedOrigin(card: Formation): Formation {
  if (card.scopedAutoOrigin === undefined) return card;
  const { scopedAutoOrigin: m, ...plain } = card;
  const [swap] = normalizeStoredCorrections([m]);
  if (!swap || swap.time < 0 || swap.placed !== undefined || swap.endTime !== m.endTime ||
      !Number.isSafeInteger(m.depth) || m.depth < 1 || card.isManuallyEdited !== true || card.isAIGenerated !== true ||
      typeof m.formationId !== "string" || m.formationId !== card.formationId || !Number.isFinite(m.videoTime) || m.videoTime !== card.videoTime) return plain;
  return { ...plain, scopedAutoOrigin: { ...swap, formationId: m.formationId, videoTime: m.videoTime, depth: m.depth } };
}

/** 存着的队形读进来：名字一定是字符串，站位都在舞台里；不是列表就是没有。 */
function storedFormations(stored: unknown, maxDancerId?: number): Formation[] {
  return Array.isArray(stored) ? (stored as Formation[]).filter(isStoredObject).map((formation) => normalizeReviewable(withTemplateFields({
    ...storedScopedOrigin(formation),
    name: typeof formation.name === "string" ? formation.name : "队形 (已修复)",
    dancers: keepDancersOnStage(formation.dancers, maxDancerId),
  }, maxDancerId))) : [];
}

/** 只改读入的副本。同一张卡在作品和分析里可以同号，同一列表内却会一起被编辑、删除或确认。 */
function repairStoredIds<T>(lists: T[][], idOf: (item: T) => string, set: (item: T, id: string) => void,
  prefix: string, taken = new Set<string>()): Map<T, string> {
  const repaired = new Map<T, string>();
  for (const list of lists) {
    const seen = new Set<string>();
    for (const item of list) {
      const id = idOf(item);
      if (typeof id !== "string" || !id.trim() || seen.has(id)) repaired.set(item, id);
      else {
        seen.add(id);
        taken.add(id);
      }
    }
  }
  let next = 1;
  for (const item of repaired.keys()) {
    while (taken.has(prefix + next)) next++;
    set(item, prefix + next++);
  }
  return repaired;
}

function byStoredId<T>(list: T[], idOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) {
    const id = idOf(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

/** 组内两边的键各自唯一、完全对应才重连。读档顺序不能证明两项是同一张卡或同一段过渡。 */
function matchedByKey<A, B, K>(items: A[], candidates: B[], key: (a: A) => K, other: (b: B) => K): B[] | undefined {
  if (items.length !== candidates.length || new Set(items.map(key)).size !== items.length) return;
  const byKey = new Map(candidates.map(item => [other(item), item]));
  if (items.every(item => byKey.has(key(item)))) return items.map(item => byKey.get(key(item))!);
}

function repairStoredFormationIds(file: DanceProjectFile): void {
  const pairs = [
    { work: file, run: file.autoAnalysis },
    { work: file.replacedWork, run: file.replacedWork?.autoAnalysis },
    { work: null, run: file.analysisPreview },
  ];
  const layers = pairs.flatMap(({ work, run }) => [work, run]).filter(layer => layer != null);
  const taken = new Set<string>();
  for (const layer of layers) for (const transition of layer.formationTransitions ?? []) {
    taken.add(transition.fromFormationId);
    taken.add(transition.toFormationId);
  }
  for (const { run } of pairs) for (const segment of run?.segments ?? []) taken.add(segment.linkedFormationId);
  const cards = repairStoredIds(layers.map(layer => layer.formations),
    f => f.formationId, (f, id) => { f.formationId = id; }, "recovered-", taken);
  const walks = repairStoredIds(layers.map(layer => layer.formationTransitions ?? []),
    t => t.transitionId, (t, id) => { t.transitionId = id; }, "recovered-transition-");
  const oldCard = (f: Formation) => cards.get(f) ?? f.formationId;
  const oldWalk = (t: FormationTransition) => walks.get(t) ?? t.transitionId;
  const time = (f: Formation) => f.videoTime;
  const endpoints = (t: FormationTransition) => JSON.stringify([t.fromFormationId, t.toFormationId]);
  let next = 1;
  const unlinked = () => {
    while (taken.has(`unlinked-${next}`)) next++;
    return `unlinked-${next++}`;
  };
  for (const { work, run } of pairs) {
    if (!run) continue;
    if (cards.size) {
      // 只用本次分析里的原号和代表帧，绝不把预览或备份当成当前作品的识别来源。
      const current = byStoredId(work?.formations ?? [], oldCard);
      const original = byStoredId(run.formations, oldCard);
      // 受损旧档里可能只剩站定段，没有原卡。仍要核查这些段，不能让重号首卡代为确认。
      for (const [id, linked] of byStoredId(run.segments, s => s.linkedFormationId)) {
        const group = original.get(id) ?? [];
        const workCards = current.get(id) ?? [];
        if (typeof id !== "string" || (!group.some(f => cards.has(f)) && workCards.length < 2)) continue;
        const segments = matchedByKey(group, linked, time, s => s.representativeTime);
        const valid = segments?.every(s => Number.isFinite(s.startTime) && Number.isFinite(s.endTime) &&
          Number.isFinite(s.representativeTime) && s.startTime <= s.representativeTime && s.representativeTime <= s.endTime);
        const owners = matchedByKey(group, workCards, time, time);
        if (valid && owners?.every(f => f.isAIGenerated === true) && group.every(f => f.isAIGenerated === true)) {
          owners.forEach((owner, i) => { group[i].formationId = owner.formationId; });
        } else if (workCards.length && group[0]?.formationId === id && (group.length > 1 || workCards.length > 1)) {
          // 作品首卡保留旧号。重号且归属不明时隔开原分析，确认作品不能顺带确认另一张卡或整组站定段。
          group[0].formationId = unlinked();
        }
        if (valid) segments?.forEach((segment, i) => { segment.linkedFormationId = group[i].formationId; });
        else linked.forEach(segment => { segment.linkedFormationId = unlinked(); });
      }
    }
    if (walks.size && work) {
      const current = byStoredId(work.formationTransitions ?? [], oldWalk);
      for (const [id, group] of byStoredId(run.formationTransitions, oldWalk)) {
        if (!group.some(t => walks.has(t))) continue;
        const owners = matchedByKey(group, current.get(id) ?? [], endpoints, endpoints);
        owners?.forEach((owner, i) => { group[i].transitionId = owner.transitionId; });
      }
    }
  }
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

type ImportProblem = "cards" | "time" | "dancers" | "duplicate";

function dancerImportProblem(list: Formation["dancers"] | undefined, raw = false): ImportProblem | null {
  if (list == null) return null;
  if (!Array.isArray(list)) return raw ? null : "dancers";
  const known = new Set<number>();
  for (const dancer of list) {
    if (!dancer || !Number.isFinite(dancer.x) || !Number.isFinite(dancer.y)) {
      if (raw) continue; // 旧档可选的原始站位沿用 keepDancersOnStage 的容错
      return "dancers";
    }
    if (dancer.unidentified) continue; // 旧档可能借用正号或没有编号，由匿名注册表分配
    if (!Number.isSafeInteger(dancer.id)) return "dancers";
    if (known.has(dancer.id)) return "duplicate";
    known.add(dancer.id);
  }
  return null;
}

/** 文件导入前先查会丢卡、丢人或导致一改多人的错误。本机存档仍尽力读取，不因坏卡锁住旧作品。 */
function formationImportProblem(cards: Formation[] | null | undefined): { reason: ImportProblem; number: number | null } | null {
  if (cards == null) return null; // 只有视频、点名草稿或旧版预览
  if (!Array.isArray(cards)) return { reason: "cards", number: null };
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!isStoredObject(card)) return { reason: "cards", number: i + 1 };
    if (!Number.isFinite(card.videoTime) || card.videoTime < 0) return { reason: "time", number: i + 1 };
    const problem = dancerImportProblem(card.dancers) ?? dancerImportProblem(card.rawDancers, true);
    if (problem) return { reason: problem, number: i + 1 };
  }
  return null;
}

/** 只检查能在副本里打开或采用的队形。换下来的旧稿不随副本发送，也不用解析整段逐帧数据。 */
export function projectShareProblem(state: ProjectDraft) {
  const current = formationImportProblem(state.choreography.formations);
  if (current) return { ...current, preview: false };
  const preview = formationImportProblem(previewForFile(state)?.formations);
  return preview ? { ...preview, preview: true } : null;
}

export function importProjectJSON(json: string): DanceProjectFile | null;
export function importProjectJSON(json: string, source: "external"): DanceProjectFile | ImportProblem | null;
export function importProjectJSON(json: string, source?: "external"): DanceProjectFile | ImportProblem | null {
  try {
    const parsed = JSON.parse(json) as DanceProjectFile;
    if (!parsed || !parsed.version || !parsed.project ||
      typeof parsed.project !== "object" || Array.isArray(parsed.project) ||
      (parsed.project.title != null && typeof parsed.project.title !== "string")) {
      return null;
    }
    const explicitPreview = parsed.analysisPreview && typeof parsed.analysisPreview === "object" ? parsed.analysisPreview : null;
    if (source === "external") {
      // 换成预览结果或换回旧稿都会让那份队形进入编辑器。旧版把预览放在 autoAnalysis。
      const preview = explicitPreview ?? (parsed.autoAnalysis?.applicationStatus === "preview" ? parsed.autoAnalysis : null);
      const problem = formationImportProblem(parsed.formations)
        ?? formationImportProblem(preview?.formations)
        ?? formationImportProblem(parsed.replacedWork?.formations);
      if (problem) return problem.reason;
    }
    // 进度直接参与加法，不接受字符串，也不裁到视频结尾（后面可能还有队形）。
    // 合法范围内保留旧档的小数倍速，不限于当前按钮的几个档位。
    const { currentTime, playbackSpeed } = parsed.editor ?? {};
    parsed.editor = {
      ...LEGACY_EDITOR_FIELDS,
      currentTime: Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0,
      playbackSpeed: Number.isFinite(playbackSpeed) && playbackSpeed >= Math.min(...PLAYBACK_SPEED_CYCLE) &&
        playbackSpeed <= Math.max(...PLAYBACK_SPEED_CYCLE) ? playbackSpeed : 1,
    };
    // 坏时长按缺失处理，保留本机视频引用。0 是合法的待测时长，不能拿来替代坏数据。
    if (parsed.video && (!Number.isFinite(parsed.video.duration) || parsed.video.duration < 0)) {
      delete (parsed.video as { duration?: number }).duration;
    }
    if (parsed.calibration != null) parsed.calibration = readableCalibration(parsed.calibration);
    // 旧文件里的时间条标记（formationMarkers）早就没有界面了，读进来直接丢掉。
    delete (parsed as { formationMarkers?: unknown }).formationMarkers;
    const autoAnalysis = parsed.autoAnalysis && typeof parsed.autoAnalysis === "object"
      ? normalizePersistedAutoAnalysis(parsed.autoAnalysis)
      : null;
    const analysisPreview = explicitPreview
      ? normalizePersistedAutoAnalysis(explicitPreview)
      : autoAnalysis?.applicationStatus === "preview" ? autoAnalysis : null;
    const expectedPeople = (autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis)?.expectedPeople
      ?? analysisPreview?.expectedPeople;
    const maxDancerId = expectedPeople && expectedPeople >= 1 ? expectedPeople : undefined;
    parsed.formations = storedFormations(parsed.formations, maxDancerId);
    parsed.autoAnalysis = autoAnalysis?.applicationStatus === "preview" ? null : autoAnalysis;
    parsed.analysisPreview = analysisPreview
      ? { ...analysisPreview, applicationStatus: "preview" }
      : null;
    parsed.reviewSource = parsed.reviewSource === "current" || !analysisPreview ? "current" : "preview";
    parsed.formationTransitions = storedTransitions(parsed.formationTransitions);
    const replaced = parsed.replacedWork;
    const replacedAnalysis = replaced && typeof replaced === "object" && replaced.autoAnalysis && typeof replaced.autoAnalysis === "object"
      ? normalizePersistedAutoAnalysis(replaced.autoAnalysis) : null;
    const replacedMax = replacedAnalysis?.expectedPeople && replacedAnalysis.expectedPeople >= 1 ? replacedAnalysis.expectedPeople : undefined;
    const replacedFormations = replaced && typeof replaced === "object" ? storedFormations(replaced.formations, replacedMax) : [];
    if (replaced && replacedFormations.length > 0) {
      parsed.replacedWork = {
        formations: replacedFormations,
        autoAnalysis: replacedAnalysis,
        formationTransitions: storedTransitions(replaced.formationTransitions),
      };
    } else delete parsed.replacedWork;
    repairStoredFormationIds(parsed);
    const ids = anonymousIdRegistry();
    parsed.formations = ids.formations(parsed.formations);
    if (parsed.autoAnalysis) parsed.autoAnalysis = ids.analysis(parsed.autoAnalysis);
    if (parsed.analysisPreview) parsed.analysisPreview = ids.analysis(parsed.analysisPreview);
    if (parsed.replacedWork) {
      const own = anonymousIdRegistry();
      parsed.replacedWork.formations = own.formations(parsed.replacedWork.formations);
      if (parsed.replacedWork.autoAnalysis) parsed.replacedWork.autoAnalysis = own.analysis(parsed.replacedWork.autoAnalysis);
    }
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
  // D11a（R2）：原始数据里出现过 boxSource 字段就是新档，清洗掉非法值也不能退回旧档口径。读档时记下这个事实并随存档保留。
  const boxSourceRecorded = (analysis as { boxSourceRecorded?: unknown }).boxSourceRecorded === true ||
    framesCarryBoxSource((analysis as { frames?: unknown }).frames);
  const count = analysis.expectedPeople;
  const validCount = Number.isInteger(count) && count >= 1 && count <= MAX_EXPECTED_PEOPLE;
  const maxDancerId = validCount ? count : undefined;
  const segments = Array.isArray(analysis.segments)
    ? analysis.segments.filter(isStoredObject).map((segment) => normalizePersistedSegment(segment, maxDancerId))
    : [];

  // 旧存档的分析里还带着时间条标记（formationMarkers），丢掉。
  const { formationMarkers: _droppedMarkers, ...rest } = analysis as AutoFormationAnalysisRun & { formationMarkers?: unknown };
  // 再次分享时要脱敏，不能把损坏的路径交给字符串处理。
  if (!isStoredObject(rest.nativeDiagnostics)) delete rest.nativeDiagnostics;
  else if (rest.nativeDiagnostics && typeof rest.nativeDiagnostics.inputUri !== "string") {
    rest.nativeDiagnostics = { ...rest.nativeDiagnostics, inputUri: "" };
  }
  // 人数参与数组分配和逐人循环。坏值按未知处理，保留原站位与逐帧编号，停用依赖准确人数的重算。
  // 点位按下标对应编号，不能滤掉中间一项让后面的人串号。旧版允许空数组。
  if (!validCount || !Array.isArray(rest.targetPoints) ||
      !rest.targetPoints.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))) {
    delete rest.targetPoints;
  }
  // 点名记录（补点名用）：形状不对的整条丢掉，补点名就不可用，但不会读坏（审查 41 建议 9）。
  if (!isStoredObject(rest.identity)) delete rest.identity;
  const topRemoved = normalizeStoredRemovedSpans(rest.removedSpans);
  if (topRemoved.length > 0) rest.removedSpans = topRemoved;
  else delete rest.removedSpans;
  delete (rest as { boxSourceRecorded?: unknown }).boxSourceRecorded;
  const identity = rest.identity ? { ...rest.identity } : undefined;
  if (identity && identity.clicks !== undefined) {
    const clicks = normalizeStoredClicks(identity.clicks);
    if (clicks && validCount) identity.clicks = clicks;
    else delete identity.clicks;
  }
  // 对调记录（可带终点 endTime）与并框事件（2026-11-30 起）：形状不对的条目丢掉；旧项目没有这两样照常打开。
  if (identity) {
    identity.anchorTimes = normalizeStoredTimes(identity.anchorTimes);
    const evidence = validCount && normalizeRouteEvidence(identity.routeEvidence, normalizedResponse.frames, count);
    if (evidence) identity.routeEvidence = evidence;
    else delete identity.routeEvidence;
    const reviewed = validCount && normalizeRouteEvidence(identity.reviewedExclusions, normalizedResponse.frames, count);
    if (reviewed) identity.reviewedExclusions = reviewed;
    else delete identity.reviewedExclusions;
    const removed = normalizeStoredRemovedSpans(identity.removedSpans);
    if (removed.length > 0) identity.removedSpans = removed;
    else delete identity.removedSpans;
    identity.mirrorExclusion = normalizeMirrorLine(identity.mirrorExclusion);
    const history = identity.corrections, local = identity.scopedSwaps;
    identity.corrections = normalizeStoredCorrections(history);
    // 「只在这个队形里对调」的记录（2026-12-25 起）：形状和对调记录一样；没有或清完为空就不留这个字段。
    const scopedSwaps = normalizeStoredCorrections((identity as { scopedSwaps?: unknown }).scopedSwaps);
    if (scopedSwaps.length > 0) identity.scopedSwaps = scopedSwaps;
    else delete identity.scopedSwaps;
    const basis = identity.numberingBasis;
    if (basis !== undefined) {
      // 清洗掉过对调记录或改了有效区间时，原编号起点已无法核实。旧档仍可按原方式打开。
      const intact = (raw: typeof history | undefined, clean: typeof history) => raw === undefined
        ? clean.length === 0 : Array.isArray(raw) && raw.length === clean.length &&
          clean.every((s,i) => s.a <= count && s.b <= count && s.endTime === raw[i]?.endTime);
      if (validCount && Number.isInteger(basis?.labels) && Number.isInteger(basis?.clicks) &&
          basis.labels >= 0 && basis.labels <= basis.clicks && basis.clicks <= identity.corrections.length &&
          intact(history,identity.corrections) && intact(local,scopedSwaps)) {
        identity.numberingBasis = { labels:basis.labels, clicks:basis.clicks };
      } else delete identity.numberingBasis;
    }
    const mergeEvents = normalizeStoredMergeEvents((identity as { mergeEvents?: unknown }).mergeEvents);
    if (mergeEvents) identity.mergeEvents = mergeEvents;
    else delete identity.mergeEvents;
  }
  // D11a（R5）：删段读档时两处都认，合并后只放规范位置（有 identity 放 identity，否则放顶层）。
  return canonicalRemovedSpans({
    ...rest,
    ...(identity ? { identity } : {}),
    ...(boxSourceRecorded ? { boxSourceRecorded: true as const } : {}),
    engine,
    model: normalizedResponse.model,
    expectedPeople: validCount ? count : 0,
    applicationStatus: analysis.applicationStatus ?? "applied",
    frames: normalizedResponse.frames,
    segments,
    formations: storedFormations(analysis.formations, maxDancerId),
    formationTransitions: storedTransitions(analysis.formationTransitions),
  });
}

/**
 * 存档里的舞者位置收到舞台范围内（0–100）。旧版本识别出的人可以落在舞台外：画不出来、点不到，
 * 用户看到的是一块空舞台。收到边上并标成「前后位置不确定」，人一个都不少；只有读不出数字的才丢。
 */
function keepDancersOnStage(dancers: Formation["dancers"] | undefined, maxDancerId?: number): Formation["dancers"] {
  const placed = (Array.isArray(dancers) ? dancers : [])
    .filter((dancer) => dancer && Number.isFinite(dancer.x) && Number.isFinite(dancer.y))
    .map((dancer) => {
      const x = Math.min(100, Math.max(0, dancer.x));
      const y = Math.min(100, Math.max(0, dancer.y));
      // 一览、编辑和采用新结果都要读姓名。坏名字只回退为编号，不连带更改站位或深度提示。
      const named = typeof dancer.name === "string" ? dancer
        : { ...dancer, name: dancer.unidentified || !Number.isFinite(dancer.id) ? "?" : String(dancer.id) };
      return x === dancer.x && y === dancer.y ? named : { ...named, x, y, depthUncertain: true };
    });
  // D10x/D10y：匿名位来源编号统一由 cv/slotOccupancy.sanitizeDancerOrigins 裁决（范围、去重、不与同卡实名撞号）。
  return sanitizeDancerOrigins(placed, maxDancerId);
}

/**
 * 标准队形的两个字段（2026-11-30）：rawDancers（归整前的原始站位）同样收进舞台、丢掉读不出数字的人；
 * 不是数组或清洗后一个人都没有就去掉（视为与 dancers 相同）。templateId 不是非空字符串就去掉（按 shape 推）。
 * 旧项目没有这两个字段，原样打开。自动名里两种 V 的旧叫法顺手换成现在的（见 withPicturedWedgeName）。
 */
function withTemplateFields<T extends Formation>(formation: T, maxDancerId?: number): T {
  const out = { ...formation } as T & Record<string, unknown>;
  if (out.nameEdited !== true) delete out.nameEdited;
  const origin = out.rebuildOrigin;
  if (!out.isAIGenerated || !origin || ![origin.startTime, origin.representativeTime, origin.endTime].every(Number.isFinite) ||
      origin.startTime < 0 || origin.endTime <= origin.startTime ||
      origin.representativeTime < origin.startTime || origin.representativeTime > origin.endTime) {
    delete out.rebuildOrigin;
  } else {
    const { startTime, endTime, representativeTime } = origin;
    out.rebuildOrigin = { startTime, endTime, representativeTime };
  }
  const raw = (formation as { rawDancers?: unknown }).rawDancers;
  if (Array.isArray(raw)) {
    const clean = keepDancersOnStage(raw as Formation["dancers"], maxDancerId);
    if (clean.length > 0) out.rawDancers = clean;
    else delete out.rawDancers;
  } else {
    delete out.rawDancers;
  }
  if (out.positionEdited !== true || out.isManuallyEdited !== true || !out.rawDancers) delete out.positionEdited;
  const templateId = (formation as { templateId?: unknown }).templateId;
  if (typeof templateId !== "string" || templateId.length === 0) delete out.templateId;
  // 后续拖动或增减人时会按旧分排判断名字是否自动生成。坏分排不能阻止编辑，也不拿它改写名字。
  if (!Array.isArray(out.shapeRows) || !out.shapeRows.every(n => Number.isSafeInteger(n) && n > 0)) delete out.shapeRows;
  // 亲手定的起止时间（2026-12-25）：两个都是数、结束晚于开始才留，否则一起去掉（按识别 / 推算的起止）。
  if (!ownRangeOf(formation as Pick<Formation, "startTime" | "endTime">)) { delete out.startTime; delete out.endTime; }
  // 去掉人时记下的站位（2026-12-25）：形状不对就不留，加人时按没有记录处理。
  const vacated = normalizeVacated((formation as { vacated?: unknown }).vacated, maxDancerId);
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
function normalizePersistedSegment(segment: AutoFormationSegment, maxDancerId?: number): AutoFormationSegment {
  const normalized = normalizeReviewable(segment);
  normalized.dancers = keepDancersOnStage(segment.dancers, maxDancerId);
  normalized.sourceFrameTimestamps = normalizeStoredTimes(segment.sourceFrameTimestamps);
  const positions = normalizeStoredTimes(segment.positionFrameTimestamps);
  if (positions.length > 0) normalized.positionFrameTimestamps = positions;
  else delete normalized.positionFrameTimestamps;
  const rawHoldSource = normalized.holdSource;
  const { startTime, endTime, representativeTime } = normalized;
  // pose 造型卡和 shape 形状队形卡（D10o，用户点选标记升成）都要起止、代表时刻都是实测帧才保留来源。
  const measuredPose = (rawHoldSource === "pose" || rawHoldSource === "shape") && startTime < endTime && startTime <= representativeTime &&
    representativeTime <= endTime && [startTime, representativeTime, endTime].every(t=>normalized.sourceFrameTimestamps.includes(t));
  if (rawHoldSource !== "core" && rawHoldSource !== "loose" && rawHoldSource !== "stack" &&
      rawHoldSource !== "motion" && !measuredPose) {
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
    /** 换下来的队形不计入当前张数。旧摘要没记，删除前读取正文时再核对。 */
    replacedCount?: number;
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
  // 先保护这次快照，连排在它前面的清理也不能删掉它的视频。写成功后由存档接手。
  const protectedPath = videoPathForCleanup(record.outline);
  const release = holdDraftMediaForSave(protectedPath);
  return enqueueWrite(async () => {
    await hydrateStore();
    const projectFile = record.outline;
    const previousEntry = projectIndex.find((project) => project.id === id);
    const previousMediaPath = previousEntry?.mediaPath ?? null;

    // 旧存档只留原文：索引写失败时原样放回去，创建时间从它的开头读，不解析。
    const existingRaw = activeMode === "v1"
      ? (legacyRecords.get(id) ?? null)
      : await AsyncStorage.getItem(projectRecordKey(id));
    if (process.env.EXPO_OS === "web") {
      const opened = openedWebVersions.get(id);
      if (previousEntry ? opened !== entryVersion(previousEntry) || existingRaw === null
          : opened !== undefined || existingRaw !== null) throw new ProjectChangedError();
    }
    const storedCreatedAt = existingRaw ? readStoredCreatedAt(existingRaw) : undefined;
    const finalJson = storedCreatedAt === undefined
      ? record.json
      : recordJsonWithCreatedAt(record.json, storedCreatedAt);
    const indexEntry = buildIndexEntryFromFile(id, projectFile);
    if (process.env.EXPO_OS === "web") indexEntry.writeId = createLocalProjectIdentity().projectId;
    const nextEntries = [indexEntry, ...projectIndex.filter((project) => project.id !== id)];

    if (activeMode === "v1") {
      const nextRecords = { ...Object.fromEntries(legacyRecords), [id]: finalJson };
      const payload: PersistedProjectStore = {
        entries: nextEntries.map(toLegacyEntry),
        records: nextRecords,
      };
      await writeLegacyStore(payload);
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
      legacyRecords.set(id, finalJson);
    } else {
      const recKey = projectRecordKey(id);
      const saving: PendingSave = { id, op: "save", savedAt: indexEntry.savedAt, writeId: indexEntry.writeId };
      // 换片时旧索引可能还指向更早的文件。普通自动保存仍走缓存，不反复解析逐帧数据。
      if (existingRaw && previousEntry && (previousMediaPath !== protectedPath ||
          (previousEntry.hasVideo && !previousMediaPath && existingRaw.includes("file:///")))) {
        let path = verifiedMediaByKey.get(recKey);
        if (path === undefined) {
          try { path = verifyRecordVideoPath(existingRaw); } catch { path = null; }
        }
        if (path && path !== previousMediaPath && path !== protectedPath) saving.recoveryMediaPaths = [path];
      }
      verifiedMediaByKey.delete(recKey);
      if (recoveryNeedsWrite) {
        await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(projectIndex));
        recoveryNeedsWrite = false;
      }
      await AsyncStorage.setItem(PENDING_WRITE_KEY, JSON.stringify(saving));
      try {
        // 从旧版内联小存档升级时，索引失败后的回滚也可能从大文件退回内联。
        const external = (existingRaw?.length ?? 0) > IOS_INLINE_LIMIT || finalJson.length > IOS_INLINE_LIMIT;
        const writeBody = (text: string) => AsyncStorage.setItem(recKey, external ? externalJSON(text) : text);
        await commitProjectChange(
          () => writeBody(finalJson),
          () => AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries)),
          () => existingRaw !== null ? writeBody(existingRaw) : removeStorageKey(recKey),
          () => AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(projectIndex)));
      } finally {
        if (hydrated) await removeStorageKey(PENDING_WRITE_KEY).catch(() => undefined);
      }
      verifiedMediaByKey.set(recKey, protectedPath);
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
    }

    if (indexEntry.writeId) openedWebVersions.set(id, indexEntry.writeId);
    const nextMediaPath = indexEntry.mediaPath ?? null;
    if ((previousMediaPath && previousMediaPath !== nextMediaPath) ||
        previousEntry?.recoveryMediaPaths?.some(path => path !== protectedPath)) {
      try {
        await runOrphanVideoCleanup(collectReferencedVideoMediaPathsLocked());
      } catch {
        // Never fail a completed save due to orphan cleanup.
      }
    }

    return id;
  }).finally(release);
}

export function loadProject(id: string, deferOpen?: (accept: () => void) => void): Promise<DanceProjectFile | null> {
  return readCurrent(async () => {
    await hydrateStore();
    const json = activeMode === "v1"
      ? (legacyRecords.get(id) ?? null)
      : await AsyncStorage.getItem(projectRecordKey(id));
    const file = json ? importProjectJSON(json) : null;
    if (file && (file.project.title == null || process.env.EXPO_OS === "web")) {
      const entry = projectIndex.find(e => e.id === id);
      // 有些旧作品只在本机索引里留了名称。只补打开的副本，正文已有的名称优先。
      if (file.project.title == null && entry?.title.trim()) file.project.title = entry.title;
      if (entry && process.env.EXPO_OS === "web") {
        const version = entryVersion(entry);
        const accept = () => openedWebVersions.set(id, version);
        if (deferOpen) deferOpen(accept);
        else accept();
      }
    }
    return file;
  });
}

// 每次保存都替换这一项，即使同一毫秒内标题、人数、卡数没变。列表不为版本检查多读正文。
const displayedEntries = new WeakMap<SavedProjectListEntry, PersistedV2IndexEntry>();

type ReviewCount = { version: string; pending: NonNullable<SavedProjectListEntry["summary"]["pending"]> };
// 老索引没有 writeId，甚至可能缺时间。只比较小摘要，不为此再读一遍正文。
function reviewCountVersion(entry: PersistedV2IndexEntry): string {
  return entry.writeId ?? JSON.stringify(entry);
}

// Web 每次读列表都重读磁盘。空间不足时只给同一版本的显示行补数字，删除仍核对原索引。
let unsavedCounts = new Map<string, ReviewCount>();

export function getProjectList(): Promise<SavedProjectListEntry[]> {
  return readCurrent(async () => {
    await hydrateStore();
    return projectIndex.map(entry => {
      const row = toPublicListEntry(entry);
      const count = unsavedCounts.get(entry.id);
      if (count && !row.summary.pending && row.summary.hasFormations && count.version === reviewCountVersion(entry)) {
        row.summary.pending = count.pending;
      }
      displayedEntries.set(row, entry);
      return row;
    });
  });
}

/** 这次打开 App 已经试过、读不出来的存档：不每回到一次首页就再读一遍。 */
const unreadablePending = new Map<string, string>();

/**
 * 给旧摘要补上「还有几个待确认」。它不像长度那样可以不写：不补的话，还没检查完的旧作品照旧亮着绿点写「可继续编辑」。
 * 一份存档有几兆，所以列表先出来，再一份一份读；补上就写回摘要，每支作品只读这一次。
 * 只看队形和过渡两样，不把逐帧数据也整理一遍。读不出来的不写，照旧说法。返回列表是否需要刷新。
 */
export async function fillPendingCounts(): Promise<boolean> {
  const missing = (entry: PersistedV2IndexEntry) => entry.summary.hasFormations && !entry.summary.pending &&
    unreadablePending.get(entry.id) !== reviewCountVersion(entry);
  const candidates = await readCurrent(async () => {
    await hydrateStore();
    return activeMode === "v1" ? [] : projectIndex.filter(missing);
  });
  const found = new Map<string, ReviewCount>();
  for (const entry of candidates) {
    const { id } = entry;
    const version = reviewCountVersion(entry);
    const cached = unsavedCounts.get(id);
    if (cached?.version === version) {
      found.set(id, cached);
      continue;
    }
    // 存储暂时不可用，下一次回到首页可重试。读到了损坏的正文才记住本次打不开。
    let raw: string | null;
    // 一次只排队读一支，不能读到保存中还可能回滚的正文，也不让整个列表挡住下一次保存。
    try { raw = await enqueueWrite(() => AsyncStorage.getItem(projectRecordKey(id))); } catch { continue; }
    try {
      const file = JSON.parse(raw ?? "null") as Partial<DanceProjectFile> | null;
      const formations = storedFormations(file?.formations);
      if (formations.length > 0) found.set(id, { version, pending: pendingCounts(formations, storedTransitions(file?.formationTransitions)) });
      else unreadablePending.set(id, version);
    } catch { unreadablePending.set(id, version); }
  }
  if (found.size === 0) return false;
  return enqueueWrite(async () => {
    await hydrateStore();
    // 读的这一会儿里又存过的，摘要已经是新的，不拿旧的盖上去。
    const nextEntries = projectIndex.map((entry) => {
      const count = missing(entry) ? found.get(entry.id) : undefined;
      return count && count.version === reviewCountVersion(entry)
        ? { ...entry, summary: { ...entry.summary, pending: count.pending } } : entry;
    });
    // 另一次刷新可能已先写好。当前请求仍需重读列表，但不用再写一遍。
    if (nextEntries.every((entry, i) => entry === projectIndex[i])) return true;
    projectIndex.splice(0, projectIndex.length, ...nextEntries);
    // 写不进去也不要紧：这次先照补好的显示，下次再补。
    try {
      await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries));
      unsavedCounts.clear();
    } catch {
      if (process.env.EXPO_OS === "web") unsavedCounts = found;
    }
    return true;
  });
}

export class ProjectChangedError extends Error {}

/** 在写队列里核对用户确认的那一份。旧版中断在正文和索引之间，列表可能一直没见到新正文。 */
async function verifyDeletion(deleting: PendingDelete, expected: SavedProjectListEntry): Promise<string | null> {
  const { id } = deleting;
  const i = projectIndex.findIndex(entry => entry.id === id);
  const entry = projectIndex[i];
  const shown = displayedEntries.get(expected);
  if (!entry || !shown || (shown !== entry && (process.env.EXPO_OS !== "web" ||
      JSON.stringify(shown) !== JSON.stringify(entry)))) throw new ProjectChangedError();
  const raw = activeMode === "v1" ? legacyRecords.get(id) : await AsyncStorage.getItem(projectRecordKey(id));
  const file = raw ? importProjectJSON(raw) : null;
  const actual = buildIndexEntryFromFile(id, file, entry, raw ?? undefined);
  // 早期存档可能只在索引里留了名称或时间。移除索引项时暂存这两个缺失字段。
  if (file?.project.title == null) deleting.title = entry.title;
  if (file?.modifiedAt == null) deleting.savedAt = entry.savedAt;
  if (file && file.project.title == null) actual.title = entry.title;
  if (actual.title !== entry.title || actual.savedAt !== entry.savedAt || actual.dancerCount !== entry.dancerCount ||
      actual.formationCount !== entry.formationCount || actual.hasVideo !== entry.hasVideo ||
      actual.summary.unreadable !== entry.summary.unreadable || actual.summary.hasPreview !== entry.summary.hasPreview ||
      actual.summary.replacedCount !== entry.summary.replacedCount) {
    // 只更新摘要供重新核对。用户没有确认删除刚读到的这份正文。
    keepPreviousMedia(actual, entry);
    if (entry.writeId) actual.writeId = entry.writeId;
    projectIndex[i] = actual;
    if (activeMode === "v2") await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(projectIndex));
    throw new ProjectChangedError();
  }
  return raw ?? null;
}

export async function deleteProject(id: string, expected?: SavedProjectListEntry): Promise<void> {
  return enqueueWrite(async () => {
    await hydrateStore();
    const previous = projectIndex.find(p => p.id === id);
    const deleting: PendingDelete = {
      id, op: "delete", recoveryMediaPaths: previous?.recoveryMediaPaths, writeId: previous?.writeId,
      ...(!expected && { title: previous?.title, savedAt: previous?.savedAt }),
    };
    const raw = expected ? await verifyDeletion(deleting, expected)
      : activeMode === "v2" && process.env.EXPO_OS === "ios" ? await AsyncStorage.getItem(projectRecordKey(id)) : null;
    const nextEntries = projectIndex.filter((project) => project.id !== id);

    if (activeMode === "v1") {
      const records = Object.fromEntries(legacyRecords);
      delete records[id];
      const payload: PersistedProjectStore = {
        entries: nextEntries.map(toLegacyEntry),
        records,
      };
      await writeLegacyStore(payload);
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
      legacyRecords.delete(id);
    } else {
      verifiedMediaByKey.delete(projectRecordKey(id));
      // 满盘也能删除：把删除标记放在缩小后的索引里，不另占一个键。
      await commitProjectChange(
        () => AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries, deleting)),
        () => removeStorageKey(projectRecordKey(id)),
        () => AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(projectIndex)),
        () => raw !== null ? AsyncStorage.setItem(projectRecordKey(id), raw) : Promise.resolve());
      if (recoveryNeedsWrite) await removeStorageKey(PENDING_WRITE_KEY).catch(() => undefined);
      recoveryNeedsWrite = false;
      await AsyncStorage.setItem(PROJECT_INDEX_KEY, serializeV2Index(nextEntries)).catch(() => undefined);
      projectIndex.splice(0, projectIndex.length, ...nextEntries);
    }

    try {
      await runOrphanVideoCleanup(collectReferencedVideoMediaPathsLocked());
    } catch {
      // Never fail deleteProject due to orphan video cleanup.
    }
  });
}
