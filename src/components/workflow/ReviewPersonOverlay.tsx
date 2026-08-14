import { StyleSheet, Text, View } from "react-native";

import type { VideoRect } from "../../types/video";
import type { ReviewVideoLabel } from "./reviewVideoOverlay";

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
          style={[
            styles.label,
            label.highlighted && styles.highlighted,
            {
              left: videoRect.offsetX + label.normalizedX * videoRect.renderedW - 14,
              top: videoRect.offsetY + label.normalizedY * videoRect.renderedH - 14,
            },
          ]}
        >
          <Text style={styles.text}>{label.dancerId}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  label: {
    position: "absolute",
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
    borderRadius: 14,
    backgroundColor: "#2F80ED",
    zIndex: 18,
  },
  highlighted: {
    borderColor: "#F1C66D",
    borderWidth: 3,
  },
  text: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
  },
});
