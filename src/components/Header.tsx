import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { INK } from "../constants/theme";
import { useTranslation } from "../i18n/LanguageContext";

interface HeaderProps {
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

export default function Header({
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}: HeaderProps) {
  const { t } = useTranslation();

  const handleBack = () => {
    router.back();
  };

  return (
    <View style={styles.header}>
      <Pressable style={styles.iconButton} onPress={handleBack}>
        <Feather name="chevron-left" size={34} color={INK} />
      </Pressable>
      <View style={styles.titleBlock}>
        <Text style={styles.title}>{t("editor", "studio_title")}</Text>
        <Text style={styles.subtitle}>{t("editor", "subtitle")}</Text>
      </View>
      <View style={styles.headerActions}>
        <Pressable
          style={[styles.iconButton, !canUndo && styles.iconButtonDisabled]}
          onPress={onUndo}
          disabled={!canUndo}
        >
          <Feather name="rotate-ccw" size={25} color={INK} />
        </Pressable>
        <Pressable
          style={[styles.iconButton, !canRedo && styles.iconButtonDisabled]}
          onPress={onRedo}
          disabled={!canRedo}
        >
          <Feather name="rotate-cw" size={25} color={INK} />
        </Pressable>
        <Pressable style={[styles.iconButton, styles.iconButtonHidden]}>
          <Feather name="zoom-in" size={25} color={INK} />
        </Pressable>
        <Pressable
          style={styles.iconButton}
          onPress={() => router.push("/settings")}
        >
          <Feather name="settings" size={22} color={INK} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 82,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingTop: 10,
    backgroundColor: "#ffffff"
  },
  iconButton: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center"
  },
  iconButtonDisabled: {
    opacity: 0.35
  },
  iconButtonHidden: {
    opacity: 0.15,
    display: "none",
  },
  titleBlock: {
    flex: 1,
    paddingLeft: 8
  },
  title: {
    color: INK,
    fontSize: 23,
    fontWeight: "700",
    lineHeight: 28
  },
  subtitle: {
    color: "#454b50",
    fontSize: 16,
    lineHeight: 22,
    marginTop: 2
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  }
});
