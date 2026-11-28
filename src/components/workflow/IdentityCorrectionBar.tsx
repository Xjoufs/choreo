import { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE } from "../../constants/theme";
import type { DancerReferenceImage } from "../../hooks/useDancerReference";
import { useEditor } from "../../state/useEditor";
import { formatTime } from "../../utils/formatTime";
import { cropLayout } from "./AnchorNamingPanel";
import { tx } from "../../i18n/tx";

export interface IdentityCorrectionBarProps {
  expectedPeople: number;
  correctionCount: number;
  /** 从 time 起对调 a 号与 b 号；返回是否已执行。 */
  onSwap: (time: number, a: number, b: number) => boolean;
  /** 撤销上一次对调；返回是否已撤销。 */
  onUndo?: () => boolean;
  canUndo?: boolean;
  /** 点名时每个编号对应的人；有画面时每个编号显示这个人的小图，免得忘了几号是谁。 */
  reference?: DancerReferenceImage | null;
  /** 不能对调时只当对照看，点了不选中；这里写原因。 */
  lockedReason?: string;
  /** 只在眼下这个队形里对调两人；给了才出现「只改这个队形」。 */
  onSwapInFormation?: (a: number, b: number) => boolean;
  /** 眼下这个队形里编号没把握的人：小图标出来，提示用户先看这几个。 */
  doubtful?: number[];
  /** 选中的编号变了（0–2 个）：外面据此在视频和队形图里把这几个人标出来。 */
  onPick?: (ids: number[]) => void;
  /** 平板等宽屏：小图和字放大。手机上 44 点宽的小图搬到平板上太小。 */
  large?: boolean;
  /** 「从此刻起」会不会重算之后的队形：预览或采用后没手动改过时会；手动改过以后只交换已有队形里两人的站位。 */
  swapRebuilds?: boolean;
}

const CROP_HEIGHT = 52;

/**
 * 「几号是谁」对照条，兼改错（Beta）：一排小图是点名时每个编号对应的人，放在视频下面对着看。
 * 发现编号从某一刻起串了：把视频停在那里，点两个人，从这一刻起对调。
 * 研究里的错认大多是交叉处互换，一次对调修一段；其中一个编号此刻没有人时，等于把另一个人改成这个编号。
 */
export default function IdentityCorrectionBar({
  expectedPeople, correctionCount, onSwap, onUndo, canUndo, reference, lockedReason, onSwapInFormation, doubtful = [], onPick, large = false, swapRebuilds = true,
}: IdentityCorrectionBarProps) {
  const cropHeight = large ? 76 : CROP_HEIGHT;
  const cropWidth = large ? 64 : 44;
  const { state: editor } = useEditor();
  const [first, setFirst] = useState<number | null>(null);
  const [second, setSecond] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  useEffect(() => {
    onPickRef.current?.([first, second].filter((id): id is number => id !== null));
  }, [first, second]);
  const time = Math.max(0, editor.currentTime);
  const ready = !lockedReason && first !== null && second !== null && first !== second;
  const choose = (id: number) => {
    if (lockedReason) { setMessage(lockedReason); return; }
    setMessage(null);
    if (first === id) { setFirst(null); return; }
    if (second === id) { setSecond(null); return; }
    if (first === null) setFirst(id);
    else setSecond(id);
  };
  const swap = () => {
    if (lockedReason || first === null || second === null || first === second) return;
    const done = onSwap(time, first, second);
    setMessage(done
      ? swapRebuilds
        ? tx("已从 {0} 秒起对调 {1} 号和 {2} 号。之前已确认、已删掉的队形不变；之后的队形重新生成了。", time.toFixed(1), first, second)
        : tx("已从 {0} 秒起对调 {1} 号和 {2} 号：只交换了已有队形里两人的站位，你的手动修改都保留。", time.toFixed(1), first, second)
      : tx("没有可对调的识别预览。"));
    if (done) { setFirst(null); setSecond(null); }
  };
  const swapHere = () => {
    if (lockedReason || !onSwapInFormation || first === null || second === null || first === second) return;
    const done = onSwapInFormation(first, second);
    setMessage(done ? tx("已在这个队形里对调 {0} 号和 {1} 号，其余队形不变。", first, second) : tx("这个队形里没有这两个人。"));
    if (done) { setFirst(null); setSecond(null); }
  };
  const hint = lockedReason ? tx("点名时的每个人")
    : first === null && doubtful.length > 0 ? tx("{0} 号编号没把握，看一眼；不对就点两个人对调", doubtful.join("、"))
    : first === null ? tx("编号串了？停在出错处，点两个人对调")
    : second === null ? tx("{0} 号和谁对调？再点一个人", first) : null;
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip}
          contentContainerStyle={styles.people}>
          <View accessibilityRole="radiogroup" style={styles.people}>
            {Array.from({ length: expectedPeople }, (_, index) => index + 1).map((id) => {
              const selected = first === id || second === id;
              const doubt = doubtful.includes(id);
              const box = reference?.imageUri ? reference.dancerBoxes[id - 1] : null;
              const layout = box && reference ? cropLayout(box, reference.imageSize, cropHeight) : null;
              return (
                <Pressable key={id} accessibilityRole="button" accessibilityLabel={tx("选择 {0} 号{1}", id, doubt ? "（编号没把握）" : "")}
                  accessibilityState={{ selected }} onPress={() => choose(id)}
                  style={[styles.person, doubt && styles.personDoubt, selected && styles.personSelected]}>
                  {layout && reference?.imageUri ? (
                    <View style={[styles.crop, { height: cropHeight, width: Math.min(layout.cropWidth, cropWidth) }]}>
                      <Image source={{ uri: reference.imageUri }} resizeMode="stretch" style={{
                        position: "absolute", width: layout.imageWidth, height: layout.imageHeight,
                        left: layout.left - (layout.cropWidth - Math.min(layout.cropWidth, cropWidth)) / 2, top: layout.top,
                      }} />
                    </View>
                  ) : null}
                  <Text allowFontScaling={false} style={[styles.number, large && styles.textLarge, !layout && styles.numberOnly]}>{id}{doubt ? "?" : ""}</Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
        <View style={styles.buttons}>
          {ready && onSwapInFormation ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("只在这个队形里对调 {0} 号和 {1} 号", first, second)}
              onPress={swapHere} style={[styles.button, styles.buttonSecondary]}>
              <Text style={styles.buttonSecondaryText}>{tx("只改这个队形\n{0} ↔ {1}", first, second)}</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button"
            accessibilityLabel={ready ? tx("从 {0} 秒起对调 {1} 号和 {2} 号", time.toFixed(1), first, second) : tx("从这里起对调两个编号")}
            disabled={!ready} onPress={swap} style={[styles.button, !ready && styles.buttonIdle]}>
            <Text style={[ready ? styles.buttonText : styles.hintText, large && styles.textLarge]}>
              {ready ? tx("从 {0} 起\n对调 {1} ↔ {2}", formatTime(time), first, second) : hint}
            </Text>
          </Pressable>
        </View>
      </View>
      {ready ? (
        // 事先说清两个按钮的区别：以前只写「对调 2↔4」，点完后面的队形整批重算，用户以为出错了。
        <Text style={styles.message}>
          {swapRebuilds
            ? tx("「从此刻起」会按新编号重算这一刻之后的队形：数量、名字和待确认的可能会变，眼前这一帧不变，可以撤销。只想改眼前这一个，选「只改这个队形」。")
            : tx("「从此刻起」只交换这一刻起已有队形里两人的站位，保留你的手动修改，可以撤销。只想改眼前这一个，选「只改这个队形」。")}
        </Text>
      ) : null}
      {message || (canUndo && onUndo) ? (
        <View style={styles.footer}>
          {message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text> : (
            <Text style={styles.message}>{correctionCount > 0 ? tx("已对调 {0} 次。", correctionCount) : ""}</Text>
          )}
          {canUndo && onUndo ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销上一次对调")}
              onPress={() => setMessage(onUndo() ? tx("已撤销上一次对调。") : tx("这次对调之后结果又变过，不能撤销了。"))}
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }} style={styles.undo}>
              <Text style={styles.undoText}>{tx("撤销对调")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: STUDIO_SPACE.xxs },
  row: { flexDirection: "row", alignItems: "stretch", gap: STUDIO_SPACE.xs },
  strip: { flex: 1 },
  people: { flexDirection: "row", alignItems: "flex-end", gap: STUDIO_SPACE.xxs },
  person: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "flex-end",
    padding: 2,
    borderWidth: 1.5,
    borderColor: "transparent",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  personDoubt: { borderColor: STUDIO_COLORS.warning },
  personSelected: { borderColor: STUDIO_COLORS.accent, backgroundColor: STUDIO_COLORS.accentSoft },
  crop: { height: CROP_HEIGHT, overflow: "hidden", borderRadius: 8, backgroundColor: STUDIO_COLORS.background },
  textLarge: { fontSize: 14, lineHeight: 19 },
  number: { color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 16, fontWeight: "800" },
  numberOnly: { fontSize: 15, lineHeight: 36 },
  button: {
    width: 116,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  buttonIdle: { backgroundColor: "transparent" },
  buttons: { gap: STUDIO_SPACE.xxs },
  buttonSecondary: { backgroundColor: "transparent", borderWidth: 1, borderColor: STUDIO_COLORS.accent },
  buttonSecondaryText: { color: STUDIO_COLORS.accent, fontSize: 13, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  buttonText: { color: STUDIO_COLORS.onAccent, fontSize: 13, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  hintText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16, textAlign: "center" },
  footer: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  message: { flex: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  undo: { minHeight: STUDIO_TOUCH.min, justifyContent: "center", paddingHorizontal: STUDIO_SPACE.xs },
  undoText: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "700" },
});
