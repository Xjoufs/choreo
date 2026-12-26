import { Feather } from "@expo/vector-icons";
import { StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH } from "../../constants/theme";
import { useEditor } from "../../state/useEditor";
import { NO_DANCER_NAMES, callDancers, numberAndName, type DancerNames } from "../../text/dancerNames";
import { formatTime } from "../../utils/formatTime";
import PressableScale from "../motion/PressableScale";
import { tx } from "../../i18n/tx";

/** 对调换到哪：两人下一次被点名，或又挤到一起；null = 到结尾。 */
export type SwapEnd = { time: number; kind: "naming" | "crowding" } | null;

/** 画在底部那一条里时，每个名字最多几个汉字宽：375 宽的屏上「1 小雨 ↔ 2 欧阳…」正好一行。 */
const DOCKED_NAME_ROOM = 3;

interface SwapButtonsProps {
  a: number;
  b: number;
  /** 自己起的名字：按钮上写「1 小雨 ↔ 2 大伟」。 */
  names?: DancerNames;
  /** 从哪一刻换起；不给 = 画面停着的这一刻。 */
  startFor?: (time: number, a: number, b: number) => number;
  /** 换到哪；不给 = 到结尾。 */
  endFor?: (time: number, a: number, b: number) => SwapEnd;
  /** 按钮上写的起止就是交出去的起止。 */
  onSwap: (from: number, end: SwapEnd) => void;
  /** 只改眼下这个队形；不给就不出这个按钮。 */
  onSwapHere?: () => void;
  /** 画在页面底部固定的那一条里：横着排满，和「正确」那一排一样高，最右边多一个取消。 */
  onClear?: () => void;
  /** 小图右边那一栏里竖着排。 */
  column?: boolean;
  large?: boolean;
}

/** 选好两个人以后的两个对调按钮。只有它跟着播放时间重画，放在哪里都不带动整页。 */
export default function SwapButtons({ a, b, names = NO_DANCER_NAMES, startFor, endFor, onSwap, onSwapHere, onClear, column = false, large = false }: SwapButtonsProps) {
  const { state: editor } = useEditor();
  const time = Math.max(0, editor.currentTime);
  // 选好两人就算出从哪到哪，写在按钮上（设计稿第四节：点之前就看得到改到哪）。
  const from = startFor ? startFor(time, a, b) : time;
  const end = endFor ? endFor(time, a, b) : null;
  const docked = Boolean(onClear);
  const [calledA, calledB] = [callDancers([a], names), callDancers([b], names)];
  // 底部那一条窄，两个人要写在一行里：名字各留三个字宽，再长就截短，编号不截。
  const [shortA, shortB] = [a, b].map((id) => numberAndName(id, names, docked ? DOCKED_NAME_ROOM : undefined));
  return (
    <View style={column ? styles.column : styles.row}>
      {onSwapHere ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("只在这个队形里对调 {0}和 {1}", calledA, calledB)}
          onPress={onSwapHere} style={[styles.button, docked && styles.docked, styles.secondary]}>
          <Text style={styles.secondaryText}>{tx("只改这个队形\n{0} ↔ {1}", shortA, shortB)}</Text>
        </PressableScale>
      ) : null}
      <PressableScale accessibilityRole="button"
        accessibilityLabel={end ? tx("从 {0} 秒到 {1} 秒对调 {2}和 {3}", from.toFixed(1), end.time.toFixed(1), calledA, calledB)
          : tx("从 {0} 秒到结尾对调 {1}和 {2}", from.toFixed(1), calledA, calledB)}
        onPress={() => onSwap(from, end)} style={[styles.button, docked && styles.docked]}>
        <Text style={[styles.text, large && styles.textLarge]}>
          {end ? tx("对调 {0}–{1}\n{2} ↔ {3}", formatTime(from), formatTime(end.time), shortA, shortB)
            : tx("从 {0} 到结尾对调\n{1} ↔ {2}", formatTime(from), shortA, shortB)}
        </Text>
      </PressableScale>
      {onClear ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={tx("先不对调")} onPress={onClear} style={styles.clear}>
          <Feather name="x" size={18} color={STUDIO_COLORS.muted} />
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "stretch", gap: STUDIO_SPACE.xs },
  column: { gap: STUDIO_SPACE.xxs },
  button: {
    minWidth: 116, maxWidth: 176, minHeight: 44, alignItems: "center", justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.accentFill,
  },
  // 和 ReviewActions 的按钮同高（48）：换过来换回去，上面的队形图和小图都不动。
  docked: { maxWidth: "100%", flexGrow: 1, flexBasis: 0, minHeight: 48, paddingHorizontal: STUDIO_SPACE.xxs },
  secondary: { backgroundColor: "transparent", borderWidth: 1, borderColor: STUDIO_COLORS.accent },
  secondaryText: { color: STUDIO_COLORS.accent, fontSize: 13, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  text: { color: STUDIO_COLORS.onAccent, fontSize: 13, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  textLarge: { fontSize: 14, lineHeight: 19 },
  clear: {
    width: STUDIO_TOUCH.min, minHeight: 48, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderColor: STUDIO_COLORS.hairline, borderRadius: STUDIO_RADIUS.control,
  },
});
