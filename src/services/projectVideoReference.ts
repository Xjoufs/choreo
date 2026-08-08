export const PROJECT_MEDIA_DIRECTORY = "choreostage-media";

export function createProjectVideoMediaPath(selectedAt: number): string {
  if (!Number.isFinite(selectedAt) || selectedAt <= 0) {
    throw new Error("Video import timestamp must be a positive number.");
  }
  return `${PROJECT_MEDIA_DIRECTORY}/video-${Math.trunc(selectedAt)}.mp4`;
}

export function isSafeProjectVideoMediaPath(mediaPath: string): boolean {
  if (mediaPath.includes("..") || mediaPath.includes(":") || mediaPath.startsWith("/")) {
    return false;
  }

  return mediaPath.startsWith(`${PROJECT_MEDIA_DIRECTORY}/`) && mediaPath.endsWith(".mp4");
}
