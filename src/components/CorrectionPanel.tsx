/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { EditMode } from "../types";
import type { Dancer } from "../types/choreography";
import { INK, LINE, MUTED, RED, TEAL, TEAL_DARK } from "../constants/theme";
import ToggleChip from "./ToggleChip";
import { useTranslation } from "../i18n/LanguageContext";

export default function CorrectionPanel({
  dancer,
  isConfirmed,
  visible,
  solo,
  pathStrength,
  editMode,
  onVisibleChange,
  onSoloChange,
  onStrengthChange,
  onConfirm
}: {
  dancer: Dancer;
  isConfirmed: boolean;
  visible: boolean;
  solo: boolean;
  pathStrength: number;
  editMode: EditMode;
  onVisibleChange: () => void;
  onSoloChange: () => void;
  onStrengthChange: (strength: number) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();

  return (
    <View style={styles.correctionPanel}>
      {/* T-047D: Panel hint */}
      <Text style={styles.panelHint}>{t("editor", "edit_mode_guide_Select")}</Text>
      {/* T-047D: Mode hint */}
      <Text style={styles.modeHint}>
        {editMode === "Select" ? "当前为选择模式：点击舞者编号进行选择" : `当前模式：${editMode}`}
      </Text>

      <View style={styles.correctionTop}>
        <View style={styles.selectedMeta}>
          <View style={styles.selectedBadge}>
            <Text style={styles.selectedBadgeText}>{dancer.id}</Text>
          </View>
          {/* T-047D: dancer_prefix + id + 号 */}
          <Text style={styles.selectedLabel}>
            {t("editor", "dancer_prefix")}{dancer.id}号
          </Text>
          <View style={[styles.statusChip, isConfirmed && styles.statusChipConfirmed]}>
            <Text style={[styles.statusChipText, isConfirmed && styles.statusChipConfirmedText]}>
              {isConfirmed ? t("editor", "confirmed") : t("editor", "corrected_svg")}
            </Text>
          </View>
        </View>
        <Text style={styles.modeLabel}>{editMode}</Text>
      </View>

      <View style={styles.correctionBody}>
        <View style={styles.visibilityGroup}>
          <ToggleChip icon="eye" label={t("editor", "visibility")} active={visible} onPress={onVisibleChange} />
          <ToggleChip icon="user" label={t("editor", "solo")} active={solo} onPress={onSoloChange} />
        </View>

        <View style={styles.strengthBlock}>
          <Text style={styles.strengthLabel}>{t("editor", "path_strength")}</Text>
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
          <Text style={styles.confirmText}>{isConfirmed ? t("editor", "done") : t("editor", "confirm_action")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  correctionPanel: {
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 16,
    backgroundColor: "#ffffff"
  },
  panelHint: {
    color: MUTED,
    fontSize: 13,
    fontWeight: "600",
    marginBottom: 4,
    textAlign: "center",
  },
  modeHint: {
    color: MUTED,
    fontSize: 12,
    fontWeight: "500",
    marginBottom: 10,
    textAlign: "center",
    fontStyle: "italic",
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
    gap: 16
  },
  visibilityGroup: {
    flexDirection: "row",
    gap: 8
  },
  strengthBlock: {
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
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 14,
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
