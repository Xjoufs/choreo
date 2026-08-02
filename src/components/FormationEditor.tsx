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
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from "react-native";
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from "react-native-svg";

import type { FormationDancer } from "../types/formation";
import {
  INK,
  LINE,
  MUTED,
  RED,
  STUDIO_COLORS,
  TEAL,
} from "../constants/theme";
import DancerMarker from "./DancerMarker";
import { useFormationEditor } from "../hooks/useFormationEditor";
import { useAICandidates, type AICandidate } from "../state/AICandidateContext";

/** 紫色（AI 候选点主题色） */
const PURPLE = "#a855f7";
/** 低置信度阈值 */
const LOW_CONF_THRESHOLD = 0.3;

/* ─── 常量 ──────────────────────────────────────────────── */

/** 点击/触摸舞者点位的判定阈值（viewBox 坐标单位） */
const HIT_THRESHOLD = 6;
/** 长按判定时间（ms） */
const LONG_PRESS_DELAY = 600;
/** 判定为拖拽的最小移动距离（viewBox 坐标单位） */
const DRAG_THRESHOLD = 1.5;

/* ─── 组件 ──────────────────────────────────────────────── */

export default function FormationEditor() {
  const stageRef = useRef<View | HTMLDivElement | null>(null);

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

  /* ── AI 候选点 ─────────────────────────────────────── */
  const { candidates, setCandidates, runSummary, expectedPeople } = useAICandidates();

  /* ── 本地状态 ────────────────────────────────────────── */

  const [selectedDancerId, setSelectedDancerId] = useState<number | null>(null);
  const [editingDancerId, setEditingDancerId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [nameInputPos, setNameInputPos] = useState({ x: 0, y: 0 });

  /* ── Debug overlay ──────────────────────────────────── */

  interface DebugInfo {
    clientX: number;
    clientY: number;
    normalizedX: number;
    normalizedY: number;
    rectLeft: number;
    rectTop: number;
    rectWidth: number;
    rectHeight: number;
    source: string;
  }

  const [debugInfo, setDebugInfo] = useState<DebugInfo | null>(null);
  const [showDebug, setShowDebug] = useState(false);

  const updateDebugInfo = useCallback(
    (clientX: number, clientY: number, vx: number, vy: number, source: string) => {
      const el = stageRef.current;
      let rect = { left: 0, top: 0, width: 0, height: 0 };
      if (el && typeof (el as any).getBoundingClientRect === 'function') {
        rect = (el as any).getBoundingClientRect() as DOMRect;
      }
      setDebugInfo({
        clientX,
        clientY,
        normalizedX: vx,
        normalizedY: vy,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        source,
      });
    },
    [],
  );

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
      e.target?.measureInWindow?.(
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

  interface CandidateDragState {
    candidateId: number;
    startX: number;
    startY: number;
    hasMoved: boolean;
  }

  const dragRef = useRef<DragState | null>(null);
  const dragCandidateRef = useRef<CandidateDragState | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [draggingCandidateId, setDraggingCandidateId] = useState<number | null>(null);

  const safeFixed = (v: unknown, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—';

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  /* ── 查找附近候选点 ──────────────────────────────────── */

  const findNearestCandidate = useCallback(
    (vx: number, vy: number): AICandidate | null => {
      let nearest: AICandidate | null = null;
      let minDist = HIT_THRESHOLD;
      for (const c of candidates) {
        const cx = c.x * 100;
        const cy = c.y * 100;
        const dx = cx - vx;
        const dy = cy - vy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < minDist) {
          minDist = dist;
          nearest = c;
        }
      }
      return nearest;
    },
    [candidates],
  );

  /* ── PanResponder ────────────────────────────────────── */

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,

        onPanResponderGrant: (evt: GestureResponderEvent) => {
          const clientX = (evt.nativeEvent as any).clientX ?? evt.nativeEvent.pageX;
          const clientY = (evt.nativeEvent as any).clientY ?? evt.nativeEvent.pageY;
          const pt = screenToViewBox(
            evt.nativeEvent.pageX, evt.nativeEvent.pageY,
            (evt.nativeEvent as any).clientX, (evt.nativeEvent as any).clientY,
          );
          if (!pt) return;

          const vx = pt.x * 100;
          const vy = pt.y * 100;

          // 优先检查 AI 候选点
          const nearestCandidate = findNearestCandidate(vx, vy);
          if (nearestCandidate) {
            updateDebugInfo(clientX, clientY, pt.x, pt.y, 'ai-candidate');
            dragCandidateRef.current = {
              candidateId: nearestCandidate.id,
              startX: pt.x,
              startY: pt.y,
              hasMoved: false,
            };
            setDraggingCandidateId(nearestCandidate.id);

            // 长按删除
            clearLongPress();
            longPressTimerRef.current = setTimeout(() => {
              if (dragCandidateRef.current && !dragCandidateRef.current.hasMoved) {
                setCandidates((prev) =>
                  prev.filter((c) => c.id !== dragCandidateRef.current!.candidateId),
                );
                dragCandidateRef.current = null;
              }
            }, LONG_PRESS_DELAY);
            return;
          }

          // 然后检查正式舞者
          const nearest = findNearestDancer(vx, vy);

          if (nearest) {
            updateDebugInfo(clientX, clientY, pt.x, pt.y, 'dancer');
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
            updateDebugInfo(clientX, clientY, pt.x, pt.y, 'blank');
            dragRef.current = null;
            dragCandidateRef.current = null;
            setSelectedDancerId(null);
            setDraggingCandidateId(null);
            clearLongPress();
          }
        },

        onPanResponderMove: (evt: GestureResponderEvent, _gs: PanResponderGestureState) => {
          const clientX = (evt.nativeEvent as any).clientX ?? evt.nativeEvent.pageX;
          const clientY = (evt.nativeEvent as any).clientY ?? evt.nativeEvent.pageY;
          const pt = screenToViewBox(
            evt.nativeEvent.pageX, evt.nativeEvent.pageY,
            (evt.nativeEvent as any).clientX, (evt.nativeEvent as any).clientY,
          );
          if (!pt) return;

          updateDebugInfo(clientX, clientY, pt.x, pt.y, 'drag');

          const vx = pt.x * 100;
          const vy = pt.y * 100;

          // 处理 AI 候选点拖拽
          if (dragCandidateRef.current) {
            const sx = dragCandidateRef.current.startX * 100;
            const sy = dragCandidateRef.current.startY * 100;
            const dx = vx - sx;
            const dy = vy - sy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > DRAG_THRESHOLD) {
              dragCandidateRef.current.hasMoved = true;
              clearLongPress();
            }

            if (dragCandidateRef.current.hasMoved) {
              setCandidates((prev) =>
                prev.map((c) =>
                  c.id === dragCandidateRef.current!.candidateId
                    ? {
                        ...c,
                        x: pt.x,
                        y: pt.y,
                        stagePoint: {
                          x: Math.round(pt.x * 100 * 100) / 100,
                          y: Math.round(pt.y * 100 * 100) / 100,
                        },
                      }
                    : c,
                ),
              );
              setDraggingCandidateId(dragCandidateRef.current.candidateId);
            }
            return;
          }

          // 处理正式舞者拖拽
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

          // 处理 AI 候选点释放
          if (dragCandidateRef.current) {
            if (!dragCandidateRef.current.hasMoved && pt) {
              // 点击（未移动）在候选点上 → 删除该候选点
              setCandidates((prev) =>
                prev.filter((c) => c.id !== dragCandidateRef.current!.candidateId),
              );
            }
            dragCandidateRef.current = null;
            setDraggingCandidateId(null);
            return;
          }

          if (dragRef.current) {
            if (!dragRef.current.hasMoved && pt) {
              const nearest = findNearestDancer(
                dragRef.current.startX * 100,
                dragRef.current.startY * 100,
              );
              if (nearest && nearest.id === dragRef.current.dancerId) {
                updateDebugInfo(clientX, clientY, nearest.x / 100, nearest.y / 100, 'dancer');
                setEditingDancerId(nearest.id);
                setEditName(nearest.name);
                setNameInputPos({ x: clientX, y: clientY });
              }
            }
            dragRef.current = null;
            setDraggingId(null);
          } else if (pt) {
            updateDebugInfo(clientX, clientY, pt.x, pt.y, 'blank');
            const nearest = findNearestDancer(pt.x * 100, pt.y * 100);
            if (!nearest && selectedFormationId) {
              addDancer(pt.x, pt.y);
            }
          }
        },

        onPanResponderTerminate: () => {
          clearLongPress();
          dragRef.current = null;
          dragCandidateRef.current = null;
          setDraggingId(null);
          setDraggingCandidateId(null);
        },
      }),
    [screenToViewBox, findNearestDancer, findNearestCandidate, selectedFormationId, updateDebugInfo, setCandidates],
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

      // 先检查 AI 候选点
      const nearestCandidate = findNearestCandidate(vx, vy);
      if (nearestCandidate) {
        e.preventDefault();
        setCandidates((prev) =>
          prev.filter((c) => c.id !== nearestCandidate.id),
        );
        return;
      }

      // 再检查正式舞者
      const nearest = findNearestDancer(vx, vy);
      if (nearest) {
        e.preventDefault();
        handleDeleteConfirm(nearest.id);
      }
    };

    (el as HTMLElement).addEventListener("contextmenu", onContextMenu);
    return () =>
      (el as HTMLElement).removeEventListener("contextmenu", onContextMenu);
  }, [findNearestDancer, findNearestCandidate, handleDeleteConfirm, setCandidates]);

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

      {/* ── SVG 舞台 ── */}
      <View
        ref={stageRef as any}
        style={styles.stageWrapper}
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

          {/* AI 候选点（紫色虚线圆） */}
          {candidates.map((c) => (
            <G key={`ai-${c.id}`}>
              <Circle
                cx={c.x * 100}
                cy={c.y * 100}
                r={4}
                fill={draggingCandidateId === c.id ? "#f3e8ff" : "none"}
                stroke={PURPLE}
                strokeWidth={1.5}
                strokeDasharray="3 2"
              />
              <SvgText
                x={c.x * 100}
                y={c.y * 100 - 6}
                fontSize={4}
                fill={PURPLE}
                textAnchor="middle"
                fontWeight="bold"
              >
                AI
              </SvgText>
              <SvgText
                x={c.x * 100}
                y={c.y * 100 + 7}
                fontSize={3}
                fill={PURPLE}
                textAnchor="middle"
                fontWeight="600"
              >
                {Math.round(c.confidence * 100)}%
              </SvgText>
            </G>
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
      <View style={styles.footer}>
        <Text style={styles.footerText}>
          点击空白添加 · 拖拽移动 · {Platform.OS === "web" ? "右键" : "长按"}删除 · 点击编号改名
        </Text>
      </View>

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

      {/* ── Debug overlay（仅保留给 Web 回归检查） ── */}
      {Platform.OS === "web" && <View style={styles.debugSection}>
        <Pressable
          style={styles.debugToggle}
          onPress={() => setShowDebug((v) => !v)}
        >
          <Feather
            name={showDebug ? "chevron-down" : "chevron-right"}
            size={14}
            color={MUTED}
          />
          <Text style={styles.debugToggleText}>
            Debug {debugInfo ? `(${debugInfo.source})` : '(无数据)'}
            {candidates.length > 0 && ` · AI ${candidates.length}/${expectedPeople}`}
          </Text>
        </Pressable>
        {showDebug && (
          <View style={styles.debugPanel}>
            {/* ── Touch/rect info ── */}
            {debugInfo && (
              <>
                <DebugSectionHeader label="Touch" />
                <DebugRow label="clientX/Y" value={`${safeFixed(debugInfo.clientX, 1)}, ${safeFixed(debugInfo.clientY, 1)}`} />
                <DebugRow label="normalized" value={`${safeFixed(debugInfo.normalizedX, 4)}, ${safeFixed(debugInfo.normalizedY, 4)}`} />
                <DebugRow label="source" value={debugInfo.source} />
                <DebugRow label="rect left" value={safeFixed(debugInfo.rectLeft, 1)} />
                <DebugRow label="rect top" value={safeFixed(debugInfo.rectTop, 1)} />
                <DebugRow label="rect width" value={safeFixed(debugInfo.rectWidth, 1)} />
                <DebugRow label="rect height" value={safeFixed(debugInfo.rectHeight, 1)} />
              </>
            )}

            {/* ── AI Candidate info ── */}
            <DebugSectionHeader
              label={`AI Candidates (${candidates.length}/${expectedPeople} expected)`}
            />
            {runSummary && (
              <>
                <DebugRow
                  label="engine"
                  value={`${runSummary.engine}${runSummary.model ? ` / ${runSummary.model}` : ""}`}
                />
                {runSummary.serviceLatencyMs !== undefined && (
                  <DebugRow
                    label="latency"
                    value={`${Math.round(runSummary.serviceLatencyMs)}ms`}
                  />
                )}
                <DebugRow
                  label="raw -> accepted"
                  value={`${runSummary.rawDetected} -> ${runSummary.acceptedCount}/${runSummary.expectedPeople}`}
                />
                <DebugRow
                  label="filtered"
                  value={`${runSummary.rejected.length}`}
                />
                <DebugRow
                  label="degraded"
                  value={`${runSummary.degradedCount}`}
                />
                {runSummary.rejected.slice(0, 5).map((r) => (
                  <DebugRow
                    key={`rejected-${r.id}-${r.reason}`}
                    label={`reject #${r.id}`}
                    value={r.reason}
                  />
                ))}
                {runSummary.error && (
                  <DebugRow
                    label="error"
                    value={runSummary.error}
                  />
                )}
              </>
            )}
            {candidates.length === 0 ? (
              <DebugRow label="(empty)" value="无候选点" />
            ) : (
              candidates.map((c) => {
                const isLowConf = c.confidence < LOW_CONF_THRESHOLD;
                return (
                <View key={c.id} style={styles.debugCandidateBlock}>
                  <Text style={styles.debugCandidateHead}>
                    <Text style={isLowConf ? { color: RED, fontWeight: "700" } : undefined}>
                      #{c.id}  {Math.round(c.confidence * 100)}%{isLowConf ? ' ⚠️低置信' : ''}
                    </Text>
                    {'  '}{c.source}  {c.reason}  {c.calibrated ? '✅' : '⚠️'}
                  </Text>
                  <View style={styles.debugCandidateRow}>
                    <DebugRow
                      label="rawImg"
                      value={`(${safeFixed(c.rawImagePoint.x, 4)}, ${safeFixed(c.rawImagePoint.y, 4)})`}
                    />
                    <DebugRow
                      label="stage"
                      value={`(${safeFixed(c.stagePoint.x, 2)}, ${safeFixed(c.stagePoint.y, 2)})`}
                    />
                    {c.originalStagePoint && (
                      <DebugRow
                        label="original"
                        value={`(${safeFixed(c.originalStagePoint.x, 2)}, ${safeFixed(c.originalStagePoint.y, 2)}) -> (${safeFixed(c.stagePoint.x, 2)}, ${safeFixed(c.stagePoint.y, 2)})`}
                      />
                    )}
                  </View>
                </View>
              );
              })
            )}
          </View>
        )}
      </View>}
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

/* ─── Debug 子组件 ──────────────────────────────────────── */

function DebugRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.debugRow}>
      <Text style={styles.debugLabel}>{label}</Text>
      <Text style={styles.debugValue} selectable>{value}</Text>
    </View>
  );
}

function DebugSectionHeader({ label }: { label: string }) {
  return (
    <Text style={styles.debugSectionHeader}>{label}</Text>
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
    flex: 1,
    margin: 12,
    aspectRatio: 1,
    alignSelf: "center",
    maxWidth: 400,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: 24,
    backgroundColor: "#0D0E15",
    position: "relative",
    overflow: "hidden",
    maxHeight: 400,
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

  /* ── Debug ── */
  debugSection: {
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  debugToggle: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 6,
    paddingHorizontal: 12,
    gap: 4,
  },
  debugToggleText: {
    fontSize: 11,
    color: MUTED,
    fontWeight: "500",
  },
  debugPanel: {
    paddingHorizontal: 12,
    paddingBottom: 8,
    gap: 2,
  },
  debugSectionHeader: {
    fontSize: 10,
    fontWeight: "700",
    color: PURPLE,
    marginTop: 4,
    marginBottom: 2,
    letterSpacing: 0.3,
  },
  debugCandidateBlock: {
    marginBottom: 4,
    paddingLeft: 4,
    borderLeftWidth: 2,
    borderLeftColor: PURPLE + "40",
  },
  debugCandidateHead: {
    fontSize: 9,
    fontWeight: "600",
    color: INK,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
    marginBottom: 1,
  },
  debugCandidateRow: {
    gap: 1,
  },
  debugRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 1,
  },
  debugLabel: {
    fontSize: 10,
    color: MUTED,
    fontWeight: "600",
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
  },
  debugValue: {
    fontSize: 10,
    color: INK,
    fontFamily: Platform.OS === "web" ? "monospace" : undefined,
  },
});
