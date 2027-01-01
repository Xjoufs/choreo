import { Directory, File, Paths } from "expo-file-system";
import type { ImagePickerAsset } from "expo-image-picker";
import { Platform } from "react-native";

import type { VideoInfo } from "../types/video";
import {
  createProjectVideoMediaPath,
  getSupportedProjectVideoExtension,
  isSafeProjectVideoMediaPath,
  PROJECT_MEDIA_DIRECTORY,
} from "./projectVideoReference";
import {
  addCopyingMediaPath,
  getActiveDraftMediaPaths,
  getCopyingMediaPaths,
  removeCopyingMediaPath,
} from "./activeDraftMedia";
import { projectVideoBackup } from "./projectMediaBackup";
import { tx } from "../i18n/tx";

export type ResolvedProjectVideo =
  | { status: "ready"; uri: string; mediaPath: string }
  | { status: "relink"; message: string };

export async function preparePickedVideo(asset: ImagePickerAsset, selectedAt: number): Promise<VideoInfo> {
  const extension = getSupportedProjectVideoExtension(asset.fileName) ??
    getSupportedProjectVideoExtension(asset.uri);
  if (!extension) {
    throw new Error("Unsupported video container. Choose an MP4, MOV, or M4V file.");
  }

  if (Platform.OS === "web") {
    return { ...toVideoInfo(asset, selectedAt, asset.uri), format: extension };
  }

  const mediaPath = createProjectVideoMediaPath(selectedAt, extension);
  const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });

  if (Platform.OS === "ios") projectVideoBackup();
  const source = new File(asset.uri);
  const destination = new File(Paths.document, mediaPath);
  addCopyingMediaPath(mediaPath);
  try {
    await source.copy(destination);
  } finally {
    removeCopyingMediaPath(mediaPath);
  }

  return {
    ...toVideoInfo(asset, selectedAt, destination.uri),
    mediaPath,
    format: extension,
  };
}

export async function resolveProjectVideo(
  mediaPath?: string,
  legacyUri?: string,
  legacyFormat?: string,
): Promise<ResolvedProjectVideo> {
  if (mediaPath) {
    if (!isSafeProjectVideoMediaPath(mediaPath)) {
      return { status: "relink", message: tx("项目中的视频路径无效，请重新选视频。") };
    }

    try {
      const file = new File(Paths.document, mediaPath);
      return file.exists
        ? { status: "ready", uri: file.uri, mediaPath }
        : { status: "relink", message: tx("项目视频已移动或删除，请重新选视频。") };
    } catch {
      return { status: "relink", message: tx("项目中的视频路径无效，请重新选视频。") };
    }
  }

  const legacyExtension = getLegacyVideoExtension(legacyUri, legacyFormat);
  if (legacyUri && legacyExtension) {
    try {
      const source = new File(legacyUri);
      if (!source.exists) {
        return { status: "relink", message: tx("旧项目的视频已失效，请重新选视频。") };
      }

      const migratedMediaPath = createProjectVideoMediaPath(Date.now(), legacyExtension);
      const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
      directory.create({ idempotent: true, intermediates: true });
      if (Platform.OS === "ios") projectVideoBackup();
      const destination = new File(Paths.document, migratedMediaPath);
      addCopyingMediaPath(migratedMediaPath);
      try {
        await source.copy(destination);
      } finally {
        removeCopyingMediaPath(migratedMediaPath);
      }

      return { status: "ready", uri: destination.uri, mediaPath: migratedMediaPath };
    } catch {
      return { status: "relink", message: tx("旧项目的视频无法迁移，请重新选视频。") };
    }
  }

  return { status: "relink", message: tx("此项目未包含视频文件，请重新选视频。") };
}

function getLegacyVideoExtension(
  uri: unknown,
  legacyFormat?: unknown,
) {
  if (typeof uri !== "string") return null;
  return getSupportedProjectVideoExtension(
    typeof legacyFormat === "string" ? `video.${legacyFormat}` : uri,
  ) ?? getSupportedProjectVideoExtension(uri);
}

function toVideoInfo(asset: ImagePickerAsset, selectedAt: number, uri: string): VideoInfo {
  return {
    uri,
    duration: asset.duration ? Math.round(asset.duration / 1000) : 0,
    format: asset.fileName?.split(".").pop()?.toLowerCase() ?? "mp4",
    fileSize: asset.fileSize,
    width: asset.width,
    height: asset.height,
    selectedAt,
  };
}

function extractEntryFileName(entry: { name?: unknown; uri?: unknown }): string | null {
  if (typeof entry.name === "string" && entry.name.length > 0) {
    return entry.name;
  }
  if (typeof entry.uri === "string" && entry.uri.length > 0) {
    const clean = entry.uri.split(/[?#]/, 1)[0];
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? null;
  }
  return null;
}

/**
 * 清理 choreostage-media 目录下不再被任何已存项目或当前内存草稿引用的孤儿视频文件。
 * 单个文件删除失败或环境不支持文件系统枚举时静默跳过，不影响主流程。
 */
export async function cleanupOrphanProjectVideos(
  referencedMediaPaths: Iterable<string>,
  verifyRecords?: () => Promise<ReadonlySet<string>>,
): Promise<string[]> {
  if (Platform.OS === "web" || typeof Directory !== "function" || !Paths?.document) {
    return [];
  }

  const keep = new Set<string>();
  for (const mediaPath of referencedMediaPaths) {
    if (typeof mediaPath === "string" && isSafeProjectVideoMediaPath(mediaPath)) {
      keep.add(mediaPath);
    }
  }
  for (const mediaPath of getActiveDraftMediaPaths()) {
    if (typeof mediaPath === "string" && isSafeProjectVideoMediaPath(mediaPath)) {
      keep.add(mediaPath);
    }
  }
  for (const mediaPath of getCopyingMediaPaths()) {
    if (typeof mediaPath === "string" && isSafeProjectVideoMediaPath(mediaPath)) {
      keep.add(mediaPath);
    }
  }

  const deleted: string[] = [];
  try {
    const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
    if (!directory.exists || typeof directory.list !== "function") {
      return deleted;
    }

    let records: ReadonlySet<string> | undefined;
    for (const entry of directory.list()) {
      if (!entry || entry instanceof Directory) continue;
      if (typeof (entry as { delete?: unknown }).delete !== "function") continue;
      const fileName = extractEntryFileName(entry as { name?: unknown; uri?: unknown });
      if (!fileName) continue;
      const mediaPath = `${PROJECT_MEDIA_DIRECTORY}/${fileName}`;
      if (
        !isSafeProjectVideoMediaPath(mediaPath) ||
        keep.has(mediaPath) ||
        getActiveDraftMediaPaths().has(mediaPath) ||
        getCopyingMediaPaths().has(mediaPath)
      ) {
        continue;
      }
      // 索引以外还有正文引用。第一笔删除前才查，读不全就由外层 catch 放弃整次清理。
      if (verifyRecords && !records) {
        records = await verifyRecords();
        if (getActiveDraftMediaPaths().has(mediaPath) || getCopyingMediaPaths().has(mediaPath)) continue;
      }
      if (records?.has(mediaPath)) continue;
      try {
        await Promise.resolve((entry as File).delete());
        deleted.push(mediaPath);
      } catch {
        // Ignore locked/already-deleted individual files.
      }
    }
  } catch {
    return deleted;
  }

  return deleted;
}
