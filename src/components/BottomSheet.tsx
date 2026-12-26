/**
 * 底部卡片（设计稿第七节"新组件 BottomSheet"）：填人数、改人数、改舞者名、改队形共用。
 *
 * - 卡片从底部升上来、收起时原路退回；蒙层只淡入淡出，不跟着卡片一起滑。
 * - 点蒙层 = 取消（不保存）。
 * - 随键盘抬起；iPad 上最宽 480 居中；底部留出 Home 条高度。
 * - 卡片里要二次确认时，由使用方在卡片内部切换内容，不另弹系统框（见 src/utils/confirm.ts）。
 */
import type { ReactNode } from "react";
import { StyleSheet, Text } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../constants/theme";
import { tx } from "../i18n/tx";
import SheetSurface from "./motion/SheetSurface";
import Button, { ButtonRow } from "./ui/Button";

export interface BottomSheetProps {
  visible: boolean;
  title: string;
  /** 点蒙层、安卓返回键：等同取消。 */
  onCancel: () => void;
  /** false：点蒙层不关（误点会丢掉用户刚等来的东西时用，例如等完识别问人数）。 */
  dismissOnBackdrop?: boolean;
  /** 收起动画走完、卡片已经不在屏幕上时调用（接着要让用户在后面的页面上操作时用）。 */
  onClosed?: () => void;
  children: ReactNode;
}

export default function BottomSheet({ visible, title, onCancel, dismissOnBackdrop = true, onClosed, children }: BottomSheetProps) {
  return (
    <SheetSurface visible={visible} backdropLabel={tx("关闭")} onRequestClose={onCancel} dismissOnBackdrop={dismissOnBackdrop} onClosed={onClosed}>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {children}
    </SheetSurface>
  );
}

/** 卡片底部的一对按钮：左取消、右执行。 */
export function SheetActions({ cancelText, cancelLabel, confirmText, confirmLabel, onCancel, onConfirm, confirmDisabled = false, destructive = false, busy = false }: {
  cancelText: string;
  cancelLabel?: string;
  confirmText: string;
  /** 读屏念的文字，默认同 confirmText。 */
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmDisabled?: boolean;
  destructive?: boolean;
  busy?: boolean;
}) {
  return (
    <ButtonRow style={styles.actions}>
      <Button grow label={cancelText} accessibilityLabel={cancelLabel} onPress={onCancel} />
      <Button grow label={confirmText} accessibilityLabel={confirmLabel} variant={destructive ? "destructive" : "primary"} disabled={confirmDisabled} busy={busy} onPress={onConfirm} />
    </ButtonRow>
  );
}

export const sheetStyles = StyleSheet.create({
  body: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.body, lineHeight: 21 },
  note: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  warning: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.label, lineHeight: 19 },
  error: { color: STUDIO_COLORS.error, fontSize: STUDIO_TYPE.label, lineHeight: 19 },
  /** minWidth 0：窄屏上网页的输入框默认有最小宽度，会把旁边的按钮挤出去。 */
  input: {
    minHeight: STUDIO_TOUCH.min, minWidth: 0, paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control,
    borderWidth: 1, borderColor: STUDIO_COLORS.outline, backgroundColor: STUDIO_COLORS.raised,
    color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.subheading,
  },
});

const styles = StyleSheet.create({
  title: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.heading, fontWeight: STUDIO_WEIGHT.strong },
  actions: { marginTop: STUDIO_SPACE.xs },
});
