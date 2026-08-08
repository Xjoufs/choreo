import { Directory, File, Paths } from "expo-file-system";
import type { ImagePickerAsset } from "expo-image-picker";
import { Platform } from "react-native";

import type { VideoInfo } from "../types/video";
import {
  createProjectVideoMediaPath,
  isSafeProjectVideoMediaPath,
  PROJECT_MEDIA_DIRECTORY,
} from "./projectVideoReference";

export type ResolvedProjectVideo =
  | { status: "ready"; uri: string; mediaPath: string }
  | { status: "relink"; message: string };

export function preparePickedVideo(asset: ImagePickerAsset, selectedAt: number): VideoInfo {
  if (Platform.OS === "web") {
    return toVideoInfo(asset, selectedAt, asset.uri);
  }

  const mediaPath = createProjectVideoMediaPath(selectedAt);
  const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });

  const source = new File(asset.uri);
  const destination = new File(Paths.document, mediaPath);
  source.copy(destination);

  return {
    ...toVideoInfo(asset, selectedAt, destination.uri),
    mediaPath,
    format: "mp4",
  };
}

export function resolveProjectVideo(
  mediaPath?: string,
  legacyUri?: string,
  legacyFormat?: string,
): ResolvedProjectVideo {
  if (mediaPath) {
    if (!isSafeProjectVideoMediaPath(mediaPath)) {
      return { status: "relink", message: "项目中的视频路径无效，请重新关联视频。" };
    }

    try {
      const file = new File(Paths.document, mediaPath);
      return file.exists
        ? { status: "ready", uri: file.uri, mediaPath }
        : { status: "relink", message: "项目视频已移动或删除，请重新关联视频。" };
    } catch {
      return { status: "relink", message: "项目中的视频路径无效，请重新关联视频。" };
    }
  }

  if (legacyUri && isLegacyMp4Compatible(legacyUri, legacyFormat)) {
    try {
      const source = new File(legacyUri);
      if (!source.exists) {
        return { status: "relink", message: "旧项目的视频已失效，请重新关联视频。" };
      }

      const migratedMediaPath = createProjectVideoMediaPath(Date.now());
      const directory = new Directory(Paths.document, PROJECT_MEDIA_DIRECTORY);
      directory.create({ idempotent: true, intermediates: true });
      const destination = new File(Paths.document, migratedMediaPath);
      source.copy(destination);

      return { status: "ready", uri: destination.uri, mediaPath: migratedMediaPath };
    } catch {
      return { status: "relink", message: "旧项目的视频无法迁移，请重新关联视频。" };
    }
  }

  return { status: "relink", message: "此项目未包含视频文件，请重新关联视频。" };
}

function isLegacyMp4Compatible(uri: unknown, legacyFormat?: unknown): boolean {
  if (typeof uri !== "string") return false;
  return (
    (typeof legacyFormat === "string" && legacyFormat.toLowerCase() === "mp4") ||
    /\.mp4(?:$|[?#])/i.test(uri)
  );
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
