/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

import { Feather } from "@expo/vector-icons";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";

import { AMBER, INK, LINE, TEAL_DARK } from "../constants/theme";
import { useTranslation } from "../i18n/LanguageContext";
import { beatToTime, timeToBeat } from "../utils/timeMapper";

/**
 * Format seconds to mm:ss.ms (e.g. "00:12.80").
 */
function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds % 1) * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export default function Timeline({
  beatMarkers,
  waveform,
  beat,
  currentTime,
  duration,
  onBeatChange,
  onSeek,
}: {
  /** Beat markers from context (replaces direct mock import). */
  beatMarkers: number[];
  /** Waveform data from context (replaces direct mock import). */
  waveform: number[];
  beat: number;
  /** Current playback time in seconds. */
  currentTime: number;
  /** Total duration in seconds. */
  duration: number;
  onBeatChange: (beat: number) => void;
  /** Callback when user seeks to a new time position. */
  onSeek: (time: number) => void;
}) {
  const { t } = useTranslation();
  const beatIndex = beatMarkers.indexOf(beat);
  const isFirstBeat = beatIndex <= 0;
  const isLastBeat = beatIndex >= beatMarkers.length - 1;

  /* ── Waveform layout / drag state ─────────────────────── */
  const [waveformWidth, setWaveformWidth] = useState(1);
  const [isDragging, setIsDragging] = useState(false);
  const dragTimeRef = useRef(currentTime);

  const handleWaveformLayout = useCallback((e: LayoutChangeEvent) => {
    setWaveformWidth(Math.max(1, e.nativeEvent.layout.width));
  }, []);

  const getTimeFromTouch = useCallback(
    (event: GestureResponderEvent): number => {
      const locationX = event.nativeEvent.locationX;
      const ratio = Math.max(0, Math.min(1, locationX / waveformWidth));
      return ratio * duration;
    },
    [waveformWidth, duration],
  );

  const snapToNearestBeat = useCallback(
    (time: number): { beat: number; time: number } => {
      const snappedBeat = timeToBeat(time, beatMarkers, duration);
      const snappedTime = beatToTime(snappedBeat, beatMarkers, duration);
      return { beat: snappedBeat, time: snappedTime };
    },
    [beatMarkers, duration],
  );

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => {
        setIsDragging(true);
        const time = getTimeFromTouch(event);
        dragTimeRef.current = time;
        onSeek(time);
      },
      onPanResponderMove: (event) => {
        const time = getTimeFromTouch(event);
        dragTimeRef.current = time;
        onSeek(time);
      },
      onPanResponderRelease: (event) => {
        setIsDragging(false);
        const roughTime = getTimeFromTouch(event);
        const { beat: snappedBeat, time: snappedTime } =
          snapToNearestBeat(roughTime);
        dragTimeRef.current = snappedTime;
        onSeek(snappedTime);
        onBeatChange(snappedBeat);
      },
      onPanResponderTerminate: () => {
        setIsDragging(false);
      },
    }),
  ).current;

  /* ── Chevron handlers ─────────────────────────────────── */
  const handlePrevBeat = useCallback(() => {
    if (isFirstBeat || beatIndex < 0) return;
    const prev = beatMarkers[beatIndex - 1];
    const prevTime = beatToTime(prev, beatMarkers, duration);
    onSeek(prevTime);
    onBeatChange(prev);
  }, [isFirstBeat, beatIndex, beatMarkers, duration, onBeatChange, onSeek]);

  const handleNextBeat = useCallback(() => {
    if (isLastBeat || beatIndex < 0) return;
    const next = beatMarkers[beatIndex + 1];
    const nextTime = beatToTime(next, beatMarkers, duration);
    onSeek(nextTime);
    onBeatChange(next);
  }, [isLastBeat, beatIndex, beatMarkers, duration, onBeatChange, onSeek]);

  /* ── Playhead position ────────────────────────────────── */
  const playheadLeft = useMemo(() => {
    if (duration <= 0) return 23; // fallback
    const ratio = Math.max(0, Math.min(1, currentTime / duration));
    return ratio * 100;
  }, [currentTime, duration]);

  // For the beat marker visual position (tick alignment)
  const markerLeft = beatIndex >= 0 ? 23 + beatIndex * 18 : 59;

  return (
    <View style={styles.timeline}>
      <View style={styles.timeReadout}>
        <Text style={styles.timePrimary}>{formatTime(currentTime)}</Text>
        <Text style={styles.timeSecondary}>
          {t("editor", "beat_label", { beat })}
        </Text>
      </View>
      <View style={styles.timelineTrack}>
        <View style={styles.beatNumbers}>
          {beatMarkers.map((marker) => (
            <Pressable
              key={marker}
              style={styles.beatMarker}
              onPress={() => onBeatChange(marker)}
            >
              <Text
                style={[
                  styles.beatNumber,
                  marker === beat && styles.beatNumberActive,
                ]}
              >
                {marker}
              </Text>
              <View
                style={[
                  styles.beatTick,
                  marker === beat && styles.beatTickActive,
                ]}
              />
            </Pressable>
          ))}
        </View>
        <View style={styles.waveRow}>
          <Pressable
            style={[
              styles.timelineArrow,
              isFirstBeat && styles.timelineArrowDisabled,
            ]}
            disabled={isFirstBeat}
            onPress={handlePrevBeat}
          >
            <Feather
              name="chevron-left"
              size={28}
              color={isFirstBeat ? LINE : INK}
            />
          </Pressable>
          <View
            style={styles.waveform}
            onLayout={handleWaveformLayout}
            {...panResponder.panHandlers}
          >
            {waveform.map((height, index) => (
              <View
                key={`${height}-${index}`}
                style={[styles.waveBar, { height }]}
              />
            ))}
            <View style={[styles.playhead, { left: `${playheadLeft}%` }]} />
          </View>
          <Pressable
            style={[
              styles.timelineArrow,
              isLastBeat && styles.timelineArrowDisabled,
            ]}
            disabled={isLastBeat}
            onPress={handleNextBeat}
          >
            <Feather
              name="chevron-right"
              size={28}
              color={isLastBeat ? LINE : INK}
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  timeline: {
    minHeight: 138,
    flexDirection: "row",
    paddingHorizontal: 18,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#e4e7e8",
    backgroundColor: "#ffffff",
  },
  timeReadout: {
    width: 78,
    paddingTop: 18,
    borderRightWidth: 1,
    borderRightColor: "#e4e7e8",
  },
  timePrimary: {
    color: TEAL_DARK,
    fontSize: 18,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  timeSecondary: {
    color: INK,
    fontSize: 14,
    marginTop: 5,
  },
  timelineTrack: {
    flex: 1,
    paddingLeft: 12,
    paddingTop: 16,
  },
  beatNumbers: {
    height: 42,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 4,
  },
  beatMarker: {
    width: 44,
    alignItems: "center",
  },
  beatNumber: {
    color: "#565f65",
    fontSize: 15,
    fontWeight: "600",
  },
  beatNumberActive: {
    color: INK,
  },
  beatTick: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AMBER,
    marginTop: 10,
  },
  beatTickActive: {
    width: 11,
    height: 11,
    borderRadius: 2,
    transform: [{ rotate: "45deg" }],
  },
  waveRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  timelineArrow: {
    width: 42,
    height: 42,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },
  timelineArrowDisabled: {
    opacity: 0.4,
  },
  waveform: {
    flex: 1,
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 8,
    paddingHorizontal: 5,
    backgroundColor: "#eef4f3",
    overflow: "hidden",
    position: "relative",
  },
  waveBar: {
    width: 4,
    borderRadius: 4,
    backgroundColor: "#9aa8a8",
    opacity: 0.66,
  },
  playhead: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 3,
    borderRadius: 3,
    backgroundColor: TEAL_DARK,
  },
});
