/**
 * FormationCard — 单张队形卡片
 *
 * 显示队形编号、时间点、迷你舞台缩略图、AI/手动状态标签、复制/删除按钮。
 * 支持选中、多选、长按进入多选模式。
 */
import { Feather } from "@expo/vector-icons";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Rect } from "react-native-svg";

import type { Formation } from "../types/formation";
import { INK, LINE, MUTED, TEAL, TEAL_DARK, RED } from "../constants/theme";

/* ─── Props ────────────────────────────────────────────── */

interface FormationCardProps {
  formation: Formation;
  index: number;
  isSelected: boolean;
  isMultiSelected?: boolean;
  onPress: () => void;
  onDelete: () => void;
  onCopy: () => void;
  onLongPress?: () => void;
}

/* ─── 时间格式化 ────────────────────────────────────────── */

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/* ─── 组件 ──────────────────────────────────────────────── */

export default function FormationCard({
  formation,
  index,
  isSelected,
  isMultiSelected = false,
  onPress,
  onDelete,
  onCopy,
  onLongPress,
}: FormationCardProps) {
  const { dancers } = formation;

  return (
    <Pressable
      style={[
        styles.card,
        isSelected && styles.cardSelected,
        isMultiSelected && styles.cardMultiSelected,
      ]}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      {/* 第一行：编号 + 状态标签 */}
      <View style={styles.topRow}>
        <Text
          style={[
            styles.label,
            (isSelected || isMultiSelected) && styles.labelHighlight,
          ]}
        >
          F{index + 1}
        </Text>
        <View
          style={[
            styles.badge,
            formation.isAIGenerated ? styles.badgeAI : styles.badgeManual,
          ]}
        >
          <Text
            style={[
              styles.badgeText,
              formation.isAIGenerated
                ? styles.badgeTextAI
                : styles.badgeTextManual,
            ]}
          >
            {formation.isAIGenerated ? "🤖 AI" : "✋ 手动"}
          </Text>
        </View>
      </View>

      {/* 迷你舞台缩略图 */}
      <View style={styles.miniStage}>
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          {/* 舞台边框 */}
          <Rect
            x="5"
            y="5"
            width="90"
            height="90"
            fill="#f5f7f7"
            stroke="#d7dbdd"
            strokeWidth="1.2"
          />
          {/* 台口线 */}
          <Rect
            x="25"
            y="94"
            width="50"
            height="3"
            fill="#42494e"
            rx="1"
          />
          {/* 网格交叉线 */}
          <Rect
            x="50"
            y="5"
            width="0.8"
            height="90"
            fill="#d7dbdd"
          />
          <Rect
            x="5"
            y="50"
            width="90"
            height="0.8"
            fill="#d7dbdd"
          />
          {/* 舞者点位 */}
          {dancers.map((d) => (
            <Circle
              key={d.id}
              cx={d.x}
              cy={d.y}
              r="3"
              fill={TEAL}
              stroke="#ffffff"
              strokeWidth="0.8"
            />
          ))}

          {/* 空队形提示 */}
          {dancers.length === 0 && (
            <>
              <Rect
                x="35"
                y="45"
                width="30"
                height="10"
                rx="2"
                fill="#e0e4e5"
              />
            </>
          )}
        </Svg>
      </View>

      {/* 时间 + 操作按钮 */}
      <View style={styles.bottomRow}>
        <Text style={styles.time}>{formatTime(formation.videoTime)}</Text>
        <View style={styles.actions}>
          <Pressable
            style={styles.actionBtn}
            onPress={onCopy}
            hitSlop={8}
          >
            <Feather name="copy" size={11} color={MUTED} />
          </Pressable>
          <Pressable
            style={styles.actionBtn}
            onPress={onDelete}
            hitSlop={8}
          >
            <Feather name="x" size={11} color={RED} />
          </Pressable>
        </View>
      </View>
    </Pressable>
  );
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  card: {
    width: 100,
    paddingVertical: 6,
    paddingHorizontal: 8,
    marginRight: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: LINE,
    backgroundColor: "#ffffff",
  },
  cardSelected: {
    borderColor: TEAL,
    backgroundColor: "#eef9f8",
  },
  cardMultiSelected: {
    borderColor: TEAL_DARK,
    backgroundColor: "#dff0ef",
    borderStyle: "dashed",
  },

  /* ── 第一行 ── */
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: "700",
    color: INK,
  },
  labelHighlight: {
    color: TEAL_DARK,
  },

  /* ── 状态标签 ── */
  badge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 3,
  },
  badgeAI: {
    backgroundColor: "#e8f5f4",
  },
  badgeManual: {
    backgroundColor: "#fff3e0",
  },
  badgeText: {
    fontSize: 8,
    fontWeight: "700",
  },
  badgeTextAI: {
    color: TEAL_DARK,
  },
  badgeTextManual: {
    color: "#e65100",
  },

  /* ── 迷你舞台 ── */
  miniStage: {
    width: 84,
    height: 56,
    alignSelf: "center",
    overflow: "hidden",
    borderRadius: 4,
    borderWidth: 0.5,
    borderColor: "#e4e7e8",
  },

  /* ── 底部行 ── */
  bottomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 4,
  },
  time: {
    fontSize: 10,
    fontWeight: "600",
    color: MUTED,
    fontVariant: ["tabular-nums"],
  },
  actions: {
    flexDirection: "row",
    gap: 2,
  },
  actionBtn: {
    width: 20,
    height: 20,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#f2f3f4",
  },
});
