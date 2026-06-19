/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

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
import { useTranslation } from "../i18n/LanguageContext";
import { screenToStage, findNearestPointIndex, HIT_THRESHOLD } from "../utils/stageCoords";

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
  const { t } = useTranslation();

  // All dancers render in viewBox (0–100) space — no calibration transform
  // applied, because dancer positions and paths are already in viewBox coords.
  // Calibration is only for converting video pixels → viewBox (T-018).
  const selected =
    dancers.find((dancer) => dancer.id === selectedId) ??
    dancers[0];
  const visibleDancers = useMemo(
    () =>
      dancers.filter((dancer) => {
        if (solo) return visible && dancer.id === selectedId;
        if (!visible && dancer.id === selectedId) return false;
        return true;
      }),
    [dancers, selectedId, solo, visible],
  );
  const showSelectedLayer = visible && !!selected;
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

  /* ── Coordinate helper (uses the shared util from stageCoords.ts) ── */
  const screenToViewBox = (pageX: number, pageY: number): StagePoint => {
    return screenToStage(pageX, pageY, stageLayout.current);
  };

  /* ── PanResponder for edit modes ───────────────────────
   *
   * Rules:
   *   - calibrationMode: always capture (calibration point placement)
   *   - Move / Add / Delete / Split: capture all touches
   *     (dancer pin interaction not needed while editing)
   *   - Select mode: do NOT capture — let dancer pin Pressables receive events
   *
   * The transparent overlay has no explicit zIndex, so dancer pins (rendered later
   * in the component tree) naturally stack above it.  Pin selection works normally
   * in Select mode.  In edit modes the overlay captures first.
   */
  const shouldCapture = calibrationMode || editMode !== "Select";

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => shouldCapture,
        onMoveShouldSetPanResponder: () =>
          editMode === "Move" && selectedPointIndex !== null,

        onPanResponderGrant: (evt: GestureResponderEvent, _gs: PanResponderGestureState) => {
          const pt = screenToViewBox(evt.nativeEvent.pageX, evt.nativeEvent.pageY);

          if (calibrationMode) {
            onCalibrationPoint(pt);
            return;
          }

          const nearest = findNearestPointIndex(pt, correctionPoints, HIT_THRESHOLD);

          switch (editMode) {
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
          const pt = screenToViewBox(evt.nativeEvent.pageX, evt.nativeEvent.pageY);
          onPointMove(selectedPointIndex, pt);
        },

        onPanResponderRelease: () => {
          // Move mode: finalize after drag end (coordinates already updated)
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shouldCapture, editMode, selectedPointIndex, correctionPoints, calibrationMode],
  );

  /* ── SVG path rendering ──────────────────────────────── */
  const showCorrected = showSelectedLayer && correctedPath.length > 0;
  const showSplitPaths = showSelectedLayer && correctedPaths.length >= 2;

  return (
    <View style={styles.stageWrap}>
      <Text style={styles.stageLabelTop}>{t("editor", "upstage")}</Text>
      {/* Calibration indicator (T-018) */}
      {calibration?.calibrated && (
        <View style={styles.calibrationBadge}>
          <Text style={styles.calibrationText}>📐 {t("editor", "calibrated_status")}</Text>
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
            correctedPaths.map((pathD, i) => (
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
              d={correctedPath}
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

          {/* Correction points — rendered in viewBox space directly */}
          {showSelectedLayer && correctionPoints.map((point, index) => {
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
              {t("editor", "not_calibrated")}
            </SvgText>
          )}
          {calibration?.calibrated && (
            <SvgText x="4" y="6" fontSize="2.5" fill={TEAL}>
              {t("editor", "calibrated_status")}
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
              {t("editor", "ai_detected")}
            </SvgText>
            <SvgText x="86" y="94" fontSize="2.5" fill={INK}>
              {t("editor", "corrected_svg")}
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

        {/* ── Stage tools (hidden — functionality replaced by tabRow and CorrectionPanel) ── */}
        <View style={[styles.stageTools, styles.stageToolsHidden]}>
          <Pressable style={styles.stageTool} onPress={() => {}}>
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
        <Text style={styles.stageLabelBottom}>{t("editor", "downstage")}</Text>
        <Text style={styles.proscenium}>{t("editor", "proscenium")}</Text>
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
  stageToolsHidden: {
    display: "none",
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
