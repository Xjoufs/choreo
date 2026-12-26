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
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AppState,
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
  /** 上面这些编号是照哪一份逐帧结果画的：牌子贴脚下还是头顶按整段定（planTagSides）。 */
  reviewFrames?: readonly NativePoseFrameDetection[];
  /** 同步播放页：画面区用外面量好的高度（占半屏），不按窗口比例自己算。不传时行为不变。 */
  fillHeight?: number;
  /** 同步播放页自己画播放控制：不显示这里的控制栏。默认显示。 */
  hideControls?: boolean;
  /** 当前播放器是否已出画面。上一页的播放器可能已把作品标为 loaded。 */
  onPlayerReadyChange?: (ready: boolean) => void;
  /**
   * 镜像看：翻转视频画面，画面上的编号、标好的地面四角和「对准舞者」放大的那一块都跟着换到翻过来的位置（字不翻）。
   * 标地面（calibrationMode）时一律不翻：点到哪就记哪。默认不翻。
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
  /**
   * 这支舞排到哪一刻（最后一个队形的结束）。比视频长时，共用的时间可以停在视频之后（队形可以排到视频结束之后，
   * Winter 2026-12-25）：画面停在最后一帧并写明「视频已放完」，播放器再报的时间不算数。不传时一切照旧。
   */
  timelineEnd?: number;
  /**
   * 视频放完后接着走到 timelineEnd（只播队形）。只给队形图跟着时间走的页面（跟视频看、检查页）；
   * 改队形页的舞台不跟时间走，接着走没有东西可看，所以那里视频放完就停。
   */
  playsTail?: boolean;
}

/** 视频之后的队形不到这么长就当没有：时间取整留下的零头，不值得为它接着走一下。 */
const TAIL_MIN_SECONDS = 0.2;
const TAIL_TICK_MS = 100;

const CALIBRATION_POINT_LABELS = [txMark("左后"), txMark("右后"), txMark("右前"), txMark("左前")] as const;
const CALIBRATION_ORDER_HINT = txMark("1 左后 / 2 右后 / 3 右前 / 4 左前");
/** 角点右边要留给名字的宽度（点的半径 + 间隙 + 名字，英文「Front right」最长）。不够就把名字写到点的左边。 */
const CALIBRATION_LABEL_ROOM = 96;
const NO_REVIEW_LABELS: ReviewVideoLabel[] = [];

export default function VideoPanel({
  variant = "full",
  calibrationMode = false,
  calibrationPoints = [],
  markedFloor = null,
  onCalibrationPoint,
  onRelinkVideo,
  reviewLabels = [],
  reviewFrames,
  fillHeight,
  hideControls = false,
  onPlayerReadyChange,
  mirrored = false,
  dancerFocus,
  compactTrailing,
  timelineEnd,
  playsTail = false,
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

  // 视频之后还有队形时的那一段。时间到了视频末尾（含）以后归这里管：播放器停在最后一帧，
  // 不再让它播（网页上对放完的视频调 play 会从 0 重放），它回报的时间也不算数。
  const tailEnd = typeof timelineEnd === "number" && Number.isFinite(timelineEnd) && timelineEnd > duration + TAIL_MIN_SECONDS
    ? timelineEnd : null;
  const inTail = tailEnd !== null && editor.currentTime >= duration;
  /** 播放到哪一刻算到头：这一页接着播队形就是最后一个队形的结束，否则是视频的结尾。 */
  const playEnd = tailEnd !== null && playsTail ? tailEnd : duration;
  const timeRef = useRef(editor.currentTime);
  timeRef.current = editor.currentTime;
  const playingRef = useRef(editor.isPlaying);
  playingRef.current = editor.isPlaying;
  // 上一页还挂在这一页下面，播放状态又是全 App 共用的：只有正被看着的那一页推时间。
  const isFocused = useIsFocused();
  const speed = editor.playbackSpeed > 0 ? editor.playbackSpeed : 1;
  const tailRunning = tailEnd !== null && playsTail && inTail && editor.isPlaying && isFocused;

  useEffect(() => {
    if (!tailRunning || tailEnd === null) return undefined;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      // 单步有上限：计时器被系统挂起后回来，不会一下跳到很后面（和「跟视频看」自己走队形时一样）。
      const step = Math.min(Math.max(0, (now - last) / 1000), 0.25) * speed;
      last = now;
      const next = Math.min(tailEnd, timeRef.current + step);
      timeRef.current = next;
      editorDispatch({ type: "SET_PLAYBACK_TIME", payload: next });
      if (next >= tailEnd) editorDispatch({ type: "SET_PLAYING", payload: false });
    }, TAIL_TICK_MS);
    // 视频自己播的时候，App 一离开前台系统就把它停了；这一段没有播放器，自己停。
    const subscription = AppState?.addEventListener?.("change", (next) => {
      if (next !== "active") editorDispatch({ type: "SET_PLAYING", payload: false });
    });
    return () => { clearInterval(timer); subscription?.remove?.(); };
  }, [tailRunning, tailEnd, speed, editorDispatch]);

  // 这一页不接着播队形，时间却在视频之后被打开了播放：没有东西可播，关掉。
  useEffect(() => {
    if (inTail && !playsTail && editor.isPlaying && isFocused) editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [inTail, playsTail, editor.isPlaying, isFocused, editorDispatch]);

  // Explicit play/pause logic (no toggle action).
  // Replay from zero only when paused near the end; a pause must never rewind.
  const handleTogglePlay = useCallback(() => {
    const { currentTime, isPlaying } = editor;
    if (!isPlaying && currentTime >= playEnd - 0.2) {
      editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
      editorDispatch({ type: "SET_PLAYING", payload: true });
    } else {
      editorDispatch({ type: "SET_PLAYING", payload: !isPlaying });
    }
  }, [editor.currentTime, editor.isPlaying, editorDispatch, playEnd]);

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
      // 时间已经到了视频末尾之后（接着只走队形，或者人把它拖到了那里）：播放器停在最后一帧，它再报什么都不算数。
      // 以前这里会把时间拉回视频的结尾，排在视频之后的队形点不到。
      if (tailEnd !== null && timeRef.current >= duration) return;
      // 播放器光报时间不能把人带到「视频放完」：刚从视频之后跳回前面时，它可能还会补报一次跳转前的末尾时刻，
      // 那一下当真的话，后面报的时间就都不算数了，画面在 0:08、时间停在 0:48。放完只认它的「播完了」（handleEnd）。
      const clamped = Math.min(time, tailEnd !== null ? duration - 0.01 : duration);
      editorDispatch({ type: "SET_PLAYBACK_TIME", payload: clamped });
    },
    [editorDispatch, duration, tailEnd],
  );

  // T-047C: On video end → stop playing + clamp currentTime to duration
  const handleNativePause = useCallback(() => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch]);

  const handleEnd = useCallback(() => {
    // 时间本来就在视频之后，或者根本没在播：播放器是被拨到最后一帧的，不是刚播完。
    if (tailEnd !== null && (timeRef.current > duration || !playingRef.current)) return;
    timeRef.current = duration;
    editorDispatch({ type: "SET_PLAYBACK_TIME", payload: duration });
    // 后面还有队形、这一页接着走：不停，上面的时钟接手。
    if (tailEnd !== null && playsTail) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
  }, [editorDispatch, duration, tailEnd, playsTail]);

  const handlePlaybackStateChange = useCallback(
    (playbackState: VideoPlaybackState) => {
      onPlayerReadyChange?.(playbackState.status === "ready");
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
    [choreoDispatch, editorDispatch, onPlayerReadyChange],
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
  /** 时间在视频之后（停在最后一帧的那一刻本身不算：那一帧就是这一刻）。 */
  const videoOver = Boolean(hasVideo) && tailEnd !== null && editor.currentTime > duration + 0.05 && !calibrationMode;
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

  // 标地面时画面不翻，叠在上面的东西也一律照原样。
  const flipped = mirrored && !calibrationMode;

  // 对准舞者：只在暂停时放大。播放中每 0.1 秒换一次位置会晃，而且人会走出这一块。
  const focusFrames = dancerFocus?.enabled && !editor.isPlaying && !calibrationMode && reviewLabels.length === 0
    ? dancerFocus.frames : null;
  const focusSampleFps = dancerFocus?.sampleFps;
  const focusRegion = useMemo(
    () => focusFrames ? dancerFocusRegion(focusFrames, editor.currentTime, focusSampleFps) : null,
    [focusFrames, editor.currentTime, focusSampleFps],
  );
  const videoZoom = useMemo(() => {
    if (!videoInfo?.width || !videoInfo?.height) return null;
    // 画面翻过来以后，人站在另一边：放大的也是另一边。
    const region = flipped && focusRegion ? { ...focusRegion, x: 1 - focusRegion.x - focusRegion.width } : focusRegion;
    return focusTransform(containerSize, { width: videoInfo.width, height: videoInfo.height }, region);
  }, [containerSize, flipped, focusRegion, videoInfo?.width, videoInfo?.height]);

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

  // 画面左右翻过来时，编号也贴到翻过来的位置上（字不翻）。
  const shownLabels = useMemo(
    () => flipped ? reviewLabels.map((label) => ({ ...label, normalizedX: 1 - label.normalizedX })) : reviewLabels,
    [flipped, reviewLabels],
  );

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
          isPlaying={editor.isPlaying && !inTail}
          playbackSpeed={editor.playbackSpeed}
          currentTime={inTail ? duration : editor.currentTime}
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
          mirrored={flipped}
          zoom={videoZoom}
        />

        {/* 时间在视频之后：画面是最后一帧，不是这一刻。压暗并写明，免得照着它去摆后面的队形；标注也不画在上面。 */}
        <ReviewPersonOverlay labels={videoOver ? NO_REVIEW_LABELS : shownLabels} videoRect={videoRect} time={editor.currentTime} playing={editor.isPlaying} frames={reviewFrames} />
        {videoOver ? (
          <View testID="video-ended-note" pointerEvents="none" accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.videoOver}>
            <Feather name="video-off" size={14} color="#ffffff" />
            <Text style={styles.videoOverText}>{tx("视频已放完，这里只有队形")}</Text>
          </View>
        ) : null}

        {variant === "full" && playbackError ? (
          <View accessibilityRole="alert" style={styles.playbackError}>
            <Text style={styles.playbackErrorTitle}>{tx("视频无法播放")}</Text>
            <Text style={styles.playbackErrorMessage}>{playbackError.message}</Text>
            <View style={styles.playbackErrorActions}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.playbackRetryButton, pressed && styles.compactRecoveryButtonPressed]} onPress={handleRetryPlayback}>
                <Text style={styles.playbackRetryText}>{tx("重试")}</Text>
              </Pressable>
              {onRelinkVideo ? (
                <Pressable accessibilityRole="button" style={({ pressed }) => [styles.playbackRelinkButton, pressed && styles.compactRecoveryButtonPressed]} onPress={onRelinkVideo}>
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
                x: videoRect.offsetX + (flipped ? 1 - point.x / markedFloor.sourceSize.width : point.x / markedFloor.sourceSize.width) * videoRect.renderedW,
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
                  {/* 视频有尺寸、只是画面还没排好的那一下，不说「重新上传」（盲审第四轮 3.10：一进来闪过这句）。 */}
                  {calibrationSourceSize ? tx("画面准备中…") : tx("等待视频尺寸，重新上传视频后可标地面")}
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
                    {/* 靠画面右边的角，名字写在点的左边：以前「右前」被画面右边切掉（盲审第四轮 2.11 / 3.9）。 */}
                    <Text style={[styles.calibrationPointLabel,
                      (point.x / calibrationSourceSize.width) * videoRect.renderedW > videoRect.renderedW - CALIBRATION_LABEL_ROOM && styles.calibrationPointLabelLeft]}>
                      {tx(CALIBRATION_POINT_LABELS[index])}
                    </Text>
                  </View>
                ))}
              </>
            )}
          </Pressable>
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
            <CompactScrubber time={Math.min(editor.currentTime, duration)} duration={duration} onSeek={handleSeek} />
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
            {formatTime(Math.min(editor.currentTime, duration))}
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
          currentTime={Math.min(editor.currentTime, duration)}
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
  videoOver: {
    position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 18,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 12,
    backgroundColor: "rgba(10, 12, 16, 0.62)",
  },
  videoOverText: { flexShrink: 1, color: "#ffffff", fontSize: 13, lineHeight: 18, fontWeight: "700", textAlign: "center" },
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
  // 用 "auto" 盖掉下面的 left：网页版把 undefined 的样式值跳过，left 还在，名字就还在右边。
  calibrationPointLabelLeft: { left: "auto", right: 22 },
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
