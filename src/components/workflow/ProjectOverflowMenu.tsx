import { Feather } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import type { ProjectFileActions } from "../../hooks/useProjectFileActions";

interface ProjectOverflowMenuProps {
  actions: ProjectFileActions;
}

export default function ProjectOverflowMenu({
  actions,
}: ProjectOverflowMenuProps) {
  const [expanded, setExpanded] = useState(false);

  const runAction = async (action: () => Promise<unknown>) => {
    setExpanded(false);
    await action();
  };

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="项目菜单"
        accessibilityState={{ expanded }}
        style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}
        onPress={() => setExpanded((value) => !value)}
      >
        <Feather name="more-horizontal" size={22} color={STUDIO_COLORS.text} />
      </Pressable>

      {expanded ? (
        <View style={styles.menu} accessibilityRole="menu">
          <Text style={styles.menuNote} accessibilityRole="text">
            {actions.saveStatus === "error" ? "未能自动保存，请重试" : "项目会自动保存在本机"}
          </Text>
          {actions.saveStatus === "error" ? (
            <MenuAction
              icon="save"
              label="重试保存"
              onPress={() => void runAction(actions.save)}
            />
          ) : null}
          <MenuAction
            icon="upload"
            label="分享项目副本（.dance）"
            onPress={() => void runAction(actions.exportProject)}
          />
          <MenuAction
            icon="download"
            label="打开 .dance 副本"
            onPress={() => void runAction(actions.importProject)}
          />
        </View>
      ) : null}
    </View>
  );
}

interface MenuActionProps {
  icon: "save" | "upload" | "download";
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

function MenuAction({ icon, label, onPress, disabled = false }: MenuActionProps) {
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.menuItem,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
      onPress={onPress}
    >
      <Feather name={icon} size={18} color={STUDIO_COLORS.text} />
      <Text style={styles.menuText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "relative",
    zIndex: 20,
  },
  trigger: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  menu: {
    position: "absolute",
    top: 48,
    right: 0,
    width: 220,
    padding: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.raised,
  },
  menuItem: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
  },
  menuNote: {
    color: STUDIO_COLORS.muted,
    fontSize: 12,
    paddingHorizontal: STUDIO_SPACE.sm,
    paddingVertical: STUDIO_SPACE.xs,
  },
  menuText: {
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.72,
  },
  disabled: {
    opacity: 0.4,
  },
});
