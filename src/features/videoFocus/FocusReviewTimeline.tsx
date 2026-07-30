import { Pressable, StyleSheet, Text, View } from "react-native";

import { FOCUS_COLORS } from "./FocusVideoCanvas";
import type { FocusReviewInterval } from "./types";

interface FocusReviewTimelineProps {
  intervals: readonly FocusReviewInterval[];
  activeId?: string;
  disabled?: boolean;
  onSelect(interval: FocusReviewInterval): void;
}

export default function FocusReviewTimeline({
  intervals,
  activeId,
  disabled = false,
  onSelect,
}: FocusReviewTimelineProps) {
  if (intervals.length === 0) {
    return null;
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>必须审查的片段</Text>
      <Text style={styles.help}>
        跳到片段起点，重新点击本人并确认。全部解决后才可导出。
      </Text>
      <View style={styles.list}>
        {intervals.map((interval) => {
          const unresolved = interval.mandatory && !interval.resolved;
          return (
            <Pressable
              key={interval.id}
              accessibilityRole="button"
              accessibilityLabel={`审查 ${formatTime(interval.startMs)}`}
              disabled={disabled}
              onPress={() => onSelect(interval)}
              style={[
                styles.row,
                activeId === interval.id && styles.activeRow,
                disabled && styles.disabled,
              ]}
            >
              <View style={styles.rowCopy}>
                <Text style={styles.rowTime}>
                  {formatTime(interval.startMs)}–{formatTime(interval.endMs)}
                </Text>
                <Text style={styles.reason}>{reasonLabel(interval.reason)}</Text>
              </View>
              <Text style={[styles.state, unresolved && styles.unresolved]}>
                {interval.resolved
                  ? "已解决"
                  : interval.mandatory
                    ? "待校正"
                    : "建议查看"}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function reasonLabel(reason: FocusReviewInterval["reason"]): string {
  switch (reason) {
    case "target_lost":
      return "目标丢失";
    case "identity_uncertain":
      return "身份不确定";
    case "target_face_uncertain":
      return "目标人脸不确定";
    case "face_track_gap":
      return "人脸轨迹中断";
  }
}

function formatTime(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    padding: 14,
    backgroundColor: FOCUS_COLORS.surface,
    borderWidth: 1,
    borderColor: FOCUS_COLORS.hairline,
  },
  title: {
    color: FOCUS_COLORS.text,
    fontSize: 15,
    fontWeight: "800",
  },
  help: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
    marginTop: 5,
  },
  list: { gap: 8, marginTop: 12 },
  row: {
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: FOCUS_COLORS.raised,
    borderWidth: 1,
    borderColor: "transparent",
  },
  activeRow: { borderColor: FOCUS_COLORS.accent },
  rowCopy: { flex: 1, marginRight: 10 },
  rowTime: {
    color: FOCUS_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
  },
  reason: {
    color: FOCUS_COLORS.muted,
    fontSize: 10,
    marginTop: 3,
  },
  state: {
    color: FOCUS_COLORS.success,
    fontSize: 10,
    fontWeight: "800",
  },
  unresolved: { color: FOCUS_COLORS.warning },
  disabled: { opacity: 0.45 },
});
