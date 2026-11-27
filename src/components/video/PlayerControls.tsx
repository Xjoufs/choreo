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
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";

import { formatTime } from "../../utils/formatTime";

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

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

  const handleProgressPress = useCallback(
    (e: { nativeEvent: { locationX: number } }) => {
      const ratio = Math.max(
        0,
        Math.min(1, e.nativeEvent.locationX / progressWidth),
      );
      onSeek(ratio * duration);
    },
    [duration, onSeek, progressWidth],
  );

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
        <Pressable style={styles.playButton} onPress={onTogglePlay}>
          <Feather
            name={isPlaying ? "pause" : "play"}
            size={22}
            color="#ffffff"
          />
        </Pressable>

        {/* Time display */}
        <Text style={styles.timeText}>{formatTime(currentTime, { padMinutes: true })}</Text>
        <Text style={styles.timeSeparator}>/</Text>
        <Text style={styles.durationText}>{formatTime(duration, { padMinutes: true })}</Text>

        <View style={styles.spacer} />

        {/* Speed selector */}
        <View style={styles.speedGroup}>
          {SPEED_OPTIONS.map((speed) => {
            const isActive = Math.abs(playbackSpeed - speed) < 0.01;
            return (
              <Pressable
                key={speed}
                style={[styles.speedChip, isActive && styles.speedChipActive]}
                onPress={() => onSpeedChange(speed)}
              >
                <Text
                  style={[
                    styles.speedText,
                    isActive && styles.speedTextActive,
                  ]}
                >
                  {speed}x
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Mute toggle */}
        <Pressable style={styles.muteButton} onPress={onToggleMute}>
          <Feather
            name={isMuted ? "volume-x" : "volume-2"}
            size={20}
            color="#ffffff"
          />
        </Pressable>
      </View>

      {/* Progress bar — PanResponder handles both tap and drag */}
      <View
        style={styles.progressHitArea}
        onLayout={handleProgressLayout}
        {...panResponder.panHandlers}
      >
        <View style={styles.progressBar}>
          <View
            style={[styles.progressFill, { width: `${progress * 100}%` }]}
          />
        </View>
        <View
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
    width: 36,
    height: 36,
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
  speedGroup: {
    flexDirection: "row",
    gap: 4,
  },
  speedChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  speedChipActive: {
    backgroundColor: "#54e0d5",
  },
  speedText: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 12,
    fontWeight: "600",
  },
  speedTextActive: {
    color: "#000000",
  },
  muteButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  progressHitArea: {
    position: "relative",
    height: 24,
    marginHorizontal: 12,
    marginTop: 2,
    justifyContent: "center",
  },
  progressBar: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 9,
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
    top: 5,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#54e0d5",
    marginLeft: -7,
  },
});
