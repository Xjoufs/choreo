import { useEventListener } from "expo";
import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

import MockVideoPlayer from "./MockVideoPlayer";
import { getExternalSeekTarget } from "./playbackSync";
import {
  consumeRetryRequest,
  createRetryAttempt,
  getReadyToPlayState,
  getSourceLoadDecision,
  getVideoTrackChangeState,
  isRetryAttemptCurrent,
  type RetryRequest,
  type SourceMetadata,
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
}: VideoPlayerProps) {
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const internalTimeRef = useRef(0);
  const sourceMetadataRef = useRef<SourceMetadata | null>(null);
  const handledRetryRequestIdRef = useRef(0);
  const activePlayerRef = useRef(player);
  const activeUriRef = useRef<string | null>(uri ?? null);
  const playerGenerationRef = useRef(0);

  useEventListener(player, "timeUpdate", ({ currentTime: nextTime }) => {
    internalTimeRef.current = nextTime;
    onTimeUpdate(nextTime);
  });

  useEventListener(player, "playToEnd", () => {
    onEnd();
  });

  useEventListener(player, "statusChange", ({ status, error }) => {
    if (status === "loading") {
      onPlaybackStateChange?.({ status: "loading" });
    } else if (status === "readyToPlay") {
      if (uri) onPlaybackStateChange?.(getReadyToPlayState(uri, sourceMetadataRef.current));
    } else if (status === "error") {
      onPlaybackStateChange?.({
        status: "error",
        message: error?.message ?? "视频无法解码，请重新关联或转换视频。",
      });
    }
  });

  useEventListener(player, "sourceLoad", ({ videoSource, availableVideoTracks }) => {
    if (!uri) return;
    const decision = getSourceLoadDecision(uri, videoSource, availableVideoTracks);
    if (decision) {
      sourceMetadataRef.current = decision.metadata;
      onPlaybackStateChange?.(decision.playbackState);
    }
  });

  useEventListener(player, "videoTrackChange", ({ videoTrack }) => {
    if (!uri) return;
    const playbackState = getVideoTrackChangeState(uri, sourceMetadataRef.current, videoTrack);
    if (playbackState) onPlaybackStateChange?.(playbackState);
  });

  useEffect(() => {
    activePlayerRef.current = player;
    activeUriRef.current = uri ?? null;
    playerGenerationRef.current += 1;
  }, [player, uri]);

  useEffect(() => {
    internalTimeRef.current = 0;
    sourceMetadataRef.current = null;
  }, [player, uri]);

  useEffect(() => {
    if (
      !hasVideo ||
      !uri ||
      !consumeRetryRequest(reloadRequest, uri, handledRetryRequestIdRef.current)
    ) {
      return;
    }

    handledRetryRequestIdRef.current = reloadRequest!.id;
    const retryAttempt = createRetryAttempt(
      reloadRequest!,
      player,
      playerGenerationRef.current,
    );

    void player.replaceAsync({ uri }).catch((error: unknown) => {
      if (
        !isRetryAttemptCurrent(
          retryAttempt,
          activeUriRef.current,
          activePlayerRef.current,
          playerGenerationRef.current,
        )
      ) {
        return;
      }
      onPlaybackStateChange?.({
        status: "error",
        message: error instanceof Error ? error.message : "视频重新加载失败，请重新关联视频。",
      });
    });
  }, [hasVideo, onPlaybackStateChange, player, reloadRequest, uri]);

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
