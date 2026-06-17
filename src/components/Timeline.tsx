import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { AMBER, INK, LINE, MUTED, TEAL_DARK } from "../constants/theme";

export default function Timeline({
  beatMarkers,
  waveform,
  beat,
  onBeatChange
}: {
  /** Beat markers from context (replaces direct mock import). */
  beatMarkers: number[];
  /** Waveform data from context (replaces direct mock import). */
  waveform: number[];
  beat: number;
  onBeatChange: (beat: number) => void;
}) {
  const beatIndex = beatMarkers.indexOf(beat);
  const markerLeft = beatIndex >= 0 ? 23 + beatIndex * 18 : 59;

  return (
    <View style={styles.timeline}>
      <View style={styles.timeReadout}>
        <Text style={styles.timePrimary}>00:12.80</Text>
        <Text style={styles.timeSecondary}>Beat {beat}</Text>
      </View>
      <View style={styles.timelineTrack}>
        <View style={styles.beatNumbers}>
          {beatMarkers.map((marker) => (
            <Pressable key={marker} style={styles.beatMarker} onPress={() => onBeatChange(marker)}>
              <Text style={[styles.beatNumber, marker === beat && styles.beatNumberActive]}>{marker}</Text>
              <View style={[styles.beatTick, marker === beat && styles.beatTickActive]} />
            </Pressable>
          ))}
        </View>
        <View style={styles.waveRow}>
          <Pressable style={styles.timelineArrow}>
            <Feather name="chevron-left" size={28} color={INK} />
          </Pressable>
          <View style={styles.waveform}>
            {waveform.map((height, index) => (
              <View key={`${height}-${index}`} style={[styles.waveBar, { height }]} />
            ))}
            <View style={[styles.playhead, { left: `${markerLeft}%` }]} />
          </View>
          <Pressable style={styles.timelineArrow}>
            <Feather name="chevron-right" size={28} color={INK} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  timeline: {
    minHeight: 138,
    flexDirection: "row",
    paddingHorizontal: 18,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#e4e7e8",
    backgroundColor: "#ffffff"
  },
  timeReadout: {
    width: 78,
    paddingTop: 18,
    borderRightWidth: 1,
    borderRightColor: "#e4e7e8"
  },
  timePrimary: {
    color: TEAL_DARK,
    fontSize: 18,
    fontWeight: "800"
  },
  timeSecondary: {
    color: INK,
    fontSize: 14,
    marginTop: 5
  },
  timelineTrack: {
    flex: 1,
    paddingLeft: 12,
    paddingTop: 16
  },
  beatNumbers: {
    height: 42,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 4
  },
  beatMarker: {
    width: 44,
    alignItems: "center"
  },
  beatNumber: {
    color: "#565f65",
    fontSize: 15,
    fontWeight: "600"
  },
  beatNumberActive: {
    color: INK
  },
  beatTick: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AMBER,
    marginTop: 10
  },
  beatTickActive: {
    width: 11,
    height: 11,
    borderRadius: 2,
    transform: [{ rotate: "45deg" }]
  },
  waveRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  timelineArrow: {
    width: 42,
    height: 42,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff"
  },
  waveform: {
    flex: 1,
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 8,
    paddingHorizontal: 5,
    backgroundColor: "#eef4f3",
    overflow: "hidden",
    position: "relative"
  },
  waveBar: {
    width: 4,
    borderRadius: 4,
    backgroundColor: "#9aa8a8",
    opacity: 0.66
  },
  playhead: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 3,
    borderRadius: 3,
    backgroundColor: TEAL_DARK
  }
});
