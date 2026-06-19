import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { EditMode } from "../types";
import { INK, TEAL, TEAL_DARK } from "../constants/theme";
import { useTranslation } from "../i18n/LanguageContext";

const MODE_T_KEY: Record<EditMode, string> = {
  Select: "edit_mode_select",
  Move: "edit_mode_move",
  "Add Point": "edit_mode_add_point",
  "Delete Point": "edit_mode_delete_point",
  Split: "edit_mode_split",
};

export default function BottomToolbar({
  value,
  onChange
}: {
  value: EditMode;
  onChange: (mode: EditMode) => void;
}) {
  const { t } = useTranslation();

  const modes: Array<{ mode: EditMode; icon: keyof typeof Feather.glyphMap }> = [
    { mode: "Select", icon: "maximize" },
    { mode: "Move", icon: "move" },
    { mode: "Add Point", icon: "plus-circle" },
    { mode: "Delete Point", icon: "minus-circle" },
    { mode: "Split", icon: "scissors" }
  ];

  return (
    <View style={styles.bottomToolbar}>
      {modes.map(({ mode, icon }) => {
        const active = value === mode;
        return (
          <Pressable key={mode} style={styles.bottomTool} onPress={() => onChange(mode)}>
            <Feather name={icon} size={28} color={active ? TEAL : INK} />
            <Text style={[styles.bottomToolText, active && styles.bottomToolTextActive]}>
              {t("editor", MODE_T_KEY[mode])}
            </Text>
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
