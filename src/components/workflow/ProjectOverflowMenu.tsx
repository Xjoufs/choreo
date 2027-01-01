import { Feather } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Dimensions, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import type { ProjectFileActions } from "../../hooks/useProjectFileActions";
import { tx } from "../../i18n/tx";

interface ProjectOverflowMenuProps {
  actions: ProjectFileActions;
  /** 点下分享时记住本次页面，菜单收起前离开再回来也不补弹面板。 */
  shareSession?: { readonly current: number };
  /** 「换成新的」时换下来的那一份有几个队形；0 = 没有，不出这一项。 */
  replacedCount?: number;
  onBringBackReplaced?: () => void;
}

export default function ProjectOverflowMenu({
  actions, shareSession, replacedCount = 0, onBringBackReplaced,
}: ProjectOverflowMenuProps) {
  const [expanded, setExpanded] = useState(false);
  // 菜单画在自己的一层（Modal）里：点菜单以外的任何地方都只是关菜单，下面的按钮不会被点到。
  // 位置按「…」按钮在窗口里的位置算，贴在它的右下方。
  // RN 0.88 新架构和网页上 ref 都有 getBoundingClientRect（相对窗口）；老的 measureInWindow 留作后备。
  const trigger = useRef<any>(null);
  const [anchor, setAnchor] = useState({ top: 56, right: 16 });
  // 分享 / 打开文件进行中：菜单已经收起，"…"按钮本身转圈并且不能再点（设计稿 L-05、R-25）。
  const [busy, setBusy] = useState(false);
  // 菜单开着时转屏或分屏改了窗口大小：位置已经不对了，直接收起（设计稿 L-05）。
  useEffect(() => {
    const subscription = Dimensions.addEventListener?.("change", () => setExpanded(false));
    return () => subscription?.remove?.();
  }, []);
  const toggle = () => {
    if (expanded) { setExpanded(false); return; }
    const place = (x: number, y: number, width: number, height: number) => {
      if ([x, y, width, height].every(Number.isFinite) && width > 0) setAnchor({ top: y + height + 4, right: Math.max(8, windowWidth() - (x + width)) });
    };
    const rect = trigger.current?.getBoundingClientRect?.();
    if (rect) place(rect.left ?? rect.x, rect.top ?? rect.y, rect.width, rect.height);
    else trigger.current?.measureInWindow?.(place);
    setExpanded(true);
  };

  const runAction = async (action: () => Promise<unknown>) => {
    setExpanded(false);
    setBusy(true);
    try {
      // iOS 上这一层还在收起时弹不出系统的分享面板 / 文件选择器：等它收完。
      if (Platform.OS === "ios") await new Promise((resolve) => setTimeout(resolve, 350));
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.container}>
      <Pressable
        ref={trigger}
        accessibilityRole="button"
        accessibilityLabel={tx("项目菜单")}
        accessibilityState={{ expanded, busy, disabled: busy }}
        disabled={busy}
        style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}
        onPress={toggle}
      >
        {busy ? <ActivityIndicator color={STUDIO_COLORS.text} /> : <Feather name="more-horizontal" size={22} color={STUDIO_COLORS.text} />}
      </Pressable>

      {expanded ? (
        <Modal visible transparent animationType="none" onRequestClose={() => setExpanded(false)}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("关闭项目菜单")} style={styles.backdrop} onPress={() => setExpanded(false)} />
        <View style={[styles.menu, anchor]} accessibilityRole="menu">
          <Text style={styles.menuNote} accessibilityRole="text">
            {actions.saveConflict ? tx("本页修改未保存") : actions.saveStatus === "error" ? tx("未能自动保存，请重试") : tx("项目会自动保存在本机")}
          </Text>
          {actions.saveStatus === "error" ? (
            <MenuAction
              icon="save"
              label={actions.saveConflict ? tx("另存为新作品") : tx("重试保存")}
              onPress={() => void runAction(actions.saveConflict ? actions.saveAsCopy : actions.save)}
            />
          ) : null}
          {replacedCount > 0 && onBringBackReplaced ? (
            <MenuAction
              icon="rotate-ccw"
              label={tx("换回之前的 {0} 个队形", replacedCount)}
              onPress={() => { setExpanded(false); onBringBackReplaced(); }}
            />
          ) : null}
          <MenuAction
            icon="upload"
            label={tx("分享项目副本（.dance）")}
            onPress={() => {
              const session = shareSession?.current;
              void runAction(() => actions.exportProject(() => session === shareSession?.current));
            }}
          />
          <MenuAction
            icon="download"
            label={tx("打开 .dance 副本")}
            onPress={() => void runAction(actions.importProject)}
          />
        </View>
        </Modal>
      ) : null}
    </View>
  );
}

function windowWidth(): number {
  return Dimensions.get("window").width;
}

interface MenuActionProps {
  icon: "save" | "upload" | "download" | "rotate-ccw";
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
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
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
