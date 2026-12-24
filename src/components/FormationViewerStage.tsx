import React from "react";
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { G } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STAGE_COLORS, STUDIO_COLORS, STUDIO_RADIUS, STUDIO_TYPE, STUDIO_WEIGHT } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import FormationStageBackdrop from "./FormationStageBackdrop";
import { tx } from "../i18n/tx";
import { unidentifiedHitAt } from "../cv/viewOptions";
import { viewerMarkerScale } from "./stageMarks";
import { pressPoint } from "../utils/pressPoint";

interface FormationViewerStageProps {
  dancers: FormationDancer[];
  /** 要标出来的编号（复核页「几号是谁」里选中的人）。 */
  highlightIds?: number[];
  /** 舞台边长（点）。用来把圆点和编号放大到看得清，也用来算点中了谁；不给就按画布比例画。 */
  side?: number;
  /** 小图（首页项目卡）：只有地面和圆点，没有字、没有边框。 */
  compact?: boolean;
  /** 点到"?"位（没认出来的人）时调用；不给时舞台只读（cards-snap 设计稿第六节）。 */
  onPressUnidentified?: () => void;
}

/** 只读舞台里，舞台坐标的 0 和 100 离画布边的距离（画布单位）。圆点半径是 4。 */
export const STAGE_INSET = 6;

/** 舞台不到这么大时，「舞台后方 / 舞台前方」放不下（会盖住人），只留前沿那道线。 */
const LABEL_MIN_SIDE = 200;

export default function FormationViewerStage({ dancers, highlightIds, side = 0, compact = false, onPressUnidentified }: FormationViewerStageProps) {
  const scale = viewerMarkerScale(side);
  const labels = !compact && (side === 0 || side >= LABEL_MIN_SIDE);
  const unknown = onPressUnidentified ? dancers.filter((dancer) => dancer.unidentified) : [];
  const handlePress = (event: GestureResponderEvent) => {
    const point = pressPoint(event);
    if (onPressUnidentified && point && unidentifiedHitAt(unknown, point.x, point.y, side, STAGE_INSET)) onPressUnidentified();
  };
  const stage = (
    <View style={[styles.wrapper, compact && styles.compact]}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <FormationStageBackdrop plain={compact} />
        {/* 人的位置整体往里收一点（0–100 画在 6–94）：站在舞台最边上的人圆点完整可见，不被边框切掉一半。 */}
        <G transform={`translate(${STAGE_INSET} ${STAGE_INSET}) scale(${(100 - 2 * STAGE_INSET) / 100})`}>
          {dancers.map((dancer) => (
            // "?"位的 id 只是占位：选中某个编号时不能把"?"一起标出来（否则等于告诉用户"?"是几号）。
            <DancerMarker key={dancer.id} dancer={dancer} isSelected={!dancer.unidentified && (highlightIds?.includes(dancer.id) ?? false)} scale={scale} compact={compact} />
          ))}
        </G>
      </Svg>
      {labels ? <Text pointerEvents="none" style={[styles.label, styles.back]}>{tx("舞台后方")}</Text> : null}
      {labels ? <Text pointerEvents="none" style={[styles.label, styles.front]}>{tx("舞台前方")}</Text> : null}
      {dancers.length === 0 && !compact ? <View pointerEvents="none" style={styles.empty}><Text style={styles.emptyText}>{tx("此队形暂无舞者")}</Text></View> : null}
    </View>
  );
  if (unknown.length === 0) return stage;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("点\"?\"补点名")} onPress={handlePress}>
      {stage}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
    aspectRatio: 1,
    alignSelf: "center",
    maxWidth: 760,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STAGE_COLORS.floor,
    overflow: "hidden",
  },
  compact: { borderWidth: 0, borderRadius: STUDIO_RADIUS.small },
  label: { position: "absolute", left: 0, right: 0, textAlign: "center", color: STAGE_COLORS.label, fontSize: STUDIO_TYPE.caption, fontWeight: STUDIO_WEIGHT.medium },
  back: { top: 6 },
  front: { bottom: 8 },
  empty: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  emptyText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label },
});
