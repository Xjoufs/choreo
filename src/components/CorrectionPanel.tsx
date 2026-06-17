import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { CorrectionTool, EditMode } from "../types";
import type { Dancer } from "../types/choreography";
import { INK, LINE, MUTED, RED, TEAL, TEAL_DARK } from "../constants/theme";
import ToggleChip from "./ToggleChip";

export default function CorrectionPanel({
  dancer,
  isConfirmed,
  visible,
  solo,
  correctionTool,
  pathStrength,
  editMode,
  onVisibleChange,
  onSoloChange,
  onToolChange,
  onStrengthChange,
  onConfirm
}: {
  dancer: Dancer;
  isConfirmed: boolean;
  visible: boolean;
  solo: boolean;
  correctionTool: CorrectionTool;
  pathStrength: number;
  editMode: EditMode;
  onVisibleChange: () => void;
  onSoloChange: () => void;
  onToolChange: (tool: CorrectionTool) => void;
  onStrengthChange: (strength: number) => void;
  onConfirm: () => void;
}) {
  return (
    <View style={styles.correctionPanel}>
      <View style={styles.correctionTop}>
        <View style={styles.selectedMeta}>
          <View style={styles.selectedBadge}>
            <Text style={styles.selectedBadgeText}>{dancer.id}</Text>
          </View>
          <Text style={styles.selectedLabel}>{dancer.label}</Text>
          <View style={[styles.statusChip, isConfirmed && styles.statusChipConfirmed]}>
            <Text style={[styles.statusChipText, isConfirmed && styles.statusChipConfirmedText]}>
              {isConfirmed ? "Confirmed" : "Corrected"}
            </Text>
          </View>
        </View>
        <Text style={styles.modeLabel}>{editMode}</Text>
      </View>

      <View style={styles.correctionBody}>
        <View style={styles.visibilityGroup}>
          <ToggleChip icon="eye" label="Visibility" active={visible} onPress={onVisibleChange} />
          <ToggleChip icon="user" label="Solo" active={solo} onPress={onSoloChange} />
        </View>

        <View style={styles.correctToolGroup}>
          {(["Correct", "Erase", "Smooth"] as CorrectionTool[]).map((tool) => (
            <Pressable
              key={tool}
              style={[styles.correctTool, correctionTool === tool && styles.correctToolActive]}
              onPress={() => onToolChange(tool)}
            >
              <Feather
                name={tool === "Correct" ? "edit-3" : tool === "Erase" ? "delete" : "git-merge"}
                size={24}
                color={correctionTool === tool ? "#ffffff" : INK}
              />
              <Text style={[styles.correctToolText, correctionTool === tool && styles.correctToolTextActive]}>
                {tool}
              </Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.strengthBlock}>
          <Text style={styles.strengthLabel}>Path Strength</Text>
          <Text style={styles.strengthValue}>{pathStrength}%</Text>
          <View style={styles.strengthTrack}>
            <Pressable style={[styles.strengthFill, { width: `${pathStrength}%` }]} onPress={() => onStrengthChange(55)} />
            <Pressable
              style={[styles.strengthKnob, { left: `${Math.min(pathStrength, 92)}%` }]}
              onPress={() => onStrengthChange(pathStrength >= 80 ? 60 : 80)}
            />
          </View>
        </View>

        <Pressable style={[styles.confirmButton, isConfirmed && styles.confirmButtonDone]} onPress={onConfirm}>
          <Feather name="check" size={34} color="#ffffff" />
          <Text style={styles.confirmText}>{isConfirmed ? "Done" : "Confirm"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  correctionPanel: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 16,
    backgroundColor: "#ffffff"
  },
  correctionTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12
  },
  selectedMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  selectedBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: RED,
    borderWidth: 2,
    borderColor: "#ffd5d3"
  },
  selectedBadgeText: {
    color: "#ffffff",
    fontSize: 18,
    fontWeight: "800"
  },
  selectedLabel: {
    color: INK,
    fontSize: 18,
    fontWeight: "800"
  },
  statusChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: "#ffe2e2"
  },
  statusChipConfirmed: {
    backgroundColor: "#dff2ef"
  },
  statusChipText: {
    color: RED,
    fontSize: 13,
    fontWeight: "700"
  },
  statusChipConfirmedText: {
    color: TEAL_DARK
  },
  modeLabel: {
    color: MUTED,
    fontSize: 13,
    fontWeight: "800"
  },
  correctionBody: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 12
  },
  visibilityGroup: {
    width: 120,
    gap: 8
  },
  correctToolGroup: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#ffffff"
  },
  correctTool: {
    width: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderRightWidth: 1,
    borderRightColor: "#eceff0"
  },
  correctToolActive: {
    backgroundColor: TEAL
  },
  correctToolText: {
    color: INK,
    fontSize: 12,
    fontWeight: "700"
  },
  correctToolTextActive: {
    color: "#ffffff"
  },
  strengthBlock: {
    flex: 1,
    minWidth: 112,
    justifyContent: "center",
    paddingLeft: 2
  },
  strengthLabel: {
    color: MUTED,
    fontSize: 13,
    fontWeight: "700"
  },
  strengthValue: {
    color: TEAL_DARK,
    fontSize: 15,
    fontWeight: "800",
    marginTop: 3,
    marginBottom: 10
  },
  strengthTrack: {
    height: 5,
    borderRadius: 5,
    backgroundColor: "#dfe5e6",
    position: "relative"
  },
  strengthFill: {
    height: 5,
    borderRadius: 5,
    backgroundColor: TEAL
  },
  strengthKnob: {
    position: "absolute",
    top: -9,
    width: 23,
    height: 23,
    marginLeft: -10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#cfd6d8",
    backgroundColor: "#ffffff"
  },
  confirmButton: {
    width: 92,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: TEAL
  },
  confirmButtonDone: {
    backgroundColor: "#334047"
  },
  confirmText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "800"
  }
});
