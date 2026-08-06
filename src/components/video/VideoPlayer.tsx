import { useEventListener } from "expo";
import { useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

import MockVideoPlayer from "./MockVideoPlayer";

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
}: VideoPlayerProps) {
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const didEndRef = useRef(false);
  const internalTimeRef = useRef(0);

  useEventListener(player, "timeUpdate", ({ currentTime: nextTime }) => {
    internalTimeRef.current = nextTime;
    onTimeUpdate(nextTime);
  });

  useEventListener(player, "playToEnd", () => {
    didEndRef.current = true;
    onEnd();
  });

  useEffect(() => {
    internalTimeRef.current = 0;
    didEndRef.current = false;
  }, [uri]);

  useEffect(() => {
    if (!hasVideo) return;
    if (isPlaying) {
      didEndRef.current = false;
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

  useEffect(() => {
    if (!hasVideo || didEndRef.current || !Number.isFinite(currentTime)) return;
    if (Math.abs(currentTime - internalTimeRef.current) > 0.8) {
      player.currentTime = Math.max(0, currentTime);
    }
  }, [currentTime, hasVideo, player]);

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
