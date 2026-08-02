import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { STUDIO_COLORS } from "../constants/theme";
import { useTranslation } from "../i18n/LanguageContext";

interface HeaderProps {
  title?: string;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onSave?: () => void;
  saveStatus?: "idle" | "saving" | "saved" | "error";
}

export default function Header({
  title,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onSave,
  saveStatus = "idle",
}: HeaderProps) {
  const { t } = useTranslation();
  const isSaving = saveStatus === "saving";

  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="返回"
        style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        onPress={() => router.back()}
      >
        <Feather name="chevron-left" size={25} color={STUDIO_COLORS.text} />
      </Pressable>

      <Text style={styles.title} numberOfLines={1}>
        {title || t("editor", "studio_title")}
      </Text>

      <View style={styles.headerActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="撤销"
          style={({ pressed }) => [
            styles.iconButton,
            !canUndo && styles.iconButtonDisabled,
            pressed && styles.pressed,
          ]}
          onPress={onUndo}
          disabled={!canUndo}
        >
          <Feather name="rotate-ccw" size={18} color={STUDIO_COLORS.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重做"
          style={({ pressed }) => [
            styles.iconButton,
            !canRedo && styles.iconButtonDisabled,
            pressed && styles.pressed,
          ]}
          onPress={onRedo}
          disabled={!canRedo}
        >
          <Feather name="rotate-cw" size={18} color={STUDIO_COLORS.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={saveStatus === "saved" ? "项目已保存" : "保存项目"}
          style={({ pressed }) => [styles.saveButton, pressed && styles.pressed]}
          onPress={onSave}
          disabled={!onSave || isSaving}
        >
          {isSaving ? (
            <ActivityIndicator size="small" color={STUDIO_COLORS.text} />
          ) : (
            <Feather
              name={saveStatus === "saved" ? "check" : "save"}
              size={16}
              color={STUDIO_COLORS.text}
            />
          )}
          <Text style={styles.saveText}>
            {isSaving ? "保存中" : saveStatus === "saved" ? "已保存" : "保存"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    backgroundColor: STUDIO_COLORS.background,
  },
  title: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 7,
    color: STUDIO_COLORS.text,
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.25,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
  },
  iconButtonDisabled: {
    opacity: 0.28,
  },
  saveButton: {
    minWidth: 66,
    height: 42,
    marginLeft: 3,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 14,
    backgroundColor: STUDIO_COLORS.accent,
  },
  saveText: {
    color: STUDIO_COLORS.text,
    fontSize: 11,
    fontWeight: "800",
  },
  pressed: {
    opacity: 0.8,
    transform: [{ scale: 0.98 }],
  },
});
