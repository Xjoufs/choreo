import { tx, txMark } from "../../i18n/tx";
export type VideoPlaybackState =
  | { status: "loading" }
  | { status: "ready"; hasVideoTrack: boolean }
  | { status: "error"; message: string };

export interface RetryRequest {
  id: number;
  uri: string;
}

export interface RetryAttempt extends RetryRequest {}

export interface RetryLifecycle {
  uri: string | null;
  mounted: boolean;
  latestRequestId: number;
}

export type TrackState = "pending" | "missing" | "present";

export interface PlaybackEventState {
  uri: string | null;
  trackState: TrackState;
  firstFrameRendered: boolean;
  /**
   * 这段视频已经出过画面，之后播放器又报了一次「加载中」，还不知道是哪一种：
   * 同一段视频在缓冲（播完重播、跳到很远的地方），还是真的重新载入（重试）。
   * 接下来先到 readyToPlay 就是缓冲完了；先到 sourceLoad 就是重新载入，要等新的第一帧。
   */
  loadingAfterFrame: boolean;
}

export type VideoPlaybackEvent =
  | { type: "loading" }
  | { type: "error"; message: string }
  | { type: "readyToPlay" }
  | { type: "firstFrameRender" }
  | {
      type: "sourceLoad";
      videoSource: { uri?: string } | string | number | null;
      availableVideoTracks: readonly unknown[];
      duration?: number;
    }
  | { type: "videoTrackChange"; videoTrack: unknown | null };

export interface PlaybackTransition {
  state: PlaybackEventState;
  playbackState: VideoPlaybackState | null;
  duration?: number;
}

const NO_VIDEO_TRACK_MESSAGE = txMark("视频文件没有可播放的画面轨道。");

export function createPlaybackEventState(uri: string | null): PlaybackEventState {
  return { uri, trackState: "pending", firstFrameRendered: false, loadingAfterFrame: false };
}

export function transitionPlaybackEvent(
  state: PlaybackEventState,
  event: VideoPlaybackEvent,
): PlaybackTransition {
  switch (event.type) {
    case "loading":
      // 已经出过画面的同一段视频又报「加载中」：多半是播完重播、跳远了在缓冲。同一段视频不会再来第二次「第一帧」，
      // 以前这里把「出过画面」清掉，「正在加载视频...」就一直挂着（2026-12-24 盲审第三轮 2.6）。
      // 画面还在，不对外报加载；记一笔，等下一个事件说明是哪一种。
      if (state.firstFrameRendered && state.trackState === "present") {
        return { state: { ...state, loadingAfterFrame: true }, playbackState: null };
      }
      return {
        state: { ...state, trackState: "pending", firstFrameRendered: false },
        playbackState: { status: "loading" },
      };
    case "error":
      return { state, playbackState: { status: "error", message: event.message } };
    case "readyToPlay": {
      const nextState = state.loadingAfterFrame ? { ...state, loadingAfterFrame: false } : state;
      return { state: nextState, playbackState: playbackStateForEventState(nextState) };
    }
    case "firstFrameRender": {
      const nextState = {
        ...state,
        trackState: "present" as const,
        firstFrameRendered: true,
        loadingAfterFrame: false,
      };
      return { state: nextState, playbackState: playbackStateForEventState(nextState) };
    }
    case "sourceLoad": {
      if (getVideoSourceUri(event.videoSource) !== state.uri) {
        return { state, playbackState: null };
      }
      const trackState: TrackState = event.availableVideoTracks.length > 0 ? "present" : "missing";
      // 「加载中」之后来的是 sourceLoad：视频真的重新载入了（重试），旧画面不算数，等新的第一帧。
      const nextState = state.loadingAfterFrame
        ? { ...state, trackState, firstFrameRendered: false, loadingAfterFrame: false }
        : { ...state, trackState };
      return {
        state: nextState,
        playbackState: playbackStateForEventState(nextState),
        ...(typeof event.duration === "number" && Number.isFinite(event.duration) && event.duration > 0
          ? { duration: event.duration }
          : {}),
      };
    }
    case "videoTrackChange":
      if (event.videoTrack === null || state.trackState === "pending") {
        return { state, playbackState: null };
      }
      return {
        state: { ...state, trackState: "present" },
        playbackState: playbackStateForEventState({ ...state, trackState: "present" }),
      };
  }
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

export function createRetryLifecycle(uri: string | null): RetryLifecycle {
  return { uri, mounted: true, latestRequestId: 0 };
}

export function markRetryLifecycleUnmounted(lifecycle: RetryLifecycle): void {
  lifecycle.mounted = false;
}

export function beginRetryAttempt(
  lifecycle: RetryLifecycle,
  request: RetryRequest,
): RetryAttempt {
  lifecycle.latestRequestId = request.id;
  return request;
}

export function shouldReportRetryFailure(
  lifecycle: RetryLifecycle,
  attempt: RetryAttempt,
): boolean {
  return (
    lifecycle.mounted &&
    lifecycle.uri === attempt.uri &&
    lifecycle.latestRequestId === attempt.id
  );
}

function playbackStateForEventState(state: PlaybackEventState): VideoPlaybackState {
  if (state.trackState === "missing") {
    return { status: "error", message: tx(NO_VIDEO_TRACK_MESSAGE) };
  }
  if (state.trackState === "pending" || !state.firstFrameRendered) {
    return { status: "loading" };
  }
  return { status: "ready", hasVideoTrack: true };
}

function getVideoSourceUri(source: { uri?: string } | string | number | null): string | null {
  if (typeof source === "string") return source;
  if (typeof source === "number") return null;
  return source?.uri ?? null;
}
