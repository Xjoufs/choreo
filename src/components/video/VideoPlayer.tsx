import { useEventListener } from "expo";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

import MockVideoPlayer from "./MockVideoPlayer";
import { getExternalSeekTarget } from "./playbackSync";
import {
  beginRetryAttempt,
  consumeRetryRequest,
  createPlaybackEventState,
  createRetryLifecycle,
  markRetryLifecycleUnmounted,
  shouldReportRetryFailure,
  transitionPlaybackEvent,
  type RetryRequest,
  type VideoPlaybackEvent,
  type VideoPlaybackState,
} from "./videoPlaybackState";

export type { VideoPlaybackState } from "./videoPlaybackState";

interface VideoPlayerProps {
  uri?: string | null;
  isPlaying: boolean;
  playbackSpeed: number;
  currentTime: number;
  seekRequestId?: number;
  onTimeUpdate: (time: number) => void;
  onEnd: () => void;
  onSeek: (time: number) => void;
  volume?: number;
  isMuted?: boolean;
  reloadRequest?: RetryRequest | null;
  onPlaybackStateChange?: (state: VideoPlaybackState) => void;
  onDurationChange?: (duration: number) => void;
  /** 镜像看：画面左右翻转（只是显示，不改视频文件，也不影响时间和识别）。 */
  mirrored?: boolean;
}

export default function VideoPlayer({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  seekRequestId,
  onTimeUpdate,
  onEnd,
  volume,
  isMuted,
  reloadRequest,
  onPlaybackStateChange,
  onDurationChange,
  mirrored = false,
}: VideoPlayerProps) {
  const isFocused = useIsFocused();
  const focusedRef = useRef(isFocused);
  focusedRef.current = isFocused;
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const internalTimeRef = useRef(0);
  const appliedSeekRef = useRef<{ player: typeof player; requestId?: number } | null>(null);
  const playbackEventStateRef = useRef(createPlaybackEventState(uri ?? null));
  const retryLifecycleRef = useRef(createRetryLifecycle(uri ?? null));
  const handledRetryRequestIdRef = useRef(0);
  const retryLifecycle = retryLifecycleRef.current;
  const playerRef = useRef(player);
  playerRef.current = player;

  useLayoutEffect(() => {
    retryLifecycle.mounted = true;
    return () => {
      markRetryLifecycleUnmounted(retryLifecycle);
      // Stop before useVideoPlayer releases its native object in passive cleanup.
      playerRef.current.pause();
    };
  }, [retryLifecycle]);

  const applyPlaybackEvent = (event: VideoPlaybackEvent) => {
    if (!retryLifecycle.mounted) return;
    const transition = transitionPlaybackEvent(playbackEventStateRef.current, event);
    playbackEventStateRef.current = transition.state;
    if (transition.duration !== undefined) onDurationChange?.(transition.duration);
    if (transition.playbackState) onPlaybackStateChange?.(transition.playbackState);
  };

  useEventListener(player, "timeUpdate", ({ currentTime: nextTime }) => {
    if (!retryLifecycle.mounted || !focusedRef.current) return;
    internalTimeRef.current = nextTime;
    onTimeUpdate(nextTime);
  });

  useEventListener(player, "playToEnd", () => {
    if (!retryLifecycle.mounted || !focusedRef.current) return;
    onEnd();
  });

  useEventListener(player, "statusChange", ({ status, error }) => {
    if (status === "loading") {
      applyPlaybackEvent({ type: "loading" });
    } else if (status === "readyToPlay") {
      applyPlaybackEvent({ type: "readyToPlay" });
    } else if (status === "error") {
      applyPlaybackEvent({
        type: "error",
        message: error?.message ?? "视频无法解码，请重新关联或转换视频。",
      });
    }
  });

  useEventListener(player, "sourceLoad", ({ videoSource, availableVideoTracks, duration }) => {
    applyPlaybackEvent({ type: "sourceLoad", videoSource, availableVideoTracks, duration });
  });

  useEventListener(player, "videoTrackChange", ({ videoTrack }) => {
    applyPlaybackEvent({ type: "videoTrackChange", videoTrack });
  });

  useEffect(() => {
    if (
      !hasVideo ||
      !uri ||
      !consumeRetryRequest(reloadRequest, uri, handledRetryRequestIdRef.current)
    ) {
      return;
    }

    handledRetryRequestIdRef.current = reloadRequest!.id;
    const retryAttempt = beginRetryAttempt(retryLifecycle, reloadRequest!);

    void player.replaceAsync({ uri }).catch((error: unknown) => {
      if (!shouldReportRetryFailure(retryLifecycle, retryAttempt)) return;
      onPlaybackStateChange?.({
        status: "error",
        message: error instanceof Error ? error.message : "视频重新加载失败，请重新关联视频。",
      });
    });
  }, [hasVideo, onPlaybackStateChange, player, reloadRequest, retryLifecycle, uri]);

  useEffect(() => {
    if (!hasVideo || !isFocused) return;
    const explicitSeek = seekRequestId !== undefined && (
      appliedSeekRef.current?.player !== player || appliedSeekRef.current?.requestId !== seekRequestId
    );
    // Versioned callers distinguish user commands from delayed native feedback.
    // Keep the drift threshold only for legacy callers without command versions.
    const target = seekRequestId === undefined || explicitSeek
      ? getExternalSeekTarget(currentTime, internalTimeRef.current, explicitSeek)
      : null;
    appliedSeekRef.current = { player, requestId: seekRequestId };
    if (target !== null) {
      player.currentTime = target;
    }
  }, [currentTime, hasVideo, isFocused, player, seekRequestId, uri]);

  useEffect(() => {
    if (!hasVideo) return;
    if (isPlaying && isFocused) {
      // On iOS assigning playbackRate also starts AVPlayer. Never write it while paused.
      player.playbackRate = Math.max(0, Math.min(16, playbackSpeed));
      player.play();
    } else {
      player.pause();
    }
  }, [hasVideo, isFocused, isPlaying, playbackSpeed, player]);

  useEffect(() => {
    player.muted = isMuted ?? false;
    player.volume = Math.max(0, Math.min(1, volume ?? 1));
  }, [isMuted, player, volume]);

  if (!hasVideo) {
    return (
      <View style={styles.container}>
        <MockVideoPlayer />
      </View>
    );
  }

  return (
    <VideoView
      player={player}
      style={mirrored ? [styles.video, styles.mirrored] : styles.video}
      contentFit="contain"
      nativeControls={false}
      playsInline
      onFirstFrameRender={() => applyPlaybackEvent({ type: "firstFrameRender" })}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#121516",
  },
  video: {
    flex: 1,
    backgroundColor: "#000000",
  },
  mirrored: { transform: [{ scaleX: -1 }] },
});
