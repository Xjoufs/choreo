import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { LINE, MUTED, TEAL, TEAL_DARK } from "../constants/theme";

export default function ToggleChip({
  icon,
  label,
  active,
  onPress
}: {
  icon: "eye" | "user";
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={[styles.toggleChip, active && styles.toggleChipActive]} onPress={onPress}>
      <Feather name={icon} size={18} color={active ? TEAL : MUTED} />
      <Text style={[styles.toggleChipText, active && styles.toggleChipTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  toggleChip: {
    height: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    backgroundColor: "#ffffff"
  },
  toggleChipActive: {
    borderColor: "#c8e6e2",
    backgroundColor: "#f3fbfa"
  },
  toggleChipText: {
    color: MUTED,
    fontSize: 13,
    fontWeight: "700"
  },
  toggleChipTextActive: {
    color: TEAL_DARK
  }
});
