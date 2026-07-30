import { StyleSheet, Text, View } from "react-native";

import { FOCUS_COLORS } from "./FocusVideoCanvas";
import type { VideoFocusJobState } from "./jobState";

interface FocusProgressCardProps {
  state: VideoFocusJobState;
  previewBusy?: boolean;
}

const PHASE_LABELS = {
  analysis: "正在分析人物",
  preview: "正在生成预览",
  export: "正在导出视频",
} as const;

export default function FocusProgressCard({
  state,
  previewBusy = false,
}: FocusProgressCardProps) {
  const phase =
    state.status === "analyzing"
      ? "analysis"
      : state.status === "exporting"
        ? "export"
        : previewBusy
          ? "preview"
          : undefined;

  if (!phase) {
    return null;
  }

  const progress = state.progress?.phase === phase ? state.progress : undefined;
  const processedMs = progress?.processedMs;
  const durationMs = progress?.durationMs;

  return (
    <View style={styles.card}>
      <Text style={styles.label}>{PHASE_LABELS[phase]}</Text>
      {processedMs !== undefined && durationMs !== undefined && (
        <Text style={styles.time}>
          已处理 {formatTime(processedMs)} / {formatTime(durationMs)}
        </Text>
      )}
    </View>
  );
}

function formatTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    padding: 14,
    backgroundColor: FOCUS_COLORS.raised,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.hairline,
  },
  label: {
    color: FOCUS_COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  time: {
    color: FOCUS_COLORS.muted,
    fontSize: 12,
    marginTop: 5,
  },
});
