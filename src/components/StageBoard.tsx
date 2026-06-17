import { Feather } from "@expo/vector-icons";
import { useRef, useMemo } from "react";
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from "react-native";
import Svg, {
  Circle,
  G,
  Line,
  Path,
  Rect,
  Text as SvgText,
} from "react-native-svg";

import type { EditMode, StagePoint, StageCalibration, Segment, Dancer } from "../types";
import { INK, LINE, MUTED, RED, TEAL, TEAL_SOFT, AMBER } from "../constants/theme";
import { calibratedVideoToStage, findNearestPointIndex } from "../utils/stageCoords";

/** Hit-threshold for tapping correction points (in viewBox units). */
const HIT_THRESHOLD = 4;

function mapStagePoint(
  point: StagePoint,
  calibration: StageCalibration | null,
): StagePoint {
  if (!calibration?.calibrated) return point;
  return calibratedVideoToStage(point.x, point.y, 100, 100, calibration);
}

function mapSvgPath(
  pathD: string,
  calibration: StageCalibration | null,
): string {
  if (!calibration?.calibrated) return pathD;
  return pathD.replace(
    /(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/g,
    (_match, rawX: string, rawY: string) => {
      const point = mapStagePoint(
        { x: Number(rawX), y: Number(rawY) },
        calibration,
      );
      return `${point.x} ${point.y}`;
    },
  );
}

/* ─── Props ────────────────────────────────────────────── */

interface StageBoardProps {
  /** All dancers from context (replaces direct mock import). */
  dancers: Dancer[];
  segment: Segment;
  selectedId: number;
  /** Correction points to render (context-managed, per dancer). */
  correctionPoints: StagePoint[];
  /** Computed corrected path string from interpolation. */
  correctedPath: string;
  /** Multi-segment corrected paths for Split mode. */
  correctedPaths: string[];
  /** Currently active edit mode. */
  editMode: EditMode;
  /** Currently selected correction point index. */
  selectedPointIndex: number | null;
  /** Stage calibration data (T-018). null = uncalibrated. */
  calibration: StageCalibration | null;
  /** Whether the selected dancer is visible. */
  visible: boolean;
  /** Whether only the selected dancer should render. */
  solo: boolean;
  /** Path strength, used for correction path geometry and rendering weight. */
  pathStrength: number;
  /** Four-point calibration capture mode. */
  calibrationMode: boolean;
  /** Points already captured for the current manual calibration. */
  calibrationPoints: StagePoint[];
  onSelect: (id: number) => void;
  onStrengthChange: (strength: number) => void;
  onCalibrationPoint: (point: StagePoint) => void;
  /** Called when a correction point is selected via tap. */
  onPointSelect: (index: number) => void;
  /** Called when a point's coordinates change during drag. */
  onPointMove: (index: number, point: StagePoint) => void;
  /** Called when the stage blank area is tapped (Add Point mode). */
  onStageTap: (point: StagePoint) => void;
  /** Called when a correction point is tapped (Delete Point mode). */
  onPointDelete: (index: number) => void;
  /** Called when a correction point is tapped (Split mode). */
  onPointSplit: (index: number) => void;
}

/* ─── Component ────────────────────────────────────────── */

export default function StageBoard({
  dancers,
  segment,
  selectedId,
  correctionPoints,
  correctedPath,
  correctedPaths,
  editMode,
  selectedPointIndex,
  onSelect,
  onStrengthChange,
  onPointSelect,
  onPointMove,
  onStageTap,
  onPointDelete,
  onPointSplit,
  calibration,
  visible,
  solo,
  pathStrength,
  calibrationMode,
  calibrationPoints,
  onCalibrationPoint,
}: StageBoardProps) {
  const mappedDancers = useMemo(
    () =>
      dancers.map((dancer) => ({
        ...dancer,
        position: mapStagePoint(dancer.position, calibration),
        aiPath: mapSvgPath(dancer.aiPath, calibration),
      })),
    [dancers, calibration],
  );
  const selected =
    mappedDancers.find((dancer) => dancer.id === selectedId) ??
    mappedDancers[0];
  const visibleDancers = useMemo(
    () =>
      mappedDancers.filter((dancer) => {
        if (solo) return visible && dancer.id === selectedId;
        if (!visible && dancer.id === selectedId) return false;
        return true;
      }),
    [mappedDancers, selectedId, solo, visible],
  );
  const showSelectedLayer = visible && !!selected;
  const mappedCorrectionPoints = useMemo(
    () => correctionPoints.map((point) => mapStagePoint(point, calibration)),
    [correctionPoints, calibration],
  );
  const mappedCorrectedPath = useMemo(
    () => mapSvgPath(correctedPath, calibration),
    [correctedPath, calibration],
  );
  const mappedCorrectedPaths = useMemo(
    () => correctedPaths.map((pathD) => mapSvgPath(pathD, calibration)),
    [correctedPaths, calibration],
  );
  const correctionStrokeWidth = 0.4 + (pathStrength / 100) * 0.5;
  const correctionOpacity = Math.max(0.35, pathStrength / 100);

  /* ── Layout measurement ──────────────────────────────── */
  const stageLayout = useRef({ x: 0, y: 0, width: 0, height: 0 });

  const handleLayout = (e: LayoutChangeEvent) => {
    // Measure the view relative to the window for accurate coordinate mapping
    e.target?.measureInWindow?.(
      (x: number, y: number, width: number, height: number) => {
        stageLayout.current = { x, y, width, height };
      },
    );
    // Fallback: use layout event bounds
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      stageLayout.current.width = width;
      stageLayout.current.height = height;
    }
  };

  /* ── Coordinate helper ───────────────────────────────── */
  const screenToStage = (pageX: number, pageY: number): StagePoint => {
    const { x, y, width, height } = stageLayout.current;
    const sx = ((pageX - x) / width) * 100;
    const sy = ((pageY - y) / height) * 100;
    return {
      x: Math.round(Math.max(0, Math.min(100, sx)) * 100) / 100,
      y: Math.round(Math.max(0, Math.min(100, sy)) * 100) / 100,
    };
  };

  /* ── PanResponder for edit modes ─────────────────────── */
  const isEditing =
    calibrationMode || editMode !== "Select" || correctionPoints.length > 0;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => isEditing,
        onMoveShouldSetPanResponder: () => editMode === "Move" && selectedPointIndex !== null,

        onPanResponderGrant: (evt: GestureResponderEvent, _gs: PanResponderGestureState) => {
          const pt = screenToStage(evt.nativeEvent.pageX, evt.nativeEvent.pageY);

          if (calibrationMode) {
            onCalibrationPoint(pt);
            return;
          }

          const nearest = findNearestPointIndex(pt, correctionPoints, HIT_THRESHOLD);

          switch (editMode) {
            case "Select":
              if (nearest >= 0) onPointSelect(nearest);
              break;
            case "Move":
              if (nearest >= 0) {
                onPointSelect(nearest);
              }
              break;
            case "Add Point":
              onStageTap(pt);
              break;
            case "Delete Point":
              if (nearest >= 0) onPointDelete(nearest);
              break;
            case "Split":
              if (nearest >= 0) onPointSplit(nearest);
              break;
          }
        },

        onPanResponderMove: (evt: GestureResponderEvent, _gs: PanResponderGestureState) => {
          if (editMode !== "Move" || selectedPointIndex === null) return;
          const pt = screenToStage(evt.nativeEvent.pageX, evt.nativeEvent.pageY);
          onPointMove(selectedPointIndex, pt);
        },

        onPanResponderRelease: () => {
          // Move mode: finalize after drag end (coordinates already updated)
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isEditing, editMode, selectedPointIndex, correctionPoints, calibrationMode],
  );

  /* ── SVG path rendering ──────────────────────────────── */
  const showCorrected = showSelectedLayer && mappedCorrectedPath.length > 0;
  const showSplitPaths = showSelectedLayer && mappedCorrectedPaths.length >= 2;

  return (
    <View style={styles.stageWrap}>
      <Text style={styles.stageLabelTop}>UPSTAGE</Text>
      {/* Calibration indicator (T-018) */}
      {calibration?.calibrated && (
        <View style={styles.calibrationBadge}>
          <Text style={styles.calibrationText}>📐 Calibrated</Text>
        </View>
      )}
      <View style={styles.stageBoard} onLayout={handleLayout}>
        {/* ── SVG layer ── */}
        <Svg viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
          {/* Stage border */}
          <Rect
            x="2"
            y="2"
            width="96"
            height="96"
            fill="#fbfcfc"
            stroke="#9fa6aa"
            strokeWidth="0.45"
          />
          {/* Proscenium line */}
          <Path
            d="M18 98 L18 95 L82 95 L82 98"
            fill="none"
            stroke="#42494e"
            strokeWidth="0.7"
          />
          {/* Grid lines */}
          <Line
            x1="50" y1="2" x2="50" y2="98"
            stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />
          <Line
            x1="2" y1="50" x2="98" y2="50"
            stroke="#d7dcde" strokeWidth="0.35" strokeDasharray="1.5 1.5"
          />

          {/* AI paths (all dancers) */}
          {visibleDancers.map((dancer) => (
            <Path
              key={`path-${dancer.id}`}
              d={dancer.aiPath}
              fill="none"
              stroke={TEAL_SOFT}
              strokeWidth="0.8"
              strokeDasharray="2.2 1.8"
              strokeLinecap="round"
            />
          ))}

          {/* Split corrected paths (Split mode) */}
          {showSplitPaths &&
            mappedCorrectedPaths.map((pathD, i) => (
              <Path
                key={`split-${i}`}
                d={pathD}
                fill="none"
                stroke={RED}
                strokeWidth={correctionStrokeWidth}
                strokeOpacity={correctionOpacity}
                strokeLinecap="round"
              />
            ))}

          {/* Single corrected path */}
          {!showSplitPaths && showCorrected && (
            <Path
              d={mappedCorrectedPath}
              fill="none"
              stroke={RED}
              strokeWidth={correctionStrokeWidth}
              strokeOpacity={correctionOpacity}
              strokeLinecap="round"
            />
          )}

          {/* Dancer 4 example annotation (kept for visual parity) */}
          {selected?.id === 4 && showSelectedLayer && !showCorrected && !showSplitPaths && (
            <Path
              d="M46 45 C52 43 58 48 63 55"
              fill="none"
              stroke={RED}
              strokeWidth="0.4"
              strokeDasharray="1 1"
              strokeLinecap="round"
            />
          )}

          {/* Correction points */}
          {showSelectedLayer && mappedCorrectionPoints.map((point, index) => {
            const isSelected = index === selectedPointIndex;
            return (
              <Circle
                key={`corr-${index}`}
                cx={point.x}
                cy={point.y}
                r={isSelected ? "1.6" : "1.1"}
                fill={isSelected ? AMBER : "#ffffff"}
                stroke={isSelected ? AMBER : RED}
                strokeWidth={isSelected ? "0.7" : "0.45"}
              />
            );
          })}

          {/* Manual calibration capture points */}
          {calibrationPoints.map((point, index) => (
            <Circle
              key={`calib-${index}`}
              cx={point.x}
              cy={point.y}
              r="1.7"
              fill={AMBER}
              stroke="#ffffff"
              strokeWidth="0.55"
            />
          ))}
          {calibrationPoints.map((point, index) => {
            const next = calibrationPoints[index + 1];
            if (!next) return null;
            return (
              <Line
                key={`calib-line-${index}`}
                x1={point.x}
                y1={point.y}
                x2={next.x}
                y2={next.y}
                stroke={AMBER}
                strokeWidth="0.45"
                strokeDasharray="1.4 1"
              />
            );
          })}
          {calibrationPoints.length === 4 && (
            <Line
              x1={calibrationPoints[3].x}
              y1={calibrationPoints[3].y}
              x2={calibrationPoints[0].x}
              y2={calibrationPoints[0].y}
              stroke={AMBER}
              strokeWidth="0.45"
              strokeDasharray="1.4 1"
            />
          )}

          {/* 校准状态指示器 */}
          {!calibration?.calibrated && (
            <SvgText x="4" y="6" fontSize="2.8" fill={AMBER} fontWeight="600">
              坐标未校准 — 位置仅为近似值
            </SvgText>
          )}
          {calibration?.calibrated && (
            <SvgText x="4" y="6" fontSize="2.5" fill={TEAL}>
              已校准
            </SvgText>
          )}

          {/* Legend */}
          <G>
            <Line
              x1="78" y1="89" x2="84" y2="89"
              stroke={TEAL} strokeWidth="0.65" strokeDasharray="2 1"
            />
            <Line
              x1="78" y1="93" x2="84" y2="93"
              stroke={RED} strokeWidth="0.5"
            />
            <SvgText x="86" y="90" fontSize="2.5" fill={INK}>
              AI Detected
            </SvgText>
            <SvgText x="86" y="94" fontSize="2.5" fill={INK}>
              Corrected
            </SvgText>
          </G>
        </Svg>

        {/* ── Touch overlay (PanResponder) ── */}
        <View
          style={[StyleSheet.absoluteFill, styles.touchOverlay]}
          {...panResponder.panHandlers}
        />

        {/* ── Dancer pins ── */}
        {visibleDancers.map((dancer) => {
          const selectedDancer = dancer.id === selectedId;
          return (
            <Pressable
              key={dancer.id}
              onPress={() => onSelect(dancer.id)}
              style={[
                styles.dancerPin,
                {
                  left: `${dancer.position.x}%`,
                  top: `${dancer.position.y}%`,
                },
                selectedDancer && styles.dancerPinSelected,
              ]}
            >
              <Text style={styles.dancerPinText}>{dancer.id}</Text>
            </Pressable>
          );
        })}

        {/* ── Stage tools ── */}
        <View style={styles.stageTools}>
          <Pressable style={styles.stageTool}>
            <Feather name="crosshair" size={20} color={INK} />
          </Pressable>
          <Pressable
            style={styles.stageTool}
            onPress={() => onStrengthChange(90)}
          >
            <Feather name="plus" size={24} color={INK} />
          </Pressable>
          <Pressable
            style={styles.stageTool}
            onPress={() => onStrengthChange(65)}
          >
            <Feather name="minus" size={24} color={INK} />
          </Pressable>
          <Pressable style={styles.stageTool}>
            <Feather name="maximize" size={19} color={INK} />
          </Pressable>
        </View>

        {/* ── Segment badge ── */}
        <View style={styles.segmentBadge}>
          <Text style={styles.segmentBadgeText}>{segment}</Text>
        </View>
      </View>
      <View style={styles.stageFooter}>
        <Text style={styles.stageLabelBottom}>DOWNSTAGE</Text>
        <Text style={styles.proscenium}>PROSCENIUM</Text>
      </View>
    </View>
  );
}

/* ─── Styles ──────────────────────────────────────────── */

const styles = StyleSheet.create({
  stageWrap: {
    paddingTop: 18,
    backgroundColor: "#ffffff",
  },
  stageLabelTop: {
    color: MUTED,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 8,
  },
  stageBoard: {
    marginHorizontal: 18,
    aspectRatio: 1,
    borderWidth: 1,
    borderColor: "#aeb4b8",
    backgroundColor: "#fbfcfc",
    position: "relative",
    overflow: "hidden",
  },
  touchOverlay: {
    zIndex: 1,
    backgroundColor: "transparent",
  },
  dancerPin: {
    position: "absolute",
    width: 30,
    height: 30,
    marginLeft: -15,
    marginTop: -15,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: TEAL,
    borderWidth: 2,
    borderColor: "#ffffff",
  },
  dancerPinSelected: {
    width: 36,
    height: 36,
    marginLeft: -18,
    marginTop: -18,
    borderRadius: 18,
    backgroundColor: RED,
  },
  dancerPinText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "800",
  },
  stageTools: {
    position: "absolute",
    top: 18,
    right: 10,
    width: 48,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#ffffff",
  },
  stageTool: {
    width: 48,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: "#eceff0",
  },
  segmentBadge: {
    position: "absolute",
    top: 10,
    left: 10,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.86)",
  },
  segmentBadgeText: {
    color: MUTED,
    fontSize: 11,
    fontWeight: "800",
  },
  stageFooter: {
    alignItems: "center",
    gap: 6,
    paddingTop: 8,
    paddingBottom: 14,
  },
  stageLabelBottom: {
    color: MUTED,
    fontSize: 14,
    fontWeight: "700",
  },
  proscenium: {
    color: INK,
    fontSize: 16,
    fontWeight: "800",
  },
  /* T-018 calibration badge */
  calibrationBadge: {
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: "#e8f5e9",
    marginBottom: 4,
  },
  calibrationText: {
    color: "#2e7d32",
    fontSize: 11,
    fontWeight: "700",
  },
});
