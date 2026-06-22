/**
 * T-016 — 播放器控制 UI
 *
 * 纯展示组件，不依赖 Context，所有状态通过 props 传入。
 * 包含：播放/暂停按钮、进度条、当前时间/总时长、倍速切换
 */

import { Feather } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";

import type { FormationMarker } from "../../types/formationMarker";
import { getMarkerTimeFromClientX } from "../../utils/formationMarkers";

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

/** 格式化秒数为 mm:ss */
function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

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
  markers?: FormationMarker[];
  onAddMarker?: (time: number) => void;
  onMarkerPress?: (marker: FormationMarker) => void;
  onDeleteMarker?: (markerId: string) => void;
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
  markers = [],
  onAddMarker,
  onMarkerPress,
  onDeleteMarker,
}: PlayerControlsProps) {
  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;
  const [progressWidth, setProgressWidth] = useState(1);
  const progressRef = useRef<View | null>(null);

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

  useEffect(() => {
    if (Platform.OS !== "web" || !onAddMarker) return;
    const el = progressRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener || !el.getBoundingClientRect) return;

    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      onAddMarker(
        getMarkerTimeFromClientX(
          event.clientX,
          { left: rect.left, width: rect.width },
          duration,
        ),
      );
    };

    el.addEventListener("contextmenu", onContextMenu);
    return () => el.removeEventListener("contextmenu", onContextMenu);
  }, [duration, onAddMarker]);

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
        <Text style={styles.timeText}>{formatTime(currentTime)}</Text>
        <Text style={styles.timeSeparator}>/</Text>
        <Text style={styles.durationText}>{formatTime(duration)}</Text>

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
        ref={progressRef}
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
        {markers.map((marker) => {
          const left = duration > 0
            ? Math.max(0, Math.min(100, (marker.time / duration) * 100))
            : 0;
          return (
            <Pressable
              key={marker.markerId}
              style={[styles.markerTick, { left: `${left}%` }]}
              onPress={() => onMarkerPress?.(marker)}
              onLongPress={() => onDeleteMarker?.(marker.markerId)}
            >
              <Text style={styles.markerTickText}>{marker.label}</Text>
            </Pressable>
          );
        })}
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
  markerTick: {
    position: "absolute",
    top: 0,
    width: 28,
    height: 24,
    marginLeft: -14,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    backgroundColor: "#a855f7",
  },
  markerTickText: {
    color: "#ffffff",
    fontSize: 10,
    fontWeight: "800",
  },
});
