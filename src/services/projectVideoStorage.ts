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
import { tx } from "../i18n/tx";

export type ResolvedProjectVideo =
  | { status: "ready"; uri: string; mediaPath: string }
  | { status: "relink"; message: string };

export function preparePickedVideo(asset: ImagePickerAsset, selectedAt: number): VideoInfo {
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

  const source = new File(asset.uri);
  const destination = new File(Paths.document, mediaPath);
  // SDK 56 起 copy() 是异步的；这里要在交出路径前就复制完（失败也要在这里抛出），所以用 copySync。
  source.copySync(destination);

  return {
    ...toVideoInfo(asset, selectedAt, destination.uri),
    mediaPath,
    format: extension,
  };
}

export function resolveProjectVideo(
  mediaPath?: string,
  legacyUri?: string,
  legacyFormat?: string,
): ResolvedProjectVideo {
  if (mediaPath) {
    if (!isSafeProjectVideoMediaPath(mediaPath)) {
      return { status: "relink", message: tx("项目中的视频路径无效，请重新关联视频。") };
    }

    try {
      const file = new File(Paths.document, mediaPath);
      return file.exists
        ? { status: "ready", uri: file.uri, mediaPath }
        : { status: "relink", message: tx("项目视频已移动或删除，请重新关联视频。") };
    } catch {
      return { status: "relink", message: tx("项目中的视频路径无效，请重新关联视频。") };
    }
  }

  const legacyExtension = getLegacyVideoExtension(legacyUri, legacyFormat);
  if (legacyUri && legacyExtension) {
    try {
      const source = new File(legacyUri);
      if (!source.exists) {
        return { status: "relink", message: tx("旧项目的视频已失效，请重新关联视频。") };
      }

      const migratedMediaPath = createProjectVideoMediaPath(Date.now(), legacyExtension);
      const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
      directory.create({ idempotent: true, intermediates: true });
      const destination = new File(Paths.document, migratedMediaPath);
      source.copySync(destination);

      return { status: "ready", uri: destination.uri, mediaPath: migratedMediaPath };
    } catch {
      return { status: "relink", message: tx("旧项目的视频无法迁移，请重新关联视频。") };
    }
  }

  return { status: "relink", message: tx("此项目未包含视频文件，请重新关联视频。") };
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
