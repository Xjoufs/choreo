import { useEventListener } from "expo";
import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

import MockVideoPlayer from "./MockVideoPlayer";
import { getExternalSeekTarget } from "./playbackSync";

export type VideoPlaybackState =
  | { status: "loading" }
  | { status: "ready"; hasVideoTrack: boolean }
  | { status: "error"; message: string };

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
  reloadToken?: number;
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
  reloadToken = 0,
  onPlaybackStateChange,
}: VideoPlayerProps) {
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const internalTimeRef = useRef(0);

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
      if (player.videoTrack === null) {
        onPlaybackStateChange?.({ status: "error", message: "视频文件没有可播放的画面轨道。" });
      } else {
        onPlaybackStateChange?.({ status: "ready", hasVideoTrack: true });
      }
    } else if (status === "error") {
      onPlaybackStateChange?.({
        status: "error",
        message: error?.message ?? "视频无法解码，请重新关联或转换视频。",
      });
    }
  });

  useEventListener(player, "sourceLoad", () => {
    if (player.videoTrack === null) {
      onPlaybackStateChange?.({ status: "error", message: "视频文件没有可播放的画面轨道。" });
    } else {
      onPlaybackStateChange?.({ status: "ready", hasVideoTrack: true });
    }
  });

  useEventListener(player, "videoTrackChange", ({ videoTrack }) => {
    if (videoTrack === null) {
      onPlaybackStateChange?.({ status: "error", message: "视频文件没有可播放的画面轨道。" });
    }
  });

  useEffect(() => {
    internalTimeRef.current = 0;
  }, [uri]);

  useEffect(() => {
    if (!hasVideo || !uri || reloadToken === 0) return;

    void player.replaceAsync({ uri }).catch((error: unknown) => {
      onPlaybackStateChange?.({
        status: "error",
        message: error instanceof Error ? error.message : "视频重新加载失败，请重新关联视频。",
      });
    });
  }, [hasVideo, onPlaybackStateChange, player, reloadToken, uri]);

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
