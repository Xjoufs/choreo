/**
 * 网页版的 Alert.alert。
 *
 * react-native-web 的 Alert.alert 什么都不做：网页预览里所有确认框都不出现，等着用户回答的流程
 * （点名不够时的提示、删除确认、识别完成的说明……）会一直停在原地。这里只在网页上把 Alert.alert
 * 换成一个应用内的对话框，按钮和回调与原生一致。iPhone / iPad 上这个文件什么都不做。
 */
import { useEffect, useState } from "react";
import { Alert, Modal, Platform, StyleSheet, Text, View, type AlertButton, type AlertOptions } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../constants/theme";
import { tx } from "../i18n/tx";
import PressableScale from "./motion/PressableScale";

interface PendingAlert {
  title: string;
  message?: string;
  buttons: AlertButton[];
  options?: AlertOptions;
}

const queue: PendingAlert[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

if (Platform.OS === "web") {
  Alert.alert = (title, message, buttons, options) => {
    queue.push({ title: title ?? "", message: message ?? undefined, buttons: buttons && buttons.length > 0 ? buttons : [{ text: tx("好") }], options });
    notify();
  };
}

export default function WebAlertHost() {
  const [, refresh] = useState(0);
  useEffect(() => {
    const listener = () => refresh((value) => value + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  if (Platform.OS !== "web") return null;
  const current = queue[0];
  if (!current) return null;
  const close = (button?: AlertButton) => {
    queue.shift();
    notify();
    if (button) button.onPress?.();
    else current.options?.onDismiss?.();
  };
  const cancel = current.buttons.find((button) => button.style === "cancel");
  // 主按钮的样子：说了哪个是首选（isPreferred，iPhone 上是加粗的那个）就只有它，没说就是「不是取消、也不是删除」的那个。
  const preferred = current.buttons.some((button) => button.isPreferred);
  const isPrimary = (button: AlertButton) => preferred ? button.isPreferred === true : button.style !== "cancel" && button.style !== "destructive";
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => close(cancel)}>
      <View style={styles.overlay}>
        <View accessibilityRole="alert" accessibilityViewIsModal accessibilityLabel={current.title} style={styles.dialog}>
          <Text accessibilityRole="header" style={styles.title}>{current.title}</Text>
          {current.message ? <Text style={styles.message}>{current.message}</Text> : null}
          <View style={styles.buttons}>
            {current.buttons.map((button, index) => (
              <PressableScale key={index} accessibilityRole="button" accessibilityLabel={button.text}
                style={[styles.button, isPrimary(button) && styles.primary]}
                onPress={() => close(button)}>
                <Text style={[styles.buttonText, button.style === "destructive" && styles.destructive]}>{button.text}</Text>
              </PressableScale>
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "center", alignItems: "center", padding: STUDIO_SPACE.lg, backgroundColor: "rgba(0,0,0,0.65)" },
  dialog: { width: "100%", maxWidth: 460, padding: STUDIO_SPACE.lg, borderRadius: STUDIO_RADIUS.compact, backgroundColor: STUDIO_COLORS.surface },
  title: { color: STUDIO_COLORS.text, fontSize: 18, fontWeight: "700" },
  message: { color: STUDIO_COLORS.muted, fontSize: 14, lineHeight: 22, marginTop: STUDIO_SPACE.sm },
  buttons: { gap: STUDIO_SPACE.xs, marginTop: STUDIO_SPACE.lg },
  button: { minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: STUDIO_SPACE.md, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  primary: { backgroundColor: STUDIO_COLORS.accentFill },
  buttonText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700" },
  destructive: { color: STUDIO_COLORS.error },
});
