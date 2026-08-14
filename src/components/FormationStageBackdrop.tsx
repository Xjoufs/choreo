import React from "react";
import { Line, Path, Rect, Text as SvgText } from "react-native-svg";

export default function FormationStageBackdrop() {
  return (
    <>
      <Rect x="2" y="2" width="96" height="96" fill="#0D0E15" stroke="rgba(255,255,255,0.16)" strokeWidth="0.45" />
      <Path d="M18 98 L18 95 L82 95 L82 98" fill="none" stroke="rgba(247,245,240,0.54)" strokeWidth="0.7" />
      <Rect x="2" y="2" width="96" height="38" fill="#8878ff" opacity="0.035" />
      <Rect x="2" y="40" width="96" height="30" fill="#ffffff" opacity="0.018" />
      <Rect x="2" y="70" width="96" height="28" fill="#8878ff" opacity="0.025" />
      <SvgText x="5" y="10" fontSize="2.7" fill="#9699A8" fontWeight="700">后</SvgText>
      <SvgText x="5" y="55" fontSize="2.7" fill="#9699A8" fontWeight="700">中</SvgText>
      <SvgText x="5" y="88" fontSize="2.7" fill="#9699A8" fontWeight="700">前</SvgText>
      <Line x1="50" y1="2" x2="50" y2="98" stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5" />
      <Line x1="2" y1="50" x2="98" y2="50" stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5" />
      <SvgText x="50" y="1" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">舞台后方</SvgText>
      <SvgText x="50" y="99.5" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">舞台前方</SvgText>
    </>
  );
}
