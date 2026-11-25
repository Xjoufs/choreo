import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STUDIO_COLORS } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import FormationStageBackdrop from "./FormationStageBackdrop";
import { tx } from "../i18n/tx";

interface FormationViewerStageProps {
  dancers: FormationDancer[];
  /** 要标出来的编号（复核页「几号是谁」里选中的人）。 */
  highlightIds?: number[];
}

/** 只读舞台里，舞台坐标的 0 和 100 离画布边的距离（画布单位）。圆点半径是 4。 */
export const STAGE_INSET = 6;

export default function FormationViewerStage({ dancers, highlightIds }: FormationViewerStageProps) {
  return (
    <View style={styles.wrapper}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <FormationStageBackdrop />
        {/* 人的位置整体往里收一点（0–100 画在 6–94）：站在舞台最边上的人圆点完整可见，不被边框切掉一半。 */}
        <G transform={`translate(${STAGE_INSET} ${STAGE_INSET}) scale(${(100 - 2 * STAGE_INSET) / 100})`}>
          {dancers.map((dancer) => (
            <DancerMarker key={dancer.id} dancer={dancer} isSelected={highlightIds?.includes(dancer.id) ?? false} />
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
