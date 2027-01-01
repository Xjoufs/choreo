import { useEventListener } from "expo";
import { useIsFocused } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";

import MockVideoPlayer from "./MockVideoPlayer";
import { getExternalSeekTarget } from "./playbackSync";
import {
  beginRetryAttempt,
  consumeRetryRequest,
  createPlaybackEventState,
  createRetryLifecycle,
  markRetryLifecycleUnmounted,
  shouldReportRetryFailure,
  transitionPlaybackEvent,
  type RetryRequest,
  type VideoPlaybackEvent,
  type VideoPlaybackState,
} from "./videoPlaybackState";
import { tx } from "../../i18n/tx";

export type { VideoPlaybackState } from "./videoPlaybackState";

interface VideoPlayerProps {
  uri?: string | null;
  isPlaying: boolean;
  playbackSpeed: number;
  currentTime: number;
  seekRequestId?: number;
  onTimeUpdate: (time: number) => void;
  onEnd: () => void;
  onSeek: (time: number) => void;
  volume?: number;
  isMuted?: boolean;
  reloadRequest?: RetryRequest | null;
  onPlaybackStateChange?: (state: VideoPlaybackState) => void;
  onDurationChange?: (duration: number) => void;
  /** 原生播放器自己停下（系统打断）时通知外面把"正在播放"改成暂停。 */
  onNativePause?: () => void;
  /** 镜像看：画面左右翻转（只是显示，不改视频文件，也不影响时间和识别）。 */
  mirrored?: boolean;
  /** 放大画面的一块（编辑页「对准舞者」，见 videoFocus.ts）；只是显示上的缩放和平移，外层负责裁掉出界的部分。镜像时按翻过来以后的画面给。 */
  zoom?: { scale: number; translateX: number; translateY: number } | null;
}

export default function VideoPlayer({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  seekRequestId,
  onTimeUpdate,
  onEnd,
  volume,
  isMuted,
  reloadRequest,
  onPlaybackStateChange,
  onDurationChange,
  mirrored = false,
  zoom = null,
  onNativePause,
}: VideoPlayerProps) {
  const isFocused = useIsFocused();
  const focusedRef = useRef(isFocused);
  const hasVideo = Boolean(uri && !uri.startsWith("mock://"));
  const source = useMemo(() => (hasVideo ? { uri: uri! } : null), [hasVideo, uri]);
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.timeUpdateEventInterval = 0.1;
  });
  const internalTimeRef = useRef(0);
  const appliedSeekRef = useRef<{ player: typeof player; requestId?: number } | null>(null);
  const playbackEventStateRef = useRef(createPlaybackEventState(uri ?? null));
  const lastReport = useRef<{ player: typeof player; state: VideoPlaybackState } | null>(null);
  const pendingDuration = useRef<typeof player | null>(null);
  const retryLifecycleRef = useRef(createRetryLifecycle(uri ?? null));
  const handledRetryRequestIdRef = useRef(0);
  const retryLifecycle = retryLifecycleRef.current;
  const playerRef = useRef(player);
  playerRef.current = player;

  useLayoutEffect(() => {
    retryLifecycle.mounted = true;
    return () => {
      markRetryLifecycleUnmounted(retryLifecycle);
      // Stop before useVideoPlayer releases its native object in passive cleanup.
      playerRef.current.pause();
    };
  }, [retryLifecycle]);

  useLayoutEffect(() => {
    const wasFocused = focusedRef.current;
    focusedRef.current = isFocused;
    if (!isFocused) {
      // 上一层自然播放不会增加 seekRequestId。回来时按共用时间重新定位一次。
      appliedSeekRef.current = null;
      return;
    }
    if (wasFocused) return;
    // 被盖住时可能只收到过一次首帧。回来只交还本机最新状态，时长取当前值。
    if (pendingDuration.current === player) {
      const duration = player.duration;
      if (Number.isFinite(duration) && duration > 0) onDurationChange?.(duration);
    }
    pendingDuration.current = null;
    if (lastReport.current?.player === player) onPlaybackStateChange?.(lastReport.current.state);
  }, [isFocused, onDurationChange, onPlaybackStateChange, player]);

  const applyPlaybackEvent = (event: VideoPlaybackEvent) => {
    if (!retryLifecycle.mounted || playerRef.current !== player) return;
    const transition = transitionPlaybackEvent(playbackEventStateRef.current, event);
    playbackEventStateRef.current = transition.state;
    if (transition.playbackState) lastReport.current = { player, state: transition.playbackState };
    if (!focusedRef.current) {
      if (transition.duration !== undefined) pendingDuration.current = player;
      return;
    }
    if (transition.duration !== undefined) onDurationChange?.(transition.duration);
    if (transition.playbackState) onPlaybackStateChange?.(transition.playbackState);
  };

  useEventListener(player, "timeUpdate", ({ currentTime: nextTime }) => {
    if (!retryLifecycle.mounted || !focusedRef.current || appliedSeekRef.current?.player !== player) return;
    internalTimeRef.current = nextTime;
    onTimeUpdate(nextTime);
  });

  // 原生播放器自己停了（拔耳机、来电、系统音频打断，App 仍在前台）：我们这边还以为在播，
  // 按钮会卡在"暂停"。停了半秒还没恢复（不是缓冲的一下）就同步成暂停（设计稿 H-08、审查 C-11）。
  const nativeStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wantPlayingRef = useRef(isPlaying);
  wantPlayingRef.current = isPlaying;
  useEventListener(player, "playingChange", ({ isPlaying: nativePlaying }) => {
    if (!retryLifecycle.mounted || !focusedRef.current || playerRef.current !== player) return;
    if (nativeStopTimer.current) { clearTimeout(nativeStopTimer.current); nativeStopTimer.current = null; }
    // 用户自己点了暂停也会收到这个事件：那不是系统打断，不用管（审查 D-06）。
    if (nativePlaying || !onNativePause || !wantPlayingRef.current) return;
    nativeStopTimer.current = setTimeout(() => {
      nativeStopTimer.current = null;
      if (retryLifecycle.mounted && focusedRef.current && wantPlayingRef.current && !player.playing) onNativePause();
    }, 500);
  });
  useLayoutEffect(() => () => {
    if (nativeStopTimer.current) clearTimeout(nativeStopTimer.current);
    nativeStopTimer.current = null;
  }, [isFocused, player]);

  useEventListener(player, "playToEnd", () => {
    if (!retryLifecycle.mounted || !focusedRef.current || appliedSeekRef.current?.player !== player) return;
    onEnd();
  });

  useEventListener(player, "statusChange", ({ status, error }) => {
    if (status === "loading") {
      applyPlaybackEvent({ type: "loading" });
    } else if (status === "readyToPlay") {
      applyPlaybackEvent({ type: "readyToPlay" });
    } else if (status === "error") {
      applyPlaybackEvent({
        type: "error",
        message: error?.message ?? tx("视频无法解码，请重新选视频或转换视频。"),
      });
    }
  });

  useEventListener(player, "sourceLoad", ({ videoSource, availableVideoTracks, duration }) => {
    applyPlaybackEvent({ type: "sourceLoad", videoSource, availableVideoTracks, duration });
  });

  useEventListener(player, "videoTrackChange", ({ videoTrack }) => {
    applyPlaybackEvent({ type: "videoTrackChange", videoTrack });
  });

  useEffect(() => {
    if (
      !hasVideo ||
      !uri ||
      !consumeRetryRequest(reloadRequest, uri, handledRetryRequestIdRef.current)
    ) {
      return;
    }

    handledRetryRequestIdRef.current = reloadRequest!.id;
    const retryAttempt = beginRetryAttempt(retryLifecycle, reloadRequest!);
    lastReport.current = { player, state: { status: "loading" } };

    void player.replaceAsync({ uri }).catch((error: unknown) => {
      if (!shouldReportRetryFailure(retryLifecycle, retryAttempt)) return;
      applyPlaybackEvent({
        type: "error",
        message: error instanceof Error ? error.message : tx("视频重新加载失败，请重新选视频。"),
      });
    });
  }, [hasVideo, onPlaybackStateChange, player, reloadRequest, retryLifecycle, uri]);

  useEffect(() => {
    if (!hasVideo || !isFocused) return;
    const explicitSeek = seekRequestId !== undefined && (
      appliedSeekRef.current?.player !== player || appliedSeekRef.current?.requestId !== seekRequestId
    );
    // Versioned callers distinguish user commands from delayed native feedback.
    // Keep the drift threshold only for legacy callers without command versions.
    const target = seekRequestId === undefined || explicitSeek
      ? getExternalSeekTarget(currentTime, internalTimeRef.current, explicitSeek)
      : null;
    appliedSeekRef.current = { player, requestId: seekRequestId };
    if (target !== null) {
      player.currentTime = target;
    }
  }, [currentTime, hasVideo, isFocused, player, seekRequestId, uri]);

  // 播放意图是页面共用的。历史返回时上层的暂停可能晚一拍，不能把它的播放请求带回来。
  // 本页发起后一直没有暂停的请求（例如被临时遮住）仍可以继续。
  const startedHere = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isPlaying) startedHere.current = null;
    else startedHere.current ??= isFocused;
    if (!hasVideo) return;
    if (isFocused && startedHere.current) {
      // On iOS assigning playbackRate also starts AVPlayer. Never write it while paused.
      player.playbackRate = Math.max(0, Math.min(16, playbackSpeed));
      player.play();
    } else {
      player.pause();
    }
  }, [hasVideo, isFocused, isPlaying, playbackSpeed, player]);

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

  // 缩放和镜像都放在外面这层普通 View 上（一直存在，开关时播放器不重建）：原生上父视图的变换会带着视频图层一起动，
  // 网页上 expo-video 把样式原样交给 <video>，数组形式的 transform 会被丢掉，所以不能直接写在 VideoView 上
  //（镜像以前写在那上面，网页上只有编号翻、画面不翻，盲审第九轮 3.7）。
  // 翻转写在最后 = 最先作用在画面上，平移和缩放按翻过来以后的画面算。
  const transform = [
    ...(zoom ? [{ translateX: zoom.translateX }, { translateY: zoom.translateY }, { scale: zoom.scale }] : []),
    ...(mirrored ? [{ scaleX: -1 }] : []),
  ];
  return (
    <View style={transform.length > 0 ? [styles.zoomLayer, { transform }] : styles.zoomLayer}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls={false}
        playsInline
        onFirstFrameRender={() => applyPlaybackEvent({ type: "firstFrameRender" })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#121516",
  },
  zoomLayer: {
    flex: 1,
  },
  video: {
    flex: 1,
    // 网页上 <video> 是替换元素，不写这一条就不会缩到比自身比例更矮，矮的视频区里画面被裁掉一截。
    minHeight: 0,
    backgroundColor: "#000000",
  },
});
