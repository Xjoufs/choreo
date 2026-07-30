import { Feather } from "@expo/vector-icons";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { FOCUS_COLORS } from "./FocusVideoCanvas";
import type { FocusAspectRatio, FocusPreviewResult } from "./types";

interface FocusExportPanelProps {
  aspectRatio: FocusAspectRatio;
  preview?: FocusPreviewResult;
  outputUri?: string;
  exportDisabled: boolean;
  busy: boolean;
  onAspectRatioChange(value: FocusAspectRatio): void;
  onPreview(): void;
  onExport(): void;
  onSavePhotos(): void;
  onSaveFiles(): void;
}

export default function FocusExportPanel({
  aspectRatio,
  preview,
  outputUri,
  exportDisabled,
  busy,
  onAspectRatioChange,
  onPreview,
  onExport,
  onSavePhotos,
  onSaveFiles,
}: FocusExportPanelProps) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>预览与导出</Text>
      <Text style={styles.quality}>最高 2K · 保留原声音</Text>

      <View style={styles.segment}>
        {(["source", "9:16"] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            onPress={() => onAspectRatioChange(value)}
            style={[
              styles.segmentButton,
              aspectRatio === value && styles.segmentButtonActive,
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                aspectRatio === value && styles.segmentTextActive,
              ]}
            >
              {value === "source" ? "原比例" : "9:16"}
            </Text>
          </Pressable>
        ))}
      </View>

      {preview && (
        <Image
          accessibilityLabel="处理后预览"
          source={{ uri: preview.uri }}
          resizeMode="contain"
          style={styles.preview}
        />
      )}

      {!outputUri ? (
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={exportDisabled || busy}
            onPress={onPreview}
            style={[
              styles.secondaryButton,
              (exportDisabled || busy) && styles.disabled,
            ]}
          >
            <Text style={styles.secondaryText}>生成当前帧预览</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={exportDisabled || busy}
            onPress={onExport}
            style={[
              styles.primaryButton,
              (exportDisabled || busy) && styles.disabled,
            ]}
          >
            <Feather name="download" size={17} color={FOCUS_COLORS.text} />
            <Text style={styles.primaryText}>导出视频</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.actions}>
          <Text style={styles.completed}>视频已完成，保存失败或取消不会删除成片。</Text>
          <Pressable
            accessibilityRole="button"
            onPress={onSavePhotos}
            style={styles.primaryButton}
          >
            <Feather name="image" size={17} color={FOCUS_COLORS.text} />
            <Text style={styles.primaryText}>保存到相册</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onSaveFiles}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryText}>保存到文件</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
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
  quality: {
    color: FOCUS_COLORS.success,
    fontSize: 11,
    marginTop: 4,
  },
  segment: {
    flexDirection: "row",
    padding: 3,
    borderRadius: 14,
    backgroundColor: FOCUS_COLORS.raised,
    marginTop: 13,
  },
  segmentButton: {
    flex: 1,
    minHeight: 38,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentButtonActive: { backgroundColor: FOCUS_COLORS.accent },
  segmentText: {
    color: FOCUS_COLORS.muted,
    fontSize: 12,
    fontWeight: "800",
  },
  segmentTextActive: { color: FOCUS_COLORS.text },
  preview: {
    width: "100%",
    height: 210,
    borderRadius: 14,
    marginTop: 12,
    backgroundColor: "#000",
  },
  actions: { gap: 9, marginTop: 12 },
  primaryButton: {
    minHeight: 46,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: FOCUS_COLORS.accent,
  },
  primaryText: {
    color: FOCUS_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  secondaryButton: {
    minHeight: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: FOCUS_COLORS.hairline,
    backgroundColor: FOCUS_COLORS.raised,
  },
  secondaryText: {
    color: FOCUS_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
  },
  completed: {
    color: FOCUS_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
  },
  disabled: { opacity: 0.4 },
});
