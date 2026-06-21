import { Feather } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  useWindowDimensions,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { Formation } from "../types/formation";

import type { EditMode, StagePoint } from "../types";
import { MOCK_VIDEO_INFO } from "../types";
import BottomToolbar from "../components/BottomToolbar";
import CorrectionPanel from "../components/CorrectionPanel";
import Header from "../components/Header";
import SegmentedControl from "../components/SegmentedControl";
import StageBoard from "../components/StageBoard";
import Timeline from "../components/Timeline";
import VideoPanel from "../components/VideoPanel";
import FormationEditor from "../components/FormationEditor";
import FormationTimeline from "../components/FormationTimeline";
import TransitionPreview from "../components/TransitionPreview";
import RecognitionDebugPanel from "../components/RecognitionDebugPanel";
import AIAssistPanel from "../components/AIAssistPanel";
import { AICandidateProvider } from "../state/AICandidateContext";
import { AMBER, INK, LINE, MUTED, RED, TEAL } from "../constants/theme";

import { useEditor } from "../state/useEditor";
import { useChoreography } from "../state/useChoreography";
import { saveProject, exportProjectJSON } from "../services/projectStorage";

import { useTranslation } from "../i18n/LanguageContext";

import { getDancerPositionAtTime } from "../utils/recognitionAdapter";
import { beatToTime, timeToBeat } from "../utils/timeMapper";
import { pointsToSmoothPath, splitPointsAt } from "../utils/pathInterpolation";


/* ─── Inner component — reads state from context ─────── */

function StudioEditorInner() {
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { t } = useTranslation();

  /* ── T-047B: Edit mode guide key mapping ──────────────── */
  const EDIT_MODE_T_KEY: Record<EditMode, string> = {
    Select: "edit_mode_guide_Select",
    Move: "edit_mode_guide_Move",
    "Add Point": "edit_mode_guide_Add_Point",
    "Delete Point": "edit_mode_guide_Delete_Point",
    Split: "edit_mode_guide_Split",
  };

  /* ── Duration (fallback to mock when no video loaded) ──── */
  const duration = choreo.videoInfo?.duration ?? MOCK_VIDEO_INFO.duration;
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);

  /* ── Save / Export handlers (T-019) ────────────────────── */
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  /* ── T-047H: Debug panel visibility ──────────────────────── */
  const [debugVisible, setDebugVisible] = useState(false);

  /* ── T-062: AI 辅助面板折叠状态 ──────────────────────────── */
  const [aiVisible, setAIVisible] = useState(false);

  /* ── T-055: 队形过渡动画预览 ────────────────────────────── */
  const [transitionPair, setTransitionPair] = useState<{ a: Formation; b: Formation } | null>(null);
  const [showTransition, setShowTransition] = useState(false);
  const prevSelectedFormationRef = useRef<string | null>(null);

  const { width: windowWidth } = useWindowDimensions();
  const isWideScreen = Platform.OS === "web" && windowWidth >= 1024;

  const handleSave = async () => {
    setSaveStatus("saving");
    try {
      const id = await saveProject(choreo, editor);
      setSaveStatus("saved");
      Alert.alert(
        t("settings", "save_success"),
        t("settings", "project_saved", { id: id.slice(-8) }),
      );
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch {
      setSaveStatus("error");
      Alert.alert(t("settings", "save_error"), t("settings", "save_failed"));
    }
  };

  const handleExport = () => {
    try {
      const json = exportProjectJSON(choreo, editor);
      // In a real app, this would use expo-sharing or expo-file-system
      // For MVP, show the JSON in an alert (truncated)
      Alert.alert(
        t("settings", "exported"),
        json.slice(0, 500) + "\n\n... (truncated)",
      );
    } catch {
      Alert.alert(t("settings", "error"), t("settings", "export_failed"));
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

  /* ── Timeline-driven dancer positions (T-041) ──────────── */
  /* ── T-055: 检测相邻队形选择，设置 transition pair ─────── */
  const formations = choreo.choreography.formations;

  useEffect(() => {
    const currentId = choreo.selectedFormationId;
    const prevId = prevSelectedFormationRef.current;

    if (currentId && prevId && currentId !== prevId) {
      const currentIndex = formations.findIndex((f) => f.formationId === currentId);
      const prevIndex = formations.findIndex((f) => f.formationId === prevId);

      if (currentIndex >= 0 && prevIndex >= 0 && Math.abs(currentIndex - prevIndex) === 1) {
        setTransitionPair({
          a: formations[Math.min(currentIndex, prevIndex)],
          b: formations[Math.max(currentIndex, prevIndex)],
        });
      } else {
        // 不再保持相邻，清除 pair
        setTransitionPair(null);
      }
    } else if (!currentId) {
      setTransitionPair(null);
    }

    prevSelectedFormationRef.current = currentId;
    // 如果显示中且 pair 变了，关闭预览
    if (showTransition) {
      setShowTransition(false);
    }
  }, [choreo.selectedFormationId, formations, showTransition]);

  const displayDancers = useMemo(() => {
    const { recognitionResult } = choreo;
    if (!recognitionResult) {
      return choreo.choreography.dancers; // 无识别结果时降级为原始 dancers
    }
    return choreo.choreography.dancers.map((dancer) => {
      const dr = recognitionResult.dancers.find((d) => d.dancerId === dancer.id);
      if (!dr || dr.frames.length === 0) return dancer;
      const livePosition = getDancerPositionAtTime(dr, editor.currentTime);
      return { ...dancer, position: livePosition };
    });
  }, [choreo.choreography.dancers, choreo.recognitionResult, editor.currentTime]);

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
          sourceSize: choreo.videoInfo
            ? { width: choreo.videoInfo.width ?? 1920, height: choreo.videoInfo.height ?? 1080 }
            : { width: 1920, height: 1080 }, // fallback: 无视频时使用 1080p 默认尺寸
        },
      },
    });
    setCalibrationMode(false);
    setCalibrationPoints([]);
    Alert.alert("校准完成", "AI 候选点将使用视频到舞台的透视映射。");
  };

  const handleToggleCalibration = () => {
    if (calibrationMode) {
      setCalibrationMode(false);
      setCalibrationPoints([]);
      return;
    }
    setCalibrationMode(true);
    setCalibrationPoints([]);
  };

  const handleClearCalibration = () => {
    choreoDispatch({ type: "CLEAR_CALIBRATION" });
    setCalibrationMode(false);
    setCalibrationPoints([]);
  };

  const calibrationText = calibrationMode
    ? `按 1 左后 / 2 右后 / 3 右前 / 4 左前 点击视频舞台四角 (${calibrationPoints.length}/4)`
    : choreo.calibration?.calibrated
      ? "视频坐标已校准：AI 候选点使用透视映射"
      : "未校准：AI 候选点使用近似线性映射";

  const renderCalibrationControls = () => {
    if (!choreo.videoInfo) return null;
    return (
      <>
        <View style={styles.calibrationRow}>
          <View style={styles.calibrationBanner}>
            <Text style={styles.calibrationBannerText}>{calibrationText}</Text>
          </View>
          <Pressable
            style={[
              styles.calibButton,
              calibrationMode && styles.calibButtonActive,
            ]}
            onPress={handleToggleCalibration}
          >
            <Text style={styles.calibButtonText}>
              {calibrationMode ? "取消校准" : "视频校准"}
            </Text>
          </Pressable>
          {choreo.calibration?.calibrated && (
            <Pressable
              style={styles.clearCalibButton}
              onPress={handleClearCalibration}
            >
              <Text style={styles.clearCalibButtonText}>清除</Text>
            </Pressable>
          )}
        </View>
        {calibrationMode && (
          <Text style={styles.calibSteps}>
            点选顺序必须是 1 左后 / 2 右后 / 3 右前 / 4 左前；点击黑边不会记录。
          </Text>
        )}
      </>
    );
  };

  /* ── T-053: 从当前帧创建队形 ─────────────────────────── */

  const handleCreateFormation = () => {
    const formations = choreo.choreography.formations;
    const formationId = `form-${Date.now()}`;
    const newFormation: import("../types/formation").Formation = {
      formationId,
      name: `队形 ${formations.length + 1}`,
      videoTime: editor.currentTime,
      dancers: [],
      isAIGenerated: false,
      isManuallyEdited: false,
    };
    choreoDispatch({ type: "ADD_FORMATION", payload: newFormation });
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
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

      {/* ── Header section: title bar + controls ── */}
      <View style={styles.headerSection}>
        <View style={styles.headerBar}>
          <Header
            canUndo={choreo.editHistoryPast.length > 0}
            canRedo={choreo.editHistoryFuture.length > 0}
            onUndo={() => choreoDispatch({ type: "UNDO_EDIT" })}
            onRedo={() => choreoDispatch({ type: "REDO_EDIT" })}
          />

          <View style={styles.beatPill}>
            <View style={styles.beatDot} />
            <Text style={styles.beatText}>{choreo.choreography.bpm} BPM · {choreo.choreography.timeSignature}</Text>
            <Feather name="bookmark" size={20} color={INK} />
          </View>

          {/* Save & Export buttons (T-019) */}
          <Pressable style={styles.saveBtn} onPress={handleSave}>
            <Feather name="save" size={16} color={saveStatus === "saved" ? TEAL : INK} />
            <Text style={styles.saveText}>
              {saveStatus === "saving"
                ? t("editor", "saving")
                : saveStatus === "saved"
                  ? t("editor", "saved_check")
                  : t("editor", "save")}
            </Text>
          </Pressable>
          <Pressable style={styles.saveBtn} onPress={handleExport}>
            <Feather name="share" size={16} color={INK} />
            <Text style={styles.saveText}>{t("editor", "export")}</Text>
          </Pressable>

          {/* AI toggle — collapsible */}
          <Pressable
            style={styles.aiToggleBtn}
            onPress={() => setAIVisible((v) => !v)}
          >
            <Feather name={aiVisible ? "chevron-down" : "cpu"} size={16} color={aiVisible ? TEAL : INK} />
            <Text style={[styles.aiToggleText, aiVisible && { color: TEAL }]}>
              {aiVisible ? "收起 AI" : "AI 辅助"}
            </Text>
          </Pressable>

          {/* Debug toggle — tiny text button at far right */}
          <Pressable
            onPress={() => setDebugVisible((v) => !v)}
            style={styles.debugToggleSmall}
          >
            <Text style={styles.debugToggleSmallText}>
              {debugVisible ? "关闭调试" : "调试"}
            </Text>
          </Pressable>
        </View>

        {/* T-055: 预览过渡按钮 — transitionPair 有效时显示（wide screen 放入右侧列，此处仅 mobile fallback） */}
        {!isWideScreen && transitionPair && (
          <Pressable
            style={styles.transitionPreviewBtn}
            onPress={() => setShowTransition(true)}
          >
            <Text style={styles.transitionPreviewBtnText}>预览过渡</Text>
          </Pressable>
        )}
      </View>

      {/* ── Middle section: responsive two-column layout ── */}
      {isWideScreen ? (
        <View style={styles.middleRow}>
          <View style={styles.leftColumn}>
            {/* 无视频时显示上传占位 */}
            {!choreo.videoInfo ? (
              <View style={styles.noVideoPlaceholder}>
                <Feather name="video-off" size={48} color={MUTED} />
                <Text style={styles.noVideoText}>请上传视频</Text>
                <Pressable style={styles.uploadBtn}>
                  <Feather name="upload" size={16} color="#ffffff" />
                  <Text style={styles.uploadBtnText}>选择视频文件</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <VideoPanel
                  debugVisible={debugVisible}
                  calibrationMode={calibrationMode}
                  calibrationPoints={calibrationPoints}
                  onCalibrationPoint={handleCalibrationPoint}
                />
                {renderCalibrationControls()}

                {/* RecognitionBanner — only show loading indicator */}
                {choreo.recognitionStatus === "loading" && (
                  <RecognitionBanner status="loading" error={choreo.recognitionError} t={t} />
                )}

                {/* T-053: 从当前帧创建队形按钮 */}
                <Pressable
                  style={[styles.createFormationBtn, !choreo.videoInfo && styles.createFormationBtnDisabled]}
                  onPress={handleCreateFormation}
                  disabled={!choreo.videoInfo}
                >
                  <Feather name="plus-square" size={16} color={choreo.videoInfo ? "#ffffff" : "#888888"} />
                  <Text style={[styles.createFormationBtnText, !choreo.videoInfo && styles.createFormationBtnTextDisabled]}>
                    从当前帧创建队形
                  </Text>
                </Pressable>

                {/* T-047H: Debug Panel — rendered below video */}
                {debugVisible && (
                  <View style={styles.debugPanelContainer}>
                    <Text style={styles.debugPanelTitle}>MediaPipe 输入帧诊断</Text>
                    {choreo.recognitionResult?.debugSnapshots?.length ? (
                      <>
                        <Text style={styles.debugCount}>debugFrames: {choreo.recognitionResult.debugSnapshots.length}</Text>
                        <RecognitionDebugPanel
                          recognitionResult={choreo.recognitionResult}
                          videoRect={null}
                          currentTime={editor.currentTime}
                          visible={true}
                        />
                      </>
                    ) : (
                      <Text style={styles.debugEmpty}>debugFrames: 0 — 抽帧诊断数据未写入状态。请重新点击"开始识别"。</Text>
                    )}
                  </View>
                )}
              </>
            )}
          </View>

          <View style={styles.columnDivider} />

          <View style={styles.rightColumn}>
            <AICandidateProvider>
            {/* AIAssistPanel — expand when aiVisible */}
            {aiVisible && <AIAssistPanel />}

            <View style={styles.formationWrapper}>
              {/* 过渡预览入口 — right column */}
              {transitionPair && (
                <Pressable
                  style={styles.transitionPreviewBtn}
                  onPress={() => setShowTransition(true)}
                >
                  <Text style={styles.transitionPreviewBtnText}>预览过渡</Text>
                </Pressable>
              )}

              <FormationEditor />

              {transitionPair && showTransition && (
                <TransitionPreview
                  formationA={transitionPair.a}
                  formationB={transitionPair.b}
                  visible={showTransition}
                  onClose={() => setShowTransition(false)}
                />
              )}
            </View>
            </AICandidateProvider>
          </View>
        </View>
      ) : (
        <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
          <VideoPanel
            debugVisible={debugVisible}
            calibrationMode={calibrationMode}
            calibrationPoints={calibrationPoints}
            onCalibrationPoint={handleCalibrationPoint}
          />
          {renderCalibrationControls()}

          {/* RecognitionBanner — only show loading indicator */}
          {choreo.recognitionStatus === "loading" && (
            <RecognitionBanner status="loading" error={choreo.recognitionError} t={t} />
          )}

          {/* T-053: 从当前帧创建队形按钮 */}
          <Pressable
            style={[styles.createFormationBtn, !choreo.videoInfo && styles.createFormationBtnDisabled]}
            onPress={handleCreateFormation}
            disabled={!choreo.videoInfo}
          >
            <Feather name="plus-square" size={16} color={choreo.videoInfo ? "#ffffff" : "#888888"} />
            <Text style={[styles.createFormationBtnText, !choreo.videoInfo && styles.createFormationBtnTextDisabled]}>
              从当前帧创建队形
            </Text>
          </Pressable>

          {/* T-047H: Debug Panel — rendered below video */}
          {debugVisible && (
            <View style={styles.debugPanelContainer}>
              <Text style={styles.debugPanelTitle}>MediaPipe 输入帧诊断</Text>
              {choreo.recognitionResult?.debugSnapshots?.length ? (
                <>
                  <Text style={styles.debugCount}>debugFrames: {choreo.recognitionResult.debugSnapshots.length}</Text>
                  <RecognitionDebugPanel
                    recognitionResult={choreo.recognitionResult}
                    videoRect={null}
                    currentTime={editor.currentTime}
                    visible={true}
                  />
                </>
              ) : (
                <Text style={styles.debugEmpty}>debugFrames: 0 — 抽帧诊断数据未写入状态。请重新点击"开始识别"。</Text>
              )}
            </View>
          )}

          <View style={styles.formationWrapper}>
            <AICandidateProvider>
              {aiVisible && <AIAssistPanel />}
              <FormationEditor />
            </AICandidateProvider>
            {transitionPair && showTransition && (
              <TransitionPreview
                formationA={transitionPair.a}
                formationB={transitionPair.b}
                visible={showTransition}
                onClose={() => setShowTransition(false)}
              />
            )}
          </View>
        </ScrollView>
      )}

      {/* ── Bottom section: timeline ── */}
      <FormationTimeline />
    </SafeAreaView>
  );
}

/* ─── RecognitionBanner — renders recognition lifecycle states ── */

interface RecognitionBannerProps {
  status: "idle" | "loading" | "success" | "failed" | "no_data" | "low_confidence";
  error: string | undefined;
  t: (ns: "editor", key: string, vars?: Record<string, string | number>) => string;
}

function RecognitionBanner({ status, error, t }: RecognitionBannerProps) {
  // T-047B: Consume choreo context for source label
  const { state: choreo } = useChoreography();

  if (status === "success") {
    return (
      <View style={[styles.banner, styles.bannerSuccess]}>
        <Feather name="check-circle" size={18} color={TEAL} />
        <Text style={styles.bannerSuccessText}>
          {choreo.recognitionSource === "mock"
            ? t("editor", "demo_data")
            : t("editor", "cv_detection")}
        </Text>
      </View>
    );
  }

  switch (status) {
    case "loading":
      return (
        <View style={[styles.banner, styles.bannerLoading]}>
          <ActivityIndicator size="small" color={TEAL} />
          <Text style={styles.bannerText}>{t("editor", "analyzing_video")}</Text>
        </View>
      );
    case "failed":
      return (
        <View style={[styles.banner, styles.bannerError]}>
          <Feather name="alert-circle" size={18} color={RED} />
          <Text style={styles.bannerErrorText}>
            {error ?? t("editor", "recognition_failed")}
          </Text>
        </View>
      );
    case "low_confidence":
      return (
        <View style={[styles.banner, styles.bannerWarning]}>
          <Feather name="alert-triangle" size={18} color={AMBER} />
          <Text style={styles.bannerWarnText}>
            {error ?? t("editor", "low_confidence")}
          </Text>
        </View>
      );
    case "no_data":
      return (
        <View style={[styles.banner, styles.bannerWarning]}>
          <Feather name="user-x" size={18} color={AMBER} />
          <Text style={styles.bannerWarnText}>{t("editor", "no_dancers")}</Text>
        </View>
      );
    case "idle":
    default:
      return (
        <View style={[styles.banner, styles.bannerIdle]}>
          <Text style={styles.bannerIdleText}>{t("editor", "waiting_recognition")}</Text>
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
  calibrationRow: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 18,
    marginTop: 10,
    gap: 8,
  },
  calibrationBanner: {
    flex: 1,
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
  calibButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: TEAL,
  },
  calibButtonActive: {
    backgroundColor: AMBER,
  },
  calibButtonText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },
  clearCalibButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#ffffff",
  },
  clearCalibButtonText: {
    color: RED,
    fontSize: 13,
    fontWeight: "700",
  },

  /* ── T-053: 从当前帧创建队形按钮 ──────────────────────── */
  createFormationBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: TEAL,
  },
  createFormationBtnDisabled: {
    backgroundColor: "#d4d4d8",
  },
  createFormationBtnText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },
  createFormationBtnTextDisabled: {
    color: "#888888",
  },
  calibSteps: {
    marginHorizontal: 18,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#e8f5f4",
    color: TEAL,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
  },

  /* ── T-047B: Edit mode guide ──────────────────────────── */
  editGuide: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 18,
    marginTop: 10,
    marginBottom: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#e8f5f4",
  },
  editGuideText: {
    color: TEAL,
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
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

  /* ── CV mode trigger button ──────────────────────────────── */
  cvButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginHorizontal: 18,
    marginTop: 12,
    paddingVertical: 14,
    borderRadius: 10,
    backgroundColor: "#6366f1",
  },
  cvButtonText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#ffffff",
  },
  cvButtonDisabled: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginHorizontal: 18,
    marginTop: 12,
    paddingVertical: 14,
    borderRadius: 10,
    backgroundColor: "#d4d4d8",
  },
  cvButtonDisabledText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#888888",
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
  bannerSuccess: {
    backgroundColor: "#e8f5f4",
  },
  bannerSuccessText: {
    fontSize: 14,
    color: TEAL,
    fontWeight: "600",
  },

  /* ── T-047H: Debug panel container (below video) ──────── */
  debugPanelContainer: {
    marginHorizontal: 18,
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#0d1117",
    borderWidth: 1,
    borderColor: "#30363d",
  },
  debugPanelTitle: {
    color: "#8ab4f8",
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 6,
  },
  debugCount: {
    color: "#58a6ff",
    fontSize: 12,
    fontWeight: "600",
    marginBottom: 8,
    fontFamily: "monospace",
  },
  debugEmpty: {
    color: "#8b949e",
    fontSize: 13,
    fontWeight: "500",
    fontStyle: "italic",
  },

  /* ── T-047H: Debug toggle row ──────────────────────────── */
  debugToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    marginTop: 8,
  },
  debugToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: "#ffffff",
  },
  debugToggleText: {
    fontSize: 13,
    fontWeight: "600",
    color: INK,
  },
  debugToggleBtnActive: {
    backgroundColor: TEAL,
    borderColor: TEAL,
  },
  debugToggleActive: {
    fontSize: 13,
    fontWeight: "600",
    color: "#ffffff",
  },

  /* ── T-050/T-062: Header bar / 三栏编辑器布局 ─────────── */
  headerSection: {
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 18,
    height: 64,
  },
  middleRow: {
    flex: 1,
    flexDirection: "row",
    overflow: "hidden",
  },
  leftColumn: {
    flex: 2,
    minWidth: 0,
    padding: 12,
  },
  columnDivider: {
    width: 1,
    backgroundColor: LINE,
  },
  rightColumn: {
    flex: 3,
    minWidth: 0,
    padding: 12,
  },

  /* ── T-062: AI toggle button ──────────────────────────── */
  aiToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 6,
    backgroundColor: "#ffffff",
  },
  aiToggleText: {
    color: INK,
    fontSize: 13,
    fontWeight: "600",
  },

  /* ── T-062: Debug toggle tiny text button ────────────── */
  debugToggleSmall: {
    marginLeft: "auto",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  debugToggleSmallText: {
    color: MUTED,
    fontSize: 12,
    fontWeight: "500",
    textDecorationLine: "underline",
  },

  /* ── T-062: No-video placeholder ─────────────────────── */
  noVideoPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    minHeight: 260,
    backgroundColor: "#f2f3f4",
    borderRadius: 12,
    borderWidth: 2,
    borderColor: LINE,
    borderStyle: "dashed",
  },
  noVideoText: {
    color: MUTED,
    fontSize: 16,
    fontWeight: "600",
  },
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: TEAL,
  },
  uploadBtnText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "700",
  },

  /* ── T-055: 过渡预览按钮 ────────────────────────────── */
  transitionPreviewBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#6366f1",
  },
  transitionPreviewBtnText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },

  /* ── T-055: Formation 编辑器包装器（用于过渡预览 overlay） */
  formationWrapper: {
    flex: 1,
    position: "relative",
  },
});
