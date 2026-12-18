import { memo } from "react";
import { Line, Path, Rect, Text as SvgText } from "react-native-svg";

import { WORKSPACE_GRID_DIVISIONS } from "./formationStageSizing";
import { tx } from "../i18n/tx";

const CELL = 100 / WORKSPACE_GRID_DIVISIONS;

function FormationStageBackdrop({ workspace = false, grid = true }: { workspace?: boolean; grid?: boolean }) {
  if (workspace) return <>
    <Rect width="100" height="100" fill="#11131A" />
    <Rect width={CELL} height="100" fill="#181B24" />
    <Rect x={100 - CELL} width={CELL} height="100" fill="#181B24" />
    {grid && Array.from({ length: WORKSPACE_GRID_DIVISIONS - 1 }, (_, i) => <Line key={`x${i}`} x1={(i + 1) * CELL} x2={(i + 1) * CELL} y1="0" y2="100" stroke="#262A36" strokeWidth="0.25" />)}
    {grid && Array.from({ length: WORKSPACE_GRID_DIVISIONS - 1 }, (_, i) => <Line key={`y${i}`} x1="0" x2="100" y1={(i + 1) * CELL} y2={(i + 1) * CELL} stroke="#262A36" strokeWidth="0.25" />)}
    <Path d="M48.8 47.9 L51.2 52.1 M48.8 52.1 L51.2 47.9 M50 0 L50 2.5 M50 97.5 L50 100 M0 50 L1.5 50 M98.5 50 L100 50" stroke="#2F80ED" strokeWidth="0.3" />
  </>;
  return (
    <>
      <Rect x="2" y="2" width="96" height="96" fill="#0D0E15" stroke="rgba(255,255,255,0.16)" strokeWidth="0.45" />
      <Path d="M18 98 L18 95 L82 95 L82 98" fill="none" stroke="rgba(247,245,240,0.54)" strokeWidth="0.7" />
      <Rect x="2" y="2" width="96" height="38" fill="#2F80ED" opacity="0.035" />
      <Rect x="2" y="40" width="96" height="30" fill="#ffffff" opacity="0.018" />
      <Rect x="2" y="70" width="96" height="28" fill="#2F80ED" opacity="0.025" />
      <SvgText x="5" y="10" fontSize="2.7" fill="#9699A8" fontWeight="700">{tx("后")}</SvgText>
      <SvgText x="5" y="55" fontSize="2.7" fill="#9699A8" fontWeight="700">{tx("中")}</SvgText>
      <SvgText x="5" y="88" fontSize="2.7" fill="#9699A8" fontWeight="700">{tx("前")}</SvgText>
      <Line x1="50" y1="2" x2="50" y2="98" stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5" />
      <Line x1="2" y1="50" x2="98" y2="50" stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5" />
      <SvgText x="50" y="5.6" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">{tx("舞台后方")}</SvgText>
      <SvgText x="50" y="93.6" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">{tx("舞台前方")}</SvgText>
    </>
  );
}

export default memo(FormationStageBackdrop);
