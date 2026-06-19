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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";

import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import { useTranslation } from "../i18n/LanguageContext";
import type { StagePoint, VideoInfo } from "../types";
import { MOCK_VIDEO_INFO } from "../types";

import PlayerControls from "./video/PlayerControls";
import VideoPlayer from "./video/VideoPlayer";

interface VideoPanelProps {
  /** T-047H: Controlled debug overlay visibility from StudioEditor */
  debugVisible?: boolean;
  calibrationMode?: boolean;
  calibrationPoints?: StagePoint[];
  onCalibrationPoint?: (point: StagePoint) => void;
}

export default function VideoPanel({
  debugVisible = false,
  calibrationMode = false,
  calibrationPoints = [],
  onCalibrationPoint,
}: VideoPanelProps) {
  const { t } = useTranslation();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();

  // T-047F: Audio state
  const [isMuted, setIsMuted] = useState(false);
  const [volume] = useState(1);
  const videoAreaRef = useRef<View | null>(null);

  const videoInfo: VideoInfo | null = choreo.videoInfo;
  const videoStatus = choreo.videoStatus;

  // Derive duration from videoInfo or mock default
  const duration = videoInfo?.duration ?? MOCK_VIDEO_INFO.duration;

  /* ── Handlers ─────────────────────────────────────────── */

  // T-047C: Replace TOGGLE_PLAYING with explicit play/pause logic.
  // If at end (currentTime >= duration - 0.2), restart from 0 first.
  const handleTogglePlay = useCallback(() => {
    const { currentTime, isPlaying } = editor;
    if (currentTime >= duration - 0.2) {
      editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
      editorDispatch({ type: "SET_PLAYING", payload: true });
    } else {
      editorDispatch({ type: "SET_PLAYING", payload: !isPlaying });
    }
  }, [editor.currentTime, editor.isPlaying, editorDispatch, duration]);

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

  // T-047F: Mute toggle
  const handleToggleMute = useCallback(() => {
    setIsMuted((v) => !v);
  }, []);

  const handleTimeUpdate = useCallback(
    (time: number) => {
      const clamped = Math.min(time, duration);
      editorDispatch({ type: "SET_CURRENT_TIME", payload: clamped });
    },
    [editorDispatch, duration],
  );

  // T-047C: On video end → stop playing + clamp currentTime to duration
  const handleEnd = useCallback(() => {
    editorDispatch({ type: "SET_CURRENT_TIME", payload: duration });
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch, duration]);

  const hasVideo = videoStatus === "loaded" && videoInfo && !videoInfo.uri.startsWith("mock://");

  // T-047B R4: Compute videoAspectRatio from videoInfo dimensions, fallback 16:9
  const videoAspectRatio = videoInfo?.width && videoInfo?.height
    ? videoInfo.width / videoInfo.height
    : 16 / 9;
  // T-047D: Web player layout — maxWidth 960, centered, adaptive height
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const containerWidth = Math.min(windowWidth - 36, 960); // 左右 padding, 上限 960
  const maxVideoHeight = Math.min(480, windowHeight * 0.45);
  const naturalHeight = containerWidth / videoAspectRatio;
  const videoHeight = Math.min(naturalHeight, maxVideoHeight);

  // T-047D: Contain-mode video rect for overlay coordinate mapping
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });

  const handleVideoLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setContainerSize({ width, height });
    }
  }, []);

  const videoRect = useMemo(() => {
    const vw = videoInfo?.width;
    const vh = videoInfo?.height;
    if (!vw || !vh || containerSize.width === 0 || containerSize.height === 0) return null;
    const scale = Math.min(containerSize.width / vw, containerSize.height / vh);
    const renderedW = vw * scale;
    const renderedH = vh * scale;
    const offsetX = (containerSize.width - renderedW) / 2;
    const offsetY = (containerSize.height - renderedH) / 2;
    return { renderedW, renderedH, offsetX, offsetY };
  }, [containerSize, videoInfo?.width, videoInfo?.height]);

  const handleCalibrationPress = useCallback(
    (event: GestureResponderEvent) => {
      if (
        !calibrationMode ||
        !videoRect ||
        !videoInfo?.width ||
        !videoInfo.height ||
        !onCalibrationPoint
      ) {
        return;
      }

      const nativeEvent = event.nativeEvent as GestureResponderEvent["nativeEvent"] & {
        clientX?: number;
        clientY?: number;
        locationX?: number;
        locationY?: number;
      };
      let localX = nativeEvent.locationX;
      let localY = nativeEvent.locationY;
      const node = videoAreaRef.current as unknown as {
        getBoundingClientRect?: () => { left: number; top: number };
      };

      if (
        typeof nativeEvent.clientX === "number" &&
        typeof nativeEvent.clientY === "number" &&
        node?.getBoundingClientRect
      ) {
        const rect = node.getBoundingClientRect();
        localX = nativeEvent.clientX - rect.left;
        localY = nativeEvent.clientY - rect.top;
      }

      if (typeof localX !== "number" || typeof localY !== "number") return;

      const videoXInView = localX - videoRect.offsetX;
      const videoYInView = localY - videoRect.offsetY;
      if (
        videoXInView < 0 ||
        videoYInView < 0 ||
        videoXInView > videoRect.renderedW ||
        videoYInView > videoRect.renderedH
      ) {
        return;
      }

      onCalibrationPoint({
        x: Math.round((videoXInView / videoRect.renderedW) * videoInfo.width * 100) / 100,
        y: Math.round((videoYInView / videoRect.renderedH) * videoInfo.height * 100) / 100,
      });
    },
    [calibrationMode, onCalibrationPoint, videoInfo?.height, videoInfo?.width, videoRect],
  );

  /* ── Expose videoRect to context for AIAssistPanel coordinate mapping ── */
  useEffect(() => {
    choreoDispatch({ type: "SET_VIDEO_RECT", payload: videoRect });
  }, [videoRect, choreoDispatch]);

  const calibrationSourceSize =
    videoInfo?.width && videoInfo.height
      ? { width: videoInfo.width, height: videoInfo.height }
      : null;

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
          <Text style={styles.loadingText}>{t("editor", "loading_video")}</Text>
        </View>
      );
    }
    return null;
  })();

  return (
    <View style={styles.container}>
      {/* Video display area */}
      <View
        ref={videoAreaRef}
        nativeID="video-container-area"
        style={[styles.videoArea, { height: videoHeight }]}
        onLayout={handleVideoLayout}
      >
        <VideoPlayer
          uri={videoInfo?.uri ?? null}
          isPlaying={editor.isPlaying}
          playbackSpeed={editor.playbackSpeed}
          currentTime={editor.currentTime}
          onTimeUpdate={handleTimeUpdate}
          onEnd={handleEnd}
          onSeek={handleSeek}
          volume={volume}
          isMuted={isMuted}
        />

        {/* T-047D: Dancer detection overlay — positions based on video rect */}
        {videoRect && choreo.choreography.dancers.length > 0 && (
          <View style={StyleSheet.absoluteFill}>
            {choreo.choreography.dancers.map((d) => (
              <View
                key={d.id}
                style={[
                  styles.dancerBadge,
                  {
                    left: videoRect.offsetX + (d.position.x / 100) * videoRect.renderedW - 12,
                    top: videoRect.offsetY + (d.position.y / 100) * videoRect.renderedH - 12,
                  },
                ]}
              >
                <Text style={styles.dancerText}>{d.id}</Text>
              </View>
            ))}
            {/* Uncalibrated warning */}
            {!choreo.calibration?.calibrated && (
              <View style={styles.calibOverlayWarning}>
                <Text style={styles.calibOverlayWarningText}>
                  {t("editor", "not_calibrated")}
                </Text>
              </View>
            )}
          </View>
        )}

        {calibrationMode && (
          <Pressable
            style={styles.calibrationHitArea}
            onPress={handleCalibrationPress}
          >
            {!videoRect || !calibrationSourceSize ? (
              <View style={styles.calibrationPrompt}>
                <Text style={styles.calibrationPromptText}>
                  等待视频尺寸，重新上传视频后可校准
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.calibrationPrompt}>
                  <Text style={styles.calibrationPromptText}>
                    点击视频舞台四角 {calibrationPoints.length}/4
                  </Text>
                </View>
                {calibrationPoints.map((point, index) => (
                  <View
                    key={`${point.x}-${point.y}-${index}`}
                    style={[
                      styles.calibrationPoint,
                      {
                        left:
                          videoRect.offsetX +
                          (point.x / calibrationSourceSize.width) * videoRect.renderedW -
                          10,
                        top:
                          videoRect.offsetY +
                          (point.y / calibrationSourceSize.height) * videoRect.renderedH -
                          10,
                      },
                    ]}
                  >
                    <Text style={styles.calibrationPointText}>{index + 1}</Text>
                  </View>
                ))}
              </>
            )}
          </Pressable>
        )}

        {/* Video info chip */}
        {videoInfo && (
          <View style={styles.videoChip}>
            <Feather name="video" size={12} color="#54e0d5" />
            <Text style={styles.videoChipText} numberOfLines={1}>
              {hasVideo
                ? videoInfo.uri.split("/").pop() ?? "video.mp4"
                : t("editor", "mock_video")}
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
        isMuted={isMuted}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        onSpeedChange={handleSpeedChange}
        onToggleMute={handleToggleMute}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    maxWidth: 960,
    alignSelf: "center",
    backgroundColor: "#121516",
  },
  videoArea: {
    position: "relative",
    width: "100%",
    backgroundColor: "#121516",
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
  calibOverlayWarning: {
    position: "absolute",
    bottom: 4,
    alignSelf: "center",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  calibOverlayWarningText: {
    color: "#f0c36b",
    fontSize: 11,
    fontWeight: "600",
  },
  calibrationHitArea: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 20,
  },
  calibrationPrompt: {
    position: "absolute",
    top: 8,
    left: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: "rgba(0,0,0,0.72)",
  },
  calibrationPromptText: {
    color: "#f0c36b",
    fontSize: 12,
    fontWeight: "700",
  },
  calibrationPoint: {
    position: "absolute",
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#ffffff",
    backgroundColor: "#f0c36b",
  },
  calibrationPointText: {
    color: "#121516",
    fontSize: 11,
    fontWeight: "800",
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
