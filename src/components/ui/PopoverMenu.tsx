import { Feather } from "@expo/vector-icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dimensions, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_MOTION, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import { tx } from "../../i18n/tx";
import Presence from "../motion/Presence";
import PressableScale from "../motion/PressableScale";
import IconButton from "./IconButton";
import type { IconName } from "./Button";

export interface PopoverItem {
  key: string;
  icon: IconName;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  /** 给了就是开关：右侧显示「开 / 关」，点了不收菜单，能马上看到效果再接着调。 */
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
}

/** iOS 上菜单这一层还在收起时弹不出系统面板（分享、选文件）：等它收完再做。 */
const NATIVE_DISMISS_MS = 350;

/**
 * 「…」按钮和它的菜单。菜单从按钮那一角长出来，点别处、选了一项都原路收回去；
 * 画在自己的一层里，点菜单外面只是关菜单，不会误点下面的按钮。
 */
export default function PopoverMenu({ items, accessibilityLabel, closeLabel, header, busy = false, width = 232 }: {
  items: PopoverItem[];
  accessibilityLabel: string;
  closeLabel?: string;
  /** 菜单最上面一行小字，例如保存状态。 */
  header?: ReactNode;
  busy?: boolean;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [layer, setLayer] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number }>({ top: 56, right: STUDIO_SPACE.md });
  const trigger = useRef<any>(null);
  const pending = useRef<(() => void) | null>(null);
  // 菜单开着时转屏或分屏改了窗口大小：位置已经不对了，直接收起（设计稿 L-05）。
  useEffect(() => {
    const subscription = Dimensions.addEventListener?.("change", () => setOpen(false));
    return () => subscription?.remove?.();
  }, []);
  const show = () => {
    const place = (x: number, y: number, w: number, h: number) => {
      if ([x, y, w, h].every(Number.isFinite) && w > 0) setAnchor({ top: y + h + 4, right: Math.max(STUDIO_SPACE.xs, Dimensions.get("window").width - (x + w)) });
    };
    const rect = trigger.current?.getBoundingClientRect?.();
    if (rect) place(rect.left ?? rect.x, rect.top ?? rect.y, rect.width, rect.height);
    else trigger.current?.measureInWindow?.(place);
    setLayer(true);
    setOpen(true);
  };
  const choose = (item: PopoverItem) => {
    if (item.checked !== undefined) { item.onPress(); return; }
    pending.current = item.onPress;
    setOpen(false);
  };
  const exited = () => {
    setLayer(false);
    const action = pending.current;
    pending.current = null;
    if (!action) return;
    if (Platform.OS === "ios") setTimeout(action, NATIVE_DISMISS_MS - STUDIO_MOTION.fast);
    else action();
  };
  return (
    <View ref={trigger} collapsable={false}>
      <IconButton icon="more-horizontal" accessibilityLabel={accessibilityLabel} expanded={open} busy={busy} onPress={open ? () => setOpen(false) : show} />
      {layer ? (
        <Modal visible transparent animationType="none" onRequestClose={() => setOpen(false)}>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel ?? tx("关闭菜单")} style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <Presence visible={open} from="scale" origin="top right" enterMs={STUDIO_MOTION.fast} exitMs={STUDIO_MOTION.press} onExited={exited} style={[styles.menu, anchor, { width }]}>
            <View accessibilityRole="menu">
              {typeof header === "string" ? <Text style={styles.header}>{header}</Text> : header}
              {items.map((item) => {
                const color = item.destructive ? STUDIO_COLORS.error : STUDIO_COLORS.text;
                return (
                  <PressableScale key={item.key} pressedScale={0.985} disabled={item.disabled} onPress={() => choose(item)}
                    accessibilityRole={item.checked === undefined ? "menuitem" : "switch"} accessibilityLabel={item.accessibilityLabel ?? item.label}
                    accessibilityState={{ disabled: item.disabled ?? false, ...(item.checked === undefined ? {} : { checked: item.checked }) }}
                    style={[styles.item, item.disabled && styles.disabled]}>
                    <Feather name={item.icon} size={18} color={item.checked ? STUDIO_COLORS.accentText : color} />
                    <Text numberOfLines={1} style={[styles.label, { color }]}>{item.label}</Text>
                    {item.checked === undefined ? null : <Text style={[styles.state, item.checked && styles.stateOn]}>{item.checked ? tx("开") : tx("关")}</Text>}
                  </PressableScale>
                );
              })}
            </View>
          </Presence>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute", padding: STUDIO_SPACE.xs, borderRadius: STUDIO_RADIUS.compact, borderWidth: 1, borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised, shadowColor: STUDIO_COLORS.videoBackground, shadowOpacity: 0.45, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12,
  },
  header: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, paddingHorizontal: STUDIO_SPACE.sm, paddingVertical: STUDIO_SPACE.xs },
  item: { minHeight: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm, paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control },
  label: { flex: 1, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.medium },
  state: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label },
  stateOn: { color: STUDIO_COLORS.accentText, fontWeight: STUDIO_WEIGHT.strong },
  disabled: { opacity: 0.4 },
});
