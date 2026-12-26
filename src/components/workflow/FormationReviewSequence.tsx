import { Feather } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import { mirrorDancers } from "../../cv/mirrorView";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import FormationViewerStage from "../FormationViewerStage";
import PressableScale from "../motion/PressableScale";
import {
  buildReviewSequence,
  type ReviewSequenceItem,
} from "./reviewSequenceModel";
import { formatTimeRange } from "../../utils/formatTime";
import { tx } from "../../i18n/tx";

export { buildReviewSequence, type ReviewSequenceItem } from "./reviewSequenceModel";

interface FormationReviewSequenceProps {
  formations: Formation[];
  transitions: FormationTransition[];
  selectedItemId: string | null;
  onSelect: (item: ReviewSequenceItem) => void;
  /** 要在队形图里标出来的编号。 */
  highlightIds?: number[];
  /** 点到某个队形里的"?"位时调用（复核页补点名）。 */
  onPressUnidentified?: (formation: Formation) => void;
  /** 不画左右两个翻页箭头（手机上箭头挪到标题行，整行宽度留给舞台）。 */
  hideArrows?: boolean;
  /**
   * 镜像看：舞台左右翻过来画，左上角写「镜像」。只在画之前翻，交出去的（onSelect、onPressUnidentified）一直是原来的队形，
   * 确认、对调、存此刻都不会把翻过来的站位写回去。
   */
  mirrored?: boolean;
}

/**
 * 选中队形的俯视图，占满分给它的那块地方（不滚动），左右两个箭头换上一个 / 下一个。
 * 和视频、编号对照、操作按钮放在同一屏里，对着看不用上下翻。
 */
export default function FormationReviewSequence({
  formations,
  transitions,
  selectedItemId,
  onSelect,
  highlightIds,
  onPressUnidentified,
  hideArrows = false,
  mirrored = false,
}: FormationReviewSequenceProps) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const sequence = useMemo(
    () => buildReviewSequence(formations, transitions),
    [formations, transitions],
  );
  const names = useMemo(
    () => new Map(formations.map((formation) => [formation.formationId, formation.name])),
    [formations],
  );
  if (sequence.length === 0) return null;

  const selectedIndex = Math.max(0, sequence.findIndex((item) => item.id === selectedItemId));
  const source = sequence[selectedIndex];
  // item 是要画的那一份，镜像时站位已经翻过来；交出去的用 source。
  const item: ReviewSequenceItem = mirrored && source.type === "formation"
    ? { ...source, formation: { ...source.formation, dancers: mirrorDancers(source.formation.dancers) } } : source;
  const selectIndex = (index: number) => {
    const target = sequence[index];
    if (target) onSelect(target);
  };
  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox((current) => current.width === width && current.height === height ? current : { width, height });
  };
  const side = Math.floor(Math.min(box.width, box.height));
  const atStart = selectedIndex === 0;
  const atEnd = selectedIndex === sequence.length - 1;

  return (
    <View style={styles.container}>
      {hideArrows ? null : <PressableScale
        accessibilityRole="button"
        accessibilityLabel={tx("上一个队形或过渡")}
        accessibilityState={{ disabled: atStart }}
        disabled={atStart}
        hitSlop={8}
        style={[styles.navButton, atStart && styles.disabled]}
        onPress={() => selectIndex(selectedIndex - 1)}
      >
        <Feather name="chevron-left" size={22} color={STUDIO_COLORS.text} />
      </PressableScale>}
      <View style={styles.stageBox} onLayout={handleLayout}>
        {item.type === "formation" ? (
          side > 0 ? (
            <View style={{ width: side, height: side }}>
              <FormationViewerStage dancers={item.formation.dancers} highlightIds={highlightIds} side={side}
                onPressUnidentified={onPressUnidentified && source.type === "formation" ? () => onPressUnidentified(source.formation) : undefined} />
              {mirrored ? (
                <View testID="review-mirror-badge" pointerEvents="none" style={styles.mirrorBadge}>
                  <Text style={styles.mirrorBadgeText}>{tx("镜像")}</Text>
                </View>
              ) : null}
            </View>
          ) : null
        ) : (
          <View style={styles.transitionPage}>
            <Feather name="arrow-right" size={22} color={STUDIO_COLORS.warning} />
            <Text style={styles.transitionTitle}>
              {names.get(item.transition.fromFormationId) ?? tx("上一队形")}
              {" → "}
              {names.get(item.transition.toFormationId) ?? tx("下一队形")}
            </Text>
            <Text style={styles.transitionTime}>
              {formatTimeRange(item.transition.startTime, item.transition.endTime)}
            </Text>
          </View>
        )}
      </View>
      {hideArrows ? null : <PressableScale
        accessibilityRole="button"
        accessibilityLabel={tx("下一个队形或过渡")}
        accessibilityState={{ disabled: atEnd }}
        disabled={atEnd}
        hitSlop={8}
        style={[styles.navButton, atEnd && styles.disabled]}
        onPress={() => selectIndex(selectedIndex + 1)}
      >
        <Feather name="chevron-right" size={22} color={STUDIO_COLORS.text} />
      </PressableScale>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  stageBox: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  transitionPage: { alignItems: "center", justifyContent: "center", gap: STUDIO_SPACE.xs },
  transitionTitle: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800", textAlign: "center" },
  transitionTime: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  navButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  disabled: { opacity: 0.3 },
  // 和「跟视频看」舞台上的那块牌子一个样（FormationSyncScreen 的 mirrorBadge）。
  mirrorBadge: { position: "absolute", top: 6, left: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: STUDIO_COLORS.accentSoft },
  mirrorBadgeText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
});
