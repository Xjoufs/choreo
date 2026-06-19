/**
 * FormationViewerStage — 只读舞台 SVG 组件
 *
 * 在 100×100 viewBox 中渲染舞台网格和舞者点位。
 * 没有交互、没有拖拽、没有编辑功能。
 * 用于学生查看老师分享的队形谱。
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { INK, MUTED, TEAL, LINE } from "../constants/theme";

/* ─── Props ────────────────────────────────────────────── */

interface FormationViewerStageProps {
  dancers: FormationDancer[];
}

/* ─── 舞者颜色池（避免全部同色） ────────────────────────── */

const DANCER_COLORS = [
  "#00877e", // teal
  "#df302c", // red
  "#f2a122", // amber
  "#6366f1", // indigo
  "#7c3aed", // violet
  "#0891b2", // cyan
  "#d97706", // orange
  "#059669", // emerald
];

function getDancerColor(index: number): string {
  return DANCER_COLORS[index % DANCER_COLORS.length];
}

/* ─── 组件 ──────────────────────────────────────────────── */

export default function FormationViewerStage({ dancers }: FormationViewerStageProps) {
  return (
    <View style={styles.wrapper}>
      <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        {/* 舞台边框 */}
        <Rect
          x="2"
          y="2"
          width="96"
          height="96"
          fill="#fbfcfc"
          stroke="#9fa6aa"
          strokeWidth="0.45"
        />

        {/* 台口线 */}
        <Path
          d="M18 98 L18 95 L82 95 L82 98"
          fill="none"
          stroke="#42494e"
          strokeWidth="0.7"
        />

        {/* 十字网格线 */}
        <Line
          x1="50" y1="2" x2="50" y2="98"
          stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
        />
        <Line
          x1="2" y1="50" x2="98" y2="50"
          stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
        />

        {/* 舞台方向标签 */}
        <SvgText
          x="50"
          y="1.5"
          fontSize="2.5"
          fill={MUTED}
          textAnchor="middle"
          fontWeight="700"
        >
          UPSTAGE
        </SvgText>
        <SvgText
          x="50"
          y="99.5"
          fontSize="2.5"
          fill={MUTED}
          textAnchor="middle"
          fontWeight="700"
        >
          DOWNSTAGE
        </SvgText>

        {/* 舞者点位 */}
        {dancers.map((dancer, index) => (
          <G key={dancer.id}>
            {/* 外发光圈 */}
            <Circle
              cx={dancer.x}
              cy={dancer.y}
              r={5}
              fill="none"
              stroke={getDancerColor(index)}
              strokeWidth={0.3}
              opacity={0.3}
            />
            {/* 主圆 */}
            <Circle
              cx={dancer.x}
              cy={dancer.y}
              r={4}
              fill={getDancerColor(index)}
              stroke="#ffffff"
              strokeWidth={1.0}
            />
            {/* 编号 */}
            <SvgText
              x={dancer.x}
              y={dancer.y + 1.5}
              fontSize={4}
              fill="#ffffff"
              textAnchor="middle"
              fontWeight="bold"
            >
              {dancer.name || String(dancer.id)}
            </SvgText>
          </G>
        ))}

        {/* 空状态提示 */}
        {dancers.length === 0 && (
          <SvgText
            x="50"
            y="45"
            fontSize="4"
            fill={MUTED}
            textAnchor="middle"
            fontWeight="600"
          >
            此队形暂无舞者
          </SvgText>
        )}
      </Svg>
    </View>
  );
}



/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
    aspectRatio: 1,
    alignSelf: "center",
    maxWidth: 400,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#fbfcfc",
    overflow: "hidden",
  },
});
