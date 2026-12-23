import { memo } from "react";
import { Circle, G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STAGE_COLORS } from "../constants/theme";
import { dancerDisplayColor, dancerMarkerLabel } from "../utils/dancerAppearance";
import { COMPACT_DOT_RADIUS, DOT_LABEL_RATIO, DOT_RADIUS, UNCERTAIN_RING_RATIO, WORKSPACE_DOT_RADIUS } from "./stageMarks";

/* ─── Props ────────────────────────────────────────────── */

interface DancerMarkerProps {
  dancer: FormationDancer;
  isSelected: boolean;
  workspace?: boolean;
  /** 舞台小的时候把圆点整体放大的倍数（编辑页 workspaceMarkerScale，只读舞台 viewerMarkerScale）；默认 1。 */
  scale?: number;
  /** 小图：只画圆点，不写编号和名字。 */
  compact?: boolean;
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
function DancerMarker({ dancer, isSelected, workspace = false, scale = 1, compact = false }: DancerMarkerProps) {
  const fill = dancerDisplayColor(dancer);
  const stroke = isSelected ? STAGE_COLORS.markerText : workspace ? fill : STAGE_COLORS.markerOutline;
  const baseR = workspace ? WORKSPACE_DOT_RADIUS : DOT_RADIUS;
  const r = workspace ? baseR : isSelected ? 5 : baseR;
  const fontSize = workspace ? 2.1 : r * DOT_LABEL_RATIO;
  const label = dancerMarkerLabel(dancer);
  // 编辑页：站在舞台最边上的人，圆点只在画的时候往里收到整个露出来（最多挪一个圆点半径），
  // 位置数据不变。以前圆点有一半画在舞台框外面被切掉。
  const edge = workspace ? 3 * scale : 0;
  const at = (value: number) => edge > 0 ? Math.min(100 - edge, Math.max(edge, value)) : value;
  const shown = workspace && (at(dancer.x) !== dancer.x || at(dancer.y) !== dancer.y) ? { ...dancer, x: at(dancer.x), y: at(dancer.y) } : dancer;
  const captionSize = workspace ? 1.8 : 3.2;
  const captionY = shown.y + r + captionSize * 1.05;

  if (compact) return <Circle cx={dancer.x} cy={dancer.y} r={COMPACT_DOT_RADIUS} fill={fill} />;

  return (
    <G transform={scale !== 1 ? `translate(${shown.x} ${shown.y}) scale(${scale}) translate(${-shown.x} ${-shown.y})` : undefined}>
      {(isSelected || workspace) && (
        <Circle
          cx={shown.x}
          cy={shown.y}
          r={workspace ? (isSelected ? 3.4 : 3) : 8}
          fill={fill}
          opacity={0.22}
        />
      )}
      {dancer.unidentified && (
        // "?"位：一圈白色虚线，表示可以点它补点名（cards-snap 设计稿第六节）。
        <Circle
          cx={shown.x}
          cy={shown.y}
          r={r + baseR * 0.45}
          fill="none"
          stroke={STAGE_COLORS.markerText}
          opacity={0.85}
          strokeWidth={0.6 * baseR / 4}
          strokeDasharray={`${1.2 * baseR / 4} ${1 * baseR / 4}`}
        />
      )}
      {dancer.depthUncertain && !dancer.unidentified && (
        // 前后位置没把握的人：一圈橙色虚线，大小跟着圆点走（圆点半径的 1.75 倍，和复核页的舞台一致）。
        // 以前固定 r=7：编辑页的圆点只有 2.3，圈有三个圆点大，相邻的人圈圈相套、盖住别人的编号。
        <Circle
          cx={shown.x}
          cy={shown.y}
          r={baseR * UNCERTAIN_RING_RATIO}
          fill="none"
          stroke={STAGE_COLORS.uncertain}
          strokeWidth={0.9 * baseR / 4}
          strokeDasharray={`${2 * baseR / 4} ${1.5 * baseR / 4}`}
        />
      )}
      <Circle
        cx={shown.x}
        cy={shown.y}
        r={r}
        fill={fill}
        stroke={stroke}
        strokeWidth={workspace ? 0.6 : 1.2}
      />
      <SvgText
        x={shown.x}
        y={shown.y + (workspace ? 0.75 : fontSize * 0.36)}
        fontSize={fontSize}
        fill={STAGE_COLORS.markerText}
        textAnchor="middle"
        fontWeight="bold"
      >
        {label.inside}
      </SvgText>
      {label.below ? <>
        {/* 名字写在圆点下面：先描一圈深色边再填白字，压在网格线或别的圆点上也读得出。 */}
        <SvgText x={shown.x} y={captionY} fontSize={captionSize} textAnchor="middle" fontWeight="bold"
          fill={STAGE_COLORS.markerHalo} stroke={STAGE_COLORS.markerHalo} strokeWidth={captionSize * 0.28} strokeLinejoin="round">{label.below}</SvgText>
        <SvgText x={shown.x} y={captionY} fontSize={captionSize} textAnchor="middle" fontWeight="bold" fill={STAGE_COLORS.markerText}>{label.below}</SvgText>
      </> : null}
    </G>
  );
}

export default memo(DancerMarker);
