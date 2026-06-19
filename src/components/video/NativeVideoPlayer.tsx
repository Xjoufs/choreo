/**
 * T-047F — Native (expo-av) 视频播放器
 *
 * 封装 expo-av Video 组件。
 * 从原 VideoPlayer.tsx 中提取的 RealVideoView 逻辑。
 *
 * 特性：
 * - resizeMode: "contain"
 * - ref 驱动 playAsync/pauseAsync
 * - internalTimeRef + seek 阈值（0.8s）
 * - didEndRef 防止 post-end seek 循环
 */

import { createElement, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import MockVideoPlayer from "./MockVideoPlayer";

// Dynamic reference to optional expo-av module
type ExpoAvModule = typeof import("expo-av");
type VideoComponentType = React.ComponentType<Record<string, unknown>>;

let _avAvailable: boolean | null = null;
let _VideoComponent: VideoComponentType | null = null;

async function checkAvAvailability(): Promise<boolean> {
  if (_avAvailable !== null) return _avAvailable;
  try {
    const expoAv: ExpoAvModule = await import("expo-av");
    _VideoComponent = ((props: Record<string, unknown>) =>
      createElement(expoAv.Video as any, props)) as unknown as VideoComponentType;
    _avAvailable = true;
    return true;
  } catch {
    _avAvailable = false;
    return false;
  }
}

interface NativeVideoPlayerProps {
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

export default function NativeVideoPlayer(props: NativeVideoPlayerProps) {
  const { uri, isPlaying, playbackSpeed, currentTime, onTimeUpdate, onEnd, onSeek, isMuted, volume } = props;
  const [VideoComp, setVideoComp] = useState<VideoComponentType | null>(null);
  const [ready, setReady] = useState(false);

  // Mock fallback for empty/mock URIs or unavailable expo-av
  if (!uri || uri.startsWith("mock://")) {
    return (
      <View style={styles.container}>
        <MockVideoPlayer />
      </View>
    );
  }

  // T-047B: Prevent post-end seek loop
  const didEndRef = useRef(false);
  const videoRef = useRef<any>(null);
  const lastSeekRef = useRef<number>(0);
  const internalTimeRef = useRef<number>(0);

  // T-047C: Ref-driven play/pause — directly calls native play/pause on the underlying
  // video element via the ref, ensuring play/pause works even when shouldPlay is flaky.
  useEffect(() => {
    if (!videoRef.current) return;
    if (isPlaying) {
      videoRef.current.playAsync?.() ?? videoRef.current.play?.();
    } else {
      videoRef.current.pauseAsync?.() ?? videoRef.current.pause?.();
    }
  }, [isPlaying]);

  useEffect(() => {
    checkAvAvailability().then((avail) => {
      if (avail) {
        setVideoComp(() => _VideoComponent);
      }
      setReady(true);
    });
  }, []);

  // T-047B R4: Only seek when user-initiated (significant gap from internal time).
  // This prevents fighting the player on every time update.
  useEffect(() => {
    if (!videoRef.current || didEndRef.current) return;
    // Only seek if external currentTime differs from internal by > 0.8s
    const diff = Math.abs(currentTime - internalTimeRef.current);
    if (diff > 0.8) {
      lastSeekRef.current = currentTime;
      videoRef.current.setStatusAsync?.({ positionMillis: Math.round(currentTime * 1000) });
    }
  }, [currentTime]);

  // T-047B: Reset didEndRef when playback starts fresh
  useEffect(() => {
    if (isPlaying) {
      didEndRef.current = false;
    }
  }, [isPlaying]);

  // T-047F: Sync volume & muted to expo-av
  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current?.setStatusAsync({ isMuted, volume });
  }, [isMuted, volume]);

  // If expo-av unavailable, show mock fallback
  if (!ready || !VideoComp) {
    return (
      <View style={styles.container}>
        <MockVideoPlayer />
      </View>
    );
  }

  // Build props for expo-av Video
  const videoProps: Record<string, unknown> = {
    source: { uri },
    style: styles.video,
    resizeMode: "contain",
    isLooping: false,
    // T-047C: Ref-driven — shouldPlay kept as secondary signal;
    // the primary control is via videoRef.playAsync/pauseAsync in the useEffect above.
    shouldPlay: isPlaying,
    rate: playbackSpeed,
    ref: videoRef,
    onPlaybackStatusUpdate: (status: Record<string, unknown>) => {
      if (status.isLoaded) {
        const pos = (status.positionMillis as number) / 1000;
        if (typeof pos === "number") {
          internalTimeRef.current = pos;
          onTimeUpdate(pos);
        }
        if ((status as any).didJustFinish) {
          didEndRef.current = true;
          onEnd();
        }
      }
    },
  };

  return <VideoComp {...videoProps} />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#121516",
  },
  video: {
    flex: 1,
  },
});
