/**
 * TransitionPreview — 队形间过渡动画预览
 *
 * 在舞台 SVG 上播放两个相邻队形之间的舞者点位平移动画。
 * - 相同 id 的舞者：线性插值从 A 位置到 B 位置
 * - A 有 B 没有：淡出
 * - B 有 A 没有：淡入
 * - id 缺失/不匹配：安全 fallback（原地消失/出现）
 *
 * 动画使用 requestAnimationFrame，时长 1.5 秒，支持播放/停止/重播。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Circle, Line, Rect, Text as SvgText } from "react-native-svg";

import type { Formation, FormationDancer } from "../types/formation";
import { INK, LINE, MUTED, RED, TEAL } from "../constants/theme";

/* ─── 常量 ────────────────────────────────────────────── */

/** 动画总时长（毫秒） */
const DURATION = 1500;
/** 淡入/淡出时长（毫秒） */
const FADE_DURATION = 600;

/* ─── 插值 ────────────────────────────────────────────── */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/* ─── 动画舞者状态 ──────────────────────────────────────── */

interface AnimatedDancer {
  id: number;
  name: string;
  x: number;
  y: number;
  opacity: number;
  isMatched: boolean;
}

/* ─── 匹配逻辑 ────────────────────────────────────────── */

interface MatchedEntry {
  id: number;
  name: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  type: "matched" | "fadeout" | "fadein";
}

function buildDancerTransition(
  dancersA: FormationDancer[],
  dancersB: FormationDancer[],
): MatchedEntry[] {
  const result: MatchedEntry[] = [];
  const matchedInA = new Set<number>();

  // 1) 按 id 匹配：相同 id 的舞者平滑移动
  for (const da of dancersA) {
    const db = dancersB.find((d) => d.id === da.id);
    if (db) {
      result.push({
        id: da.id,
        name: da.name,
        from: { x: da.x, y: da.y },
        to: { x: db.x, y: db.y },
        type: "matched",
      });
      matchedInA.add(da.id);
    }
  }

  // 2) A 中有但 B 中没有 → 淡出
  for (const da of dancersA) {
    if (!matchedInA.has(da.id)) {
      result.push({
        id: da.id,
        name: da.name,
        from: { x: da.x, y: da.y },
        to: { x: da.x, y: da.y },
        type: "fadeout",
      });
    }
  }

  // 3) B 中有但 A 中没有 → 淡入
  for (const db of dancersB) {
    if (!dancersA.find((d) => d.id === db.id)) {
      result.push({
        id: db.id,
        name: db.name,
        from: { x: db.x, y: db.y },
        to: { x: db.x, y: db.y },
        type: "fadein",
      });
    }
  }

  // 4) id 缺失/不匹配 → 安全 fallback（上面逻辑已覆盖：找不到匹配就淡入/淡出）

  return result;
}

/* ─── Props ────────────────────────────────────────────── */

interface TransitionPreviewProps {
  formationA: Formation;
  formationB: Formation;
  visible: boolean;
  onClose: () => void;
}

/* ─── 组件 ────────────────────────────────────────────── */

export default function TransitionPreview({
  formationA,
  formationB,
  visible,
  onClose,
}: TransitionPreviewProps) {
  const [progress, setProgress] = useState(0); // 0–1
  const [isPlaying, setIsPlaying] = useState(false);
  const rafRef = useRef<number | null>(null);
  const startTimeRef = useRef<number | null>(null);

  // 预先计算匹配关系（只在 formations 改变时重新计算）
  const dancerMap = React.useMemo(
    () => buildDancerTransition(formationA.dancers, formationB.dancers),
    [formationA.dancers, formationB.dancers],
  );

  /* ── 计算当前插值舞者 ────────────────────────────────── */

  const currentDancers: AnimatedDancer[] = dancerMap.map((d) => {
    let x: number, y: number, opacity: number;

    if (d.type === "matched") {
      // 线性插值
      x = lerp(d.from.x, d.to.x, progress);
      y = lerp(d.from.y, d.to.y, progress);
      opacity = 1;
    } else if (d.type === "fadeout") {
      // 原地淡出
      x = d.from.x;
      y = d.from.y;
      const fadeT = Math.min(progress * (DURATION / FADE_DURATION), 1);
      opacity = 1 - fadeT;
    } else {
      // 原地淡入
      x = d.to.x;
      y = d.to.y;
      const fadeT = Math.min(progress * (DURATION / FADE_DURATION), 1);
      opacity = fadeT;
    }

    return { id: d.id, name: d.name, x, y, opacity, isMatched: d.type === "matched" };
  });

  /* ── 动画循环 ────────────────────────────────────────── */

  const animate = useCallback((timestamp: number) => {
    if (startTimeRef.current === null) {
      startTimeRef.current = timestamp;
    }
    const elapsed = timestamp - startTimeRef.current;
    const t = Math.min(elapsed / DURATION, 1);
    setProgress(t);

    if (t < 1) {
      rafRef.current = requestAnimationFrame(animate);
    } else {
      setIsPlaying(false);
    }
  }, []);

  const startAnimation = useCallback(() => {
    setProgress(0);
    startTimeRef.current = null;
    setIsPlaying(true);
    rafRef.current = requestAnimationFrame(animate);
  }, [animate]);

  const stopAnimation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setIsPlaying(false);
    setProgress(0);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) {
      stopAnimation();
    } else {
      startAnimation();
    }
  }, [isPlaying, startAnimation, stopAnimation]);

  // 组件卸载时清理
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  // 每次 visible 变化时重置
  useEffect(() => {
    if (!visible) {
      stopAnimation();
    }
    // 仅在 visible 变化时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!visible) return null;

  return (
    <View style={styles.overlay}>
      {/* ── 标题栏 ── */}
      <View style={styles.header}>
        <View style={styles.headerInfo}>
          <Text style={styles.title}>过渡预览</Text>
          <Text style={styles.subtitle}>
            {formationA.name} → {formationB.name}
          </Text>
        </View>
        <Pressable style={styles.closeBtn} onPress={onClose} hitSlop={8}>
          <Text style={styles.closeBtnText}>✕</Text>
        </Pressable>
      </View>

      {/* ── SVG 舞台 ── */}
      <View style={styles.stageBoard}>
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          {/* 舞台边框 */}
          <Rect
            x="2" y="2" width="96" height="96"
            fill="#fbfcfc" stroke={LINE} strokeWidth="0.45"
          />
          {/* 台口线 */}
          <Rect
            x="18" y="95" width="64" height="3"
            fill="#42494e" rx="1"
          />
          {/* 网格线 */}
          <Line
            x1="50" y1="2" x2="50" y2="98"
            stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />
          <Line
            x1="2" y1="50" x2="98" y2="50"
            stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />

          {/* 平移轨迹的参考线 */}
          {dancerMap
            .filter((d) => d.type === "matched")
            .map((d) => (
              <Line
                key={`trail-${d.id}`}
                x1={d.from.x} y1={d.from.y}
                x2={d.to.x} y2={d.to.y}
                stroke={LINE}
                strokeWidth="0.3"
                strokeDasharray="1.2 1.2"
              />
            ))}

          {/* 舞者点位 */}
          {currentDancers.map((d) => {
            if (d.opacity <= 0.01) return null;
            return (
              <Circle
                key={d.id}
                cx={d.x}
                cy={d.y}
                r={3.5}
                fill={d.isMatched || d.opacity > 0.5 ? TEAL : "transparent"}
                stroke="#ffffff"
                strokeWidth={0.8}
                opacity={d.opacity}
              />
            );
          })}

          {/* 舞者编号 */}
          {currentDancers.map((d) => {
            if (d.opacity < 0.25) return null;
            return (
              <SvgText
                key={`label-${d.id}`}
                x={d.x}
                y={d.y + 1.2}
                fontSize={2.8}
                fill="#ffffff"
                textAnchor="middle"
                fontWeight="700"
                opacity={d.opacity}
              >
                {d.name || String(d.id)}
              </SvgText>
            );
          })}

          {/* 空状态 */}
          {currentDancers.length === 0 && (
            <SvgText
              x="50" y="48"
              fontSize="4" fill={MUTED}
              textAnchor="middle" fontWeight="600"
            >
              队形中无舞者
            </SvgText>
          )}
        </Svg>
      </View>

      {/* ── 控制栏 ── */}
      <View style={styles.controls}>
        <Pressable
          style={[styles.playBtn, isPlaying && styles.playBtnActive]}
          onPress={handleTogglePlay}
        >
          <Text style={[styles.playBtnText, isPlaying && styles.playBtnTextActive]}>
            {isPlaying ? "■ 停止" : "▶ 播放"}
          </Text>
        </Pressable>

        {/* 进度条 */}
        <View style={styles.progressBar}>
          <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
        </View>

        <Text style={styles.progressText}>
          {(progress * 100).toFixed(0)}%
        </Text>
      </View>
    </View>
  );
}

/* ─── 样式 ────────────────────────────────────────────── */

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(255, 255, 255, 0.97)",
    zIndex: 100,
    padding: 12,
  },

  /* ── 标题栏 ── */
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  headerInfo: {
    flex: 1,
  },
  title: {
    fontSize: 15,
    fontWeight: "700",
    color: INK,
  },
  subtitle: {
    fontSize: 12,
    fontWeight: "500",
    color: MUTED,
    marginTop: 2,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#f2f3f4",
    alignItems: "center",
    justifyContent: "center",
  },
  closeBtnText: {
    fontSize: 14,
    fontWeight: "700",
    color: INK,
  },

  /* ── 舞台 ── */
  stageBoard: {
    flex: 1,
    marginVertical: 12,
    aspectRatio: 1,
    alignSelf: "center",
    maxWidth: 400,
    maxHeight: 400,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#fbfcfc",
    overflow: "hidden",
  },

  /* ── 控制栏 ── */
  controls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  playBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: TEAL,
  },
  playBtnActive: {
    backgroundColor: RED,
  },
  playBtnText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
  },
  playBtnTextActive: {
    color: "#ffffff",
  },
  progressBar: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: LINE,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: TEAL,
    borderRadius: 3,
  },
  progressText: {
    fontSize: 12,
    fontWeight: "600",
    color: MUTED,
    fontVariant: ["tabular-nums"],
    width: 36,
    textAlign: "right",
  },
});
