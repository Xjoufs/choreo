/**
 * T-016 — 真实视频播放器组件
 *
 * 封装 expo-av Video 组件。
 * 当运行环境不支持真实播放器时，自动回退为 mock 模式。
 */

import { useEffect, useState } from "react";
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
    _VideoComponent = expoAv.Video as unknown as VideoComponentType;
    _avAvailable = true;
    return true;
  } catch {
    _avAvailable = false;
    return false;
  }
}

interface VideoPlayerProps {
  uri?: string | null;
  isPlaying: boolean;
  playbackSpeed: number;
  currentTime: number;
  onTimeUpdate: (time: number) => void;
  onEnd: () => void;
  onSeek: (time: number) => void;
}

export default function VideoPlayer({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  onTimeUpdate,
  onEnd,
  onSeek,
}: VideoPlayerProps) {
  const [avReady, setAvReady] = useState(false);

  useEffect(() => {
    checkAvAvailability().then(setAvReady);
  }, []);

  // Fall back to mock when expo-av is not available
  if (!avReady || !uri || uri.startsWith("mock://")) {
    return (
      <View style={styles.container}>
        <MockVideoPlayer />
      </View>
    );
  }

  // When expo-av is available, render the real video
  return (
    <View style={styles.container}>
      <RealVideoView
        uri={uri}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
        currentTime={currentTime}
        onTimeUpdate={onTimeUpdate}
        onEnd={onEnd}
        onSeek={onSeek}
      />
    </View>
  );
}

/** Inner component that renders the actual expo-av Video */
function RealVideoView({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  onTimeUpdate,
  onEnd,
  onSeek,
}: VideoPlayerProps) {
  const [VideoComp, setVideoComp] = useState<VideoComponentType | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    checkAvAvailability().then(() => {
      setVideoComp(_VideoComponent);
      setReady(true);
    });
  }, []);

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
    shouldPlay: isPlaying,
    rate: playbackSpeed,
    positionMillis: Math.round(currentTime * 1000),
    onPlaybackStatusUpdate: (status: Record<string, unknown>) => {
      if (status.isLoaded) {
        const pos = (status.positionMillis as number) / 1000;
        if (typeof pos === "number") {
          onTimeUpdate(pos);
        }
        if (status.didJustFinish) {
          onEnd();
        }
      }
    },
    // Use ref for imperative seek control if needed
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
