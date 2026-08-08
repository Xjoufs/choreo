export type VideoPlaybackState =
  | { status: "loading" }
  | { status: "ready"; hasVideoTrack: boolean }
  | { status: "error"; message: string };

export interface RetryRequest {
  id: number;
  uri: string;
}

const NO_VIDEO_TRACK_MESSAGE = "视频文件没有可播放的画面轨道。";

export function getSourceLoadPlaybackState(
  currentUri: string,
  videoSource: { uri?: string } | string | number | null,
  availableVideoTracks: readonly unknown[],
): VideoPlaybackState | null {
  if (getVideoSourceUri(videoSource) !== currentUri) return null;

  return availableVideoTracks.length > 0
    ? { status: "ready", hasVideoTrack: true }
    : { status: "error", message: NO_VIDEO_TRACK_MESSAGE };
}

export function createRetryRequest(id: number, uri: string): RetryRequest {
  return { id, uri };
}

export function consumeRetryRequest(
  request: RetryRequest | null | undefined,
  currentUri: string,
  handledRequestId: number,
): boolean {
  return Boolean(request && request.uri === currentUri && request.id > handledRequestId);
}

function getVideoSourceUri(source: { uri?: string } | string | number | null): string | null {
  if (typeof source === "string") return source;
  if (typeof source === "number") return null;
  return source?.uri ?? null;
}
