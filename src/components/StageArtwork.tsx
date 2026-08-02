import { StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS } from "../constants/theme";

interface StageArtworkProps {
  compact?: boolean;
  active?: boolean;
}

const MARKERS = [
  { left: "17%", top: "24%", label: "1" },
  { left: "42%", top: "15%", label: "2" },
  { left: "68%", top: "24%", label: "3" },
  { left: "29%", top: "58%", label: "4" },
  { left: "57%", top: "61%", label: "5" },
  { left: "43%", top: "40%", label: "6" },
] as const;

export default function StageArtwork({
  compact = false,
  active = true,
}: StageArtworkProps) {
  return (
    <View
      pointerEvents="none"
      style={[styles.stage, compact && styles.stageCompact]}
    >
      <View style={styles.lightPool} />
      <View style={[styles.depthLine, styles.depthLineBack]} />
      <View style={[styles.depthLine, styles.depthLineMiddle]} />
      <View style={[styles.perspectiveLine, styles.perspectiveLeft]} />
      <View style={[styles.perspectiveLine, styles.perspectiveRight]} />
      <View style={[styles.trajectory, styles.trajectoryOne]} />
      <View style={[styles.trajectory, styles.trajectoryTwo]} />
      {MARKERS.map((marker, index) => (
        <View
          key={marker.label}
          style={[
            styles.markerHalo,
            compact && styles.markerHaloCompact,
            { left: marker.left, top: marker.top },
            active && index < 3 && styles.markerHaloActive,
          ]}
        >
          <View style={[styles.marker, compact && styles.markerCompact]}>
            <Text
              style={[styles.markerLabel, compact && styles.markerLabelCompact]}
            >
              {marker.label}
            </Text>
          </View>
        </View>
      ))}
      <View style={styles.frontLine} />
      {!compact && <Text style={styles.frontLabel}>舞台前方</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    height: 210,
    overflow: "hidden",
    borderRadius: 22,
    backgroundColor: "#0D0E15",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  stageCompact: {
    height: 112,
    borderRadius: 17,
  },
  lightPool: {
    position: "absolute",
    width: 220,
    height: 220,
    top: -115,
    left: "20%",
    borderRadius: 110,
    backgroundColor: "rgba(136,120,255,0.08)",
  },
  depthLine: {
    position: "absolute",
    left: "9%",
    right: "9%",
    height: 1,
    backgroundColor: STUDIO_COLORS.hairline,
  },
  depthLineBack: { top: "31%" },
  depthLineMiddle: { top: "59%" },
  perspectiveLine: {
    position: "absolute",
    top: -10,
    bottom: 17,
    width: 1,
    backgroundColor: STUDIO_COLORS.hairline,
  },
  perspectiveLeft: {
    left: "30%",
    transform: [{ rotate: "9deg" }],
  },
  perspectiveRight: {
    right: "30%",
    transform: [{ rotate: "-9deg" }],
  },
  trajectory: {
    position: "absolute",
    height: 1,
    borderRadius: 1,
    backgroundColor: "rgba(136,120,255,0.42)",
  },
  trajectoryOne: {
    width: "24%",
    left: "24%",
    top: "48%",
    transform: [{ rotate: "-16deg" }],
  },
  trajectoryTwo: {
    width: "21%",
    right: "20%",
    top: "50%",
    transform: [{ rotate: "19deg" }],
  },
  markerHalo: {
    position: "absolute",
    width: 34,
    height: 34,
    marginLeft: -17,
    marginTop: -17,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(136,120,255,0.10)",
  },
  markerHaloActive: {
    backgroundColor: STUDIO_COLORS.accentGlow,
  },
  markerHaloCompact: {
    width: 25,
    height: 25,
    marginLeft: -12.5,
    marginTop: -12.5,
    borderRadius: 13,
  },
  marker: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.accent,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.52)",
  },
  markerCompact: {
    width: 16,
    height: 16,
    borderRadius: 8,
  },
  markerLabel: {
    color: STUDIO_COLORS.text,
    fontSize: 9,
    fontWeight: "900",
  },
  markerLabelCompact: {
    fontSize: 7,
  },
  frontLine: {
    position: "absolute",
    left: "20%",
    right: "20%",
    bottom: 17,
    height: 2,
    borderRadius: 2,
    backgroundColor: "rgba(247,245,240,0.42)",
  },
  frontLabel: {
    position: "absolute",
    bottom: 2,
    width: "100%",
    color: "rgba(247,245,240,0.42)",
    fontSize: 8,
    fontWeight: "700",
    textAlign: "center",
  },
});
