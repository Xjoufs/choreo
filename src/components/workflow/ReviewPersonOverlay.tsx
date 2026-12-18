import { StyleSheet, Text, View } from "react-native";

import type { VideoRect } from "../../types/video";
import { REVIEW_TAG_SIZE, reviewTagPosition, type ReviewVideoLabel } from "./reviewVideoOverlay";

export default function ReviewPersonOverlay({
  labels,
  videoRect,
}: {
  labels: ReviewVideoLabel[];
  videoRect: VideoRect | null;
}) {
  if (!videoRect || labels.length === 0) return null;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {labels.map((label) => (
        <View
          key={`${label.trackId}-${label.dancerId}`}
          style={[styles.label, reviewTagPosition(label, videoRect), label.highlighted && styles.labelPicked]}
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
    borderColor: "#FFFFFF",
    borderRadius: REVIEW_TAG_SIZE / 2,
    backgroundColor: "#1F6FD6",
    zIndex: 18,
  },
  // 选中的编号：黄底深字、放大一圈，在一排蓝牌子里一眼找得到。
  labelPicked: { backgroundColor: "#F1C66D", borderColor: "#090A0F", borderWidth: 2, transform: [{ scale: 1.35 }], zIndex: 19 },
  textPicked: { color: "#090A0F" },
  text: {
    color: "#FFFFFF",
    fontSize: 12,
    lineHeight: 14,
    fontWeight: "800",
  },
});
