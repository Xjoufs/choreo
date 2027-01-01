import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../constants/theme";
import type { RefitScope } from "../cv/formationRefit";
import type { RefitSession } from "../hooks/useFormationRefit";
import { displayShapeLabel } from "../text/displayNames";
import { tx } from "../i18n/tx";
import Button from "./ui/Button";
import Chip from "./ui/Chip";

/**
 * 增减人 / 换摆法后的「换摆法」条（设计稿 .workflow/dec-delivery/20-design.md 3.1–3.4）。
 * 第一行写这是在弄什么（去掉了谁）和「完成」，下面是候选摆法、范围（只有增减人时有）。不自动消失。
 */

/**
 * 候选的名字。审查第 2 轮 C2：同名的两种摆法（2-1-2 的前宽后窄 / 前窄后宽、错开的前排偏左 / 偏右）把区分写在名字后面，
 * 如「2-1-2（前后错开）· 前窄后宽」，不用序号；换摆法时另一种 2-1-2 和当前队形同名，也靠它分得出。
 */
export function refitOptionLabel(option: { key: string; label: string; variant?: string }): string {
  if (option.key === "keep-gap") return tx("留着空位");
  if (option.key === "fill-gap") return tx("顶上空位");
  if (option.key === "keep-others") return tx("其他人不动");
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

export default function RefitBar({ session, title, onChoose, onScope, onDone, onAddAnother, onRestore, restorePress }: {
  session: RefitSession;
  /** 这一条在弄什么：「去掉 2 号、7 号」。提示过几秒就收起，条还在，条上也要看得出去掉的是谁（盲审第十轮图 25）。 */
  title: string;
  onChoose: (key: string) => void;
  onScope: (scope: RefitScope) => void;
  onDone: () => void;
  /** 换摆法时给：候选前面多一个「原来的」，点了回到换之前的摆法（撤销这一步）并收起这一条。 */
  onRestore?: () => void;
  /** 按着「原来的」时外层要先知道（见 FormationEditor 的 historyPress）。 */
  restorePress?: { onPressIn: () => void; onPressOut: () => void };
  /**
   * 刚自动加了一个人、还能再加时给：title 换成「再加一人」，连着加人不用先点完成再回工具里找。
   * 放在第一行左边：手机上这一条盖住「舞者」面板，那里正是「自动加一人」，手指不挪地方接着点就是再加一个。
   */
  onAddAnother?: () => void;
}) {
  const labels = refitOptionLabels(session.options);
  return (
    <View testID="formation-refit-bar" style={styles.bar}>
      <View style={styles.header}>
        {onAddAnother
          ? <Button testID="formation-refit-add-another" variant="outline" size="sm" icon="user-plus" label={tx("再加一人")} onPress={onAddAnother} />
          : <Text testID="formation-refit-title" numberOfLines={2} style={styles.title}>{title}</Text>}
        <Button testID="formation-refit-done" variant="primary" size="sm" label={tx("完成")} onPress={onDone} />
      </View>
      {/* 增减人只有一种摆法时没什么可换的，只留下面范围那一行；换摆法没有范围行，一种也照画，免得条上只剩「完成」。 */}
      {session.options.length > 1 || session.kind === "rearrange" ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.scroller}
          contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={tx("换摆法")}>
          {onRestore ? <Chip testID="formation-refit-restore" accessibilityRole="button" accessibilityLabel={tx("换回原来的摆法")} label={tx("原来的")} {...restorePress} onPress={onRestore} /> : null}
          {session.options.map((option, index) => (
            <Chip key={option.key} testID={`formation-refit-option-${option.key}`} accessibilityRole="radio" accessibilityLabel={tx("摆法：{0}", labels[index])}
              label={labels[index]} selected={option.key === session.chosenKey} onPress={() => onChoose(option.key)} />
          ))}
        </ScrollView>
      ) : null}
      {session.kind !== "rearrange" ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.scroller}
          contentContainerStyle={styles.row} accessibilityRole="radiogroup" accessibilityLabel={tx("改哪些队形")}>
          {SCOPES.map((scope) => (
            <Chip key={scope} testID={`formation-refit-scope-${scope}`} accessibilityRole="radio" label={scopeLabel(session.kind, scope)}
              selected={scope === session.scope} onPress={() => onScope(scope)} />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 高度由两三行内容撑开，不依赖父容器给高度。手机上它盖在队形条和工具栏那一块（136 高）上：三行各 44，正好放下。
  bar: { flexShrink: 0, paddingVertical: 2 },
  header: { height: STUDIO_TOUCH.min, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  title: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, fontWeight: STUDIO_WEIGHT.strong },
  // 不设的话横着滚的这一行会往高里撑。
  scroller: { flexGrow: 0 },
  // 小块看着 36 高，上下各留 4 给触区：横着滚的这一行会裁掉伸到外面的部分。
  row: { height: STUDIO_TOUCH.min, alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
});
