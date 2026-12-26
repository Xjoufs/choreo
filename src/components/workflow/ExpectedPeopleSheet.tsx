/**
 * 填人数 / 改人数的底部卡片（设计稿 H-03、H-09 及第七节修订）。
 *
 * - start：点"开始识别"后问人数。
 * - change：点名页改人数。requireConfirm 为 true（已经手动点过）时，按"改人数"先在卡片内切到确认视图。
 */
import { Feather } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_TOUCH } from "../../constants/theme";
import { tx } from "../../i18n/tx";
import BottomSheet, { SheetActions, sheetStyles } from "../BottomSheet";
import { parsePeopleInput, peopleAdvice, peopleStepperState, peopleWarning, stepPeopleInput } from "./expectedPeople";

export interface ExpectedPeopleSheetProps {
  visible: boolean;
  mode: "start" | "change";
  initial: number | null;
  max: number;
  /** 检测缓存里每帧人数的中位数；没有时不提醒。 */
  typicalDetectedCount?: number | null;
  /** change 模式下已经手动点过名：先确认再改。 */
  requireConfirm?: boolean;
  /** 上一次提交失败的原因（例如按新人数找不到适合点名的画面）。 */
  errorText?: string | null;
  /** start 模式下的次要入口：去标舞台地面（卡片先收起，标完回来）。 */
  onCalibrate?: () => void;
  calibrated?: boolean;
  /** 这一次人数请求（没有就是 null）。同一次请求收起再露出（去标地面回来）时，保留用户已经改过的数字。 */
  requestKey?: unknown;
  onSubmit: (people: number) => void;
  onCancel: () => void;
}

export default function ExpectedPeopleSheet({
  visible, mode, initial, max, typicalDetectedCount = null, requireConfirm = false, errorText = null,
  onCalibrate, calibrated = false, requestKey = null, onSubmit, onCancel,
}: ExpectedPeopleSheetProps) {
  const [text, setText] = useState(initial === null ? "" : String(initial));
  const [confirming, setConfirming] = useState(false);
  const shownRequest = useRef<unknown>(null);
  useEffect(() => {
    if (!visible) return;
    // 同一次请求再露出来：数字不重置（审查 41-1a 建议 4）。
    if (requestKey !== null && requestKey !== undefined && shownRequest.current === requestKey) return;
    shownRequest.current = requestKey ?? null;
    setText(initial === null ? "" : String(initial));
    setConfirming(false);
  }, [visible, initial, requestKey]);
  // 确认后提交失败（例如按新人数找不到看得清的画面）：退回输入视图，让红字原因和数字框都看得到（审查 C-03）。
  useEffect(() => {
    if (errorText) setConfirming(false);
  }, [errorText]);

  const people = parsePeopleInput(text, max);
  const stepper = peopleStepperState(text, max);
  const warning = peopleWarning(people, typicalDetectedCount);
  const invalid = text.trim() !== "" && people === null;
  // 找完人以后才问人数：已经按画面里最常见的人数填好，确认一下就行，不自动弹键盘挡住按钮。
  const prefilled = mode === "start" && initial !== null;

  const submit = () => {
    if (people === null) return;
    if (mode === "change" && people === initial) { onCancel(); return; }
    if (mode === "change" && requireConfirm && !confirming) { setConfirming(true); return; }
    onSubmit(people);
  };

  if (confirming && people !== null) {
    return (
      <BottomSheet visible={visible} title={tx("改成 {0} 人？", people)} onCancel={onCancel}>
        <Text style={sheetStyles.body}>{tx("已经点好的编号会清空，从第 1 次点名重新开始，不用再等逐帧找人。")}</Text>
        <SheetActions cancelText={tx("不改了")} confirmText={tx("清空并改人数")} destructive
          onCancel={onCancel} onConfirm={() => onSubmit(people)} />
      </BottomSheet>
    );
  }

  return (
    <BottomSheet visible={visible} title={mode === "start" ? tx("几位舞者？") : tx("要编号的舞者有几位？")} onCancel={onCancel}>
      <Text style={sheetStyles.body}>
        {prefilled
          ? tx("画面里常见 {0} 人，不对可以改。只数要排队形的人，伴舞、路人和镜子里的不算。", initial)
          : tx("只数要排队形的人（1–{0} 人），伴舞、路人和镜子里的不算。点名时也能改。", max)}
      </Text>
      <View style={styles.row}>
        <Stepper icon="minus" label={tx("减少一人")} disabled={!stepper.canDecrement} onPress={() => setText(stepPeopleInput(text, -1, max))} />
        <TextInput accessibilityLabel={tx("舞者人数")} value={text} onChangeText={setText} onSubmitEditing={submit}
          autoFocus={!prefilled} keyboardType="number-pad" returnKeyType="done" maxLength={2}
          style={[sheetStyles.input, styles.input]} />
        <Stepper icon="plus" label={tx("增加一人")} disabled={!stepper.canIncrement} onPress={() => setText(stepPeopleInput(text, 1, max))} />
      </View>
      <Text testID="people-advice" style={[sheetStyles.note, styles.advice]}>{peopleAdvice(people)}</Text>
      {invalid ? <Text accessibilityRole="alert" style={sheetStyles.error}>{tx("请输入 1 到 {0} 之间的整数", max)}</Text> : null}
      {warning ? <Text style={sheetStyles.warning}>{tx("画面里大多数时刻只找到约 {0} 人，按 {1} 人可能认不全。", warning.found, warning.people)}</Text> : null}
      {errorText ? <Text accessibilityRole="alert" style={sheetStyles.error}>{errorText}</Text> : null}
      {mode === "start" && onCalibrate ? (
        <Pressable accessibilityRole="button" accessibilityLabel={calibrated ? tx("重标舞台地面") : tx("标一下舞台地面")}
          onPress={onCalibrate} style={({ pressed }) => [styles.floorEntry, pressed && styles.pressed]}>
          <Feather name="maximize" size={14} color={STUDIO_COLORS.muted} />
          <Text style={styles.floorEntryText}>
            {calibrated ? tx("已标地面 · 重标") : tx("标一下舞台地面，前后排更准（点 4 个角，约 10 秒）")}
          </Text>
        </Pressable>
      ) : null}
      <SheetActions cancelText={tx("取消")} confirmText={mode === "change" ? tx("改人数") : prefilled ? tx("开始点名") : tx("开始识别")}
        confirmDisabled={people === null} onCancel={onCancel} onConfirm={submit} />
    </BottomSheet>
  );
}

function Stepper({ icon, label, disabled, onPress }: { icon: "minus" | "plus"; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.stepper, disabled && styles.disabled, pressed && styles.pressed]}>
      <Feather name={icon} size={20} color={STUDIO_COLORS.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: { flex: 1, textAlign: "center" },
  // 一直留两行：点「＋」过了 5 人这句变长，上面的 −/＋ 不从手指下面挪开（卡片是贴着底边往上长的）。
  advice: { minHeight: 34 },
  stepper: {
    width: STUDIO_TOUCH.min, height: STUDIO_TOUCH.min, alignItems: "center", justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised,
  },
  floorEntry: { minHeight: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", gap: 6 },
  floorEntryText: { flex: 1, color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 18 },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.75 },
});
