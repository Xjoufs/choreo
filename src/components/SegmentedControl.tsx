import { LinearGradient } from "expo-linear-gradient";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { Segment } from "../types";
import { INK, LINE, TEAL, TEAL_DARK } from "../constants/theme";

export default function SegmentedControl({
  value,
  onChange
}: {
  value: Segment;
  onChange: (segment: Segment) => void;
}) {
  const segments: Segment[] = ["Video", "Stage", "Sync"];
  return (
    <View style={styles.segmented}>
      {segments.map((segment) => {
        const active = segment === value;
        return (
          <Pressable key={segment} style={styles.segmentItem} onPress={() => onChange(segment)}>
            {active ? (
              <LinearGradient colors={[TEAL_DARK, TEAL]} style={styles.segmentActive}>
                <Text style={styles.segmentActiveText}>{segment}</Text>
              </LinearGradient>
            ) : (
              <Text style={styles.segmentText}>{segment}</Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  segmented: {
    flex: 1,
    height: 48,
    flexDirection: "row",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#fafafa"
  },
  segmentItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center"
  },
  segmentActive: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center"
  },
  segmentText: {
    color: INK,
    fontSize: 16,
    fontWeight: "500"
  },
  segmentActiveText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "700"
  }
});
