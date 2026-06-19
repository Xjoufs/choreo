/**
 * FormationViewer — 只读队形查看页面
 *
 * 用于学生查看老师分享的队形谱。
 * 队形数据来自 ChoreographyContext，全只读。
 * 手机竖屏适配。
 */
import { Feather } from "@expo/vector-icons";
import { useCallback, useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { Formation } from "../types/formation";
import FormationViewerStage from "../components/FormationViewerStage";
import { INK, LINE, MUTED, TEAL } from "../constants/theme";
import { useChoreography } from "../state/useChoreography";

/* ─── 常量 ──────────────────────────────────────────────── */

const STAGE_MAX_WIDTH = 360;

/* ─── 时间格式化 ────────────────────────────────────────── */

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/* ─── 组件 ──────────────────────────────────────────────── */

export default function FormationViewer() {
  const { state: choreo } = useChoreography();

  /* ── 按 videoTime 排序 ─────────────────────────────────── */
  const sortedFormations = useMemo<Formation[]>(() => {
    return [...choreo.choreography.formations].sort(
      (a, b) => a.videoTime - b.videoTime,
    );
  }, [choreo.choreography.formations]);

  /* ── 当前选中的队形索引 ────────────────────────────────── */
  const [currentIndex, setCurrentIndex] = useState(0);
  const currentFormation = sortedFormations[currentIndex] ?? null;

  /* ── 导航 ──────────────────────────────────────────────── */
  const goPrev = useCallback(() => {
    setCurrentIndex((i) => Math.max(0, i - 1));
  }, []);

  const goNext = useCallback(() => {
    setCurrentIndex((i) => Math.min(sortedFormations.length - 1, i + 1));
  }, [sortedFormations.length]);

  const canGoPrev = currentIndex > 0;
  const canGoNext = currentIndex < sortedFormations.length - 1;

  /* ── 空状态 ────────────────────────────────────────────── */
  if (sortedFormations.length === 0) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" />
        <View style={styles.emptyState}>
          <Feather name="map" size={56} color={MUTED} />
          <Text style={styles.emptyTitle}>暂无队形谱</Text>
          <Text style={styles.emptySubtitle}>
            请先在编辑器中创建并导入项目{'\n'}完成后方可在此查看
          </Text>
          <View style={styles.emptyHint}>
            <Feather name="arrow-left" size={14} color={MUTED} />
            <Text style={styles.emptyHintText}>
              前往「Studio Editor」编辑页
            </Text>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  /* ── 主渲染 ────────────────────────────────────────────── */
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />

      {/* 总进度条 */}
      <View style={styles.progressBar}>
        {sortedFormations.map((f, i) => (
          <View
            key={f.formationId}
            style={[
              styles.progressDot,
              i === currentIndex && styles.progressDotActive,
              i < currentIndex && styles.progressDotPast,
            ]}
          />
        ))}
      </View>

      {/* 队形大图 */}
      <View style={styles.stageContainer}>
        <FormationViewerStage dancers={currentFormation?.dancers ?? []} />
      </View>

      {/* 队形信息 */}
      <View style={styles.infoRow}>
        <View style={styles.infoBadge}>
          <Text style={styles.infoBadgeText}>
            F{currentIndex + 1}
          </Text>
        </View>
        <Text style={styles.formationName} numberOfLines={1}>
          {currentFormation?.name ?? ""}
        </Text>
        <View style={styles.timeBadge}>
          <Feather name="clock" size={12} color={MUTED} />
          <Text style={styles.timeText}>
            {currentFormation ? formatTime(currentFormation.videoTime) : "—"}
          </Text>
        </View>
      </View>

      {/* 舞者摘要 */}
      <View style={styles.dancerSummary}>
        <Feather name="users" size={14} color={MUTED} />
        <Text style={styles.dancerSummaryText}>
          {currentFormation?.dancers.length ?? 0} 人
        </Text>
      </View>

      {/* 导航按钮 */}
      <View style={styles.navRow}>
        <NavButton
          icon="chevron-left"
          label="上一队形"
          disabled={!canGoPrev}
          onPress={goPrev}
        />
        <Text style={styles.navIndicator}>
          {currentIndex + 1} / {sortedFormations.length}
        </Text>
        <NavButton
          icon="chevron-right"
          label="下一队形"
          disabled={!canGoNext}
          onPress={goNext}
        />
      </View>

      {/* 队形列表（横向滚动缩略图） */}
      <View style={styles.listSection}>
        <Text style={styles.listSectionTitle}>全部队形</Text>
        <FlatList
          data={sortedFormations}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          keyExtractor={(item) => item.formationId}
          renderItem={({ item, index }) => (
            <FormationThumbnail
              formation={item}
              index={index}
              isCurrent={index === currentIndex}
              onPress={() => setCurrentIndex(index)}
            />
          )}
        />
      </View>
    </SafeAreaView>
  );
}

/* ─── 导航按钮 ──────────────────────────────────────────── */

interface NavButtonProps {
  icon: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}

function NavButton({ icon, label, disabled, onPress }: NavButtonProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.navBtn,
        disabled && styles.navBtnDisabled,
        pressed && !disabled && styles.navBtnPressed,
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      <Feather
        name={icon as any}
        size={20}
        color={disabled ? "#ccc" : "#ffffff"}
      />
      <Text
        style={[
          styles.navBtnLabel,
          disabled && styles.navBtnLabelDisabled,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/* ─── 队形缩略图 ────────────────────────────────────────── */

interface FormationThumbnailProps {
  formation: Formation;
  index: number;
  isCurrent: boolean;
  onPress: () => void;
}

function FormationThumbnail({
  formation,
  index,
  isCurrent,
  onPress,
}: FormationThumbnailProps) {
  return (
    <Pressable
      style={[
        styles.thumb,
        isCurrent && styles.thumbCurrent,
      ]}
      onPress={onPress}
    >
      {/* 微型舞台 */}
      <View style={styles.thumbStage}>
        <SvgMiniStage dancers={formation.dancers} />
      </View>
      <Text
        style={[
          styles.thumbLabel,
          isCurrent && styles.thumbLabelCurrent,
        ]}
        numberOfLines={1}
      >
        F{index + 1}
      </Text>
      <Text style={styles.thumbTime}>
        {formatTime(formation.videoTime)}
      </Text>
    </Pressable>
  );
}

/* ─── 微型舞台 SVG（缩略图用） ──────────────────────────── */

import Svg, {
  Circle as SvgCircle,
  Rect as SvgRect,
  Line as SvgLine,
} from "react-native-svg";

function SvgMiniStage({ dancers }: { dancers: Formation["dancers"] }) {
  return (
    <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
      <SvgRect
        x="5"
        y="5"
        width="90"
        height="90"
        fill="#f5f7f7"
        stroke="#d7dbdd"
        strokeWidth="1.2"
      />
      <SvgRect
        x="25"
        y="94"
        width="50"
        height="3"
        fill="#42494e"
        rx="1"
      />
      <SvgLine
        x1="50" y1="5" x2="50" y2="95"
        stroke="#d7dbdd" strokeWidth="0.8"
      />
      <SvgLine
        x1="5" y1="50" x2="95" y2="50"
        stroke="#d7dbdd" strokeWidth="0.8"
      />
      {dancers.map((d) => (
        <SvgCircle
          key={d.id}
          cx={d.x}
          cy={d.y}
          r="3"
          fill={TEAL}
          stroke="#ffffff"
          strokeWidth="0.8"
        />
      ))}
    </Svg>
  );
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#f7f8f7",
  },

  /* ── 空状态 ── */
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 32,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: INK,
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 15,
    color: MUTED,
    textAlign: "center",
    lineHeight: 22,
  },
  emptyHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#eef9f8",
  },
  emptyHintText: {
    fontSize: 13,
    color: TEAL,
    fontWeight: "600",
  },

  /* ── 进度条 ── */
  progressBar: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
    paddingVertical: 10,
    paddingHorizontal: 24,
  },
  progressDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: LINE,
  },
  progressDotActive: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: TEAL,
  },
  progressDotPast: {
    backgroundColor: "#b0d9d6",
  },

  /* ── 舞台容器 ── */
  stageContainer: {
    paddingHorizontal: 24,
    paddingBottom: 4,
    maxWidth: STAGE_MAX_WIDTH,
    alignSelf: "center",
    width: "100%",
  },

  /* ── 信息行 ── */
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 24,
    paddingVertical: 8,
  },
  infoBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: TEAL,
  },
  infoBadgeText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#ffffff",
  },
  formationName: {
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
    color: INK,
  },
  timeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: LINE,
  },
  timeText: {
    fontSize: 13,
    fontWeight: "600",
    color: MUTED,
    fontVariant: ["tabular-nums"],
  },

  /* ── 舞者摘要 ── */
  dancerSummary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 24,
    paddingVertical: 4,
  },
  dancerSummaryText: {
    fontSize: 13,
    fontWeight: "600",
    color: MUTED,
  },

  /* ── 导航行 ── */
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  navBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: TEAL,
  },
  navBtnDisabled: {
    backgroundColor: "#d4d4d8",
  },
  navBtnPressed: {
    backgroundColor: "#006b68",
  },
  navBtnLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: "#ffffff",
  },
  navBtnLabelDisabled: {
    color: "#ccc",
  },
  navIndicator: {
    fontSize: 14,
    fontWeight: "700",
    color: MUTED,
    minWidth: 48,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },

  /* ── 队形缩略图列表 ── */
  listSection: {
    paddingTop: 8,
    paddingBottom: 20,
  },
  listSectionTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: MUTED,
    paddingHorizontal: 24,
    marginBottom: 8,
  },
  listContent: {
    paddingHorizontal: 24,
    gap: 8,
  },
  thumb: {
    width: 88,
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: LINE,
    backgroundColor: "#ffffff",
    alignItems: "center",
    gap: 3,
  },
  thumbCurrent: {
    borderColor: TEAL,
    backgroundColor: "#eef9f8",
  },
  thumbStage: {
    width: 76,
    height: 50,
    overflow: "hidden",
    borderRadius: 4,
    borderWidth: 0.5,
    borderColor: "#e4e7e8",
  },
  thumbLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: INK,
  },
  thumbLabelCurrent: {
    color: TEAL,
  },
  thumbTime: {
    fontSize: 9,
    fontWeight: "600",
    color: MUTED,
    fontVariant: ["tabular-nums"],
  },
});
