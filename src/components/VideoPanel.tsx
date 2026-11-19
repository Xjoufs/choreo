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
 * 没有导入视频时运行在 mock 模式。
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
  type ViewInstance,
} from "react-native";

import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import { useTranslation } from "../i18n/LanguageContext";
import type { StagePoint, VideoInfo } from "../types";
import type { FormationMarker } from "../types/formationMarker";
import { MOCK_VIDEO_INFO } from "../types";

import PlayerControls from "./video/PlayerControls";
import VideoPlayer, { type VideoPlaybackState } from "./video/VideoPlayer";
import { createRetryRequest, type RetryRequest } from "./video/videoPlaybackState";
import ReviewPersonOverlay from "./workflow/ReviewPersonOverlay";
import type { ReviewVideoLabel } from "./workflow/reviewVideoOverlay";
import { formatTime } from "../utils/formatTime";

interface VideoPanelProps {
  variant?: "full" | "compact";
  calibrationMode?: boolean;
  calibrationPoints?: StagePoint[];
  onCalibrationPoint?: (point: StagePoint) => void;
  formationMarkers?: FormationMarker[];
  onAddFormationMarker?: (time: number) => void;
  onFormationMarkerPress?: (marker: FormationMarker) => void;
  onDeleteFormationMarker?: (markerId: string) => void;
  onRelinkVideo?: () => void;
  reviewLabels?: ReviewVideoLabel[];
  targetSelection?: { points: StagePoint[]; onPoint: (point: StagePoint) => void };
  /** 同步播放页：画面区用外面量好的高度（占半屏），不按窗口比例自己算。不传时行为不变。 */
  fillHeight?: number;
  /** 同步播放页自己画播放控制：不显示这里的控制栏。默认显示。 */
  hideControls?: boolean;
  /**
   * 镜像看：只翻转视频画面。叠在画面上的标注（改错标签、校准点、首帧点人）不跟着翻，
   * 所以只在没有这些标注的同步播放页使用。默认不翻。
   */
  mirrored?: boolean;
}

const CALIBRATION_POINT_LABELS = ["左后", "右后", "右前", "左前"] as const;
const CALIBRATION_ORDER_HINT = "1 左后 / 2 右后 / 3 右前 / 4 左前";

export default function VideoPanel({
  variant = "full",
  calibrationMode = false,
  calibrationPoints = [],
  onCalibrationPoint,
  formationMarkers = [],
  onAddFormationMarker,
  onFormationMarkerPress,
  onDeleteFormationMarker,
  onRelinkVideo,
  reviewLabels = [],
  targetSelection,
  fillHeight,
  hideControls = false,
  mirrored = false,
}: VideoPanelProps) {
  const { t } = useTranslation();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();

  // T-047F: Audio state
  const [isMuted, setIsMuted] = useState(false);
  const [volume] = useState(1);
  const [playbackError, setPlaybackError] = useState<{ message: string } | null>(null);
  const [reloadRequest, setReloadRequest] = useState<RetryRequest | null>(null);
  const retryRequestIdRef = useRef(0);
  const videoAreaRef = useRef<ViewInstance | null>(null);

  const videoInfo: VideoInfo | null = choreo.videoInfo;
  const videoStatus = choreo.videoStatus;
  const videoPlayerKey = `${videoInfo?.uri ?? "no-video"}${targetSelection ? ":select-first-frame" : ""}`;
  const [selectionFrameReady, setSelectionFrameReady] = useState(false);
  useEffect(() => { setSelectionFrameReady(false); }, [videoPlayerKey]);

  // Derive duration from videoInfo or mock default
  const duration = videoInfo?.duration ?? MOCK_VIDEO_INFO.duration;

  /* ── Handlers ─────────────────────────────────────────── */

  // Explicit play/pause logic (no toggle action).
  // Replay from zero only when paused near the end; a pause must never rewind.
  const handleTogglePlay = useCallback(() => {
    const { currentTime, isPlaying } = editor;
    if (!isPlaying && currentTime >= duration - 0.2) {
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
      if (targetSelection) return;
      const clamped = Math.min(time, duration);
      editorDispatch({ type: "SET_PLAYBACK_TIME", payload: clamped });
    },
    [editorDispatch, duration, Boolean(targetSelection)],
  );

  // T-047C: On video end → stop playing + clamp currentTime to duration
  const handleEnd = useCallback(() => {
    editorDispatch({ type: "SET_PLAYBACK_TIME", payload: duration });
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch, duration]);

  const handlePlaybackStateChange = useCallback(
    (playbackState: VideoPlaybackState) => {
      if (playbackState.status === "loading") {
        setSelectionFrameReady(false);
        choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
        return;
      }

      if (playbackState.status === "ready") {
        setSelectionFrameReady(true);
        setPlaybackError(null);
        choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
        choreoDispatch({ type: "SET_VIDEO_ERROR", payload: undefined });
        return;
      }

      const error = { code: "PLAYBACK_FAILED" as const, message: playbackState.message };
      setSelectionFrameReady(false);
      setPlaybackError(error);
      editorDispatch({ type: "SET_PLAYING", payload: false });
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "error" });
      choreoDispatch({ type: "SET_VIDEO_ERROR", payload: error });
    },
    [choreoDispatch, editorDispatch],
  );

  const handleDurationChange = useCallback(
    (nextDuration: number) => {
      if (!videoInfo?.uri) return;
      choreoDispatch({
        type: "SET_VIDEO_DURATION",
        payload: { uri: videoInfo.uri, duration: nextDuration },
      });
    },
    [choreoDispatch, videoInfo?.uri],
  );

  const handleRetryPlayback = useCallback(() => {
    setPlaybackError(null);
    choreoDispatch({ type: "SET_VIDEO_ERROR", payload: undefined });
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
    if (videoInfo?.uri) {
      retryRequestIdRef.current += 1;
      setReloadRequest(createRetryRequest(retryRequestIdRef.current, videoInfo.uri));
    }
  }, [choreoDispatch, videoInfo?.uri]);

  const hasVideo = videoStatus === "loaded" && videoInfo && !videoInfo.uri.startsWith("mock://");
  const hasRealVideoSource = Boolean(
    videoInfo?.uri && !videoInfo.uri.startsWith("mock://"),
  );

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
  const videoDisplayHeight = fillHeight && fillHeight > 0 ? fillHeight
    : variant === "compact" ? Math.min(videoHeight, 96) : videoHeight;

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
        (!calibrationMode && !targetSelection) ||
        !videoRect ||
        !videoInfo?.width ||
        !videoInfo.height ||
        (!onCalibrationPoint && !targetSelection) ||
        (targetSelection && !selectionFrameReady)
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

      if (targetSelection) {
        targetSelection.onPoint({ x: videoXInView / videoRect.renderedW, y: videoYInView / videoRect.renderedH });
        return;
      }
      onCalibrationPoint?.({
        x: Math.round((videoXInView / videoRect.renderedW) * videoInfo.width * 100) / 100,
        y: Math.round((videoYInView / videoRect.renderedH) * videoInfo.height * 100) / 100,
      });
    },
    [calibrationMode, onCalibrationPoint, videoInfo?.height, videoInfo?.width, videoRect, targetSelection, selectionFrameReady],
  );

  const calibrationSourceSize =
    videoInfo?.width && videoInfo.height
      ? { width: videoInfo.width, height: videoInfo.height }
      : null;
  const calibrationStepIndex = Math.min(
    calibrationPoints.length,
    CALIBRATION_POINT_LABELS.length - 1,
  );
  const calibrationStepLabel = CALIBRATION_POINT_LABELS[calibrationStepIndex];
  const calibrationPromptText =
    calibrationPoints.length < CALIBRATION_POINT_LABELS.length
      ? `点击第 ${calibrationPoints.length + 1} 点：${calibrationStepLabel}（${CALIBRATION_ORDER_HINT}）`
      : `四点已完成（${CALIBRATION_ORDER_HINT}）`;

  /* ── Video status banner ─────────────────────────────── */

  const statusBanner = (() => {
    if (!playbackError && videoStatus === "error" && choreo.videoError) {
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
  const compactRecoveryMessage =
    playbackError?.message ??
    (videoStatus === "error"
      ? choreo.videoError?.message ?? "视频需要重新关联。"
      : null);

  return (
    <View style={styles.container}>
      {/* Video display area */}
      <View
        ref={videoAreaRef}
        nativeID="video-container-area"
        style={[styles.videoArea, { height: videoDisplayHeight }]}
        onLayout={handleVideoLayout}
      >
        <VideoPlayer
          key={videoPlayerKey}
          uri={videoInfo?.uri ?? null}
          isPlaying={targetSelection ? false : editor.isPlaying}
          playbackSpeed={editor.playbackSpeed}
          currentTime={targetSelection ? 0 : editor.currentTime}
          seekRequestId={targetSelection ? undefined : editor.seekRequestId}
          onTimeUpdate={handleTimeUpdate}
          onEnd={handleEnd}
          onSeek={handleSeek}
          volume={volume}
          isMuted={isMuted}
          reloadRequest={reloadRequest}
          onPlaybackStateChange={handlePlaybackStateChange}
          onDurationChange={handleDurationChange}
          mirrored={mirrored && !targetSelection && !calibrationMode}
        />

        <ReviewPersonOverlay labels={reviewLabels} videoRect={videoRect} />

        {variant === "full" && playbackError ? (
          <View accessibilityRole="alert" style={styles.playbackError}>
            <Text style={styles.playbackErrorTitle}>视频无法播放</Text>
            <Text style={styles.playbackErrorMessage}>{playbackError.message}</Text>
            <View style={styles.playbackErrorActions}>
              <Pressable accessibilityRole="button" style={styles.playbackRetryButton} onPress={handleRetryPlayback}>
                <Text style={styles.playbackRetryText}>重试</Text>
              </Pressable>
              {onRelinkVideo ? (
                <Pressable accessibilityRole="button" style={styles.playbackRelinkButton} onPress={onRelinkVideo}>
                  <Text style={styles.playbackRelinkText}>重新关联视频</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {targetSelection && (
          <Pressable accessibilityLabel="在首帧选择舞者" style={styles.calibrationHitArea} onPress={handleCalibrationPress}>
            <View pointerEvents="none" style={styles.calibrationPrompt}>
              <Text style={styles.calibrationPromptText}>{selectionFrameReady
                ? "按编号依次点每个人的身体，不要选旁观者"
                : "正在准备首帧，请等待画面出现"}</Text>
            </View>
            {videoRect && targetSelection.points.map((point, index) => (
              <View pointerEvents="none" key={index} style={[styles.calibrationPoint, {
                left: videoRect.offsetX + point.x * videoRect.renderedW - 10,
                top: videoRect.offsetY + point.y * videoRect.renderedH - 10,
              }]}><Text style={styles.calibrationPointText}>{index + 1}</Text></View>
            ))}
          </Pressable>
        )}

        {calibrationMode && !targetSelection && (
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
                    {calibrationPromptText}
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
                    <Text style={styles.calibrationPointLabel}>
                      {CALIBRATION_POINT_LABELS[index]}
                    </Text>
                  </View>
                ))}
              </>
            )}
          </Pressable>
        )}

        {/* Video info chip */}
        {hasRealVideoSource && videoInfo && (
          <View pointerEvents="none" style={styles.videoChip}>
            <Feather name="video" size={12} color="#54e0d5" />
            <Text style={styles.videoChipText} numberOfLines={1}>
              {hasVideo
                ? videoInfo.uri.split("/").pop() ?? "video.mp4"
                : t("editor", "mock_video")}
            </Text>
          </View>
        )}

        {variant === "full" || videoStatus === "loading" ? statusBanner : null}
      </View>

      {variant === "compact" && compactRecoveryMessage ? (
        <View accessibilityRole="alert" style={styles.compactRecovery}>
          <Feather name="alert-triangle" size={16} color="#ff6b6b" />
          <View style={styles.compactRecoveryContent}>
            <Text style={styles.compactRecoveryTitle}>
              {playbackError ? "视频无法播放" : "视频需要重新关联"}
            </Text>
            <Text style={styles.compactRecoveryMessage} numberOfLines={2}>
              {compactRecoveryMessage}
            </Text>
          </View>
          <View style={styles.compactRecoveryActions}>
            {playbackError && videoInfo?.uri ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重试播放视频"
                style={({ pressed }) => [
                  styles.compactRecoveryButton,
                  styles.compactRetryButton,
                  pressed && styles.compactRecoveryButtonPressed,
                ]}
                onPress={handleRetryPlayback}
              >
                <Text style={styles.compactRetryText}>重试</Text>
              </Pressable>
            ) : null}
            {onRelinkVideo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回项目重新关联视频"
                style={({ pressed }) => [
                  styles.compactRecoveryButton,
                  styles.compactRelinkButton,
                  pressed && styles.compactRecoveryButtonPressed,
                ]}
                onPress={onRelinkVideo}
              >
                <Text style={styles.compactRelinkText}>返回项目重新关联</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Controls */}
      {hasRealVideoSource && !targetSelection && !hideControls ? (
        variant === "compact" ? (
        <View style={styles.compactControls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={editor.isPlaying ? "暂停视频" : "播放视频"}
            style={({ pressed }) => [
              styles.compactPlayButton,
              pressed && styles.compactPlayButtonPressed,
            ]}
            onPress={handleTogglePlay}
          >
            <Feather
              name={editor.isPlaying ? "pause" : "play"}
              size={18}
              color="#ffffff"
            />
          </Pressable>
          <Text style={styles.compactTime}>
            {formatTime(editor.currentTime)}
            {" / "}
            {formatTime(duration)}
          </Text>
        </View>
        ) : (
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
          markers={formationMarkers}
          onAddMarker={onAddFormationMarker}
          onMarkerPress={onFormationMarkerPress}
          onDeleteMarker={onDeleteFormationMarker}
        />
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
    backgroundColor: "#121516",
  },
  videoArea: {
    position: "relative",
    width: "100%",
    backgroundColor: "#121516",
  },
  compactControls: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 8,
    backgroundColor: "#121516",
  },
  compactPlayButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
  },
  compactPlayButtonPressed: {
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  compactTime: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  compactRecovery: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 8,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,107,107,0.45)",
    backgroundColor: "#1C171A",
  },
  compactRecoveryContent: {
    flex: 1,
    minWidth: 0,
  },
  compactRecoveryTitle: {
    color: "#ff6b6b",
    fontSize: 13,
    fontWeight: "800",
  },
  compactRecoveryMessage: {
    marginTop: 2,
    color: "#ffffff",
    fontSize: 11,
    lineHeight: 15,
  },
  compactRecoveryActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  compactRecoveryButton: {
    minHeight: 44,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  compactRetryButton: {
    backgroundColor: "#54e0d5",
  },
  compactRelinkButton: {
    borderWidth: 1,
    borderColor: "#54e0d5",
  },
  compactRecoveryButtonPressed: {
    opacity: 0.78,
  },
  compactRetryText: {
    color: "#121516",
    fontSize: 12,
    fontWeight: "800",
  },
  compactRelinkText: {
    color: "#54e0d5",
    fontSize: 11,
    fontWeight: "800",
  },
  calibrationHitArea: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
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
  calibrationPointLabel: {
    position: "absolute",
    left: 22,
    minWidth: 34,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: "hidden",
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "800",
    backgroundColor: "rgba(0,0,0,0.72)",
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
  playbackError: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 12,
    zIndex: 30,
    gap: 8,
    borderWidth: 1,
    borderColor: "#ff6b6b",
    borderRadius: 8,
    backgroundColor: "rgba(18,21,22,0.94)",
    padding: 12,
  },
  playbackErrorTitle: {
    color: "#ff6b6b",
    fontSize: 14,
    fontWeight: "700",
  },
  playbackErrorMessage: {
    color: "#ffffff",
    fontSize: 12,
    lineHeight: 18,
  },
  playbackErrorActions: {
    flexDirection: "row",
    gap: 8,
  },
  playbackRetryButton: {
    borderRadius: 6,
    backgroundColor: "#54e0d5",
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  playbackRetryText: {
    color: "#121516",
    fontSize: 12,
    fontWeight: "700",
  },
  playbackRelinkButton: {
    borderWidth: 1,
    borderColor: "#54e0d5",
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  playbackRelinkText: {
    color: "#54e0d5",
    fontSize: 12,
    fontWeight: "700",
  },
});
