import { StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import type { VideoRect } from "../../types/video";
import { REVIEW_TAG_SIZE, reviewTagPositions, type ReviewVideoLabel } from "./reviewVideoOverlay";

export default function ReviewPersonOverlay({
  labels,
  videoRect,
}: {
  labels: ReviewVideoLabel[];
  videoRect: VideoRect | null;
}) {
  if (!videoRect || labels.length === 0) return null;
  const positions = reviewTagPositions(labels, videoRect);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {labels.map((label, index) => (
        <View
          key={`${label.trackId}-${label.dancerId}`}
          style={[styles.label, positions[index], label.highlighted && styles.labelPicked]}
        >
          <Text allowFontScaling={false} numberOfLines={1} style={[styles.text, label.highlighted && styles.textPicked]}>{label.dancerId}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    position: "absolute",
    // 10–15 号两位数：最小宽度不变，按字撑开（设计稿 R-16）。
    minWidth: REVIEW_TAG_SIZE,
    height: REVIEW_TAG_SIZE,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.onAccent,
    borderRadius: REVIEW_TAG_SIZE / 2,
    backgroundColor: STUDIO_COLORS.accentFill,
    zIndex: 18,
  },
  // 选中的编号：白底蓝字、放大一圈，在一排蓝牌子里一眼找得到。不用黄色：黄色只表示「待确认」。
  labelPicked: { backgroundColor: STUDIO_COLORS.onAccent, borderColor: STUDIO_COLORS.accentFill, borderWidth: 2, transform: [{ scale: 1.35 }], zIndex: 19 },
  textPicked: { color: STUDIO_COLORS.accentFill },
  text: {
    color: STUDIO_COLORS.onAccent,
    fontSize: STUDIO_TYPE.caption,
    lineHeight: 14,
    fontWeight: STUDIO_WEIGHT.strong,
    fontVariant: ["tabular-nums"],
  },
});
