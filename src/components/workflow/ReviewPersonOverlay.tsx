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
          style={[styles.label, label.highlighted && styles.highlighted, reviewTagPosition(label, videoRect)]}
        >
          <Text allowFontScaling={false} style={styles.text}>{label.dancerId}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    position: "absolute",
    width: REVIEW_TAG_SIZE,
    height: REVIEW_TAG_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#FFFFFF",
    borderRadius: REVIEW_TAG_SIZE / 2,
    backgroundColor: "#1F6FD6",
    zIndex: 18,
  },
  highlighted: {
    borderColor: "#F1C66D",
    borderWidth: 2,
  },
  text: {
    color: "#FFFFFF",
    fontSize: 12,
    lineHeight: 14,
    fontWeight: "800",
  },
});
