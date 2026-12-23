import { Feather } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import { tx } from "../../i18n/tx";
import PressableScale from "../motion/PressableScale";
import IconButton from "./IconButton";

/**
 * 每个页面顶上那一条，长得一样：左边返回，中间标题（或标签），右边这一页的操作。
 * 左右两侧等宽，标题始终在正中，换页时不会左右跳。
 */
export default function ScreenHeader({ title, subtitle, onBack, backLabel, onEditTitle, editTitleLabel, center, right, sideWidth = STUDIO_TOUCH.min }: {
  title?: string;
  /** 标题下面一行小字：在第几个队形、保存状态。 */
  subtitle?: ReactNode;
  onBack: () => void;
  backLabel?: string;
  onEditTitle?: () => void;
  editTitleLabel?: string;
  /** 代替标题放在中间的东西（分段控件）。 */
  center?: ReactNode;
  right?: ReactNode;
  /** 右侧放不止一个按钮时给大一点，左侧跟着留同样宽，标题才居中。 */
  sideWidth?: number;
}) {
  const text = (
    <>
      <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{title}</Text>
      {onEditTitle ? <Feather name="edit-2" size={14} color={STUDIO_COLORS.muted} /> : null}
    </>
  );
  return (
    <View style={styles.bar}>
      <View style={[styles.side, { width: sideWidth }]}>
        <IconButton icon="chevron-left" size={26} accessibilityLabel={backLabel ?? tx("返回")} onPress={onBack} />
      </View>
      <View style={styles.center}>
        {center ?? (onEditTitle ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={editTitleLabel ?? title} onPress={onEditTitle} style={styles.titleRow}>{text}</PressableScale>
        ) : <View style={styles.titleRow}>{text}</View>)}
        {typeof subtitle === "string" ? <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text> : subtitle}
      </View>
      <View style={[styles.side, styles.right, { width: sideWidth }]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.xs },
  side: { flexDirection: "row", alignItems: "center" },
  right: { justifyContent: "flex-end" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  titleRow: { maxWidth: "100%", minHeight: 28, flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.subheading, fontWeight: STUDIO_WEIGHT.strong },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption },
});
