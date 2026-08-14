import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STUDIO_COLORS } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import FormationStageBackdrop from "./FormationStageBackdrop";

interface FormationViewerStageProps {
  dancers: FormationDancer[];
}

export default function FormationViewerStage({ dancers }: FormationViewerStageProps) {
  return (
    <View style={styles.wrapper}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <FormationStageBackdrop />
        {dancers.map((dancer) => (
          <DancerMarker key={dancer.id} dancer={dancer} isSelected={false} />
        ))}
        {dancers.length === 0 && (
          <SvgText x="50" y="50" fontSize="4" fill={STUDIO_COLORS.muted} textAnchor="middle" fontWeight="600">
            此队形暂无舞者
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
