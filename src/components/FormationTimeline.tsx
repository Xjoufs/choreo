/**
 * FormationTimeline — 队形卡片时间轴
 *
 * 底部固定高度的水平滚动列表，显示队形卡片（FormationCard）。
 * 支持：
 * - 点击卡片切换选中队形（SET_SELECTED_FORMATION_ID）
 * - 删除队形（DELETE_FORMATION）
 * - 复制队形（ADD_FORMATION）
 * - 长按进入多选模式，2+ 选中时显示"合并"入口（UI only）
 *
 * 数据来自 ChoreographyContext。
 */
import { Feather } from "@expo/vector-icons";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { Formation } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import { STUDIO_COLORS } from "../constants/theme";
import { useChoreography } from "../state/useChoreography";
import FormationCard from "./FormationCard";

/* ─── ID 生成 ──────────────────────────────────────────── */

function generateFormationId(): string {
  return "f-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ─── 组件 ──────────────────────────────────────────────── */

interface FormationTimelineProps {
  onFormationPress?: (formationId: string) => void;
}

export default function FormationTimeline({
  onFormationPress,
}: FormationTimelineProps = {}) {
  const { state, dispatch } = useChoreography();

  const { formations } = state.choreography;
  const selectedId = state.selectedFormationId;

  /* 多选状态 */
  const [multiSelectIds, setMultiSelectIds] = useState<Set<string>>(new Set());
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);

  const scrollRef = useRef<ScrollView>(null);

  /* ── 事件处理 ────────────────────────────────────────── */

  const handleCardPress = useCallback(
    (formationId: string) => {
      if (isMultiSelectMode) {
        // 多选模式：切换选中状态
        setMultiSelectIds((prev) => {
          const next = new Set(prev);
          if (next.has(formationId)) {
            next.delete(formationId);
          } else {
            next.add(formationId);
          }
          return next;
        });
      } else {
        // 普通模式：切换选中队形；引导流程同时进入独立编辑页。
        dispatch({
          type: "SET_SELECTED_FORMATION_ID",
          payload: onFormationPress
            ? formationId
            : formationId === selectedId ? null : formationId,
        });
        onFormationPress?.(formationId);
      }
    },
    [isMultiSelectMode, dispatch, onFormationPress, selectedId],
  );

  const handleLongPress = useCallback(
    (formationId: string) => {
      // 长按进入多选模式
      if (!isMultiSelectMode) {
        setIsMultiSelectMode(true);
        setMultiSelectIds(new Set([formationId]));
        // 通知 haptic（不影响功能）
      }
    },
    [isMultiSelectMode],
  );

  const handleDelete = useCallback(
    (formationId: string) => {
      dispatch({ type: "DELETE_FORMATION", payload: formationId });
      // 如果在多选模式下删除了卡片，从选择集中移除
      if (isMultiSelectMode) {
        setMultiSelectIds((prev) => {
          const next = new Set(prev);
          next.delete(formationId);
          if (next.size === 0) {
            setIsMultiSelectMode(false);
          }
          return next;
        });
      }
    },
    [dispatch, isMultiSelectMode],
  );

  const handleCopy = useCallback(
    (formation: Formation) => {
      const newFormation: Formation = {
        ...formation,
        formationId: generateFormationId(),
        name: `${formation.name} (副本)`,
        isAIGenerated: false,
        isManuallyEdited: true,
      };
      dispatch({ type: "ADD_FORMATION", payload: newFormation });
      dispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: newFormation.formationId,
      });
    },
    [dispatch],
  );

  const exitMultiSelect = useCallback(() => {
    setIsMultiSelectMode(false);
    setMultiSelectIds(new Set());
  }, []);

  const handleMerge = useCallback(() => {
    // 合并逻辑：下个版本实现
    // 目前只做入口 UI
  }, []);

  /* ── 当前选中卡片索引 ────────────────────────────────── */

  const selectedIndex = useMemo(
    () => formations.findIndex((f) => f.formationId === selectedId),
    [formations, selectedId],
  );
  const selectedFormation = selectedIndex >= 0 ? formations[selectedIndex] : null;
  const markersByFormationId = useMemo(() => {
    const map = new Map<string, FormationMarker>();
    for (const marker of state.choreography.formationMarkers) {
      if (marker.linkedFormationId) {
        map.set(marker.linkedFormationId, marker);
      }
    }
    return map;
  }, [state.choreography.formationMarkers]);

  /* ── 空状态 ──────────────────────────────────────────── */

  if (formations.length === 0) {
    return (
      <View style={styles.container}>
        <View style={styles.inner}>
          <Feather name="film" size={18} color={STUDIO_COLORS.muted} />
          <Text style={styles.emptyText}>暂无队形</Text>
          <Text style={styles.emptyHint}>在右侧编辑器中创建</Text>
        </View>
      </View>
    );
  }

  /* ── 渲染 ────────────────────────────────────────────── */

  return (
    <View style={styles.container}>
      <View style={styles.timelineHeader}>
        <Text style={styles.timelineTitle}>
          队形 {formations.length}
          {selectedFormation ? ` · 当前 ${selectedFormation.name}` : ""}
        </Text>
      </View>

      {/* 多选模式工具栏 */}
      {isMultiSelectMode && (
        <View style={styles.multiSelectBar}>
          <Pressable style={styles.cancelBtn} onPress={exitMultiSelect}>
            <Feather name="x" size={14} color={STUDIO_COLORS.text} />
            <Text style={styles.cancelText}>取消</Text>
          </Pressable>

          <Text style={styles.selectCount}>
            已选 {multiSelectIds.size} 个
          </Text>

          {multiSelectIds.size >= 2 && (
            <Pressable style={styles.mergeBtn} onPress={handleMerge}>
              <Feather name="git-merge" size={14} color="#ffffff" />
              <Text style={styles.mergeText}>合并</Text>
            </Pressable>
          )}
        </View>
      )}

      {/* 水平卡片列表 */}
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {formations.map((formation, index) => {
          const marker = markersByFormationId.get(formation.formationId);
          const unresolvedCount = formation.reviewIssues?.filter(
            (issue) => issue.status === "open",
          ).length ?? 0;
          const requiresReview = formation.needsReview || unresolvedCount > 0;
          return (
            <View key={formation.formationId} style={styles.cardWrap}>
              {requiresReview && (
                <Text style={styles.identityReviewStatus}>
                  {unresolvedCount > 0
                    ? `身份待复核 · ${unresolvedCount} 个区间`
                    : "队形待复核"}
                </Text>
              )}
              {marker && (
                <Text
                  style={[
                    styles.markerStatus,
                    marker.status === "done" && styles.markerStatusDone,
                    marker.status === "error" && styles.markerStatusError,
                  ]}
                >
                  {marker.label} · {formatMarkerStatus(marker.status)}
                </Text>
              )}
              <FormationCard
                formation={formation}
                index={index}
                isSelected={
                  isMultiSelectMode
                    ? false
                    : formation.formationId === selectedId
                }
                isMultiSelected={
                  isMultiSelectMode && multiSelectIds.has(formation.formationId)
                }
                onPress={() => handleCardPress(formation.formationId)}
                onDelete={() => handleDelete(formation.formationId)}
                onCopy={() => handleCopy(formation)}
                onLongPress={() => handleLongPress(formation.formationId)}
              />
            </View>
          );
        })}

        {/* 末尾间距 */}
        <View style={styles.scrollEndPadding} />
      </ScrollView>

      {/* 底部指示文字：普通模式下 */}
      {!isMultiSelectMode && formations.length > 0 && (
        <View style={styles.footerHint}>
          <Text style={styles.footerHintText}>
            长按多选 · 点击卡片编辑队形
          </Text>
        </View>
      )}
    </View>
  );
}

function formatMarkerStatus(status: FormationMarker["status"]): string {
  switch (status) {
    case "draft":
      return "待确认";
    case "done":
      return "已确认";
    case "error":
      return "失败";
    case "running":
      return "生成中";
    case "queued":
      return "排队";
    default:
      return "未生成";
  }
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  container: {
    backgroundColor: STUDIO_COLORS.background,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
    paddingBottom: 5,
  },
  collapsedContainer: {
    paddingBottom: 0,
  },
  collapsedBar: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    backgroundColor: STUDIO_COLORS.surface,
  },
  collapsedText: {
    fontSize: 12,
    fontWeight: "700",
    color: STUDIO_COLORS.accent,
  },
  timelineHeader: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  timelineTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: STUDIO_COLORS.text,
  },
  collapseBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  collapseText: {
    fontSize: 11,
    fontWeight: "700",
    color: STUDIO_COLORS.muted,
  },
  inner: {
    height: 100,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },

  /* ── 空状态 ── */
  emptyText: {
    fontSize: 13,
    fontWeight: "700",
    color: STUDIO_COLORS.muted,
  },
  emptyHint: {
    fontSize: 11,
    color: STUDIO_COLORS.muted,
    fontWeight: "500",
  },

  /* ── 多选工具栏 ── */
  multiSelectBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  cancelBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  cancelText: {
    fontSize: 12,
    fontWeight: "600",
    color: STUDIO_COLORS.text,
  },
  selectCount: {
    fontSize: 13,
    fontWeight: "700",
    color: STUDIO_COLORS.accent,
  },
  mergeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: STUDIO_COLORS.accent,
  },
  mergeText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#ffffff",
  },

  /* ── 水平滚动 ── */
  scrollContent: {
    flexDirection: "row",
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  cardWrap: {
    marginRight: 8,
  },
  markerStatus: {
    marginBottom: 4,
    color: "#B8AEFF",
    fontSize: 11,
    fontWeight: "800",
  },
  identityReviewStatus: {
    marginBottom: 4,
    color: STUDIO_COLORS.warning,
    fontSize: 11,
    fontWeight: "800",
  },
  markerStatusDone: {
    color: STUDIO_COLORS.success,
  },
  markerStatusError: {
    color: STUDIO_COLORS.error,
  },
  scrollEndPadding: {
    width: 6,
  },

  /* ── 底部提示 ── */
  footerHint: {
    alignItems: "center",
    paddingBottom: 4,
  },
  footerHintText: {
    fontSize: 10,
    color: STUDIO_COLORS.muted,
    fontWeight: "500",
  },
});
