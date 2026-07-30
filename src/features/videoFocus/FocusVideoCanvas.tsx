import { Feather } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import {
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import VideoPlayer from "../../components/video/VideoPlayer";
import type { VideoInfo } from "../../types/video";
import { mapPressToVideoPoint } from "./geometry";
import type { FocusPoint } from "./types";

export const FOCUS_COLORS = {
  background: "#090A0F",
  surface: "#14151C",
  raised: "#1C1E27",
  text: "#F7F5F0",
  muted: "#9699A8",
  hairline: "rgba(255,255,255,0.08)",
  accent: "#8878FF",
  success: "#68DDBB",
  warning: "#F1C66D",
  error: "#FF746C",
} as const;

interface FocusVideoCanvasProps {
  video: Readonly<VideoInfo>;
  currentTime: number;
  isPlaying: boolean;
  selectionEnabled: boolean;
  selectedPoint?: FocusPoint;
  onPlayingChange(isPlaying: boolean): void;
  onTimeChange(time: number): void;
  onScrub(time: number): void;
  onTargetPoint(point: FocusPoint): void;
}

export default function FocusVideoCanvas({
  video,
  currentTime,
  isPlaying,
  selectionEnabled,
  selectedPoint,
  onPlayingChange,
  onTimeChange,
  onScrub,
  onTargetPoint,
}: FocusVideoCanvasProps) {
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [timelineWidth, setTimelineWidth] = useState(0);
  const duration = Math.max(0, video.duration);
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const marker = useMemo(
    () =>
      selectedPoint && video.width && video.height
        ? pointInViewport(
            selectedPoint,
            viewport.width,
            viewport.height,
            video.width,
            video.height,
          )
        : undefined,
    [selectedPoint, video.height, video.width, viewport.height, viewport.width],
  );

  const handleLayout = (event: LayoutChangeEvent) => {
    setViewport(event.nativeEvent.layout);
  };

  return (
    <View style={styles.card}>
      <View style={styles.player} onLayout={handleLayout}>
        <VideoPlayer
          uri={video.uri}
          isPlaying={isPlaying}
          playbackSpeed={1}
          currentTime={currentTime}
          onTimeUpdate={onTimeChange}
          onEnd={() => onPlayingChange(false)}
          onSeek={onTimeChange}
          isMuted={false}
          volume={1}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="在画面中选择本人"
          disabled={!selectionEnabled}
          onPress={(event) => {
            if (!selectionEnabled || !video.width || !video.height) return;
            const point = mapPressToVideoPoint({
              pressX: event.nativeEvent.locationX,
              pressY: event.nativeEvent.locationY,
              viewWidth: viewport.width,
              viewHeight: viewport.height,
              videoWidth: video.width,
              videoHeight: video.height,
            });
            if (point) {
              onPlayingChange(false);
              onTargetPoint(point);
            }
          }}
          style={StyleSheet.absoluteFill}
        />
        {marker && (
          <View
            pointerEvents="none"
            style={[
              styles.marker,
              { left: marker.x - 27, top: marker.y - 36 },
            ]}
          >
            <View style={styles.markerDot} />
          </View>
        )}
        {selectionEnabled && (
          <View pointerEvents="none" style={styles.selectionHint}>
            <Text style={styles.selectionHintText}>点击画面中的本人</Text>
          </View>
        )}
      </View>

      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel="视频时间轴"
        onLayout={(event) => setTimelineWidth(event.nativeEvent.layout.width)}
        onPress={(event) => {
          if (duration <= 0 || timelineWidth <= 0) return;
          onScrub(
            Math.max(
              0,
              Math.min(
                duration,
                (event.nativeEvent.locationX / timelineWidth) * duration,
              ),
            ),
          );
        }}
        style={styles.timeline}
      >
        <View style={styles.timelineTrack} />
        <View style={[styles.timelineProgress, { width: `${progress * 100}%` }]} />
      </Pressable>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? "暂停" : "播放"}
          onPress={() => onPlayingChange(!isPlaying)}
          style={styles.playButton}
        >
          <Feather
            name={isPlaying ? "pause" : "play"}
            size={17}
            color={FOCUS_COLORS.text}
          />
        </Pressable>
        <Text style={styles.time}>
          {formatTime(currentTime)} / {formatTime(duration)}
        </Text>
      </View>
    </View>
  );
}

function pointInViewport(
  point: FocusPoint,
  viewWidth: number,
  viewHeight: number,
  videoWidth: number,
  videoHeight: number,
) {
  const scale = Math.min(viewWidth / videoWidth, viewHeight / videoHeight);
  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;
  return {
    x: (viewWidth - renderedWidth) / 2 + point.x * renderedWidth,
    y: (viewHeight - renderedHeight) / 2 + point.y * renderedHeight,
  };
}

function formatTime(secondsValue: number): string {
  const totalSeconds = Math.max(0, Math.floor(secondsValue));
  return `${Math.floor(totalSeconds / 60)}:${(totalSeconds % 60)
    .toString()
    .padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
    borderRadius: 20,
    backgroundColor: FOCUS_COLORS.surface,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.hairline,
  },
  player: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: "#000",
  },
  marker: {
    position: "absolute",
    width: 54,
    height: 72,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: FOCUS_COLORS.success,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(104,221,187,0.12)",
  },
  markerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: FOCUS_COLORS.success,
  },
  selectionHint: {
    position: "absolute",
    left: 10,
    right: 10,
    top: 10,
    alignItems: "center",
  },
  selectionHintText: {
    overflow: "hidden",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    color: FOCUS_COLORS.text,
    backgroundColor: "rgba(9,10,15,0.78)",
    fontSize: 11,
    fontWeight: "700",
  },
  timeline: {
    height: 18,
    justifyContent: "center",
    marginHorizontal: 14,
  },
  timelineTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 4,
    borderRadius: 2,
    backgroundColor: FOCUS_COLORS.raised,
  },
  timelineProgress: {
    height: 4,
    borderRadius: 2,
    backgroundColor: FOCUS_COLORS.accent,
  },
  controls: {
    minHeight: 42,
    paddingHorizontal: 14,
    paddingBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  playButton: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: FOCUS_COLORS.raised,
  },
  time: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
  },
});
