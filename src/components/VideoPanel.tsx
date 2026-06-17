/**
 * T-016 — 视频面板（重构版）
 *
 * 整合 VideoPlayer / MockVideoPlayer / PlayerControls。
 * 从 EditorContext 和 ChoreographyContext 读取/写入状态。
 *
 * 架构：
 * - 视频画面区域：使用 VideoPlayer（真实）或 MockVideoPlayer（mock）
 * - 控制栏区域：使用 PlayerControls（纯 UI，通过 props 传入回调）
 * - 状态连接：EditorContext 的 isPlaying / currentTime / playbackSpeed
 *             ChoreographyContext 的 videoInfo / videoStatus
 *
 * 当前由于 expo-av 和 expo-image-picker 未安装，默认运行在 mock 模式。
 */

import { Feather } from "@expo/vector-icons";
import { useCallback } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import type { VideoInfo } from "../types";
import { MOCK_VIDEO_INFO } from "../types";

import PlayerControls from "./video/PlayerControls";
import VideoPlayer from "./video/VideoPlayer";

export default function VideoPanel() {
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();

  const videoInfo: VideoInfo | null = choreo.videoInfo;
  const videoStatus = choreo.videoStatus;

  // Derive duration from videoInfo or mock default
  const duration = videoInfo?.duration ?? MOCK_VIDEO_INFO.duration;

  /* ── Handlers ─────────────────────────────────────────── */

  const handleTogglePlay = useCallback(() => {
    editorDispatch({ type: "TOGGLE_PLAYING" });
  }, [editorDispatch]);

  const handleSeek = useCallback(
    (time: number) => {
      editorDispatch({ type: "SET_CURRENT_TIME", payload: time });
    },
    [editorDispatch],
  );

  const handleSpeedChange = useCallback(
    (speed: number) => {
      editorDispatch({ type: "SET_PLAYBACK_SPEED", payload: speed });
    },
    [editorDispatch],
  );

  const handleTimeUpdate = useCallback(
    (time: number) => {
      editorDispatch({ type: "SET_CURRENT_TIME", payload: time });
    },
    [editorDispatch],
  );

  const handleEnd = useCallback(() => {
    editorDispatch({ type: "TOGGLE_PLAYING" });
  }, [editorDispatch]);

  const hasVideo = videoStatus === "loaded" && videoInfo && !videoInfo.uri.startsWith("mock://");

  /* ── Video status banner ─────────────────────────────── */

  const statusBanner = (() => {
    if (videoStatus === "error" && choreo.videoError) {
      return (
        <View style={styles.errorBanner}>
          <Feather name="alert-triangle" size={14} color="#ff6b6b" />
          <Text style={styles.errorText}>{choreo.videoError.message}</Text>
        </View>
      );
    }
    if (videoStatus === "loading") {
      return (
        <View style={styles.loadingBanner}>
          <Feather name="loader" size={14} color="#54e0d5" />
          <Text style={styles.loadingText}>Loading video...</Text>
        </View>
      );
    }
    return null;
  })();

  return (
    <View style={styles.container}>
      {/* Video display area */}
      <View style={styles.videoArea}>
        <VideoPlayer
          uri={videoInfo?.uri ?? null}
          isPlaying={editor.isPlaying}
          playbackSpeed={editor.playbackSpeed}
          currentTime={editor.currentTime}
          onTimeUpdate={handleTimeUpdate}
          onEnd={handleEnd}
          onSeek={handleSeek}
        />

        {/* Overlay dancer badges (existing behavior) */}
        <View style={styles.dancerOverlay}>
          {choreo.choreography.dancers.map((d, i) => (
            <View
              key={d.id}
              style={[
                styles.dancerBadge,
                { left: `${8 + (i % 7) * 12}%`, top: 34 + (Math.floor(i / 7) * 34) },
              ]}
            >
              <Text style={styles.dancerText}>{d.id}</Text>
            </View>
          ))}
        </View>

        {/* Video info chip */}
        {videoInfo && (
          <View style={styles.videoChip}>
            <Feather name="video" size={12} color="#54e0d5" />
            <Text style={styles.videoChipText} numberOfLines={1}>
              {hasVideo
                ? videoInfo.uri.split("/").pop() ?? "video.mp4"
                : "Mock video"}
            </Text>
          </View>
        )}

        {statusBanner}
      </View>

      {/* Controls */}
      <PlayerControls
        isPlaying={editor.isPlaying}
        currentTime={editor.currentTime}
        duration={duration}
        playbackSpeed={editor.playbackSpeed}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        onSpeedChange={handleSpeedChange}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#121516",
  },
  videoArea: {
    position: "relative",
    height: 200,
  },
  dancerOverlay: {
    ...StyleSheet.absoluteFillObject,
  },
  dancerBadge: {
    position: "absolute",
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 135, 126, 0.8)",
  },
  dancerText: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "700",
  },
  videoChip: {
    position: "absolute",
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    maxWidth: 160,
  },
  videoChipText: {
    color: "#54e0d5",
    fontSize: 11,
    fontWeight: "600",
  },
  errorBanner: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255,0,0,0.25)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  errorText: {
    color: "#ff6b6b",
    fontSize: 12,
    fontWeight: "500",
  },
  loadingBanner: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(0,0,0,0.5)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  loadingText: {
    color: "#54e0d5",
    fontSize: 12,
    fontWeight: "500",
  },
});
