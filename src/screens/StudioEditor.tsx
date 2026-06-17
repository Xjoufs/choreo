import { Feather } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { EditMode, CorrectionTool, StagePoint } from "../types";
import BottomToolbar from "../components/BottomToolbar";
import CorrectionPanel from "../components/CorrectionPanel";
import Header from "../components/Header";
import SegmentedControl from "../components/SegmentedControl";
import StageBoard from "../components/StageBoard";
import Timeline from "../components/Timeline";
import VideoPanel from "../components/VideoPanel";
import { AMBER, INK, LINE, MUTED, RED, TEAL } from "../constants/theme";

import { useEditor } from "../state/useEditor";
import { useChoreography } from "../state/useChoreography";
import { saveProject, exportProjectJSON } from "../services/projectStorage";

import { pointsToSmoothPath, splitPointsAt } from "../utils/pathInterpolation";
import { MOCK_VIDEO_INFO } from "../types";

/* ─── Inner component — reads state from context ─────── */

function StudioEditorInner() {
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);

  // If no video is loaded, auto-set mock video on first mount
  useEffect(() => {
    if (choreo.videoStatus === "none") {
      choreoDispatch({ type: "SET_VIDEO_INFO", payload: MOCK_VIDEO_INFO });
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
    }
  }, []); // Only on mount

  /* ── Save / Export handlers (T-019) ────────────────────── */
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const handleSave = async () => {
    setSaveStatus("saving");
    try {
      const id = await saveProject(choreo, editor);
      setSaveStatus("saved");
      Alert.alert("Saved", `Project saved (${id.slice(-8)})`);
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch {
      setSaveStatus("error");
      Alert.alert("Error", "Failed to save project");
    }
  };

  const handleExport = () => {
    try {
      const json = exportProjectJSON(choreo, editor);
      // In a real app, this would use expo-sharing or expo-file-system
      // For MVP, show the JSON in an alert (truncated)
      Alert.alert("Exported (.dance)", json.slice(0, 500) + "\n\n... (truncated)");
    } catch {
      Alert.alert("Error", "Failed to export");
    }
  };

  // Resolve the currently selected dancer from mock data
  const selectedDancer = useMemo(
    () =>
      choreo.choreography.dancers.find(
        (d) => d.id === editor.selectedId,
      ) ?? choreo.choreography.dancers[0],
    [editor.selectedId, choreo.choreography.dancers],
  );
  const pathTension = Math.max(0.05, Math.min(1, editor.pathStrength / 100));

  // Determine which correction points to display (context map overrides mock data)
  const activePoints: StagePoint[] = useMemo(() => {
    if (choreo.correctionPointsMap[editor.selectedId]) {
      return choreo.correctionPointsMap[editor.selectedId];
    }
    return selectedDancer?.correctionPoints ?? [];
  }, [choreo.correctionPointsMap, editor.selectedId, selectedDancer?.correctionPoints]);

  // Compute corrected path from active correction points
  const correctedPath = useMemo(() => {
    if (activePoints.length < 2) return "";
    return pointsToSmoothPath(activePoints, pathTension);
  }, [activePoints, pathTension]);

  // Resolve split paths
  const correctedPaths: string[] = useMemo(() => {
    return choreo.correctedPathsMap[editor.selectedId] ?? [];
  }, [choreo.correctedPathsMap, editor.selectedId]);

  /* ── Edit mode handler (switching modes) ─────────────── */

  const handleMode = (mode: EditMode) => {
    editorDispatch({ type: "SET_EDIT_MODE", payload: mode });
  };

  /* ── Correction point handlers ────────────────────────── */

  const handlePointSelect = (index: number) => {
    editorDispatch({ type: "SET_SELECTED_POINT_INDEX", payload: index });
  };

  const handlePointMove = (index: number, point: StagePoint) => {
    const updatedPoints = [...activePoints];
    if (index < 0 || index >= updatedPoints.length) return;
    updatedPoints[index] = point;
    applyDancerEdit(updatedPoints, pathListFromPoints(updatedPoints));
  };

  const handleStageTap = (point: StagePoint) => {
    const updatedPoints = [...activePoints, point];
    applyDancerEdit(updatedPoints, pathListFromPoints(updatedPoints));
  };

  const handlePointDelete = (index: number) => {
    const updatedPoints = activePoints.filter((_, i) => i !== index);
    applyDancerEdit(updatedPoints, pathListFromPoints(updatedPoints));
    editorDispatch({ type: "SET_SELECTED_POINT_INDEX", payload: null });
  };

  const handlePointSplit = (index: number) => {
    // Split the activePoints at the given index into two path strings
    const [first, second] = splitPointsAt(activePoints, index);
    const firstPath = pointsToSmoothPath(first, pathTension);
    const secondPath = pointsToSmoothPath(second, pathTension);
    const splitPaths = [firstPath, secondPath].filter((p) => p.length > 0);
    choreoDispatch({
      type: "APPLY_EDIT_PATCH",
      payload: {
        correctedPathsMap: mapWithPaths(editor.selectedId, splitPaths),
      },
    });
    editorDispatch({ type: "SET_SELECTED_POINT_INDEX", payload: null });
  };

  const handleCalibrationPoint = (point: StagePoint) => {
    const nextPoints = [...calibrationPoints, point];
    if (nextPoints.length < 4) {
      setCalibrationPoints(nextPoints);
      return;
    }

    choreoDispatch({
      type: "APPLY_EDIT_PATCH",
      payload: {
        calibration: {
          calibrated: true,
          corners: [
            nextPoints[0],
            nextPoints[1],
            nextPoints[2],
            nextPoints[3],
          ],
          targetRect: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 100 },
            { x: 0, y: 100 },
          ],
          sourceSize: { width: 100, height: 100 },
        },
      },
    });
    setCalibrationMode(false);
    setCalibrationPoints([]);
  };

  /* ── Confirm handler ──────────────────────────────────── */

  const handleConfirm = () => {
    const confirmedIds = choreo.confirmedIds.includes(editor.selectedId)
      ? choreo.confirmedIds.filter((id) => id !== editor.selectedId)
      : [...choreo.confirmedIds, editor.selectedId];
    const patch = {
      confirmedIds,
      correctedPathsMap: correctedPath
        ? mapWithPaths(editor.selectedId, [correctedPath])
        : choreo.correctedPathsMap,
    };

    // On confirm, store the final corrected path back into the state
    choreoDispatch({ type: "APPLY_EDIT_PATCH", payload: patch });
  };

  const pathListFromPoints = (points: StagePoint[]) => {
    const path = points.length >= 2 ? pointsToSmoothPath(points, pathTension) : "";
    return path ? [path] : [];
  };

  const mapWithPoints = (dancerId: number, points: StagePoint[]) => {
    const next = { ...choreo.correctionPointsMap };
    if (points.length > 0) next[dancerId] = points;
    else delete next[dancerId];
    return next;
  };

  const mapWithPaths = (dancerId: number, paths: string[]) => {
    const next = { ...choreo.correctedPathsMap };
    if (paths.length > 0) next[dancerId] = paths;
    else delete next[dancerId];
    return next;
  };

  const applyDancerEdit = (points: StagePoint[], paths: string[]) => {
    choreoDispatch({
      type: "APPLY_EDIT_PATCH",
      payload: {
        correctionPointsMap: mapWithPoints(editor.selectedId, points),
        correctedPathsMap: mapWithPaths(editor.selectedId, paths),
      },
    });
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Header
          canUndo={choreo.editHistoryPast.length > 0}
          canRedo={choreo.editHistoryFuture.length > 0}
          onUndo={() => choreoDispatch({ type: "UNDO_EDIT" })}
          onRedo={() => choreoDispatch({ type: "REDO_EDIT" })}
        />

        <View style={styles.tabRow}>
          <SegmentedControl
            value={editor.segment}
            onChange={(v) =>
              editorDispatch({ type: "SET_SEGMENT", payload: v })
            }
          />
          <Pressable
            style={styles.beatPill}
            onPress={() =>
              editorDispatch({
                type: "SET_BEAT",
                payload: editor.beat === 32 ? 36 : 32,
              })
            }
          >
            <View style={styles.beatDot} />
            <Text style={styles.beatText}>Beat {editor.beat}</Text>
            <Feather name="bookmark" size={20} color={INK} />
          </Pressable>
          {/* Calibration toggle (T-018) */}
          <Pressable
            style={[styles.beatPill, choreo.calibration?.calibrated && styles.beatPillActive]}
            onPress={() => {
              setCalibrationMode((active) => !active);
              setCalibrationPoints([]);
            }}
          >
            <Feather name="crosshair" size={18} color={calibrationMode || choreo.calibration?.calibrated ? TEAL : MUTED} />
            <Text style={[styles.beatText, choreo.calibration?.calibrated && { color: TEAL }]}>
              Calib
            </Text>
          </Pressable>
          {/* Save & Export buttons (T-019) */}
          <Pressable style={styles.saveBtn} onPress={handleSave}>
            <Feather name="save" size={16} color={saveStatus === "saved" ? TEAL : INK} />
            <Text style={styles.saveText}>{saveStatus === "saving" ? "..." : saveStatus === "saved" ? "✓" : "Save"}</Text>
          </Pressable>
          <Pressable style={styles.saveBtn} onPress={handleExport}>
            <Feather name="share" size={16} color={INK} />
            <Text style={styles.saveText}>Export</Text>
          </Pressable>
        </View>

        {calibrationMode && (
          <View style={styles.calibrationBanner}>
            <Text style={styles.calibrationBannerText}>
              Calibration {calibrationPoints.length}/4
            </Text>
          </View>
        )}

        {/* Recognition status banner — renders based on recognitionStatus */}
        <RecognitionBanner status={choreo.recognitionStatus} error={choreo.recognitionError} />

        {/* VideoPanel now self-contained — reads its own state from Context */}
        <VideoPanel />

        {selectedDancer ? (
          <>
            <StageBoard
              dancers={choreo.choreography.dancers}
              segment={editor.segment}
              selectedId={editor.selectedId}
              correctionPoints={activePoints}
              correctedPath={correctedPath}
              correctedPaths={correctedPaths}
              editMode={editor.editMode}
              selectedPointIndex={editor.selectedPointIndex}
              calibration={choreo.calibration}
              visible={editor.visible}
              solo={editor.solo}
              pathStrength={editor.pathStrength}
              calibrationMode={calibrationMode}
              calibrationPoints={calibrationPoints}
              onCalibrationPoint={handleCalibrationPoint}
              onSelect={(id) =>
                editorDispatch({ type: "SET_SELECTED_ID", payload: id })
              }
              onStrengthChange={(s) =>
                editorDispatch({ type: "SET_STRENGTH", payload: s })
              }
              onPointSelect={handlePointSelect}
              onPointMove={handlePointMove}
              onStageTap={handleStageTap}
              onPointDelete={handlePointDelete}
              onPointSplit={handlePointSplit}
            />

            <Timeline
              beatMarkers={choreo.choreography.beatMarkers}
              waveform={choreo.choreography.waveform}
              beat={editor.beat}
              onBeatChange={(v) =>
                editorDispatch({ type: "SET_BEAT", payload: v })
              }
            />

            <CorrectionPanel
              dancer={selectedDancer}
              isConfirmed={choreo.confirmedIds.includes(editor.selectedId)}
              visible={editor.visible}
              solo={editor.solo}
              correctionTool={editor.correctionTool}
              pathStrength={editor.pathStrength}
              editMode={editor.editMode}
              onVisibleChange={() => editorDispatch({ type: "TOGGLE_VISIBLE" })}
              onSoloChange={() => editorDispatch({ type: "TOGGLE_SOLO" })}
              onToolChange={(t: CorrectionTool) =>
                editorDispatch({ type: "SET_TOOL", payload: t })
              }
              onStrengthChange={(s: number) =>
                editorDispatch({ type: "SET_STRENGTH", payload: s })
              }
              onConfirm={handleConfirm}
            />

            <BottomToolbar value={editor.editMode} onChange={handleMode} />
          </>
        ) : (
          <View style={styles.emptyState}>
            <ActivityIndicator size="small" color={TEAL} />
            <Text style={styles.emptyStateText}>Loading dancers...</Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/* ─── RecognitionBanner — renders recognition lifecycle states ── */

interface RecognitionBannerProps {
  status: "idle" | "loading" | "success" | "failed" | "no_data";
  error: string | undefined;
}

function RecognitionBanner({ status, error }: RecognitionBannerProps) {
  if (status === "success") {
    return null;
  }

  switch (status) {
    case "loading":
      return (
        <View style={[styles.banner, styles.bannerLoading]}>
          <ActivityIndicator size="small" color={TEAL} />
          <Text style={styles.bannerText}>Analyzing video...</Text>
        </View>
      );
    case "failed":
      return (
        <View style={[styles.banner, styles.bannerError]}>
          <Feather name="alert-circle" size={18} color={RED} />
          <Text style={styles.bannerErrorText}>
            {error ?? "Recognition failed"}
          </Text>
        </View>
      );
    case "no_data":
      return (
        <View style={[styles.banner, styles.bannerWarning]}>
          <Feather name="user-x" size={18} color={AMBER} />
          <Text style={styles.bannerWarnText}>No dancers detected</Text>
        </View>
      );
    case "idle":
    default:
      return (
        <View style={[styles.banner, styles.bannerIdle]}>
          <Text style={styles.bannerIdleText}>Waiting for recognition...</Text>
        </View>
      );
  }
}

/* ─── Public component — relies on contexts from _layout.tsx ── */

export default function StudioEditor() {
  return <StudioEditorInner />;
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#f7f8f7",
  },
  screen: {
    flex: 1,
    backgroundColor: "#f7f8f7",
  },
  content: {
    paddingBottom: 22,
  },
  tabRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: "#ffffff",
  },
  beatPill: {
    width: 132,
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 8,
    backgroundColor: "#ffffff",
  },
  beatDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: AMBER,
  },
  beatText: {
    color: INK,
    fontSize: 16,
    fontWeight: "600",
  },
  beatPillActive: {
    borderColor: TEAL,
    backgroundColor: "#e8f5f4",
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 6,
    backgroundColor: "#ffffff",
  },
  saveText: {
    color: INK,
    fontSize: 13,
    fontWeight: "600",
  },
  calibrationBanner: {
    marginHorizontal: 18,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#f0c36b",
    backgroundColor: "#fff8e8",
  },
  calibrationBannerText: {
    color: "#9a6a00",
    fontSize: 13,
    fontWeight: "700",
  },
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 180,
    backgroundColor: "#ffffff",
  },
  emptyStateText: {
    color: MUTED,
    fontSize: 14,
    fontWeight: "600",
  },

  /* ── Recognition banner ───────────────────────────────── */
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    marginHorizontal: 18,
    marginTop: 12,
    borderRadius: 10,
  },
  bannerLoading: {
    backgroundColor: "#e8f5f4",
  },
  bannerError: {
    backgroundColor: "#fee8e8",
  },
  bannerWarning: {
    backgroundColor: "#fff5e6",
  },
  bannerIdle: {
    backgroundColor: "#f2f3f4",
  },
  bannerText: {
    fontSize: 15,
    color: TEAL,
    fontWeight: "500",
  },
  bannerErrorText: {
    flex: 1,
    fontSize: 15,
    color: RED,
    fontWeight: "500",
  },
  bannerWarnText: {
    fontSize: 15,
    color: AMBER,
    fontWeight: "500",
  },
  bannerIdleText: {
    fontSize: 14,
    color: MUTED,
  },
});
