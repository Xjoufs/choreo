import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS } from "../constants/theme";
import { useReducedMotion } from "./motion/useReducedMotion";
import { tx } from "../i18n/tx";

interface StageArtworkProps {
  compact?: boolean;
  active?: boolean;
}

/** Two formations (percent of the stage); the dancers walk between them in a loop. */
const MARKERS = [
  { left: 17, top: 24, nextLeft: 20, nextTop: 58, label: "1" },
  { left: 42, top: 15, nextLeft: 32, nextTop: 44, label: "2" },
  { left: 68, top: 24, nextLeft: 44, nextTop: 30, label: "3" },
  { left: 29, top: 58, nextLeft: 56, nextTop: 44, label: "4" },
  { left: 57, top: 61, nextLeft: 68, nextTop: 58, label: "5" },
  { left: 43, top: 40, nextLeft: 44, nextTop: 64, label: "6" },
] as const;
const useNativeDriver = Platform.OS !== "web";

export default function StageArtwork({
  compact = false,
  active = true,
}: StageArtworkProps) {
  const reduceMotion = useReducedMotion();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const travel = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion || !active) {
      travel.setValue(0);
      return;
    }
    const move = (toValue: number) => Animated.timing(travel, {
      toValue,
      duration: 1400,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver,
    });
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(1600), move(1), Animated.delay(1600), move(0),
    ]));
    loop.start();
    return () => loop.stop();
  }, [active, reduceMotion, travel]);

  return (
    <View
      pointerEvents="none"
      onLayout={(event) => setSize(event.nativeEvent.layout)}
      style={[styles.stage, compact && styles.stageCompact]}
    >
      <View style={styles.lightPool} />
      <View style={[styles.depthLine, styles.depthLineBack]} />
      <View style={[styles.depthLine, styles.depthLineMiddle]} />
      <View style={[styles.perspectiveLine, styles.perspectiveLeft]} />
      <View style={[styles.perspectiveLine, styles.perspectiveRight]} />
      {MARKERS.map((marker, index) => (
        <Animated.View
          key={marker.label}
          style={[
            styles.markerHalo,
            compact && styles.markerHaloCompact,
            { left: `${marker.left}%`, top: `${marker.top}%` },
            active && index < 3 && styles.markerHaloActive,
            {
              transform: [
                { translateX: travel.interpolate({ inputRange: [0, 1], outputRange: [0, (marker.nextLeft - marker.left) / 100 * size.width] }) },
                { translateY: travel.interpolate({ inputRange: [0, 1], outputRange: [0, (marker.nextTop - marker.top) / 100 * size.height] }) },
              ],
            },
          ]}
        >
          <View style={[styles.marker, compact && styles.markerCompact]}>
            <Text
              style={[styles.markerLabel, compact && styles.markerLabelCompact]}
            >
              {marker.label}
            </Text>
          </View>
        </Animated.View>
      ))}
      <View style={styles.frontLine} />
      {!compact && <Text style={styles.frontLabel}>{tx("观众")}</Text>}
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
    width: "90%",
    height: 260,
    top: -150,
    left: "5%",
    borderRadius: 400,
    backgroundColor: "rgba(47,128,237,0.06)",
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
  markerHalo: {
    position: "absolute",
    width: 34,
    height: 34,
    marginLeft: -17,
    marginTop: -17,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.accentSoft,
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
    bottom: 1,
    width: "100%",
    color: "rgba(247,245,240,0.42)",
    fontSize: 12,
    lineHeight: 15,
    fontWeight: "700",
    textAlign: "center",
  },
});
