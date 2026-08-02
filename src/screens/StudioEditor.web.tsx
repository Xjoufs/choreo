import { useRef, useState, type ChangeEvent } from "react";
import { Alert } from "react-native";
import { Feather } from "@expo/vector-icons";

import AIAssistPanel from "../components/AIAssistPanel";
import FormationEditor from "../components/FormationEditor";
import FormationTimeline from "../components/FormationTimeline";
import VideoPanel from "../components/VideoPanel";
import { runDockerRecognitionForMarkerFrame } from "../cv/markerFrameRecognition";
import { AICandidateProvider } from "../state/AICandidateContext";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import { useWebVideoPicker } from "../hooks/useWebVideoPicker";
import {
  exportProjectJSON,
  importProjectJSON,
  saveProject,
} from "../services/projectStorage";
import { useAICandidates } from "../state/AICandidateContext";
import {
  formatCalibrationWarnings,
  validateVideoCalibrationCorners,
  type CalibrationQualityResult,
} from "../utils/calibrationQuality";
import {
  createDraftFormationFromMarker,
  createFormationMarker,
  getFormationMarkerStats,
  getNextReviewMarker,
  hasNearbyMarker,
  markerCandidatesToFormationDancers,
} from "../utils/formationMarkers";
import { analyzeDepthUncertainty } from "../utils/depthUncertainty";
import {
  analyzeFormationLayout,
  centerFormationDancers,
} from "../utils/formationLayout";
import {
  getConfiguredNativePoseEngine,
  isMockNativePoseEnabled,
  runNativeAutoFormationAnalysis,
} from "../native/ChoreoPose";
import type { StagePoint } from "../types";
import type { Formation } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";
import type { VideoInfo } from "../types/video";

const CALIBRATION_LABELS = "1 左后 / 2 右后 / 3 右前 / 4 左前";
type SaveStatus = "idle" | "changed" | "saving" | "saved" | "error";
const EXPERIMENTAL_WEB_CV_ENABLED =
  process.env.EXPO_PUBLIC_CHOREO_EXPERIMENTAL_WEB_CV === "1";

export default function StudioEditorWeb() {
  return (
    <AICandidateProvider>
      <StudioEditorWebInner />
    </AICandidateProvider>
  );
}

function StudioEditorWebInner() {
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const {
    activeMarkerId,
    expectedPeople,
    setActiveMarkerId,
    setExpectedPeople,
  } = useAICandidates();
  const { pickVideo, isLoading } = useWebVideoPicker();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);
  const [calibrationQuality, setCalibrationQuality] =
    useState<CalibrationQualityResult | null>(null);
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [debugPanelOpen, setDebugPanelOpen] = useState(false);
  const [mockAnalysisStatus, setMockAnalysisStatus] = useState<
    "idle" | "running" | "success" | "failed"
  >("idle");
  const [mockAnalysisError, setMockAnalysisError] = useState<string | null>(null);

  const selectedFormation = choreo.choreography.formations.find(
    (formation) => formation.formationId === choreo.selectedFormationId,
  );
  const dancerCount = selectedFormation?.dancers.length ?? 0;
  const markers = choreo.choreography.formationMarkers;
  const markerStats = getFormationMarkerStats(markers);
  const activeMarker =
    markers.find((marker) => marker.markerId === activeMarkerId) ?? null;
  const selectedMarker =
    activeMarker ??
    markers.find(
      (marker) => marker.linkedFormationId === choreo.selectedFormationId,
    );
  const selectedLayout = selectedFormation
    ? analyzeFormationLayout(selectedFormation.dancers)
    : null;

  const handlePickVideo = async () => {
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
    const result = await pickVideo();
    if (result.status === "success" && result.videoInfo) {
      choreoDispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
      setSaveStatus("changed");
      await runWebMockAutoAnalysis(result.videoInfo);
      return;
    }
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "none" });
  };

  const runWebMockAutoAnalysis = async (videoInfo: VideoInfo) => {
    if (!isMockNativePoseEnabled()) return;

    setMockAnalysisStatus("running");
    setMockAnalysisError(null);
    try {
      const analysis = await runNativeAutoFormationAnalysis(
        {
          uri: videoInfo.uri,
          engine: getConfiguredNativePoseEngine(),
          expectedPeople,
          sampleFps: 1,
          maxFormations: 16,
          minStableSeconds: 1,
        },
        {
          nativeModule: null,
          calibration: choreo.calibration,
        },
      );
      const hasExistingFormations = choreo.choreography.formations.length > 0;
      choreoDispatch(
        hasExistingFormations
          ? { type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis }
          : { type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis },
      );
      if (!hasExistingFormations) {
        setActiveMarkerId(analysis.formationMarkers[0]?.markerId ?? null);
      }
      setMockAnalysisStatus("success");
      setSaveStatus("changed");
    } catch (error) {
      setMockAnalysisStatus("failed");
      setMockAnalysisError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleCreateFormation = () => {
    const formationId = `form-${Date.now()}`;
    const formation: Formation = {
      formationId,
      name: `队形 ${choreo.choreography.formations.length + 1}`,
      videoTime: editor.currentTime,
      dancers: [],
      isAIGenerated: false,
      isManuallyEdited: false,
    };
    choreoDispatch({ type: "ADD_FORMATION", payload: formation });
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
    setSaveStatus("changed");
  };

  const handleCalibrationPoint = (point: StagePoint) => {
    const next = [...calibrationPoints, point];
    if (next.length < 4) {
      setCalibrationPoints(next);
      return;
    }

    const sourceSize = choreo.videoInfo
      ? {
          width: choreo.videoInfo.width ?? 1920,
          height: choreo.videoInfo.height ?? 1080,
        }
      : { width: 1920, height: 1080 };
    const quality = validateVideoCalibrationCorners(next, sourceSize);
    if (!quality.valid) {
      setCalibrationPoints([]);
      setCalibrationQuality(quality);
      Alert.alert(
        "校准需要重做",
        `${formatCalibrationWarnings(quality)}\n\n请按 ${CALIBRATION_LABELS} 重新点选。`,
      );
      return;
    }

    choreoDispatch({
      type: "SET_CALIBRATION",
      payload: {
        calibrated: true,
        corners: [next[0], next[1], next[2], next[3]],
        targetRect: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        sourceSize,
      },
    });
    setCalibrationMode(false);
    setCalibrationPoints([]);
    setCalibrationQuality(quality);
    setSaveStatus("changed");
    Alert.alert(
      quality.severity === "warning" ? "校准已保存，建议复核" : "校准完成",
      quality.severity === "warning"
        ? `${formatCalibrationWarnings(quality)}\n\nAI 会使用透视映射；如果候选点仍偏移，请重新校准。`
        : "AI 候选点会使用视频到舞台的透视映射。",
    );
  };

  const handleToggleCalibration = () => {
    setCalibrationMode((value) => !value);
    setCalibrationPoints([]);
  };

  const handleClearCalibration = () => {
    choreoDispatch({ type: "CLEAR_CALIBRATION" });
    setCalibrationMode(false);
    setCalibrationPoints([]);
    setCalibrationQuality(null);
    setSaveStatus("changed");
  };

  const handleAddMarker = (time: number) => {
    const markers = choreo.choreography.formationMarkers;
    if (hasNearbyMarker(markers, time)) {
      Alert.alert("标记太接近", "附近已经有一个队形标记，可以拖动或删除原标记。");
      return;
    }
    const marker = createFormationMarker({
      time,
      expectedPeople,
      index: markers.length + 1,
    });
    choreoDispatch({ type: "ADD_FORMATION_MARKER", payload: marker });
    setActiveMarkerId(marker.markerId);
    setSaveStatus("changed");
  };

  const handleMarkerPress = (marker: FormationMarker) => {
    setActiveMarkerId(marker.markerId);
    setExpectedPeople(marker.expectedPeople);
    editorDispatch({ type: "SET_CURRENT_TIME", payload: marker.time });
    if (marker.linkedFormationId) {
      choreoDispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: marker.linkedFormationId,
      });
    }
  };

  const handleDeleteMarker = (markerId: string) => {
    choreoDispatch({ type: "DELETE_FORMATION_MARKER", payload: markerId });
    if (activeMarkerId === markerId) {
      setActiveMarkerId(null);
    }
    setSaveStatus("changed");
  };

  const generateMarkerDraft = async (
    marker: FormationMarker,
    replaceExisting = false,
  ): Promise<string | null> => {
    if (!choreo.videoInfo?.uri) return null;

    if (replaceExisting && marker.linkedFormationId) {
      choreoDispatch({ type: "DELETE_FORMATION", payload: marker.linkedFormationId });
    }

    choreoDispatch({
      type: "UPDATE_FORMATION_MARKER",
      payload: { markerId: marker.markerId, patch: { status: "running" } },
    });

    const result = await runDockerRecognitionForMarkerFrame({
      videoUri: choreo.videoInfo.uri,
      time: marker.time,
      expectedPeople: marker.expectedPeople,
      calibration: choreo.calibration,
    });
    const depth = result.status === "success"
      ? analyzeDepthUncertainty(result.candidates)
      : { uncertain: false, reasons: [] };

    if (result.status === "error" || result.candidates.length === 0) {
      choreoDispatch({
        type: "UPDATE_FORMATION_MARKER",
        payload: {
          markerId: marker.markerId,
          patch: {
            status: "error",
            linkedFormationId: undefined,
            lastRun: {
              engine: "docker-yolo-pose",
              model: result.summary.model,
              rawDetected: result.summary.rawDetected,
              accepted: result.summary.acceptedCount,
              degraded: result.summary.degradedCount,
              rejected: result.summary.rejected.length,
              calibrated: result.summary.calibrated,
              error: result.status === "error" ? result.error : "No usable candidates",
              depthUncertain: depth.uncertain,
              depthReasons: depth.reasons,
            },
          },
        },
      });
      return null;
    }

    const dancers = markerCandidatesToFormationDancers(result.candidates);
    const formation = createDraftFormationFromMarker({
      markerId: marker.markerId,
      label: marker.label,
      time: marker.time,
      dancers,
    });

    choreoDispatch({ type: "ADD_FORMATION", payload: formation });
    choreoDispatch({
      type: "UPDATE_FORMATION_MARKER",
      payload: {
        markerId: marker.markerId,
        patch: {
          status: "draft",
          linkedFormationId: formation.formationId,
          lastRun: {
            engine: result.summary.engine,
            model: result.summary.model,
            rawDetected: result.summary.rawDetected,
            accepted: result.summary.acceptedCount,
            degraded: result.summary.degradedCount,
            rejected: result.summary.rejected.length,
            calibrated: result.summary.calibrated,
            error: result.summary.error,
            depthUncertain: depth.uncertain,
            depthReasons: depth.reasons,
          },
        },
      },
    });
    return formation.formationId;
  };

  const handleBatchGenerateMarkers = async () => {
    if (!choreo.videoInfo?.uri || isBatchRunning) return;
    const pendingMarkers = markers.filter(
      (marker) => marker.status === "new" || marker.status === "error",
    );
    if (pendingMarkers.length === 0) {
      Alert.alert("没有待生成标记", "请先在进度条右键添加队形标记。");
      return;
    }

    setIsBatchRunning(true);
    try {
      let firstDraftFormationId: string | null = null;
      for (const marker of pendingMarkers) {
        const formationId = await generateMarkerDraft(marker);
        if (!firstDraftFormationId && formationId) {
          firstDraftFormationId = formationId;
        }
      }
      if (firstDraftFormationId) {
        choreoDispatch({
          type: "SET_SELECTED_FORMATION_ID",
          payload: firstDraftFormationId,
        });
      }
      setSaveStatus("changed");
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleAcceptSelectedMarkerDraft = () => {
    const selectedId = choreo.selectedFormationId;
    if (!selectedId) {
      Alert.alert("请选择队形", "先选择一个 AI 草稿队形，再确认。");
      return;
    }
    const marker = choreo.choreography.formationMarkers.find(
      (item) => item.linkedFormationId === selectedId,
    );
    if (!marker) {
      Alert.alert("不是标记草稿", "当前队形不是由进度条标记生成的草稿。");
      return;
    }
    choreoDispatch({
      type: "UPDATE_FORMATION_MARKER",
      payload: { markerId: marker.markerId, patch: { status: "done" } },
    });
    const nextMarker = getNextReviewMarker(
      markers.map((item) =>
        item.markerId === marker.markerId ? { ...item, status: "done" } : item,
      ),
    );
    if (nextMarker?.linkedFormationId) {
      choreoDispatch({
        type: "SET_SELECTED_FORMATION_ID",
        payload: nextMarker.linkedFormationId,
      });
    }
    setSaveStatus("changed");
  };

  const handleAcceptAllMarkerDrafts = () => {
    for (const marker of markers) {
      if (marker.status === "draft") {
        choreoDispatch({
          type: "UPDATE_FORMATION_MARKER",
          payload: { markerId: marker.markerId, patch: { status: "done" } },
        });
      }
    }
    setSaveStatus("changed");
  };

  const handleRegenerateSelectedMarker = async () => {
    if (!selectedMarker || isBatchRunning) {
      Alert.alert("请选择标记草稿", "先选择一个由进度条标记生成的队形。");
      return;
    }

    setIsBatchRunning(true);
    try {
      const formationId = await generateMarkerDraft(selectedMarker, true);
      if (formationId) {
        choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
      }
      setSaveStatus("changed");
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleSave = async () => {
    setSaveStatus("saving");
    try {
      await saveProject(choreo, editor);
      setSaveStatus("saved");
      Alert.alert("已保存", "当前项目已保存到本地。");
    } catch (err) {
      setSaveStatus("error");
      Alert.alert("保存失败", (err as Error).message ?? String(err));
    }
  };

  const handleExport = () => {
    const json = exportProjectJSON(choreo, editor);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "choreo-project.dance";
    link.click();
    URL.revokeObjectURL(url);
    Alert.alert("已导出 .dance", ".dance 保存编排、标记、校准和元数据，不包含视频文件。");
  };

  const handleImportClick = () => {
    importInputRef.current?.click();
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const projectFile = importProjectJSON(await file.text());
    if (!projectFile) {
      Alert.alert("导入失败", "无法读取这个 .dance 文件。");
      return;
    }

    const importedVideo = projectFile.video;
    const canReuseVideo =
      importedVideo &&
      importedVideo.uri &&
      !importedVideo.uri.startsWith("blob:http://") &&
      !importedVideo.uri.startsWith("blob:https://");
    const videoInfo: VideoInfo | null = canReuseVideo
      ? {
          uri: importedVideo.uri,
          duration: importedVideo.duration,
          format: importedVideo.format,
          fileSize: importedVideo.fileSize,
          width: importedVideo.width,
          height: importedVideo.height,
          selectedAt: importedVideo.selectedAt
            ? new Date(importedVideo.selectedAt).getTime()
            : Date.now(),
        }
      : null;
    const selectedFormationId =
      projectFile.formations[0]?.formationId ?? null;

    choreoDispatch({
      type: "RESTORE_PROJECT_DATA",
      payload: {
        videoInfo,
        videoStatus: videoInfo ? "loaded" : "none",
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
    const firstMarker = projectFile.formationMarkers?.[0] ?? null;
    setActiveMarkerId(firstMarker?.markerId ?? null);
    if (firstMarker) {
      setExpectedPeople(firstMarker.expectedPeople);
    }
    setSaveStatus("saved");
    Alert.alert(
      "已导入 .dance",
      videoInfo
        ? "编排数据已恢复。"
        : "编排数据已恢复，但 .dance 不包含视频文件，请重新选择原视频后继续编辑。",
    );
  };

  const handleCenterFormation = () => {
    if (!selectedFormation || selectedFormation.dancers.length === 0) return;
    choreoDispatch({
      type: "UPDATE_FORMATION_DANCERS",
      payload: {
        formationId: selectedFormation.formationId,
        dancers: centerFormationDancers(selectedFormation.dancers),
      },
    });
    setSaveStatus("changed");
  };

  const handleAIApplied = () => {
    setSaveStatus("changed");
  };

  return (
    <>
      <style>{STUDIO_WEB_CSS}</style>
      <div className="studio-shell">
        <header className="studio-topbar">
          <div className="studio-titleRow">
            <button className="icon-button" onClick={() => history.back()} aria-label="返回">
              <Feather name="arrow-left" size={18} color="#1f2428" />
            </button>
            <div>
              <h1>编排编辑器</h1>
              <p>当前舞 · 120 BPM · 4/4</p>
            </div>
          </div>

          <div className="studio-toolbar">
            <div className="tempo-chip">
              <span className="status-dot" />
              <strong>120 BPM</strong>
              <span>4/4</span>
            </div>
            <button className="toolbar-button" onClick={handleSave}>
              <Feather name="save" size={15} color="#1f2428" />
              保存
            </button>
            <div className={`save-chip ${saveStatus}`}>{formatSaveStatus(saveStatus)}</div>
            <input
              ref={importInputRef}
              type="file"
              accept=".dance,application/json"
              style={{ display: "none" }}
              onChange={handleImportFile}
            />
            <button className="toolbar-button" onClick={handleImportClick}>
              <Feather name="download" size={15} color="#1f2428" />
              导入
            </button>
            <button className="toolbar-button" onClick={handleExport}>
              <Feather name="upload" size={15} color="#1f2428" />
              导出
            </button>
          </div>
        </header>

        <main className={
          !EXPERIMENTAL_WEB_CV_ENABLED
            ? "studio-grid legacy-off"
            : debugPanelOpen
              ? "studio-grid debug-open"
              : "studio-grid debug-compact"
        }>
          <section className="studio-panel video-panel">
            <div className="panel-header">
              <div>
                <h2>视频</h2>
                <p>
                  {choreo.videoInfo
                    ? `${formatTime(editor.currentTime)} / ${formatTime(choreo.videoInfo.duration)}`
                    : "选择一个视频开始编排"}
                </p>
              </div>
              <button className="toolbar-button primary" onClick={handlePickVideo}>
                <Feather name="upload" size={15} color="#ffffff" />
                {isLoading ? "加载中" : "选择视频"}
              </button>
            </div>

            {choreo.videoInfo ? (
              <>
                <VideoPanel
                  calibrationMode={calibrationMode}
                  calibrationPoints={calibrationPoints}
                  onCalibrationPoint={handleCalibrationPoint}
                  formationMarkers={choreo.choreography.formationMarkers}
                  onAddFormationMarker={handleAddMarker}
                  onFormationMarkerPress={handleMarkerPress}
                  onDeleteFormationMarker={handleDeleteMarker}
                />
                <div className="calibration-strip">
                  <span>
                    {calibrationMode
                      ? `按顺序点选：${CALIBRATION_LABELS} (${calibrationPoints.length}/4)`
                      : choreo.calibration?.calibrated
                        ? calibrationQuality?.severity === "warning"
                          ? "视频坐标已校准：AI 使用透视映射，建议复核点序"
                          : "视频坐标已校准：AI 使用透视映射"
                        : "未校准：AI 候选点使用近似映射"}
                  </span>
                  <div className="strip-actions">
                    <button className="toolbar-button" onClick={handleToggleCalibration}>
                      {calibrationMode ? "取消校准" : "视频校准"}
                    </button>
                    {choreo.calibration?.calibrated && (
                      <button className="toolbar-button danger" onClick={handleClearCalibration}>
                        清除
                      </button>
                    )}
                  </div>
                </div>
                <div className="marker-summary">
                  <div>
                    <strong>{markerStats.total} 个标记</strong>
                    <span>
                      {" "}· {markerStats.pendingGeneration} 待生成 ·{" "}
                      {markerStats.pendingReview} 待确认
                    </span>
                  </div>
                  <button
                    style={{ display: "none" }}
                    className="toolbar-button primary"
                    onClick={handleBatchGenerateMarkers}
                    disabled={isBatchRunning || markerStats.pendingGeneration === 0}
                  >
                    <Feather name="zap" size={15} color="#ffffff" />
                    {isBatchRunning ? "生成中" : "生成队形"}
                  </button>
                </div>
                <button
                  className="wide-action"
                  style={{ display: "none" }}
                  onClick={handleCreateFormation}
                >
                  <Feather name="plus-square" size={16} color="#ffffff" />
                  从当前帧创建队形
                </button>
              </>
            ) : (
              <div className="empty-upload">
                <Feather name="film" size={34} color="#657077" />
                <h3>还没有视频</h3>
                <p>上传舞蹈视频后，可以校准舞台并生成 AI 候选点。</p>
              </div>
            )}
          </section>

          <>
            <section className="studio-panel stage-panel">
              <div className="panel-header">
                <div>
                  <h2>{selectedFormation?.name ?? "队形"}</h2>
                  <p>{dancerCount} 人 · 点击空白添加，拖动调整站位</p>
                </div>
                <div className="panel-actions">
                  {false && selectedMarker?.status === "draft" && (
                    <>
                      <button className="toolbar-button primary" onClick={handleAcceptSelectedMarkerDraft}>
                        <Feather name="check" size={15} color="#ffffff" />
                        接受当前
                      </button>
                      <button
                        className="toolbar-button"
                        onClick={handleRegenerateSelectedMarker}
                        disabled={isBatchRunning}
                      >
                        <Feather name="refresh-ccw" size={15} color="#1f2428" />
                        重跑当前
                      </button>
                    </>
                  )}
                  {false && markerStats.pendingReview > 1 && (
                    <button className="toolbar-button" onClick={handleAcceptAllMarkerDrafts}>
                      <Feather name="check-circle" size={15} color="#1f2428" />
                      接受全部
                    </button>
                  )}
                  {selectedLayout?.shouldWarn && (
                    <span className="layout-warning">队形偏前</span>
                  )}
                  {selectedFormation && selectedFormation.dancers.length > 0 && (
                    <button className="toolbar-button" onClick={handleCenterFormation}>
                      <Feather name="move" size={15} color="#1f2428" />
                      居中队形
                    </button>
                  )}
                  <button className="toolbar-button primary" onClick={handleCreateFormation}>
                    <Feather name="plus" size={15} color="#ffffff" />
                    新队形
                  </button>
                </div>
              </div>
              <StudioWorkflowStatus
                hasVideo={Boolean(choreo.videoInfo)}
                calibrated={choreo.calibration?.calibrated === true}
                calibrationQuality={calibrationQuality}
                selectedFormation={selectedFormation}
                dancerCount={dancerCount}
                currentTime={editor.currentTime}
                saveStatus={saveStatus}
                markerStats={markerStats}
                selectedMarker={selectedMarker}
                mockAnalysisStatus={mockAnalysisStatus}
                mockAnalysisError={mockAnalysisError}
                experimentalWebRecognitionEnabled={EXPERIMENTAL_WEB_CV_ENABLED}
              />
              <FormationEditor />
            </section>

            {EXPERIMENTAL_WEB_CV_ENABLED && (
              <aside className={`studio-panel ai-panel ${debugPanelOpen ? "open" : "compact"}`}>
              <div className="panel-header debug-header">
                <div>
                  <h2>Debug</h2>
                  <p>Docker YOLO Pose / MediaPipe fallback</p>
                </div>
                <button
                  className="icon-button"
                  onClick={() => setDebugPanelOpen((value) => !value)}
                  aria-label={debugPanelOpen ? "收起 Debug" : "展开 Debug"}
                >
                  <Feather
                    name={debugPanelOpen ? "chevron-right" : "chevron-left"}
                    size={16}
                    color="#1f2428"
                  />
                </button>
              </div>
              {debugPanelOpen && <AIAssistPanel onApplied={handleAIApplied} />}
              </aside>
            )}
          </>
        </main>

        <footer className={timelineCollapsed ? "studio-timeline collapsed" : "studio-timeline"}>
          <button
            className="timeline-toggle"
            onClick={() => setTimelineCollapsed((value) => !value)}
          >
            <Feather
              name={timelineCollapsed ? "chevron-up" : "chevron-down"}
              size={15}
              color="#1f2428"
            />
            <span>队形时间线</span>
            <span className="timeline-summary">
              {choreo.choreography.formations.length} 个 · 当前{" "}
              {selectedFormation?.name ?? "未选择"} · {formatTime(editor.currentTime)} ·{" "}
              {markerStats.pendingReview} 待确认 · {formatSaveStatus(saveStatus)}
            </span>
          </button>
          {!timelineCollapsed && <FormationTimeline />}
        </footer>
      </div>
    </>
  );
}

function StudioWorkflowStatus({
  hasVideo,
  calibrated,
  calibrationQuality,
  selectedFormation,
  dancerCount,
  currentTime,
  saveStatus,
  markerStats,
  selectedMarker,
  mockAnalysisStatus,
  mockAnalysisError,
  experimentalWebRecognitionEnabled,
}: {
  hasVideo: boolean;
  calibrated: boolean;
  calibrationQuality: CalibrationQualityResult | null;
  selectedFormation?: Formation;
  dancerCount: number;
  currentTime: number;
  saveStatus: SaveStatus;
  markerStats: ReturnType<typeof getFormationMarkerStats>;
  selectedMarker?: FormationMarker;
  mockAnalysisStatus: "idle" | "running" | "success" | "failed";
  mockAnalysisError: string | null;
  experimentalWebRecognitionEnabled: boolean;
}) {
  const { candidates, expectedPeople, runSummary } = useAICandidates();
  const calibrationLabel = calibrated
    ? calibrationQuality?.severity === "warning"
      ? "校准需复核"
      : "透视映射"
    : "近似映射";
  const aiLabel =
    candidates.length > 0
      ? `候选 ${candidates.length}/${expectedPeople}`
      : runSummary
        ? `上次 ${runSummary.rawDetected}->${runSummary.acceptedCount}`
        : "待建议";

  return (
    <div className="workflow-strip">
      <span className={hasVideo ? "workflow-pill done" : "workflow-pill muted"}>
        视频 {hasVideo ? "已加载" : "待上传"}
      </span>
      <span className={calibrated ? "workflow-pill done" : "workflow-pill warn"}>
        校准 {calibrationLabel}
      </span>
      {experimentalWebRecognitionEnabled && (
        <span className={candidates.length > 0 ? "workflow-pill active" : "workflow-pill muted"}>
          AI {aiLabel}
        </span>
      )}
      <span className="workflow-pill muted">
        {selectedFormation?.name ?? "未选队形"} · {dancerCount} 人 · {formatTime(currentTime)}
      </span>
      <span className={`workflow-pill save ${saveStatus}`}>
        {formatSaveStatus(saveStatus)}
      </span>
      {markerStats.total > 0 && (
        <span className="workflow-pill active">
          标记 {markerStats.pendingGeneration} 待生成 · {markerStats.pendingReview} 待确认
        </span>
      )}
      {selectedMarker?.lastRun?.depthUncertain && (
        <span className="workflow-pill warn">深度待定</span>
      )}
      {mockAnalysisStatus === "running" && (
        <span className="workflow-pill active">Mock native analyzing</span>
      )}
      {mockAnalysisStatus === "success" && (
        <span className="workflow-pill done">Mock native generated</span>
      )}
      {mockAnalysisStatus === "failed" && (
        <span className="workflow-pill warn">
          Mock native failed{mockAnalysisError ? `: ${mockAnalysisError}` : ""}
        </span>
      )}
    </div>
  );
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatSaveStatus(status: SaveStatus): string {
  switch (status) {
    case "changed":
      return "有未保存更改";
    case "saving":
      return "保存中";
    case "saved":
      return "已保存";
    case "error":
      return "保存失败";
    default:
      return "未保存";
  }
}

const STUDIO_WEB_CSS = `
  :root {
    --studio-bg: #f6f7f5;
    --studio-panel: #ffffff;
    --studio-border: #d7dbdd;
    --studio-ink: #1f2428;
    --studio-muted: #657077;
    --studio-teal: #00877e;
    --studio-teal-dark: #006b68;
    --studio-purple: #8b5cf6;
    --studio-red: #df302c;
  }

  .studio-shell {
    min-height: 100vh;
    display: grid;
    grid-template-rows: auto 1fr auto;
    background: var(--studio-bg);
    color: var(--studio-ink);
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  .studio-topbar {
    height: 72px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 10px 18px;
    border-bottom: 1px solid var(--studio-border);
    background: var(--studio-panel);
  }

  .studio-titleRow,
  .studio-toolbar,
  .panel-header,
  .panel-actions,
  .strip-actions {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .panel-actions {
    justify-content: flex-end;
    flex-wrap: wrap;
  }

  .studio-titleRow h1,
  .panel-header h2,
  .empty-upload h3 {
    margin: 0;
    font-size: 18px;
    line-height: 1.2;
    font-weight: 800;
  }

  .studio-titleRow p,
  .panel-header p,
  .empty-upload p {
    margin: 3px 0 0;
    color: var(--studio-muted);
    font-size: 12px;
    font-weight: 600;
  }

  .studio-grid {
    min-height: 0;
    display: grid;
    gap: 12px;
    padding: 12px;
  }

  .studio-grid.debug-compact {
    grid-template-columns: minmax(380px, 0.86fr) minmax(560px, 1.5fr) 96px;
  }

  .studio-grid.debug-open {
    grid-template-columns: minmax(380px, 0.88fr) minmax(520px, 1.28fr) minmax(300px, 0.58fr);
  }

  .studio-grid.legacy-off {
    grid-template-columns: minmax(380px, 0.86fr) minmax(560px, 1.5fr);
  }

  .studio-panel {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--studio-border);
    border-radius: 8px;
    background: var(--studio-panel);
    overflow: hidden;
  }

  .panel-header {
    justify-content: space-between;
    min-height: 58px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--studio-border);
    background: #fbfcfc;
  }

  .stage-panel {
    align-self: stretch;
  }

  .stage-panel > div:last-child {
    min-height: 0;
  }

  .ai-panel {
    overflow-y: auto;
  }

  .ai-panel.compact {
    overflow: hidden;
  }

  .ai-panel.compact .debug-header {
    min-height: 100%;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    gap: 8px;
    padding: 12px 8px;
  }

  .ai-panel.compact .debug-header p {
    display: none;
  }

  .ai-panel .panel-header {
    min-height: 50px;
    padding: 9px 12px;
  }

  .ai-panel .panel-header h2 {
    font-size: 16px;
  }

  .ai-panel > div:last-child {
    margin: 0;
    border-width: 0;
    border-radius: 0;
  }

  .video-panel {
    gap: 0;
  }

  .calibration-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-top: 1px solid var(--studio-border);
    background: #fff8e8;
    color: #8a5a00;
    font-size: 12px;
    font-weight: 800;
  }

  .workflow-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--studio-border);
    background: #f7fbfa;
  }

  .workflow-pill,
  .save-chip {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    padding: 0 8px;
    border: 1px solid var(--studio-border);
    border-radius: 999px;
    background: #ffffff;
    color: var(--studio-muted);
    font-size: 11px;
    font-weight: 800;
    white-space: nowrap;
  }

  .workflow-pill.done {
    border-color: rgba(0, 135, 126, 0.26);
    background: #e9f7f4;
    color: var(--studio-teal-dark);
  }

  .workflow-pill.warn {
    border-color: rgba(242, 161, 34, 0.32);
    background: #fff8e8;
    color: #8a5a00;
  }

  .workflow-pill.active {
    border-color: rgba(139, 92, 246, 0.28);
    background: #f2ebff;
    color: var(--studio-purple);
  }

  .layout-warning,
  .marker-help {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 800;
    white-space: nowrap;
  }

  .layout-warning {
    border: 1px solid rgba(242, 161, 34, 0.32);
    background: #fff8e8;
    color: #8a5a00;
  }

  .marker-help {
    color: var(--studio-muted);
  }

  .save-chip.changed,
  .workflow-pill.save.changed {
    border-color: rgba(242, 161, 34, 0.32);
    background: #fff8e8;
    color: #8a5a00;
  }

  .save-chip.saving,
  .workflow-pill.save.saving {
    border-color: rgba(139, 92, 246, 0.28);
    background: #f2ebff;
    color: var(--studio-purple);
  }

  .save-chip.saved,
  .workflow-pill.save.saved {
    border-color: rgba(0, 135, 126, 0.26);
    background: #e9f7f4;
    color: var(--studio-teal-dark);
  }

  .save-chip.error,
  .workflow-pill.save.error {
    border-color: rgba(223, 48, 44, 0.24);
    background: #fff0ef;
    color: var(--studio-red);
  }

  .wide-action {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin: 10px 12px 12px;
    min-height: 42px;
    border: 0;
    border-radius: 7px;
    background: var(--studio-teal);
    color: #ffffff;
    font-size: 14px;
    font-weight: 800;
    cursor: pointer;
  }

  .marker-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 12px;
    border-top: 1px solid var(--studio-border);
    color: var(--studio-muted);
    font-size: 12px;
    font-weight: 800;
  }

  .toolbar-button,
  .icon-button,
  .timeline-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 34px;
    border: 1px solid var(--studio-border);
    border-radius: 7px;
    background: #ffffff;
    color: var(--studio-ink);
    font-size: 13px;
    font-weight: 800;
    cursor: pointer;
  }

  .toolbar-button {
    padding: 0 12px;
  }

  .icon-button {
    width: 36px;
    padding: 0;
  }

  .toolbar-button.primary {
    border-color: var(--studio-teal);
    background: var(--studio-teal);
    color: #ffffff;
  }

  .toolbar-button.danger {
    color: var(--studio-red);
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .tempo-chip {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 38px;
    padding: 0 12px;
    border: 1px solid var(--studio-border);
    border-radius: 8px;
    background: #ffffff;
    font-size: 13px;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: #f2a122;
  }

  .empty-upload {
    min-height: 360px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 28px;
    text-align: center;
  }

  .studio-timeline {
    position: sticky;
    bottom: 0;
    z-index: 20;
    border-top: 1px solid var(--studio-border);
    background: var(--studio-panel);
  }

  .studio-timeline.collapsed {
    min-height: 44px;
  }

  .timeline-toggle {
    width: calc(100% - 24px);
    min-height: 36px;
    margin: 4px 12px;
    padding: 0 12px;
    justify-content: flex-start;
  }

  .timeline-summary {
    color: var(--studio-muted);
    font-size: 12px;
    font-weight: 700;
  }

  @media (max-width: 1180px) {
    .studio-grid {
      grid-template-columns: 1fr;
      overflow-y: auto;
    }

    .ai-panel {
      max-height: none;
    }
  }
`;
