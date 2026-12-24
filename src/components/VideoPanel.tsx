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
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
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
import type { StagePoint, VideoInfo } from "../types";
import type { NativePoseFrameDetection } from "../types/nativePose";
import { MOCK_VIDEO_INFO } from "../types";

import CompactScrubber from "./video/CompactScrubber";
import PlayerControls from "./video/PlayerControls";
import VideoPlayer, { type VideoPlaybackState } from "./video/VideoPlayer";
import { createRetryRequest, type RetryRequest } from "./video/videoPlaybackState";
import { dancerFocusRegion, focusTransform } from "./video/videoFocus";
import ReviewPersonOverlay from "./workflow/ReviewPersonOverlay";
import type { ReviewVideoLabel } from "./workflow/reviewVideoOverlay";
import { formatTime } from "../utils/formatTime";
import { tx, txMark } from "../i18n/tx";

interface VideoPanelProps {
  variant?: "full" | "compact";
  calibrationMode?: boolean;
  calibrationPoints?: StagePoint[];
  /** 已经标好的地面四角（按标的时候的画面尺寸）。不在标的过程中时画出来，让人看得到自己标的是哪一块。 */
  markedFloor?: { corners: StagePoint[]; sourceSize: { width: number; height: number } } | null;
  onCalibrationPoint?: (point: StagePoint) => void;
  onRelinkVideo?: () => void;
  reviewLabels?: ReviewVideoLabel[];
  /** 同步播放页：画面区用外面量好的高度（占半屏），不按窗口比例自己算。不传时行为不变。 */
  fillHeight?: number;
  /** 同步播放页自己画播放控制：不显示这里的控制栏。默认显示。 */
  hideControls?: boolean;
  /**
   * 镜像看：只翻转视频画面。叠在画面上的标注（改错标签、校准点）不跟着翻，
   * 所以只在没有这些标注的同步播放页使用。默认不翻。
   */
  mirrored?: boolean;
  /**
   * 编辑页「对准舞者」：暂停时把画面放大到这一刻认出来的所有人所在的那一块（videoFocus.ts）。
   * 播放时回到全景（人会走出那一块）；这一刻没有识别结果、或放大不了多少时也是全景。
   * 给了 frames 就在小控制栏里显示开关；叠在画面上的标注不跟着缩放，所以有改错标签或在校准时不放大。
   */
  dancerFocus?: {
    frames: readonly NativePoseFrameDetection[];
    sampleFps: number;
    enabled: boolean;
    onToggle: () => void;
  };
  /** 小控制栏（compact）最右边的附加按钮，例如编辑页的「放大 / 缩小」。 */
  compactTrailing?: ReactNode;
}

const CALIBRATION_POINT_LABELS = [txMark("左后"), txMark("右后"), txMark("右前"), txMark("左前")] as const;
const CALIBRATION_ORDER_HINT = txMark("1 左后 / 2 右后 / 3 右前 / 4 左前");

export default function VideoPanel({
  variant = "full",
  calibrationMode = false,
  calibrationPoints = [],
  markedFloor = null,
  onCalibrationPoint,
  onRelinkVideo,
  reviewLabels = [],
  fillHeight,
  hideControls = false,
  mirrored = false,
  dancerFocus,
  compactTrailing,
}: VideoPanelProps) {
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
  const videoPlayerKey = videoInfo?.uri ?? "no-video";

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
      const clamped = Math.min(time, duration);
      editorDispatch({ type: "SET_PLAYBACK_TIME", payload: clamped });
    },
    [editorDispatch, duration],
  );

  // T-047C: On video end → stop playing + clamp currentTime to duration
  const handleNativePause = useCallback(() => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch]);

  const handleEnd = useCallback(() => {
    editorDispatch({ type: "SET_PLAYBACK_TIME", payload: duration });
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch, duration]);

  const handlePlaybackStateChange = useCallback(
    (playbackState: VideoPlaybackState) => {
      if (playbackState.status === "loading") {
        choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
        return;
      }

      if (playbackState.status === "ready") {
        setPlaybackError(null);
        choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
        choreoDispatch({ type: "SET_VIDEO_ERROR", payload: undefined });
        return;
      }

      // 播放器给的原文（AVFoundation / 浏览器的英文报错，如 DEMUXER_ERROR_COULD_NOT_OPEN）用户看不懂、也帮不上忙：
      // 屏幕上只说能做什么，原文留在日志里（2026-12-23 审查 G-1）。
      if (playbackState.message) console.warn("[video] playback failed:", playbackState.message);
      const error = { code: "PLAYBACK_FAILED" as const, message: tx("可能是视频被删了、挪了位置，或者格式不支持。先点重试，不行就重新选。") };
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

  // 对准舞者：只在暂停时放大。播放中每 0.1 秒换一次位置会晃，而且人会走出这一块。
  const focusFrames = dancerFocus?.enabled && !editor.isPlaying && !calibrationMode && reviewLabels.length === 0
    ? dancerFocus.frames : null;
  const focusSampleFps = dancerFocus?.sampleFps;
  const focusRegion = useMemo(
    () => focusFrames ? dancerFocusRegion(focusFrames, editor.currentTime, focusSampleFps) : null,
    [focusFrames, editor.currentTime, focusSampleFps],
  );
  const videoZoom = useMemo(
    () => videoInfo?.width && videoInfo?.height
      ? focusTransform(containerSize, { width: videoInfo.width, height: videoInfo.height }, focusRegion)
      : null,
    [containerSize, focusRegion, videoInfo?.width, videoInfo?.height],
  );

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
      ? tx("现在点「{0}」（第 {1}/4 点）", tx(calibrationStepLabel), calibrationPoints.length + 1)
      : tx("四点已完成（{0}）", tx(CALIBRATION_ORDER_HINT));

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
          <Text style={styles.loadingText}>{tx("正在加载视频...")}</Text>
        </View>
      );
    }
    return null;
  })();
  const compactRecoveryMessage =
    playbackError?.message ??
    (videoStatus === "error"
      ? choreo.videoError?.message ?? tx("视频需要重新选。")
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
          isPlaying={editor.isPlaying}
          playbackSpeed={editor.playbackSpeed}
          currentTime={editor.currentTime}
          seekRequestId={editor.seekRequestId}
          onTimeUpdate={handleTimeUpdate}
          onEnd={handleEnd}
          onSeek={handleSeek}
          volume={volume}
          isMuted={isMuted}
          reloadRequest={reloadRequest}
          onPlaybackStateChange={handlePlaybackStateChange}
          onDurationChange={handleDurationChange}
          onNativePause={handleNativePause}
          mirrored={mirrored && !calibrationMode}
          zoom={videoZoom}
        />

        <ReviewPersonOverlay labels={reviewLabels} videoRect={videoRect} />

        {variant === "full" && playbackError ? (
          <View accessibilityRole="alert" style={styles.playbackError}>
            <Text style={styles.playbackErrorTitle}>{tx("视频无法播放")}</Text>
            <Text style={styles.playbackErrorMessage}>{playbackError.message}</Text>
            <View style={styles.playbackErrorActions}>
              <Pressable accessibilityRole="button" style={styles.playbackRetryButton} onPress={handleRetryPlayback}>
                <Text style={styles.playbackRetryText}>{tx("重试")}</Text>
              </Pressable>
              {onRelinkVideo ? (
                <Pressable accessibilityRole="button" style={styles.playbackRelinkButton} onPress={onRelinkVideo}>
                  <Text style={styles.playbackRelinkText}>{tx("重新选视频")}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* 标完第 4 个角以后四个角和连线留在画面上：以前点完最后一个角，角点全部消失，只剩一句「已标地面」，
            看不到标的是哪一块，标错了也发现不了（2026-12-24 盲审第二轮）。不接触摸。 */}
        {!calibrationMode && markedFloor && videoRect && markedFloor.sourceSize.width > 0 && markedFloor.sourceSize.height > 0 ? (
          <View testID="video-marked-floor" pointerEvents="none" style={styles.markedFloor}>
            {markedFloor.corners.map((corner, index) => {
              const at = (point: StagePoint) => ({
                x: videoRect.offsetX + (point.x / markedFloor.sourceSize.width) * videoRect.renderedW,
                y: videoRect.offsetY + (point.y / markedFloor.sourceSize.height) * videoRect.renderedH,
              });
              const from = at(corner);
              const to = at(markedFloor.corners[(index + 1) % markedFloor.corners.length]);
              const length = Math.hypot(to.x - from.x, to.y - from.y);
              return (
                <View key={index} style={StyleSheet.absoluteFill}>
                  <View style={[styles.markedFloorEdge, {
                    left: (from.x + to.x) / 2 - length / 2, top: (from.y + to.y) / 2 - 1, width: length,
                    transform: [{ rotate: `${Math.atan2(to.y - from.y, to.x - from.x)}rad` }],
                  }]} />
                  <View style={[styles.markedFloorCorner, { left: from.x - 5, top: from.y - 5 }]} />
                </View>
              );
            })}
          </View>
        ) : null}

        {calibrationMode && (
          <Pressable
            style={styles.calibrationHitArea}
            onPress={handleCalibrationPress}
          >
            {!videoRect || !calibrationSourceSize ? (
              <View pointerEvents="none" style={styles.calibrationPrompt}>
                <Text style={styles.calibrationPromptText}>
                  {tx("等待视频尺寸，重新上传视频后可标地面")}
                </Text>
              </View>
            ) : (
              <>
                {/* 提示条和已点的角不接收点击：点到它们上面也按画面位置算（以前会算成相对提示条的坐标）。 */}
                <View pointerEvents="none" style={styles.calibrationPrompt}>
                  <Text style={styles.calibrationPromptText}>
                    {calibrationPromptText}
                  </Text>
                </View>
                {calibrationPoints.map((point, index) => (
                  <View
                    key={`${point.x}-${point.y}-${index}`}
                    pointerEvents="none"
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
                      {tx(CALIBRATION_POINT_LABELS[index])}
                    </Text>
                  </View>
                ))}
              </>
            )}
          </Pressable>
        )}

        {/* 画面角上的标签只给示例视频用；真实视频不再显示机器生成的文件名（设计稿 L-02）。对准舞者放大时也不显示。 */}
        {hasRealVideoSource && videoInfo && !hasVideo && !videoZoom && (
          <View pointerEvents="none" style={styles.videoChip}>
            <Feather name="video" size={12} color="#54e0d5" />
            <Text style={styles.videoChipText} numberOfLines={1}>
              {hasVideo
                ? videoInfo.uri.split("/").pop() ?? "video.mp4"
                : tx("示例视频")}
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
              {playbackError ? tx("视频无法播放") : tx("视频需要重新选")}
            </Text>
            <Text style={styles.compactRecoveryMessage} numberOfLines={2}>
              {compactRecoveryMessage}
            </Text>
          </View>
          <View style={styles.compactRecoveryActions}>
            {playbackError && videoInfo?.uri ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tx("重试播放视频")}
                style={({ pressed }) => [
                  styles.compactRecoveryButton,
                  styles.compactRetryButton,
                  pressed && styles.compactRecoveryButtonPressed,
                ]}
                onPress={handleRetryPlayback}
              >
                <Text style={styles.compactRetryText}>{tx("重试")}</Text>
              </Pressable>
            ) : null}
            {onRelinkVideo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tx("返回项目重新选视频")}
                style={({ pressed }) => [
                  styles.compactRecoveryButton,
                  styles.compactRelinkButton,
                  pressed && styles.compactRecoveryButtonPressed,
                ]}
                onPress={onRelinkVideo}
              >
                <Text style={styles.compactRelinkText}>{tx("返回项目重新选")}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Controls */}
      {hasRealVideoSource && !hideControls ? (
        variant === "compact" ? (
        <View style={styles.compactControls}>
          {/* 进度条骑在画面和控制栏的交界上，不另占一行高度（手机编辑页的高度是算好的）。 */}
          <View style={styles.compactScrub}>
            <CompactScrubber time={editor.currentTime} duration={duration} onSeek={handleSeek} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={editor.isPlaying ? tx("暂停视频") : tx("播放视频")}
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
          <View style={styles.compactSpacer} />
          {dancerFocus && dancerFocus.frames.length > 0 ? (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={tx("对准舞者")}
              accessibilityHint={tx("暂停时把画面放大到舞者所在的那一块；关掉看全景")}
              accessibilityState={{ checked: dancerFocus.enabled }}
              style={({ pressed }) => [
                styles.compactChip,
                dancerFocus.enabled && styles.compactChipOn,
                pressed && styles.compactPlayButtonPressed,
              ]}
              onPress={dancerFocus.onToggle}
            >
              <Feather name={dancerFocus.enabled ? "zoom-in" : "zoom-out"} size={15} color="#ffffff" />
              <Text style={styles.compactChipText}>{dancerFocus.enabled ? tx("对准舞者") : tx("全景")}</Text>
            </Pressable>
          ) : null}
          {compactTrailing}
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
    // 「对准舞者」放大后的画面比这一块大，出界的部分裁掉。
    overflow: "hidden",
  },
  // 进度条 36pt 高，骑在画面下沿；底边离下面的播放键留 8pt，点播放键不会误拖进度（审查 D-05）。
  compactScrub: { position: "absolute", left: 8, right: 8, top: -32, zIndex: 2 },
  compactControls: {
    minHeight: 50,
    paddingTop: 12,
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
  compactSpacer: { flex: 1 },
  compactChip: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.10)",
  },
  compactChipOn: { backgroundColor: "#1F6FD6" },
  compactChipText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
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
    fontSize: 12,
    lineHeight: 16,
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
    fontSize: 12,
    fontWeight: "800",
  },
  markedFloor: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 19 },
  // 标好的地面用「已标地面」那行字的绿色；黄色只留给还在点的角（黄 = 还没定）。
  markedFloorEdge: { position: "absolute", height: 2, borderRadius: 1, backgroundColor: "rgba(104,221,187,0.85)" },
  markedFloorCorner: { position: "absolute", width: 10, height: 10, borderRadius: 5, borderWidth: 1.5, borderColor: "#ffffff", backgroundColor: "#68DDBB" },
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
    fontSize: 12,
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
    fontSize: 12,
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
    fontSize: 12,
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
    minHeight: 44,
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
    minHeight: 44,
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
