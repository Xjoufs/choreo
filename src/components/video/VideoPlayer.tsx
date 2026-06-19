/**
 * T-047F — 视频播放器平台分发器
 *
 * 根据 Platform.OS 分发到对应的播放器实现：
 * - Web → WebVideoPlayer（原生 HTMLVideoElement，修复裁切问题）
 * - Native → NativeVideoPlayer（expo-av Video）
 *
 * mock:// URI 和非真实 URI 统一由 NativeVideoPlayer 的 MockVideoPlayer 回退处理。
 */

import { Platform } from "react-native";

import NativeVideoPlayer from "./NativeVideoPlayer";
import WebVideoPlayer from "./WebVideoPlayer";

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

export default function VideoPlayer(props: VideoPlayerProps) {
  // Web platform with a real (non-mock) URI → use WebVideoPlayer
  if (Platform.OS === "web" && props.uri && !props.uri.startsWith("mock://")) {
    return <WebVideoPlayer {...props} />;
  }

  // All other cases (native, mock, no URI) → use NativeVideoPlayer
  return <NativeVideoPlayer {...props} />;
}
