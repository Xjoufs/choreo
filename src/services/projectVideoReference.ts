export const PROJECT_MEDIA_DIRECTORY = "choreostage-media";

export type ProjectVideoExtension = "mp4" | "mov" | "m4v";

const SUPPORTED_PROJECT_VIDEO_EXTENSIONS = new Set<ProjectVideoExtension>([
  "mp4",
  "mov",
  "m4v",
]);

export function getSupportedProjectVideoExtension(
  fileNameOrUri: string | null | undefined,
): ProjectVideoExtension | null {
  if (!fileNameOrUri) return null;
  const match = fileNameOrUri.match(/\.([a-z0-9]+)(?:$|[?#])/i);
  const extension = match?.[1]?.toLowerCase();
  return extension && SUPPORTED_PROJECT_VIDEO_EXTENSIONS.has(extension as ProjectVideoExtension)
    ? extension as ProjectVideoExtension
    : null;
}

export function createProjectVideoMediaPath(
  selectedAt: number,
  extension: ProjectVideoExtension = "mp4",
): string {
  if (!Number.isFinite(selectedAt) || selectedAt <= 0) {
    throw new Error("Video import timestamp must be a positive number.");
  }
  if (!SUPPORTED_PROJECT_VIDEO_EXTENSIONS.has(extension)) {
    throw new Error("Unsupported project video extension.");
  }
  return `${PROJECT_MEDIA_DIRECTORY}/video-${Math.trunc(selectedAt)}.${extension}`;
}

export function isSafeProjectVideoMediaPath(mediaPath: string): boolean {
  if (mediaPath.includes("..") || mediaPath.includes(":") || mediaPath.startsWith("/")) {
    return false;
  }

  return mediaPath.startsWith(`${PROJECT_MEDIA_DIRECTORY}/`) &&
    /\.(?:mp4|mov|m4v)$/i.test(mediaPath);
}
