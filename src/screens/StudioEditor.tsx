import { Feather } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { useLocalSearchParams } from "expo-router";
import * as Sharing from "expo-sharing";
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
import type { FormationTransition } from "../types/nativePose";

import type { EditMode, StagePoint, VideoInfo } from "../types";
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
import {
  AMBER,
  INK,
  LINE,
  MUTED,
  RED,
  STUDIO_COLORS,
  TEAL,
} from "../constants/theme";

import { useEditor } from "../state/useEditor";
import { useChoreography } from "../state/useChoreography";
import {
  saveProject,
  exportProjectJSON,
  importProjectJSON,
} from "../services/projectStorage";
import { useVideoPicker } from "../hooks/useVideoPicker";
import {
  getConfiguredNativePoseEngine,
  runNativeAutoFormationAnalysis,
} from "../native/ChoreoPose";

import { useTranslation } from "../i18n/LanguageContext";

import { getDancerPositionAtTime } from "../utils/recognitionAdapter";
import { beatToTime, timeToBeat } from "../utils/timeMapper";
import { pointsToSmoothPath, splitPointsAt } from "../utils/pathInterpolation";


/* ─── Inner component — reads state from context ─────── */

type AutoAnalysisStatus = "idle" | "running" | "success" | "failed";

function StudioEditorInner() {
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { t } = useTranslation();
  const { pickVideo, isLoading: isPickingVideo } = useVideoPicker();
  const { autoAnalyze } = useLocalSearchParams<{ autoAnalyze?: string }>();
  const didStartHomeAnalysisRef = useRef(false);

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
  const [autoAnalysisStatus, setAutoAnalysisStatus] = useState<AutoAnalysisStatus>("idle");
  const [autoAnalysisError, setAutoAnalysisError] = useState<string | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);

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
  const showWebAIPanel = Platform.OS === "web";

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

  const handleExport = async () => {
    try {
      const json = exportProjectJSON(choreo, editor);
      const file = new File(Paths.cache, `choreostage-${Date.now()}.dance`);
      file.create({ overwrite: true });
      file.write(json);
      if (!(await Sharing.isAvailableAsync())) {
        Alert.alert(t("settings", "exported"), `项目文件已保存到 ${file.uri}`);
        return;
      }
      await Sharing.shareAsync(file.uri, {
        dialogTitle: "导出 ChoreoStage 项目",
        mimeType: "application/json",
        UTI: "public.json",
      });
    } catch {
      Alert.alert(t("settings", "error"), t("settings", "export_failed"));
    }
  };

  const handleImport = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "application/octet-stream", "*/*"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;

      const projectFile = importProjectJSON(
        await new File(result.assets[0].uri).text(),
      );
      if (!projectFile?.editor) {
        Alert.alert("导入失败", "这个文件不是有效的 .dance 项目。");
        return;
      }

      const selectedFormationId = projectFile.formations[0]?.formationId ?? null;
      choreoDispatch({
        type: "RESTORE_PROJECT_DATA",
        payload: {
          videoInfo: null,
          videoStatus: "none",
          calibration: projectFile.calibration,
          confirmedIds: projectFile.editor.confirmedIds ?? [],
          correctionPointsMap: projectFile.editor.correctionPointsMap ?? {},
          correctedPathsMap: projectFile.editor.correctedPathsMap ?? {},
          formations: projectFile.formations,
          formationMarkers: projectFile.formationMarkers ?? [],
          autoAnalysis: projectFile.autoAnalysis ?? null,
          formationTransitions: projectFile.formationTransitions ?? [],
          selectedFormationId,
        },
      });
      editorDispatch({
        type: "RESTORE_EDITOR",
        payload: {
          beat: projectFile.editor.lastBeat,
          segment: projectFile.editor.lastSegment,
          selectedId: projectFile.editor.selectedId,
          editMode: projectFile.editor.editMode,
          pathStrength: projectFile.editor.pathStrength,
          visible: projectFile.editor.visible,
          solo: projectFile.editor.solo,
          currentTime: projectFile.editor.currentTime,
          playbackSpeed: projectFile.editor.playbackSpeed,
        },
      });
      setAutoAnalysisStatus(projectFile.autoAnalysis ? "success" : "idle");
      Alert.alert(
        "项目已导入",
        ".dance 项目已恢复。视频文件不会嵌入项目，请重新选择原视频。",
      );
    } catch {
      Alert.alert("导入失败", "无法读取所选的 .dance 文件。");
    }
  };

  const requestExpectedPeople = async (): Promise<number | null> => {
    if (Platform.OS === "ios") {
      const prompt = (Alert as typeof Alert & {
        prompt?: (
          title: string,
          message?: string,
          callbackOrButtons?: unknown,
          type?: string,
          defaultValue?: string,
          keyboardType?: string,
        ) => void;
      }).prompt;

      if (prompt) {
        return new Promise((resolve) => {
          prompt(
            "舞者人数",
            "请输入视频中需要持续跟踪的舞者总数（1–8 人）。",
            [
              { text: "取消", style: "cancel", onPress: () => resolve(null) },
              {
                text: "开始分析",
                onPress: (value?: string) => {
                  const parsed = parseInt(value ?? "", 10);
                  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 8) {
                    resolve(parsed);
                    return;
                  }
                  Alert.alert("人数无效", "请输入 1 到 8 之间的整数。");
                  resolve(null);
                },
              },
            ],
            "plain-text",
            "4",
            "number-pad",
          );
        });
      }
    }

    return 4;
  };

  const runAutoAnalysisForVideo = async (videoInfo: VideoInfo) => {
    const expectedPeople = await requestExpectedPeople();
    if (!expectedPeople) return;

    setAutoAnalysisStatus("running");
    setAutoAnalysisError(null);

    try {
      const analysis = await runNativeAutoFormationAnalysis(
        {
          uri: videoInfo.uri,
          engine: getConfiguredNativePoseEngine(),
          expectedPeople,
          sampleFps: 1,
          maxFormations: 16,
          minStableSeconds: 1.5,
        },
        { calibration: choreo.calibration },
      );
      choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis });
      setAutoAnalysisStatus("success");
      const reviewCount = analysis.formations.filter(
        (formation) => formation.needsReview,
      ).length;
      Alert.alert(
        "自动队形已生成",
        `识别到 ${analysis.formations.length} 个队形和 ${analysis.formationTransitions.length} 段过渡，其中 ${reviewCount} 个队形需要复核。原队形尚未替换，请先检查预览。`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAutoAnalysisStatus("failed");
      setAutoAnalysisError(message);
      Alert.alert("自动分析暂不可用", message);
    }
  };

  const handlePickVideo = async () => {
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
    choreoDispatch({ type: "SET_VIDEO_ERROR", payload: undefined });

    const result = await pickVideo();
    if (result.status === "success") {
      choreoDispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
      await runAutoAnalysisForVideo(result.videoInfo);
      return;
    }

    if (result.status === "cancel") {
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "none" });
      return;
    }

    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "error" });
    choreoDispatch({
      type: "SET_VIDEO_ERROR",
      payload: {
        code:
          result.status === "permission_denied"
            ? "PERMISSION_DENIED"
            : result.status === "unsupported"
                ? "UNSUPPORTED_FORMAT"
                : "LOAD_FAILED",
        message: `Video picker failed: ${result.status}`,
      },
    });
  };

  useEffect(() => {
    if (
      autoAnalyze !== "1" ||
      !choreo.videoInfo ||
      didStartHomeAnalysisRef.current
    ) {
      return;
    }
    didStartHomeAnalysisRef.current = true;
    void runAutoAnalysisForVideo(choreo.videoInfo);
  }, [autoAnalyze, choreo.videoInfo]);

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
  const selectedFormation = formations.find(
    (formation) => formation.formationId === choreo.selectedFormationId,
  ) ?? null;
  const selectedReviewTransition = choreo.formationTransitions.find(
    (transition) =>
      transition.needsReview &&
      (transition.fromFormationId === choreo.selectedFormationId ||
        transition.toFormationId === choreo.selectedFormationId),
  ) ?? null;
  const effectiveAnalysisStatus =
    autoAnalysisStatus === "idle" && choreo.autoAnalysis
      ? "success"
      : autoAnalysisStatus;
  const analysisReviewCount =
    choreo.autoAnalysis?.formations.filter((formation) => formation.needsReview)
      .length ?? 0;
  const pendingAnalysisApplication =
    choreo.autoAnalysis?.applicationStatus === "preview";
  const projectStatus = effectiveAnalysisStatus === "running"
    ? { label: "分析中", tone: "active" as const }
    : effectiveAnalysisStatus === "failed"
      ? { label: "等待分析", tone: "warning" as const }
      : pendingAnalysisApplication
        ? { label: "结果待确认", tone: "warning" as const }
        : analysisReviewCount > 0 || selectedReviewTransition
          ? { label: "需要复核", tone: "warning" as const }
          : choreo.autoAnalysis
            ? { label: "已完成", tone: "success" as const }
            : { label: "等待分析", tone: "idle" as const };

  const applyPendingAutoAnalysis = () => {
    if (!choreo.autoAnalysis || choreo.autoAnalysis.applicationStatus !== "preview") return;
    choreoDispatch({
      type: "APPLY_AUTO_FORMATION_ANALYSIS",
      payload: choreo.autoAnalysis,
      replaceExisting: true,
    });
  };

  const confirmSelectedFormationReview = () => {
    if (!selectedFormation) return;
    choreoDispatch({
      type: "CONFIRM_FORMATION_REVIEW",
      payload: selectedFormation.formationId,
    });
  };

  const confirmSelectedTransitionReview = () => {
    if (!selectedReviewTransition) return;
    choreoDispatch({
      type: "CONFIRM_TRANSITION_REVIEW",
      payload: selectedReviewTransition.transitionId,
    });
  };

  const bindSelectedFormationTrack = (trackId: string) => {
    if (!selectedFormation) return;
    const prompt = (Alert as typeof Alert & {
      prompt?: (
        title: string,
        message?: string,
        callbackOrButtons?: unknown,
        type?: string,
        defaultValue?: string,
        keyboardType?: string,
      ) => void;
    }).prompt;
    if (!prompt) {
      Alert.alert("轨迹绑定", "手动轨迹绑定需要在 iOS development build 中使用。");
      return;
    }
    prompt(
      "绑定检测轨迹",
      `将 ${trackId} 绑定到 1–${choreo.autoAnalysis?.expectedPeople ?? selectedFormation.dancers.length} 号舞者。`,
      [
        { text: "取消", style: "cancel" },
        {
          text: "绑定",
          onPress: (value?: string) => {
            const dancerId = Number.parseInt(value ?? "", 10);
            const maxDancers = choreo.autoAnalysis?.expectedPeople ?? selectedFormation.dancers.length;
            if (!Number.isInteger(dancerId) || dancerId < 1 || dancerId > maxDancers) {
              Alert.alert("舞者编号无效", `请输入 1 到 ${maxDancers} 之间的编号。`);
              return;
            }
            choreoDispatch({
              type: "REBIND_FORMATION_TRACK",
              payload: {
                formationId: selectedFormation.formationId,
                trackId,
                dancerId,
              },
            });
          },
        },
      ],
      "plain-text",
      "1",
      "number-pad",
    );
  };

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
      <StatusBar style="light" />

      {/* ── Header section: title bar + controls ── */}
      <View style={styles.headerSection}>
        <View style={styles.headerBar}>
          <Header
            title={choreo.choreography.title || "编舞工作室"}
            canUndo={choreo.editHistoryPast.length > 0}
            canRedo={choreo.editHistoryFuture.length > 0}
            onUndo={() => choreoDispatch({ type: "UNDO_EDIT" })}
            onRedo={() => choreoDispatch({ type: "REDO_EDIT" })}
            onSave={handleSave}
            saveStatus={saveStatus}
          />
        </View>

        <View style={styles.projectActionBar}>
          <View style={styles.projectStatusBlock}>
            <View
              style={[
                styles.projectStatusDot,
                projectStatus.tone === "active" && styles.projectStatusDotActive,
                projectStatus.tone === "warning" && styles.projectStatusDotWarning,
                projectStatus.tone === "success" && styles.projectStatusDotSuccess,
              ]}
            />
            <View style={styles.projectStatusCopy}>
              <Text style={styles.projectStatusLabel}>{projectStatus.label}</Text>
              <Text style={styles.projectStatusMeta} numberOfLines={1}>
                {choreo.choreography.bpm} BPM · {choreo.choreography.timeSignature}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={projectMenuOpen ? "关闭项目菜单" : "打开项目菜单"}
            onPress={() => setProjectMenuOpen((open) => !open)}
            style={({ pressed }) => [
              styles.projectMenuButton,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.projectMenuButtonText}>项目</Text>
            <Feather
              name={projectMenuOpen ? "chevron-up" : "chevron-down"}
              size={15}
              color={STUDIO_COLORS.text}
            />
          </Pressable>
        </View>

        {projectMenuOpen && (
          <View style={styles.projectMenu}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="导出 dance 项目文件"
              style={({ pressed }) => [styles.projectMenuAction, pressed && styles.pressed]}
              onPress={() => {
                setProjectMenuOpen(false);
                void handleExport();
              }}
            >
              <Feather name="share" size={17} color={STUDIO_COLORS.text} />
              <View style={styles.projectMenuActionCopy}>
                <Text style={styles.projectMenuActionTitle}>导出项目</Text>
                <Text style={styles.projectMenuActionHint}>保存为 .dance 文件</Text>
              </View>
              <Feather name="chevron-right" size={17} color={STUDIO_COLORS.muted} />
            </Pressable>
            <View style={styles.projectMenuDivider} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="导入 dance 项目文件"
              style={({ pressed }) => [styles.projectMenuAction, pressed && styles.pressed]}
              onPress={() => {
                setProjectMenuOpen(false);
                void handleImport();
              }}
            >
              <Feather name="download" size={17} color={STUDIO_COLORS.text} />
              <View style={styles.projectMenuActionCopy}>
                <Text style={styles.projectMenuActionTitle}>导入项目</Text>
                <Text style={styles.projectMenuActionHint}>恢复已有 .dance 文件</Text>
              </View>
              <Feather name="chevron-right" size={17} color={STUDIO_COLORS.muted} />
            </Pressable>
          </View>
        )}

        {/* T-055: 预览过渡按钮 — transitionPair 有效时显示（wide screen 放入右侧列，此处仅 mobile fallback） */}
        {!isWideScreen && transitionPair && (
          <Pressable
            style={styles.transitionPreviewBtn}
            onPress={() => setShowTransition(true)}
          >
            <Feather name="play-circle" size={15} color="#ffffff" />
            <Text style={styles.transitionPreviewBtnText}>预览相邻队形过渡</Text>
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
                <Pressable
                  style={[
                    styles.uploadBtn,
                    (isPickingVideo || autoAnalysisStatus === "running") &&
                      styles.uploadBtnDisabled,
                  ]}
                  onPress={handlePickVideo}
                  disabled={isPickingVideo || autoAnalysisStatus === "running"}
                >
                  <Feather name="upload" size={16} color="#ffffff" />
                  <Text style={styles.uploadBtnText}>
                    {isPickingVideo ? "正在选择..." : "选择视频文件"}
                  </Text>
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
                <AutoAnalysisBanner
                  status={autoAnalysisStatus === "idle" && choreo.autoAnalysis ? "success" : autoAnalysisStatus}
                  error={autoAnalysisError}
                  formationCount={choreo.autoAnalysis?.formations.length ?? 0}
                  transitionCount={choreo.autoAnalysis?.formationTransitions.length ?? 0}
                  reviewCount={choreo.autoAnalysis?.formations.filter((formation) => formation.needsReview).length ?? 0}
                  pendingApplication={choreo.autoAnalysis?.applicationStatus === "preview"}
                  onApply={applyPendingAutoAnalysis}
                />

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
            {showWebAIPanel && aiVisible && <AIAssistPanel />}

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

              <FormationReviewBanner
                formation={selectedFormation}
                onConfirm={confirmSelectedFormationReview}
                onBindTrack={bindSelectedFormationTrack}
              />
              <TransitionReviewBanner
                transition={selectedReviewTransition}
                onConfirm={confirmSelectedTransitionReview}
              />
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
          <ProjectJourney
            hasVideo={Boolean(choreo.videoInfo)}
            status={autoAnalysisStatus === "idle" && choreo.autoAnalysis ? "success" : autoAnalysisStatus}
            formationCount={choreo.autoAnalysis?.formations.length ?? 0}
            reviewCount={choreo.autoAnalysis?.formations.filter((formation) => formation.needsReview).length ?? 0}
            pendingApplication={choreo.autoAnalysis?.applicationStatus === "preview"}
            onAnalyze={() => {
              if (choreo.videoInfo) void runAutoAnalysisForVideo(choreo.videoInfo);
            }}
          />
          {!choreo.videoInfo ? (
            <View style={styles.mobileNoVideoWrap}>
              <View style={styles.noVideoPlaceholder}>
                <View style={styles.noVideoIcon}>
                  <Feather name="upload-cloud" size={28} color={TEAL} />
                </View>
                <Text style={styles.noVideoEyebrow}>新建编舞项目</Text>
                <Text style={styles.noVideoTitle}>选择一段舞蹈视频</Text>
                <Text style={styles.noVideoHint}>
                  固定机位、全舞台基本可见的视频，识别效果最好。
                </Text>
                <Pressable
                  style={[
                    styles.uploadBtn,
                    (isPickingVideo || autoAnalysisStatus === "running") &&
                      styles.uploadBtnDisabled,
                  ]}
                  onPress={handlePickVideo}
                  disabled={isPickingVideo || autoAnalysisStatus === "running"}
                >
                  <Feather name="upload" size={16} color="#ffffff" />
                  <Text style={styles.uploadBtnText}>
                    {isPickingVideo ? "正在打开相册…" : "从相册导入"}
                  </Text>
                </Pressable>
              </View>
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
            </>
          )}
          <AutoAnalysisBanner
            status={autoAnalysisStatus === "idle" && choreo.autoAnalysis ? "success" : autoAnalysisStatus}
            error={autoAnalysisError}
            formationCount={choreo.autoAnalysis?.formations.length ?? 0}
            transitionCount={choreo.autoAnalysis?.formationTransitions.length ?? 0}
            reviewCount={choreo.autoAnalysis?.formations.filter((formation) => formation.needsReview).length ?? 0}
            pendingApplication={choreo.autoAnalysis?.applicationStatus === "preview"}
            onApply={applyPendingAutoAnalysis}
          />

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
              {showWebAIPanel && aiVisible && <AIAssistPanel />}
              <FormationReviewBanner
                formation={selectedFormation}
                onConfirm={confirmSelectedFormationReview}
                onBindTrack={bindSelectedFormationTrack}
              />
              <TransitionReviewBanner
                transition={selectedReviewTransition}
                onConfirm={confirmSelectedTransitionReview}
              />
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

interface ProjectJourneyProps {
  hasVideo: boolean;
  status: AutoAnalysisStatus;
  formationCount: number;
  reviewCount: number;
  pendingApplication: boolean;
  onAnalyze: () => void;
}

function ProjectJourney({
  hasVideo,
  status,
  formationCount,
  reviewCount,
  pendingApplication,
  onAnalyze,
}: ProjectJourneyProps) {
  const presentation = !hasVideo
    ? { label: "等待分析", detail: "先导入一段舞蹈视频", tone: "idle" as const }
    : status === "running"
      ? { label: "分析中", detail: "正在识别队形与过渡", tone: "active" as const }
      : status === "failed"
        ? { label: "等待分析", detail: "上次分析没有完成", tone: "warning" as const }
        : status === "success" && pendingApplication
          ? { label: "结果待确认", detail: `已生成 ${formationCount} 个队形`, tone: "warning" as const }
          : status === "success" && reviewCount > 0
            ? { label: "需要复核", detail: `${reviewCount} 个队形需要检查`, tone: "warning" as const }
            : status === "success"
              ? { label: "已完成", detail: `已确认 ${formationCount} 个队形`, tone: "success" as const }
              : { label: "等待分析", detail: "视频已就绪", tone: "idle" as const };

  return (
    <View style={styles.journeyCard}>
      <View
        style={[
          styles.journeyDot,
          presentation.tone === "active" && styles.journeyDotActive,
          presentation.tone === "warning" && styles.journeyDotWarning,
          presentation.tone === "success" && styles.journeyDotSuccess,
        ]}
      />
      <View style={styles.journeyCopy}>
        <Text style={styles.journeyLabel}>{presentation.label}</Text>
        <Text style={styles.journeyStatusText}>{presentation.detail}</Text>
      </View>
      {status === "running" && (
        <ActivityIndicator size="small" color={STUDIO_COLORS.accent} />
      )}
      {hasVideo && (status === "idle" || status === "failed") && (
        <Pressable style={styles.journeyAnalyzeButton} onPress={onAnalyze}>
          <Feather name="play" size={13} color={STUDIO_COLORS.text} />
          <Text style={styles.journeyAnalyzeButtonText}>
            {status === "failed" ? "重新分析" : "开始分析"}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

interface AutoAnalysisBannerProps {
  status: AutoAnalysisStatus;
  error: string | null;
  formationCount: number;
  transitionCount: number;
  reviewCount: number;
  pendingApplication: boolean;
  onApply: () => void;
}

function AutoAnalysisBanner({
  status,
  error,
  formationCount,
  transitionCount,
  reviewCount,
  pendingApplication,
  onApply,
}: AutoAnalysisBannerProps) {
  if (status === "idle" || status === "running") return null;

  if (status === "failed") {
    return (
      <View style={styles.analysisSurface}>
        <View style={styles.analysisSurfaceTitleRow}>
          <Feather name="alert-circle" size={17} color={STUDIO_COLORS.error} />
          <Text style={styles.analysisSurfaceTitle}>自动分析未完成</Text>
        </View>
        <Text style={styles.analysisSurfaceDetail}>{error ?? "请稍后重新分析。"}</Text>
      </View>
    );
  }

  if (!pendingApplication && reviewCount === 0) return null;

  return (
    <View style={styles.analysisSurface}>
      <View style={styles.analysisSurfaceTitleRow}>
        <Feather
          name={reviewCount > 0 ? "alert-triangle" : "layers"}
          size={17}
          color={STUDIO_COLORS.warning}
        />
        <Text style={styles.analysisSurfaceTitle}>
          {pendingApplication ? "检查自动生成结果" : "还有队形需要复核"}
        </Text>
      </View>
      <Text style={styles.analysisSurfaceDetail}>
        已生成 {formationCount} 个队形和 {transitionCount} 段过渡。
        {reviewCount > 0 ? `其中 ${reviewCount} 个身份或位置不够稳定。` : ""}
        {pendingApplication ? "确认前不会替换你现有的队形。" : ""}
      </Text>
      {pendingApplication && (
        <Pressable style={styles.bannerAction} onPress={onApply}>
          <Text style={styles.bannerActionText}>使用这组自动队形</Text>
        </Pressable>
      )}
    </View>
  );
}

interface FormationReviewBannerProps {
  formation: Formation | null;
  onConfirm: () => void;
  onBindTrack: (trackId: string) => void;
}

function FormationReviewBanner({
  formation,
  onConfirm,
  onBindTrack,
}: FormationReviewBannerProps) {
  if (!formation?.needsReview) return null;
  const identityBreaks = formation.identityBreaks ?? [];

  return (
    <View style={styles.formationReviewPanel}>
      <View style={styles.formationReviewTitleRow}>
        <Feather name="alert-triangle" size={16} color={AMBER} />
        <Text style={styles.formationReviewTitle}>这个队形需要复核</Text>
      </View>
      <Text style={styles.formationReviewDetail}>
        检测到舞者身份或位置可能不连续，请对照视频确认后再保存。
      </Text>
      {identityBreaks.length > 0 ? (
        identityBreaks.slice(0, 6).map((identityBreak, index) => (
          <Text
            key={`${identityBreak.trackId}-${identityBreak.timestamp}-${index}`}
            style={styles.formationReviewTechnical}
          >
            轨迹 {identityBreak.trackId} · {identityBreak.reason} · {identityBreak.timestamp.toFixed(2)}s
          </Text>
        ))
      ) : (
        <Text style={styles.formationReviewDetail}>
          检测置信度较低或身份不稳定。
        </Text>
      )}
      {identityBreaks.length > 6 && (
        <Text style={styles.formationReviewDetail}>
          另有 {identityBreaks.length - 6} 条身份事件
        </Text>
      )}
      {(formation.unassignedTracks ?? []).map((candidate) => (
        <View key={candidate.trackId} style={styles.unassignedTrackRow}>
          <Text style={styles.formationReviewDetail}>
            未绑定轨迹 {candidate.trackId} · 置信度 {candidate.identityConfidence.toFixed(2)}
          </Text>
          <Pressable
            style={styles.formationReviewConfirm}
            onPress={() => onBindTrack(candidate.trackId)}
          >
            <Text style={styles.formationReviewConfirmText}>绑定到舞者</Text>
          </Pressable>
        </View>
      ))}
      <Pressable style={styles.formationReviewConfirm} onPress={onConfirm}>
        <Text style={styles.formationReviewConfirmText}>确认这个队形</Text>
      </Pressable>
    </View>
  );
}

/* ─── Public component — relies on contexts from _layout.tsx ── */

interface TransitionReviewBannerProps {
  transition: FormationTransition | null;
  onConfirm: () => void;
}

function TransitionReviewBanner({
  transition,
  onConfirm,
}: TransitionReviewBannerProps) {
  if (!transition) return null;
  return (
    <View style={styles.formationReviewPanel}>
      <View style={styles.formationReviewTitleRow}>
        <Feather name="git-merge" size={16} color={AMBER} />
        <Text style={styles.formationReviewTitle}>这段过渡需要复核</Text>
      </View>
      <Text style={styles.formationReviewDetail}>
        过渡中出现了身份不连续，请对照视频检查舞者交叉或遮挡。
      </Text>
      <Text style={styles.formationReviewTechnical}>
        {transition.startTime.toFixed(2)}s–{transition.endTime.toFixed(2)}s · {transition.identityBreaks?.length ?? 0} 条轨迹事件
      </Text>
      <Pressable style={styles.formationReviewConfirm} onPress={onConfirm}>
        <Text style={styles.formationReviewConfirmText}>确认这段过渡</Text>
      </Pressable>
    </View>
  );
}

export default function StudioEditor() {
  return <StudioEditorInner />;
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
  },
  screen: {
    flex: 1,
    backgroundColor: STUDIO_COLORS.background,
  },
  content: {
    paddingBottom: 24,
  },
  journeyCard: {
    minHeight: 58,
    marginHorizontal: 12,
    marginTop: 10,
    paddingHorizontal: 13,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.surface,
  },
  journeyDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: STUDIO_COLORS.muted,
  },
  journeyDotActive: {
    backgroundColor: STUDIO_COLORS.accent,
    shadowColor: STUDIO_COLORS.accent,
    shadowOpacity: 0.8,
    shadowRadius: 8,
  },
  journeyDotWarning: {
    backgroundColor: STUDIO_COLORS.warning,
  },
  journeyDotSuccess: {
    backgroundColor: STUDIO_COLORS.success,
  },
  journeyCopy: {
    flex: 1,
    minWidth: 0,
  },
  journeySteps: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  journeyStep: {
    flex: 1,
    alignItems: "center",
    position: "relative",
  },
  journeyIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ecece8",
    zIndex: 1,
  },
  journeyIconComplete: {
    backgroundColor: TEAL,
  },
  journeyIconCurrent: {
    backgroundColor: "#5155ce",
  },
  journeyLabel: {
    color: STUDIO_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
  },
  journeyLabelCurrent: {
    color: INK,
  },
  journeyConnector: {
    position: "absolute",
    top: 13,
    left: "64%",
    width: "72%",
    height: 2,
    backgroundColor: "#e3e2dc",
  },
  journeyConnectorComplete: {
    backgroundColor: TEAL,
  },
  journeyStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 12,
  },
  journeyStatusText: {
    color: STUDIO_COLORS.muted,
    fontSize: 10,
    lineHeight: 14,
    marginTop: 2,
  },
  journeyAnalyzeButton: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: STUDIO_COLORS.accent,
  },
  journeyAnalyzeButtonText: {
    color: STUDIO_COLORS.text,
    fontSize: 11,
    fontWeight: "800",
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
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginHorizontal: 12,
    marginTop: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: STUDIO_COLORS.raised,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  createFormationBtnDisabled: {
    backgroundColor: STUDIO_COLORS.surface,
    opacity: 0.45,
  },
  createFormationBtnText: {
    color: STUDIO_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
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
  bannerContent: {
    flex: 1,
    gap: 8,
  },
  bannerAction: {
    alignSelf: "flex-start",
    minHeight: 42,
    marginTop: 4,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 13,
    backgroundColor: STUDIO_COLORS.accent,
  },
  bannerActionText: {
    color: STUDIO_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
  },
  analysisSurface: {
    marginHorizontal: 12,
    marginTop: 10,
    padding: 14,
    gap: 8,
    borderRadius: 20,
    backgroundColor: STUDIO_COLORS.raised,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  analysisSurfaceTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  analysisSurfaceTitle: {
    flex: 1,
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  analysisSurfaceDetail: {
    color: STUDIO_COLORS.muted,
    fontSize: 11,
    lineHeight: 17,
  },
  formationReviewPanel: {
    margin: 10,
    padding: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: "rgba(241,198,109,0.34)",
    borderRadius: 20,
    backgroundColor: STUDIO_COLORS.raised,
  },
  formationReviewTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  formationReviewTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 13,
    fontWeight: "800",
  },
  formationReviewDetail: {
    color: STUDIO_COLORS.muted,
    fontSize: 11,
    lineHeight: 16,
  },
  formationReviewTechnical: {
    color: "rgba(150,153,168,0.76)",
    fontSize: 10,
    lineHeight: 15,
  },
  unassignedTrackRow: {
    gap: 4,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  formationReviewConfirm: {
    alignSelf: "flex-start",
    marginTop: 4,
    minHeight: 42,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 13,
    backgroundColor: STUDIO_COLORS.accent,
  },
  formationReviewConfirmText: {
    color: STUDIO_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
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
    backgroundColor: STUDIO_COLORS.background,
    borderBottomWidth: 1,
    borderBottomColor: STUDIO_COLORS.hairline,
  },
  headerBar: {
    backgroundColor: STUDIO_COLORS.background,
  },
  projectActionBar: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginHorizontal: 12,
    marginBottom: 10,
    paddingHorizontal: 12,
    borderRadius: 17,
    backgroundColor: STUDIO_COLORS.surface,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  projectStatusBlock: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  projectStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: STUDIO_COLORS.muted,
  },
  projectStatusDotActive: {
    backgroundColor: STUDIO_COLORS.accent,
  },
  projectStatusDotWarning: {
    backgroundColor: STUDIO_COLORS.warning,
  },
  projectStatusDotSuccess: {
    backgroundColor: STUDIO_COLORS.success,
  },
  projectStatusCopy: {
    flex: 1,
    minWidth: 0,
  },
  projectStatusLabel: {
    color: STUDIO_COLORS.text,
    fontSize: 11,
    fontWeight: "800",
  },
  projectStatusMeta: {
    color: STUDIO_COLORS.muted,
    fontSize: 9,
    marginTop: 2,
  },
  projectMenuButton: {
    minWidth: 70,
    height: 40,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 13,
    backgroundColor: STUDIO_COLORS.raised,
  },
  projectMenuButtonText: {
    color: STUDIO_COLORS.text,
    fontSize: 11,
    fontWeight: "800",
  },
  projectMenu: {
    marginHorizontal: 12,
    marginTop: -2,
    marginBottom: 10,
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: STUDIO_COLORS.raised,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  projectMenuAction: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  projectMenuActionCopy: {
    flex: 1,
  },
  projectMenuActionTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 12,
    fontWeight: "800",
  },
  projectMenuActionHint: {
    color: STUDIO_COLORS.muted,
    fontSize: 9.5,
    marginTop: 2,
  },
  projectMenuDivider: {
    height: 1,
    backgroundColor: STUDIO_COLORS.hairline,
  },
  projectMetaBlock: {
    flexShrink: 1,
  },
  projectMetaLabel: {
    color: MUTED,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  projectMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 4,
  },
  projectMetaValue: {
    color: INK,
    fontSize: 13,
    fontWeight: "700",
  },
  headerActionGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  headerAction: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 11,
    borderRadius: 12,
    backgroundColor: "#f1f0eb",
  },
  headerIconAction: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: "#f1f0eb",
  },
  headerActionText: {
    color: INK,
    fontSize: 12,
    fontWeight: "700",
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
    gap: 8,
    minHeight: 260,
    paddingHorizontal: 28,
    backgroundColor: STUDIO_COLORS.surface,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
  },
  mobileNoVideoWrap: {
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  noVideoText: {
    color: MUTED,
    fontSize: 16,
    fontWeight: "600",
  },
  noVideoIcon: {
    width: 56,
    height: 56,
    marginBottom: 4,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    backgroundColor: "rgba(136,120,255,0.14)",
  },
  noVideoEyebrow: {
    color: STUDIO_COLORS.accent,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
  },
  noVideoTitle: {
    color: STUDIO_COLORS.text,
    fontSize: 20,
    fontWeight: "800",
  },
  noVideoHint: {
    maxWidth: 280,
    color: STUDIO_COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  uploadBtn: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    marginTop: 8,
    justifyContent: "center",
    borderRadius: 14,
    backgroundColor: STUDIO_COLORS.accent,
  },
  uploadBtnDisabled: {
    opacity: 0.6,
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
    marginTop: 10,
    backgroundColor: STUDIO_COLORS.background,
  },
  pressed: {
    opacity: 0.8,
    transform: [{ scale: 0.98 }],
  },
});
