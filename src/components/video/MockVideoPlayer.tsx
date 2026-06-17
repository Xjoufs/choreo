/**
 * T-016 — Mock 视频播放器
 *
 * 当无真实视频时，显示占位图 + 模拟播放行为。
 * 使用 setInterval 每 100ms 推进 currentTime。
 * 与 EditorState 中的 isPlaying / playbackSpeed / currentTime 联动。
 */

import { Feather } from "@expo/vector-icons";
import { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useEditor } from "../../state/useEditor";

export default function MockVideoPlayer() {
  const { state: editor, dispatch } = useEditor();
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const currentTimeRef = useRef(editor.currentTime);

  // Keep ref in sync with state
  useEffect(() => {
    currentTimeRef.current = editor.currentTime;
  }, [editor.currentTime]);

  // Drive mock playback with timer
  useEffect(() => {
    if (editor.isPlaying) {
      const DURATION = 120; // matches MOCK_VIDEO_INFO.duration

      intervalRef.current = setInterval(() => {
        const next = Math.min(
          currentTimeRef.current + 0.1 * editor.playbackSpeed,
          DURATION,
        );
        currentTimeRef.current = next;
        dispatch({ type: "SET_CURRENT_TIME", payload: next });

        // Auto-stop at end
        if (next >= DURATION) {
          dispatch({ type: "TOGGLE_PLAYING" });
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
        }
      }, 100);
    } else {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    }

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [editor.isPlaying, editor.playbackSpeed, dispatch]);

  return (
    <View style={styles.container}>
      {/* Placeholder graphic */}
      <View style={styles.placeholderIcon}>
        <Feather name="film" size={40} color="#555555" />
      </View>

      {/* Title */}
      <Text style={styles.title}>No Video Loaded</Text>
      <Text style={styles.subtitle}>
        Tap "New" on the home screen{`\n`}to import a dance video
      </Text>

      {/* Dark overlay strip for status (mirrors real player look) */}
      {editor.isPlaying && (
        <View style={styles.playingIndicator}>
          <View style={styles.playingDot} />
          <Text style={styles.playingText}>Mock playback active</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#1a1c1e",
  },
  placeholderIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#2a2c2e",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  title: {
    color: "#888888",
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 6,
  },
  subtitle: {
    color: "#666666",
    fontSize: 13,
    textAlign: "center",
    lineHeight: 20,
  },
  playingIndicator: {
    position: "absolute",
    top: 12,
    left: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  playingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#54e0d5",
  },
  playingText: {
    color: "#54e0d5",
    fontSize: 11,
    fontWeight: "600",
  },
});
