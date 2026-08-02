import React from "react";
import { Circle, G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STUDIO_COLORS } from "../constants/theme";

/* ─── Props ────────────────────────────────────────────── */

interface DancerMarkerProps {
  dancer: FormationDancer;
  isSelected: boolean;
}

/**
 * DancerMarker — SVG 舞者点位
 *
 * 在 100×100 viewBox 中渲染一个圆形舞者标记和编号标签。
 * ViewBox 坐标直接使用 dancer.x / dancer.y（0–100）。
 */
export default function DancerMarker({ dancer, isSelected }: DancerMarkerProps) {
  const fill = isSelected ? STUDIO_COLORS.accent : STUDIO_COLORS.text;
  const stroke = isSelected ? "rgba(255,255,255,0.76)" : "rgba(9,10,15,0.84)";
  const r = isSelected ? 5 : 4;
  const fontSize = isSelected ? 5.5 : 5;

  return (
    <G>
      {isSelected && (
        <Circle
          cx={dancer.x}
          cy={dancer.y}
          r={8}
          fill={STUDIO_COLORS.accentGlow}
        />
      )}
      {dancer.depthUncertain && (
        <Circle
          cx={dancer.x}
          cy={dancer.y}
          r={7}
          fill="none"
          stroke="#f2a122"
          strokeWidth={0.9}
          strokeDasharray="2 1.5"
        />
      )}
      <Circle
        cx={dancer.x}
        cy={dancer.y}
        r={r}
        fill={fill}
        stroke={stroke}
        strokeWidth={1.2}
      />
      <SvgText
        x={dancer.x}
        y={dancer.y + 7}
        fontSize={fontSize}
        fill={STUDIO_COLORS.text}
        textAnchor="middle"
        fontWeight="bold"
      >
        {dancer.name || String(dancer.id)}
      </SvgText>
    </G>
  );
}
