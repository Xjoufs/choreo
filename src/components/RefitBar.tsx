import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS } from "../constants/theme";
import type { RefitScope } from "../cv/formationRefit";
import type { RefitSession } from "../hooks/useFormationRefit";
import { displayShapeLabel } from "../text/displayNames";
import { tx } from "../i18n/tx";

/**
 * 增减人 / 换摆法后的「换摆法」条（设计稿 .workflow/dec-delivery/20-design.md 3.1–3.4）。
 * 第一行候选摆法，第二行范围（只有增减人时有）和「完成」。不自动消失。
 */

/**
 * 候选的名字。审查第 2 轮 C2：同名的两种摆法（2-1-2 的前宽后窄 / 前窄后宽、错开的前排偏左 / 偏右）把区分写在名字后面，
 * 如「2-1-2（前后错开）· 前窄后宽」，不用序号；换摆法时另一种 2-1-2 和当前队形同名，也靠它分得出。
 */
export function refitOptionLabel(option: { key: string; label: string; variant?: string }): string {
  if (option.key === "keep-gap") return tx("留着空位");
  if (option.key === "fill-gap") return tx("顶上空位");
  if (option.key === "free-even") return tx("重新排匀");
  const shape = displayShapeLabel(option.label);
  return option.variant ? `${shape} · ${displayShapeLabel(option.variant)}` : shape;
}

/**
 * 一排候选的名字；方向不同但同名的摆法（两种斜线、两种三角形）从第二个起加序号，免得出现两个一样的按钮。
 * 去掉人时默认是「留着空位」，紧跟着的那一种就是「重新排匀」，名字前面写明，后面才是排成什么形状。
 */
export function refitOptionLabels(options: ReadonlyArray<{ key: string; label: string; variant?: string }>): string[] {
  const seen = new Map<string, number>();
  return options.map((option, index) => {
    const name = refitOptionLabel(option);
    const evens = index === 1 && options[0].key === "keep-gap" && option.key !== "free-even";
    const label = evens ? `${tx("重新排匀")} · ${name}` : name;
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count > 1 ? `${label} ${count}` : label;
  });
}

function scopeLabel(kind: RefitSession["kind"], scope: RefitScope): string {
  if (scope === "this") return tx("仅此队形");
  if (kind === "add") return scope === "from-here" ? tx("从此往后都加") : tx("整支舞都加");
  return scope === "from-here" ? tx("从此往后都去掉") : tx("整支舞都去掉");
}

const SCOPES: RefitScope[] = ["this", "from-here", "all"];

export default function RefitBar({ session, onChoose, onScope, onDone, onAddAnother, onRestore }: {
  session: RefitSession;
  onChoose: (key: string) => void;
  onScope: (scope: RefitScope) => void;
  onDone: () => void;
  /** 换摆法时给：候选前面多一个「原来的」，点了回到换之前的摆法（撤销这一步）并收起这一条。 */
  onRestore?: () => void;
  /** 刚自动加了一个人、还能再加时给：条上多一行「再加一人」，连着加人不用先点完成再回工具里找。 */
  onAddAnother?: () => void;
}) {
  const scoped = session.kind !== "rearrange";
  const labels = refitOptionLabels(session.options);
  const doneButton = (
    <Pressable testID="formation-refit-done" accessibilityRole="button" accessibilityLabel={tx("完成")} onPress={onDone}
      style={({ pressed }) => [styles.done, pressed && styles.pressed]}>
      <Text style={styles.doneText}>{tx("完成")}</Text>
    </Pressable>
  );
  return (
    <View testID="formation-refit-bar" style={styles.bar}>
      {/* 增减人只有一种摆法时没什么可换的，只留下面范围那一行；换摆法没有范围行，一种也照画，免得条上只剩「完成」。 */}
      {session.options.length > 1 || session.kind === "rearrange" ? (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={tx("换摆法")}>
        {onRestore ? (
          <Pressable testID="formation-refit-restore" accessibilityRole="button" accessibilityLabel={tx("换回原来的摆法")}
            onPress={onRestore} style={({ pressed }) => [styles.chip, pressed && styles.pressed]}>
            <Text style={styles.chipText} numberOfLines={1}>{tx("原来的")}</Text>
          </Pressable>
        ) : null}
        {session.options.map((option, index) => {
          const chosen = option.key === session.chosenKey;
          const label = labels[index];
          return (
            <Pressable key={option.key} testID={`formation-refit-option-${option.key}`} accessibilityRole="radio"
              accessibilityLabel={tx("摆法：{0}", label)} accessibilityState={{ selected: chosen, checked: chosen }}
              onPress={() => onChoose(option.key)}
              style={({ pressed }) => [styles.chip, chosen && styles.chipChosen, pressed && styles.pressed]}>
              <Text style={[styles.chipText, chosen && styles.chipTextChosen]} numberOfLines={1}>{label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      ) : null}
      <View style={styles.row}>
        {scoped ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            style={styles.scopes} contentContainerStyle={styles.scopeRow} accessibilityRole="radiogroup" accessibilityLabel={tx("改哪些队形")}>
            {SCOPES.map((scope) => {
              const chosen = scope === session.scope;
              const label = scopeLabel(session.kind, scope);
              return (
                <Pressable key={scope} testID={`formation-refit-scope-${scope}`} accessibilityRole="radio" accessibilityLabel={label}
                  accessibilityState={{ selected: chosen, checked: chosen }} onPress={() => onScope(scope)}
                  style={({ pressed }) => [styles.scope, chosen && styles.scopeChosen, pressed && styles.pressed]}>
                  <Text style={[styles.scopeText, chosen && styles.scopeTextChosen]} numberOfLines={1}>{label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : <View style={styles.scopes} />}
        {onAddAnother ? null : doneButton}
      </View>
      {onAddAnother ? (
        <View style={styles.row}>
          <Pressable testID="formation-refit-add-another" accessibilityRole="button" accessibilityLabel={tx("再加一人")} onPress={onAddAnother}
            style={({ pressed }) => [styles.another, pressed && styles.pressed]}>
            <Text style={styles.anotherText}>{tx("＋ 再加一人")}</Text>
          </Pressable>
          <View style={styles.scopes} />
          {doneButton}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 高度由两三行内容撑开（各 36 + 间距），不依赖父容器给高度。手机上它盖在队形条和工具栏那一块（136 高）上，三行 132 正好放下。
  bar: { flexShrink: 0, gap: 6, paddingHorizontal: 12, paddingVertical: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  chip: { height: 36, justifyContent: "center", paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.raised },
  chipChosen: { backgroundColor: STUDIO_COLORS.accentFill, borderColor: STUDIO_COLORS.accentFill },
  chipText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "600" },
  chipTextChosen: { color: STUDIO_COLORS.onAccent },
  scopes: { flex: 1, minWidth: 0 },
  scopeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  scope: { height: 32, justifyContent: "center", paddingHorizontal: 10, borderRadius: 16 },
  scopeChosen: { backgroundColor: STUDIO_COLORS.raised, borderWidth: 1, borderColor: STUDIO_COLORS.hairline },
  scopeText: { color: STUDIO_COLORS.muted, fontSize: 12 },
  scopeTextChosen: { color: STUDIO_COLORS.text, fontWeight: "600" },
  done: { height: 36, justifyContent: "center", paddingHorizontal: 16, borderRadius: 18, backgroundColor: STUDIO_COLORS.accentFill },
  another: { height: 36, justifyContent: "center", paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: STUDIO_COLORS.accentLine },
  anotherText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "600" },
  doneText: { color: STUDIO_COLORS.onAccent, fontSize: 14, fontWeight: "700" },
  pressed: { opacity: 0.65 },
});
