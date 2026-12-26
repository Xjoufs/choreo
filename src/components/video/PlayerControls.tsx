/**
 * T-016 — 播放器控制 UI
 *
 * 纯展示组件，不依赖 Context，所有状态通过 props 传入。
 * 包含：播放/暂停按钮、进度条、当前时间/总时长、倍速切换
 */

import { Feather } from "@expo/vector-icons";
import { useCallback, useMemo, useState } from "react";
import {
  PanResponder,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";

import PressableScale from "../motion/PressableScale";
import { formatTime } from "../../utils/formatTime";
import { tx } from "../../i18n/tx";
import { nextPlaybackSpeed, playbackSpeedLabel, playbackSpeedText } from "../../utils/playbackSpeed";


/** 格式化秒数为 mm:ss */
export interface PlayerControlsProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  playbackSpeed: number;
  isMuted: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSpeedChange: (speed: number) => void;
  onToggleMute: () => void;
}

export default function PlayerControls({
  isPlaying,
  currentTime,
  duration,
  playbackSpeed,
  isMuted,
  onTogglePlay,
  onSeek,
  onSpeedChange,
  onToggleMute,
}: PlayerControlsProps) {
  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;
  const [progressWidth, setProgressWidth] = useState(1);

  const handleProgressLayout = useCallback((e: LayoutChangeEvent) => {
    setProgressWidth(Math.max(1, e.nativeEvent.layout.width));
  }, []);

  /** Seek to a position calculated from touch locationX. */
  const seekFromLocationX = useCallback(
    (locationX: number) => {
      const ratio = Math.max(0, Math.min(1, locationX / progressWidth));
      onSeek(ratio * duration);
    },
    [duration, onSeek, progressWidth],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        // 准备页在可滚动的页面里：手指稍微上下一偏，拖动不能被页面滚动抢走。
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt: GestureResponderEvent) => {
          seekFromLocationX(evt.nativeEvent.locationX);
        },
        onPanResponderMove: (evt: GestureResponderEvent) => {
          seekFromLocationX(evt.nativeEvent.locationX);
        },
        onPanResponderRelease: () => {
          // Final position already confirmed by grant/move calls
        },
        onPanResponderTerminate: () => {
          // Gesture interrupted — position is already set
        },
      }),
    [seekFromLocationX],
  );

  return (
    <View style={styles.container}>
      {/* Main controls row */}
      <View style={styles.controlsRow}>
        {/* Play / Pause */}
        <PressableScale accessibilityRole="button" accessibilityLabel={isPlaying ? tx("暂停") : tx("播放")} style={styles.playButton} onPress={onTogglePlay}>
          <Feather
            name={isPlaying ? "pause" : "play"}
            size={22}
            color="#ffffff"
          />
        </PressableScale>

        {/* Time display */}
        <Text style={styles.timeText}>{formatTime(currentTime, { padMinutes: true })}</Text>
        <Text style={styles.timeSeparator}>/</Text>
        <Text style={styles.durationText}>{formatTime(duration, { padMinutes: true })}</Text>

        <View style={styles.spacer} />

        {/* 播放速度：全 App 同一个循环键（设计稿 M-09）。 */}
        <PressableScale accessibilityRole="button" accessibilityLabel={playbackSpeedLabel(playbackSpeed)}
          style={styles.speedButton} onPress={() => onSpeedChange(nextPlaybackSpeed(playbackSpeed))}>
          <Text style={styles.speedText}>{playbackSpeedText(playbackSpeed)}</Text>
        </PressableScale>

        {/* Mute toggle */}
        <PressableScale accessibilityRole="button" accessibilityLabel={isMuted ? tx("取消静音") : tx("静音")} style={styles.muteButton} onPress={onToggleMute}>
          <Feather
            name={isMuted ? "volume-x" : "volume-2"}
            size={20}
            color="#ffffff"
          />
        </PressableScale>
      </View>

      {/* Progress bar — PanResponder handles both tap and drag.
          里面的线和把手都不接触摸：真机上 locationX 是相对「手指最先碰到的最里层视图」算的，
          按在 14 点宽的把手上会得到 0–14，换算成开头一两秒，一拖视频就跳回开头（2026-12-23 审查 G-3）。 */}
      <View
        accessibilityRole="adjustable"
        accessibilityLabel={tx("视频进度")}
        style={styles.progressHitArea}
        onLayout={handleProgressLayout}
        {...panResponder.panHandlers}
      >
        <View pointerEvents="none" style={styles.progressBar}>
          <View
            style={[styles.progressFill, { width: `${progress * 100}%` }]}
          />
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.progressThumb,
            { left: `${progress * 100}%` },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "rgba(0,0,0,0.42)",
    paddingBottom: 6,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  playButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
  timeText: {
    color: "#54e0d5",
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  timeSeparator: {
    color: "rgba(255,255,255,0.5)",
    fontSize: 15,
    marginHorizontal: 4,
  },
  durationText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  spacer: {
    flex: 1,
  },
  speedButton: {
    minWidth: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  speedText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },
  muteButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  progressHitArea: {
    position: "relative",
    height: 44,
    marginHorizontal: 12,
    marginTop: 2,
    justifyContent: "center",
  },
  progressBar: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 19,
    height: 6,
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.25)",
    overflow: "visible",
  },
  progressFill: {
    position: "absolute",
    left: 0,
    top: 0,
    height: "100%",
    borderRadius: 3,
    backgroundColor: "#54e0d5",
  },
  progressThumb: {
    position: "absolute",
    top: 15,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#54e0d5",
    marginLeft: -7,
  },
});
