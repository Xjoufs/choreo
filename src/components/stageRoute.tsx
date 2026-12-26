/** 舞台上一个人的走位线和要去的位置：换位时照常画，站定时预告下一步画得淡（FormationMotionStage 用）。 */
import { Circle, Line, Polyline, Text as SvgText } from "react-native-svg";

import { STUDIO_COLORS } from "../constants/theme";
import type { DancerMove } from "../cv/formationTimeline";
import { trajectoryRuns } from "../cv/viewOptions";

/** strength：1 是换位时的深浅；「只看某人」时别人的、站定时预告的都比它淡。 */
export function routeLine(move: DancerMove, colour: string, strength: number) {
  // 真实轨迹：看到的段实线、补的 / 可疑的段虚线；没有轨迹就是虚直线。都用这个人的走位颜色。
  if (move.path && move.path.length > 1) {
    return trajectoryRuns(move.path).map((run, index) => (
      <Polyline key={`path-${move.id}-${index}`} points={run.points} fill="none" stroke={colour}
        strokeWidth={run.seen ? "0.8" : "0.5"} strokeDasharray={run.seen ? undefined : "1.2 1.2"}
        strokeLinejoin="round" strokeLinecap="round" opacity={0.85 * strength} />
    ));
  }
  return (
    <Line key={`path-${move.id}`} x1={move.from.x} y1={move.from.y} x2={move.to.x} y2={move.to.y}
      stroke={colour} strokeWidth="0.6" strokeDasharray="1.6 1.4" opacity={0.75 * strength} />
  );
}

/** to 是画布上的位置（舞台四边的留空已经算进去）。 */
export function routeTarget(id: number, to: { x: number; y: number }, colour: string, opacity: number) {
  const labelX = Math.min(97, to.x + 4.4);
  const labelY = Math.max(3, to.y - 4.4);
  return [
    <Circle key={`target-${id}`} cx={to.x} cy={to.y} r="5" fill="none"
      stroke={colour} strokeWidth="0.8" opacity={opacity} />,
    <Circle key={`target-badge-${id}`} cx={labelX} cy={labelY} r="2.2" fill={STUDIO_COLORS.background}
      stroke={colour} strokeWidth="0.4" opacity={opacity} />,
    <SvgText key={`target-number-${id}`} x={labelX} y={labelY + 1} fontSize="2.8" fill={STUDIO_COLORS.text}
      textAnchor="middle" fontWeight="700" opacity={opacity}>{id}</SvgText>,
  ];
}
