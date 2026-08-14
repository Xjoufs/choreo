import { useEventListener } from "expo";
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
  onTimeUpdate: (time: number) => void;
  onEnd: () => void;
  onSeek: (time: number) => void;
  volume?: number;
  isMuted?: boolean;
  reloadRequest?: RetryRequest | null;
  onPlaybackStateChange?: (state: VideoPlaybackState) => void;
  onDurationChange?: (duration: number) => void;
}

export default function VideoPlayer({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  onTimeUpdate,
  onEnd,
  volume,
  isMuted,
  reloadRequest,
  onPlaybackStateChange,
  onDurationChange,
}: VideoPlayerProps) {
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const internalTimeRef = useRef(0);
  const playbackEventStateRef = useRef(createPlaybackEventState(uri ?? null));
  const retryLifecycleRef = useRef(createRetryLifecycle(uri ?? null));
  const handledRetryRequestIdRef = useRef(0);
  const retryLifecycle = retryLifecycleRef.current;

  useLayoutEffect(() => {
    return () => {
      markRetryLifecycleUnmounted(retryLifecycle);
    };
  }, [retryLifecycle]);

  const applyPlaybackEvent = (event: VideoPlaybackEvent) => {
    const transition = transitionPlaybackEvent(playbackEventStateRef.current, event);
    playbackEventStateRef.current = transition.state;
    if (transition.duration !== undefined) onDurationChange?.(transition.duration);
    if (transition.playbackState) onPlaybackStateChange?.(transition.playbackState);
  };

  useEventListener(player, "timeUpdate", ({ currentTime: nextTime }) => {
    internalTimeRef.current = nextTime;
    onTimeUpdate(nextTime);
  });

  useEventListener(player, "playToEnd", () => {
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
    if (!hasVideo) return;
    const target = getExternalSeekTarget(currentTime, internalTimeRef.current);
    if (target !== null) {
      player.currentTime = target;
    }
  }, [currentTime, hasVideo, player, uri]);

  useEffect(() => {
    if (!hasVideo) return;
    if (isPlaying) {
      player.play();
    } else {
      player.pause();
    }
  }, [hasVideo, isPlaying, player]);

  useEffect(() => {
    player.playbackRate = Math.max(0, Math.min(16, playbackSpeed));
  }, [playbackSpeed, player]);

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
      style={styles.video}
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
});
