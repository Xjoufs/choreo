import { Feather } from "@expo/vector-icons";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from "react-native";
import { getFormationStageSize } from "./formationStageSizing";
import Svg, { Line, Path, Rect, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import { MUTED, STUDIO_COLORS, TEAL } from "../constants/theme";
import DancerMarker from "./DancerMarker";
import { useFormationEditor } from "../hooks/useFormationEditor";

/* ─── 常量 ──────────────────────────────────────────────── */

/** 点击/触摸舞者点位的判定阈值（viewBox 坐标单位） */
const HIT_THRESHOLD = 6;
/** 长按判定时间（ms） */
const LONG_PRESS_DELAY = 600;
/** 判定为拖拽的最小移动距离（viewBox 坐标单位） */
const DRAG_THRESHOLD = 1.5;

/* ─── 组件 ──────────────────────────────────────────────── */

interface FormationEditorProps {
  showToolbar?: boolean;
  showFooter?: boolean;
}

export default function FormationEditor({
  showToolbar = true,
  showFooter = true,
}: FormationEditorProps) {
  const stageRef = useRef<View | HTMLDivElement | null>(null);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const stageSize = getFormationStageSize(windowWidth, windowHeight);

  const editor = useFormationEditor(stageRef);

  const {
    selectedFormation,
    selectedFormationId,
    canUndo,
    canRedo,
    stageLayoutRef,
    screenToViewBox,
    addDancer,
    moveDancer,
    deleteDancer,
    renameDancer,
    setDancerDepthLayer,
    copyFormation,
    undo,
    redo,
  } = editor;

  /* ── 本地状态 ────────────────────────────────────────── */

  const [selectedDancerId, setSelectedDancerId] = useState<number | null>(null);
  const [editingDancerId, setEditingDancerId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [nameInputPos, setNameInputPos] = useState({ x: 0, y: 0 });

  const dancers = selectedFormation?.dancers ?? [];
  const selectedDancer = dancers.find((d) => d.id === selectedDancerId) ?? null;

  /* ── 查找附近舞者 ────────────────────────────────────── */

  const findNearestDancer = useCallback(
    (vx: number, vy: number): FormationDancer | null => {
      let nearest: FormationDancer | null = null;
      let minDist = HIT_THRESHOLD;
      for (const d of dancers) {
        const dx = d.x - vx;
        const dy = d.y - vy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < minDist) {
          minDist = dist;
          nearest = d;
        }
      }
      return nearest;
    },
    [dancers],
  );

  /* ── 布局测量 ────────────────────────────────────────── */

  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const stage = stageRef.current as View | null;
      stage?.measureInWindow?.(
        (x: number, y: number, width: number, height: number) => {
          stageLayoutRef.current = { x, y, width, height };
        },
      );
      const { width, height } = e.nativeEvent.layout;
      if (width > 0 && height > 0) {
        const cur = stageLayoutRef.current;
        stageLayoutRef.current = { ...cur, width, height };
      }
    },
    [stageLayoutRef],
  );

  /* ── 拖拽状态 ────────────────────────────────────────── */

  interface DragState {
    dancerId: number;
    startX: number;
    startY: number;
    hasMoved: boolean;
  }

  const dragRef = useRef<DragState | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  /* ── PanResponder ────────────────────────────────────── */

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,

        onPanResponderGrant: (evt: GestureResponderEvent) => {
          const pt = screenToViewBox(
            evt.nativeEvent.pageX, evt.nativeEvent.pageY,
            (evt.nativeEvent as any).clientX, (evt.nativeEvent as any).clientY,
          );
          if (!pt) return;

          const vx = pt.x * 100;
          const vy = pt.y * 100;

          const nearest = findNearestDancer(vx, vy);

          if (nearest) {
            dragRef.current = {
              dancerId: nearest.id,
              startX: pt.x,
              startY: pt.y,
              hasMoved: false,
            };
            setSelectedDancerId(nearest.id);

            clearLongPress();
            longPressTimerRef.current = setTimeout(() => {
              if (dragRef.current && !dragRef.current.hasMoved) {
                handleDeleteConfirm(nearest.id);
                dragRef.current = null;
              }
            }, LONG_PRESS_DELAY);
          } else {
            dragRef.current = null;
            setSelectedDancerId(null);
            clearLongPress();
          }
        },

        onPanResponderMove: (evt: GestureResponderEvent, _gs: PanResponderGestureState) => {
          const pt = screenToViewBox(
            evt.nativeEvent.pageX, evt.nativeEvent.pageY,
            (evt.nativeEvent as any).clientX, (evt.nativeEvent as any).clientY,
          );
          if (!pt) return;

          const vx = pt.x * 100;
          const vy = pt.y * 100;

          if (dragRef.current) {
            const sx = dragRef.current.startX * 100;
            const sy = dragRef.current.startY * 100;
            const dx = vx - sx;
            const dy = vy - sy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > DRAG_THRESHOLD) {
              dragRef.current.hasMoved = true;
              clearLongPress();
            }

            if (dragRef.current.hasMoved) {
              moveDancer(dragRef.current.dancerId, pt.x, pt.y);
              setDraggingId(dragRef.current.dancerId);
            }
          }
        },

        onPanResponderRelease: (evt: GestureResponderEvent) => {
          clearLongPress();

          const clientX = (evt.nativeEvent as any).clientX ?? evt.nativeEvent.pageX;
          const clientY = (evt.nativeEvent as any).clientY ?? evt.nativeEvent.pageY;
          const pt = screenToViewBox(
            evt.nativeEvent.pageX, evt.nativeEvent.pageY,
            (evt.nativeEvent as any).clientX, (evt.nativeEvent as any).clientY,
          );

          if (dragRef.current) {
            if (!dragRef.current.hasMoved && pt) {
              const nearest = findNearestDancer(
                dragRef.current.startX * 100,
                dragRef.current.startY * 100,
              );
              if (nearest && nearest.id === dragRef.current.dancerId) {
                setEditingDancerId(nearest.id);
                setEditName(nearest.name);
                setNameInputPos({ x: clientX, y: clientY });
              }
            }
            dragRef.current = null;
            setDraggingId(null);
          } else if (pt) {
            const nearest = findNearestDancer(pt.x * 100, pt.y * 100);
            if (!nearest && selectedFormationId) {
              addDancer(pt.x, pt.y);
            }
          }
        },

        onPanResponderTerminate: () => {
          clearLongPress();
          dragRef.current = null;
          setDraggingId(null);
        },
      }),
    [screenToViewBox, findNearestDancer, selectedFormationId],
  );

  /* ── 删除确认 ────────────────────────────────────────── */

  const handleDeleteConfirm = useCallback(
    (dancerId: number) => {
      const dancer = dancers.find((d) => d.id === dancerId);
      const label = dancer?.name ?? String(dancerId);

      if (Platform.OS === "web") {
        const confirmed = window.confirm(`确定删除舞者 ${label}？`);
        if (confirmed) {
          deleteDancer(dancerId);
          if (selectedDancerId === dancerId) {
            setSelectedDancerId(null);
          }
        }
      } else {
        Alert.alert("删除舞者", `确定删除舞者 ${label}？`, [
          { text: "取消", style: "cancel" },
          {
            text: "删除",
            style: "destructive",
            onPress: () => {
              deleteDancer(dancerId);
              if (selectedDancerId === dancerId) {
                setSelectedDancerId(null);
              }
            },
          },
        ]);
      }
    },
    [dancers, deleteDancer, selectedDancerId],
  );

  /* ── 右键删除（Web） ──────────────────────────────────── */

  useEffect(() => {
    if (Platform.OS !== "web") return;

    const el = stageRef.current;
    if (!el) return;

    const onContextMenu = (e: MouseEvent) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const vx = ((e.clientX - rect.left) / rect.width) * 100;
      const vy = ((e.clientY - rect.top) / rect.height) * 100;

      const nearest = findNearestDancer(vx, vy);
      if (nearest) {
        e.preventDefault();
        handleDeleteConfirm(nearest.id);
      }
    };

    (el as HTMLElement).addEventListener("contextmenu", onContextMenu);
    return () =>
      (el as HTMLElement).removeEventListener("contextmenu", onContextMenu);
  }, [findNearestDancer, handleDeleteConfirm]);

  /* ── 名称编辑提交 ────────────────────────────────────── */

  const submitRename = useCallback(() => {
    if (editingDancerId !== null && editName.trim()) {
      renameDancer(editingDancerId, editName);
    }
    setEditingDancerId(null);
  }, [editingDancerId, editName, renameDancer]);

  /* ── 空状态 ──────────────────────────────────────────── */

  if (!selectedFormation) {
    return (
      <View style={styles.container}>
        <EmptyState
          message="请先创建一个队形"
          onAction={editor.addFormation}
          actionLabel="+ 新建队形"
        />
      </View>
    );
  }

  /* ── 渲染 ────────────────────────────────────────────── */

  return (
    <View style={styles.container}>
      {/* ── 工具栏 ── */}
      {showToolbar && (
        <View style={styles.toolbar}>
          <Text style={styles.formationName} numberOfLines={1}>
            {String(selectedFormation.name ?? '')}
          </Text>
          <Text style={styles.dancerCount}>
            {dancers.length} 人
          </Text>
          <View style={styles.toolbarActions}>
            <ToolButton
              icon="copy"
              label="复制"
              onPress={copyFormation}
            />
            <ToolButton
              icon="rotate-ccw"
              label="撤销"
              disabled={!canUndo}
              onPress={undo}
            />
            <ToolButton
              icon="rotate-cw"
              label="重做"
              disabled={!canRedo}
              onPress={redo}
            />
          </View>
        </View>
      )}

      {/* ── SVG 舞台 ── */}
      <View
        ref={stageRef as any}
        style={[styles.stageWrapper, { width: stageSize, height: stageSize }]}
        onLayout={handleLayout}
      >
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          {/* 舞台边框 */}
          <Rect
            x="2"
            y="2"
            width="96"
            height="96"
            fill="#0D0E15"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="0.45"
          />
          {/* 台口线 */}
          <Path
            d="M18 98 L18 95 L82 95 L82 98"
            fill="none"
            stroke="rgba(247,245,240,0.54)"
            strokeWidth="0.7"
          />
          {/* 网格线 */}
          <Rect x="2" y="2" width="96" height="38" fill="#8878ff" opacity="0.035" />
          <Rect x="2" y="40" width="96" height="30" fill="#ffffff" opacity="0.018" />
          <Rect x="2" y="70" width="96" height="28" fill="#8878ff" opacity="0.025" />
          <SvgText x="5" y="10" fontSize="2.7" fill="#9699A8" fontWeight="700">
            后
          </SvgText>
          <SvgText x="5" y="55" fontSize="2.7" fill="#9699A8" fontWeight="700">
            中
          </SvgText>
          <SvgText x="5" y="88" fontSize="2.7" fill="#9699A8" fontWeight="700">
            前
          </SvgText>
          <Line
            x1="50" y1="2" x2="50" y2="98"
            stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />
          <Line
            x1="2" y1="50" x2="98" y2="50"
            stroke="rgba(255,255,255,0.09)" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />

          {/* 舞者点位 */}
          {dancers.map((dancer) => (
            <DancerMarker
              key={dancer.id}
              dancer={dancer}
              isSelected={selectedDancerId === dancer.id || draggingId === dancer.id}
            />
          ))}

          {/* 舞台方向标签 */}
          <SvgText x="50" y="1" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">
            舞台后方
          </SvgText>
          <SvgText x="50" y="99.5" fontSize="2.5" fill="#9699A8" textAnchor="middle" fontWeight="700">
            舞台前方
          </SvgText>

          {/* 操作提示 */}
          {dancers.length === 0 && (
            <SvgText
              x="50"
              y="45"
              fontSize="4"
              fill="#9699A8"
              textAnchor="middle"
              fontWeight="600"
            >
              点击舞台添加舞者
            </SvgText>
          )}
        </Svg>

        {/* ── 触摸层（PanResponder） ── */}
        <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers} />
      </View>

      {selectedDancer && (
        <View style={styles.depthControls}>
          <Text style={styles.depthLabel}>
            {selectedDancer.name || selectedDancer.id}
            {selectedDancer.depthUncertain ? " · 深度待定" : ""}
          </Text>
          {(["back", "middle", "front"] as const).map((layer) => (
            <Pressable
              key={layer}
              style={[
                styles.depthBtn,
                selectedDancer.depthLayer === layer && styles.depthBtnActive,
              ]}
              onPress={() => setDancerDepthLayer(selectedDancer.id, layer)}
            >
              <Text
                style={[
                  styles.depthBtnText,
                  selectedDancer.depthLayer === layer && styles.depthBtnTextActive,
                ]}
              >
                {layer === "back" ? "后" : layer === "middle" ? "中" : "前"}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {/* ── 底部操作提示 ── */}
      {showFooter && (
        <View style={styles.footer}>
          <Text style={styles.footerText}>
            点击空白添加 · 拖拽移动 · {Platform.OS === "web" ? "右键" : "长按"}删除 · 点击编号改名
          </Text>
        </View>
      )}

      {/* ── 名称编辑输入框 ── */}
      {editingDancerId !== null && (
        <View
          style={[
            styles.nameInputOverlay,
            {
              top: Math.max(0, nameInputPos.y - 120),
              left: Math.max(0, nameInputPos.x - 60),
            },
          ]}
        >
          <TextInput
            style={styles.nameInput}
            value={editName}
            onChangeText={setEditName}
            onSubmitEditing={submitRename}
            onBlur={submitRename}
            autoFocus
            selectTextOnFocus
            placeholder="舞者名称"
          />
        </View>
      )}

    </View>
  );
}

/* ─── 子组件 ────────────────────────────────────────────── */

interface ToolButtonProps {
  icon: string;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}

function ToolButton({ icon, label, disabled, onPress }: ToolButtonProps) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.toolBtn,
        disabled && styles.toolBtnDisabled,
        pressed && !disabled && styles.toolBtnPressed,
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      <Feather
        name={icon as any}
        size={16}
        color={disabled ? "rgba(247,245,240,0.28)" : STUDIO_COLORS.text}
      />
      <Text
        style={[styles.toolBtnLabel, disabled && styles.toolBtnLabelDisabled]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

interface EmptyStateProps {
  message: string;
  onAction: () => void;
  actionLabel: string;
}

function EmptyState({ message, onAction, actionLabel }: EmptyStateProps) {
  return (
    <View style={styles.emptyState}>
      <Feather name="users" size={40} color={MUTED} />
      <Text style={styles.emptyText}>{message}</Text>
      <Pressable style={styles.createBtn} onPress={() => onAction()}>
        <Feather name="plus" size={18} color="#fff" />
        <Text style={styles.createBtnText}>{actionLabel}</Text>
      </Pressable>
    </View>
  );
}

/* ─── 样式 ──────────────────────────────────────────────── */

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
    minHeight: 300,
  },

  /* ── 工具栏 ── */
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
    gap: 8,
  },
  formationName: {
    fontSize: 15,
    fontWeight: "700",
    color: STUDIO_COLORS.text,
    flex: 1,
  },
  dancerCount: {
    fontSize: 13,
    fontWeight: "600",
    color: STUDIO_COLORS.muted,
    marginRight: 4,
  },
  toolbarActions: {
    flexDirection: "row",
    gap: 4,
  },
  toolBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 9,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.raised,
  },
  toolBtnPressed: {
    backgroundColor: "rgba(136,120,255,0.18)",
    borderColor: "rgba(136,120,255,0.46)",
  },
  toolBtnDisabled: {
    opacity: 0.5,
    backgroundColor: STUDIO_COLORS.surface,
  },
  toolBtnLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: STUDIO_COLORS.text,
  },
  toolBtnLabelDisabled: {
    color: "rgba(247,245,240,0.28)",
  },

  /* ── 舞台 ── */
  stageWrapper: {
    margin: 12,
    aspectRatio: 1,
    alignSelf: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: 24,
    backgroundColor: "#0D0E15",
    position: "relative",
    overflow: "hidden",
  },

  /* ── 底部提示 ── */
  footer: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  footerText: {
    fontSize: 11,
    color: STUDIO_COLORS.muted,
    textAlign: "center",
    fontWeight: "500",
  },
  depthControls: {
    marginHorizontal: 12,
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: 14,
    backgroundColor: STUDIO_COLORS.surface,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  depthLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: STUDIO_COLORS.text,
    marginRight: 4,
  },
  depthBtn: {
    minWidth: 34,
    minHeight: 30,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: STUDIO_COLORS.raised,
  },
  depthBtnActive: {
    borderColor: STUDIO_COLORS.accent,
    backgroundColor: "rgba(136,120,255,0.16)",
  },
  depthBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: STUDIO_COLORS.muted,
  },
  depthBtnTextActive: {
    color: STUDIO_COLORS.accent,
  },

  /* ── 空状态 ── */
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
    padding: 32,
  },
  emptyText: {
    fontSize: 15,
    color: STUDIO_COLORS.muted,
    fontWeight: "500",
    textAlign: "center",
  },
  createBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 13,
    backgroundColor: STUDIO_COLORS.accent,
  },
  createBtnText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
  },

  /* ── 名称编辑 ── */
  nameInputOverlay: {
    position: "absolute",
    width: 120,
    zIndex: 100,
  },
  nameInput: {
    backgroundColor: STUDIO_COLORS.raised,
    borderWidth: 2,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 14,
    fontWeight: "600",
    color: STUDIO_COLORS.text,
    textAlign: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 4,
  },

});
