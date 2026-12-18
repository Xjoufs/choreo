import React from "react";
import { Pressable, StyleSheet, View, type GestureResponderEvent } from "react-native";
import Svg, { G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STUDIO_COLORS } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import FormationStageBackdrop from "./FormationStageBackdrop";
import { tx } from "../i18n/tx";
import { unidentifiedHitAt } from "../cv/viewOptions";

interface FormationViewerStageProps {
  dancers: FormationDancer[];
  /** 要标出来的编号（复核页「几号是谁」里选中的人）。 */
  highlightIds?: number[];
  /** 舞台边长（点）；给了 onPressUnidentified 时用来算点中了谁。 */
  side?: number;
  /** 点到"?"位（没认出来的人）时调用；不给时舞台只读（cards-snap 设计稿第六节）。 */
  onPressUnidentified?: () => void;
}

/** 只读舞台里，舞台坐标的 0 和 100 离画布边的距离（画布单位）。圆点半径是 4。 */
export const STAGE_INSET = 6;

export default function FormationViewerStage({ dancers, highlightIds, side = 0, onPressUnidentified }: FormationViewerStageProps) {
  const unknown = onPressUnidentified ? dancers.filter((dancer) => dancer.unidentified) : [];
  const handlePress = (event: GestureResponderEvent) => {
    if (onPressUnidentified && unidentifiedHitAt(unknown, event.nativeEvent.locationX, event.nativeEvent.locationY, side, STAGE_INSET)) onPressUnidentified();
  };
  const stage = (
    <View style={styles.wrapper}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <FormationStageBackdrop />
        {/* 人的位置整体往里收一点（0–100 画在 6–94）：站在舞台最边上的人圆点完整可见，不被边框切掉一半。 */}
        <G transform={`translate(${STAGE_INSET} ${STAGE_INSET}) scale(${(100 - 2 * STAGE_INSET) / 100})`}>
          {dancers.map((dancer) => (
            // "?"位的 id 只是占位：选中某个编号时不能把"?"一起标出来（否则等于告诉用户"?"是几号）。
            <DancerMarker key={dancer.id} dancer={dancer} isSelected={!dancer.unidentified && (highlightIds?.includes(dancer.id) ?? false)} />
          ))}
        </G>
        {dancers.length === 0 && (
          <SvgText x="50" y="50" fontSize="4" fill={STUDIO_COLORS.muted} textAnchor="middle" fontWeight="600">
            {tx("此队形暂无舞者")}
          </SvgText>
        )}
      </Svg>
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
    borderRadius: 24,
    backgroundColor: "#0D0E15",
    overflow: "hidden",
  },
});
