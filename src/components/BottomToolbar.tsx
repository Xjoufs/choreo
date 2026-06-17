import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { EditMode } from "../types";
import { INK, TEAL, TEAL_DARK } from "../constants/theme";

export default function BottomToolbar({
  value,
  onChange
}: {
  value: EditMode;
  onChange: (mode: EditMode) => void;
}) {
  const modes: Array<{ label: EditMode; icon: keyof typeof Feather.glyphMap }> = [
    { label: "Select", icon: "maximize" },
    { label: "Move", icon: "move" },
    { label: "Add Point", icon: "plus-circle" },
    { label: "Delete Point", icon: "minus-circle" },
    { label: "Split", icon: "scissors" }
  ];

  return (
    <View style={styles.bottomToolbar}>
      {modes.map((mode) => {
        const active = value === mode.label;
        return (
          <Pressable key={mode.label} style={styles.bottomTool} onPress={() => onChange(mode.label)}>
            <Feather name={mode.icon} size={28} color={active ? TEAL : INK} />
            <Text style={[styles.bottomToolText, active && styles.bottomToolTextActive]}>{mode.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bottomToolbar: {
    minHeight: 86,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: "#e4e7e8",
    backgroundColor: "#ffffff"
  },
  bottomTool: {
    width: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: 8
  },
  bottomToolText: {
    color: "#464e54",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center"
  },
  bottomToolTextActive: {
    color: TEAL_DARK
  }
});
