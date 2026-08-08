export type VideoPlaybackState =
  | { status: "loading" }
  | { status: "ready"; hasVideoTrack: boolean }
  | { status: "error"; message: string };

export interface RetryRequest {
  id: number;
  uri: string;
}

export interface RetryAttempt extends RetryRequest {
  player: unknown;
  generation: number;
}

export interface SourceMetadata {
  uri: string;
  hasVideoTracks: boolean;
}

export interface SourceLoadDecision {
  metadata: SourceMetadata;
  playbackState: VideoPlaybackState;
}

const NO_VIDEO_TRACK_MESSAGE = "视频文件没有可播放的画面轨道。";

export function getSourceLoadDecision(
  currentUri: string,
  videoSource: { uri?: string } | string | number | null,
  availableVideoTracks: readonly unknown[],
): SourceLoadDecision | null {
  if (getVideoSourceUri(videoSource) !== currentUri) return null;

  const metadata = { uri: currentUri, hasVideoTracks: availableVideoTracks.length > 0 };
  return {
    metadata,
    playbackState: metadata.hasVideoTracks
      ? { status: "ready", hasVideoTrack: true }
      : { status: "error", message: NO_VIDEO_TRACK_MESSAGE },
  };
}

export function getReadyToPlayState(
  currentUri: string,
  metadata: SourceMetadata | null,
): VideoPlaybackState {
  if (!metadata || metadata.uri !== currentUri) return { status: "loading" };
  return metadata.hasVideoTracks
    ? { status: "ready", hasVideoTrack: true }
    : { status: "error", message: NO_VIDEO_TRACK_MESSAGE };
}

export function getVideoTrackChangeState(
  currentUri: string,
  metadata: SourceMetadata | null,
  videoTrack: unknown | null,
): VideoPlaybackState | null {
  return metadata?.uri === currentUri && videoTrack !== null
    ? { status: "ready", hasVideoTrack: true }
    : null;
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

export function createRetryAttempt(
  request: RetryRequest,
  player: unknown,
  generation: number,
): RetryAttempt {
  return { ...request, player, generation };
}

export function isRetryAttemptCurrent(
  attempt: RetryAttempt,
  currentUri: string | null,
  currentPlayer: unknown,
  currentGeneration: number,
): boolean {
  return (
    attempt.uri === currentUri &&
    attempt.player === currentPlayer &&
    attempt.generation === currentGeneration
  );
}

function getVideoSourceUri(source: { uri?: string } | string | number | null): string | null {
  if (typeof source === "string") return source;
  if (typeof source === "number") return null;
  return source?.uri ?? null;
}
