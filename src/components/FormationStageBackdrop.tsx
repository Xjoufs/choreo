import { memo } from "react";
import { Line, Path, Rect } from "react-native-svg";

import { STAGE_COLORS } from "../constants/theme";
import { WORKSPACE_GRID_DIVISIONS } from "./formationStageSizing";
import { wingWidth } from "./stageMarks";

const CELL = 100 / WORKSPACE_GRID_DIVISIONS;

/** 只读舞台上前沿那道线离底边多远（画布的百分之几）：写「舞台前方」的地方按它对齐。 */
export const STAGE_FRONT_LINE_FROM_BOTTOM = 5;

/**
 * 舞台的地面。只画线，不写字：「舞台后方 / 舞台前方」由用它的地方用普通文字写（12 号字起），
 * 不跟着舞台缩成看不清的小字。plain：小图用，只有地面、侧幕和前沿。前沿线离底边多远见 STAGE_FRONT_LINE_FROM_BOTTOM。
 * 左右两条深色是侧幕，每一处舞台都画，和改队形页一样宽：以前只有改队形页有，站在侧幕候场的人到了播放页看着像站在台边上
 *（盲审第九轮 2.13）。
 */
function FormationStageBackdrop({ workspace = false, grid = true, plain = false, frontGap = 0, inset = 0, zoom = 1 }: {
  workspace?: boolean; grid?: boolean; plain?: boolean;
  /** 前沿那道线在正中间断开多宽（画布单位）：「舞台前方」几个字写在断开的地方，线不从字上划过去。0 = 不断开。 */
  frontGap?: number;
  /** 舞台四边留了多少空（画布单位），小图放大了几倍：侧幕按它们挪。 */
  inset?: number;
  zoom?: number;
}) {
  if (workspace) return <>
    <Rect width="100" height="100" fill={STAGE_COLORS.floorEditor} />
    <Rect width={CELL} height="100" fill={STAGE_COLORS.wing} />
    <Rect x={100 - CELL} width={CELL} height="100" fill={STAGE_COLORS.wing} />
    {grid && Array.from({ length: WORKSPACE_GRID_DIVISIONS - 1 }, (_, i) => <Line key={`x${i}`} x1={(i + 1) * CELL} x2={(i + 1) * CELL} y1="0" y2="100" stroke={STAGE_COLORS.grid} strokeWidth="0.25" />)}
    {grid && Array.from({ length: WORKSPACE_GRID_DIVISIONS - 1 }, (_, i) => <Line key={`y${i}`} x1="0" x2="100" y1={(i + 1) * CELL} y2={(i + 1) * CELL} stroke={STAGE_COLORS.grid} strokeWidth="0.25" />)}
    <Path d="M48.8 47.9 L51.2 52.1 M48.8 52.1 L51.2 47.9 M50 0 L50 2.5 M50 97.5 L50 100 M0 50 L1.5 50 M98.5 50 L100 50" stroke={STAGE_COLORS.axis} strokeWidth="0.3" />
  </>;
  const wing = wingWidth(inset, zoom);
  const wings = wing > 0 ? <>
    <Rect width={wing} height="100" fill={STAGE_COLORS.wing} />
    <Rect x={100 - wing} width={wing} height="100" fill={STAGE_COLORS.wing} />
  </> : null;
  if (plain) return <>
    <Rect width="100" height="100" fill={STAGE_COLORS.floor} />
    {wings}
    <Path d="M14 97 L86 97" fill="none" stroke={STAGE_COLORS.front} strokeWidth="2" strokeLinecap="round" />
  </>;
  return (
    <>
      <Rect width="100" height="100" fill={STAGE_COLORS.floor} />
      {wings}
      {/* 前沿（观众那一边）：一道亮线加两个折角，一眼看出哪边是前。 */}
      <Path d={frontGap > 0 ? `M18 98 L18 95 L${50 - frontGap / 2} 95 M${50 + frontGap / 2} 95 L82 95 L82 98` : "M18 98 L18 95 L82 95 L82 98"}
        fill="none" stroke={STAGE_COLORS.front} strokeWidth="0.7" />
      <Line x1="50" y1="2" x2="50" y2="98" stroke={STAGE_COLORS.line} strokeWidth="0.35" strokeDasharray="1.5 1.5" />
      <Line x1="2" y1="50" x2="98" y2="50" stroke={STAGE_COLORS.line} strokeWidth="0.35" strokeDasharray="1.5 1.5" />
    </>
  );
}

export default memo(FormationStageBackdrop);
