import { memo } from "react";
import { Circle, G, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { STAGE_COLORS } from "../constants/theme";
import { dancerDisplayColor, dancerInkColor, dancerMarkerLabel } from "../utils/dancerAppearance";
import type { MarkerPart } from "./markerLayers";
import { COMPACT_DOT_RADIUS, DOT_LABEL_RATIO, DOT_RADIUS, UNCERTAIN_RING_RATIO, WORKSPACE_DOT_RADIUS, WORKSPACE_HALO_RADIUS, WORKSPACE_NAME_SIZE, workspaceMarkAt } from "./stageMarks";

/* ─── Props ────────────────────────────────────────────── */

interface DancerMarkerProps {
  dancer: FormationDancer;
  isSelected: boolean;
  workspace?: boolean;
  /** 舞台小的时候把圆点整体放大的倍数（编辑页 workspaceMarkerScale，只读舞台 viewerMarkerScale）；默认 1。 */
  scale?: number;
  /** 小图：只画圆点，不写编号和名字。 */
  compact?: boolean;
  /**
   * 淡色的参考（上一队形、原始站位）：只写圆点里的编号，不写圆点下面的名字。
   * 他多半就站在现在这个位置旁边，两份名字叠成「佳佳佳佳大伟」，一个也读不出来（盲审第十轮 3.19）。
   * 也不套「位置没把握」的圈：那是上一队形的事，套上去像是眼前这个队形还有人没把握（盲审第十轮复查 1.4）。
   */
  reference?: boolean;
  /** 只画其中一份，由改队形页分层画（markerLayers）；不给就整个人一起画。 */
  part?: MarkerPart;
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
function DancerMarker({ dancer, isSelected, workspace = false, scale = 1, compact = false, reference = false, part }: DancerMarkerProps) {
  const fill = dancerDisplayColor(dancer);
  const stroke = isSelected ? STAGE_COLORS.markerText : workspace ? fill : STAGE_COLORS.markerOutline;
  const baseR = workspace ? WORKSPACE_DOT_RADIUS : DOT_RADIUS;
  const r = workspace ? baseR : isSelected ? 5 : baseR;
  const fontSize = workspace ? 2.1 : r * DOT_LABEL_RATIO;
  const label = dancerMarkerLabel(dancer);
  const shown = workspace ? { x: workspaceMarkAt(dancer.x, scale), y: workspaceMarkAt(dancer.y, scale) } : dancer;
  const captionSize = workspace ? WORKSPACE_NAME_SIZE : 3.2;
  const captionY = shown.y + r + captionSize * 1.05;

  if (compact) return <Circle cx={dancer.x} cy={dancer.y} r={COMPACT_DOT_RADIUS} fill={fill} />;

  const transform = scale !== 1 ? `translate(${shown.x} ${shown.y}) scale(${scale}) translate(${-shown.x} ${-shown.y})` : undefined;
  const numberAt = { x: shown.x, y: shown.y + (workspace ? 0.75 : fontSize * 0.36), fontSize, textAnchor: "middle", fontWeight: "bold" } as const;
  // 名字写在圆点下面：先描一圈深色边再填白字，压在网格线或别的圆点上也读得出。
  const name = label.below && !reference ? <>
    <SvgText x={shown.x} y={captionY} fontSize={captionSize} textAnchor="middle" fontWeight="bold"
      fill={STAGE_COLORS.markerHalo} stroke={STAGE_COLORS.markerHalo} strokeWidth={captionSize * 0.28} strokeLinejoin="round">{label.below}</SvgText>
    <SvgText x={shown.x} y={captionY} fontSize={captionSize} textAnchor="middle" fontWeight="bold" fill={STAGE_COLORS.markerText}>{label.below}</SvgText>
  </> : null;
  if (part === "name") return <G transform={transform}>{name}</G>;
  // 编号再描一遍：描边用圆点自己的颜色，蹭到编号的那一点名字被它盖掉。
  if (part === "number") return <G transform={transform}>
    <SvgText {...numberAt} fill={fill} stroke={fill} strokeWidth={fontSize * 0.28} strokeLinejoin="round">{label.inside}</SvgText>
    <SvgText {...numberAt} fill={dancerInkColor(fill)}>{label.inside}</SvgText>
  </G>;

  return (
    <G transform={transform}>
      {(isSelected || workspace) && (
        <Circle
          cx={shown.x}
          cy={shown.y}
          r={workspace ? (isSelected ? 3.4 : WORKSPACE_HALO_RADIUS) : 8}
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
      {dancer.depthUncertain && !dancer.unidentified && !reference && (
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
      <SvgText {...numberAt} fill={dancerInkColor(fill)}>{label.inside}</SvgText>
      {part === "dot" ? null : name}
    </G>
  );
}

export default memo(DancerMarker);
