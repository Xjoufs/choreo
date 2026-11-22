import { memo } from "react";
import { Circle, G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { dancerDisplayColor } from "../utils/dancerAppearance";

/** 「位置没把握」的虚线圈半径是圆点半径的这么多倍。 */
export const UNCERTAIN_RING_RATIO = 1.75;

/* ─── Props ────────────────────────────────────────────── */

interface DancerMarkerProps {
  dancer: FormationDancer;
  isSelected: boolean;
  workspace?: boolean;
}

/**
 * DancerMarker — SVG 舞者点位
 *
 * 在 100×100 viewBox 中渲染一个圆形舞者标记和编号标签。
 * ViewBox 坐标直接使用 dancer.x / dancer.y（0–100）。
 *
 * memo：拖动时 FormationEditor 每帧重渲染，只有被拖动的舞者拿到新的 dancer
 * 对象，其余舞者的 props 引用不变，整段 SVG 子树可以跳过。
 */
function DancerMarker({ dancer, isSelected, workspace = false }: DancerMarkerProps) {
  const fill = dancerDisplayColor(dancer);
  const stroke = isSelected ? "#FFFFFF" : workspace ? fill : "rgba(255,255,255,0.76)";
  const baseR = workspace ? 2.3 : 4;
  const r = workspace ? baseR : isSelected ? 5 : baseR;
  const fontSize = workspace ? 2.1 : isSelected ? 4.5 : 4;

  return (
    <G transform={workspace ? `translate(${dancer.x} ${dancer.y}) scale(1 1.75) translate(${-dancer.x} ${-dancer.y})` : undefined}>
      {(isSelected || workspace) && (
        <Circle
          cx={dancer.x}
          cy={dancer.y}
          r={workspace ? (isSelected ? 3.4 : 3) : 8}
          fill={fill}
          opacity={0.22}
        />
      )}
      {dancer.depthUncertain && (
        // 前后位置没把握的人：一圈橙色虚线，大小跟着圆点走（圆点半径的 1.75 倍，和复核页的舞台一致）。
        // 以前固定 r=7：编辑页的圆点只有 2.3，圈有三个圆点大，相邻的人圈圈相套、盖住别人的编号。
        <Circle
          cx={dancer.x}
          cy={dancer.y}
          r={baseR * UNCERTAIN_RING_RATIO}
          fill="none"
          stroke="#f2a122"
          strokeWidth={0.9 * baseR / 4}
          strokeDasharray={`${2 * baseR / 4} ${1.5 * baseR / 4}`}
        />
      )}
      <Circle
        cx={dancer.x}
        cy={dancer.y}
        r={r}
        fill={fill}
        stroke={stroke}
        strokeWidth={workspace ? 0.6 : 1.2}
      />
      <SvgText
        x={dancer.x}
        y={dancer.y + (workspace ? 0.75 : 1.5)}
        fontSize={fontSize}
        fill="#FFFFFF"
        textAnchor="middle"
        fontWeight="bold"
      >
        {dancer.name || String(dancer.id)}
      </SvgText>
    </G>
  );
}

export default memo(DancerMarker);
