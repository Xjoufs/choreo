/**
 * 底部卡片（设计稿第七节"新组件 BottomSheet"）：填人数、改人数、改舞者名共用。
 *
 * - 点蒙层 = 取消（不保存）。
 * - 随键盘抬起；iPad 上最宽 480 居中；底部留出 Home 条高度。
 * - 卡片里要二次确认时，由使用方在卡片内部切换内容，不另弹系统框（见 src/utils/confirm.ts）。
 */
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE } from "../constants/theme";
import { tx } from "../i18n/tx";

export interface BottomSheetProps {
  visible: boolean;
  title: string;
  /** 点蒙层、安卓返回键：等同取消。 */
  onCancel: () => void;
  children: ReactNode;
}

export default function BottomSheet({ visible, title, onCancel, children }: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  if (!visible) return null;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onCancel}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.fill}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("关闭")} style={styles.backdrop} onPress={onCancel} />
        <View accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, STUDIO_SPACE.xs) + STUDIO_SPACE.md }]}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** 卡片底部的一对按钮：左取消、右执行。 */
export function SheetActions({ cancelText, confirmText, confirmLabel, onCancel, onConfirm, confirmDisabled = false, destructive = false }: {
  cancelText: string;
  confirmText: string;
  /** 读屏念的文字，默认同 confirmText。 */
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmDisabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityLabel={cancelText} onPress={onCancel}
        style={({ pressed }) => [styles.button, styles.secondary, pressed && styles.pressed]}>
        <Text numberOfLines={1} style={styles.secondaryText}>{cancelText}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={confirmLabel ?? confirmText} accessibilityState={{ disabled: confirmDisabled }}
        disabled={confirmDisabled} onPress={onConfirm}
        style={({ pressed }) => [styles.button, destructive ? styles.destructive : styles.primary, confirmDisabled && styles.disabled, pressed && styles.pressed]}>
        <Text numberOfLines={1} style={styles.primaryText}>{confirmText}</Text>
      </Pressable>
    </View>
  );
}

export const sheetStyles = StyleSheet.create({
  body: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.body, lineHeight: 21 },
  note: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  warning: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.label, lineHeight: 19 },
  error: { color: STUDIO_COLORS.error, fontSize: STUDIO_TYPE.label, lineHeight: 19 },
  input: {
    minHeight: STUDIO_TOUCH.min, paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1, borderColor: STUDIO_COLORS.accentLine, backgroundColor: STUDIO_COLORS.raised,
    color: STUDIO_COLORS.text, fontSize: 17,
  },
});

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "flex-end" },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: {
    width: "100%", maxWidth: 480, alignSelf: "center", gap: STUDIO_SPACE.sm,
    paddingTop: STUDIO_SPACE.lg, paddingHorizontal: STUDIO_SPACE.lg,
    borderTopLeftRadius: STUDIO_RADIUS.card, borderTopRightRadius: STUDIO_RADIUS.card,
    backgroundColor: STUDIO_COLORS.surface,
  },
  title: { color: STUDIO_COLORS.text, fontSize: 18, fontWeight: "800" },
  actions: { flexDirection: "row", gap: STUDIO_SPACE.xs, marginTop: STUDIO_SPACE.xs },
  button: { flex: 1, minHeight: STUDIO_TOUCH.min, alignItems: "center", justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control },
  secondary: { backgroundColor: STUDIO_COLORS.raised },
  primary: { backgroundColor: STUDIO_COLORS.accentFill },
  destructive: { backgroundColor: STUDIO_COLORS.error },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.75 },
  secondaryText: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: "700" },
  primaryText: { color: STUDIO_COLORS.onAccent, fontSize: STUDIO_TYPE.body, fontWeight: "800" },
});

/** 不能用 SheetActions 组件的地方（例如要直接摆按钮）复用同一套按钮样式。 */
export const sheetButtonStyles = styles;
