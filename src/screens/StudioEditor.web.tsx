import { useState } from "react";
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
import { exportProjectJSON, saveProject } from "../services/projectStorage";
import { useAICandidates } from "../state/AICandidateContext";
import {
  formatCalibrationWarnings,
  validateVideoCalibrationCorners,
  type CalibrationQualityResult,
} from "../utils/calibrationQuality";
import {
  createDraftFormationFromMarker,
  createFormationMarker,
  hasNearbyMarker,
  markerCandidatesToFormationDancers,
} from "../utils/formationMarkers";
import type { StagePoint } from "../types";
import type { Formation } from "../types/formation";
import type { FormationMarker } from "../types/formationMarker";

const CALIBRATION_LABELS = "1 左后 / 2 右后 / 3 右前 / 4 左前";
type SaveStatus = "idle" | "changed" | "saving" | "saved" | "error";

export default function StudioEditorWeb() {
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { pickVideo, isLoading } = useWebVideoPicker();
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);
  const [calibrationQuality, setCalibrationQuality] =
    useState<CalibrationQualityResult | null>(null);
  const [timelineCollapsed, setTimelineCollapsed] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  const selectedFormation = choreo.choreography.formations.find(
    (formation) => formation.formationId === choreo.selectedFormationId,
  );
  const dancerCount = selectedFormation?.dancers.length ?? 0;

  const handlePickVideo = async () => {
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loading" });
    const result = await pickVideo();
    if (result.status === "success" && result.videoInfo) {
      choreoDispatch({ type: "SET_VIDEO_INFO", payload: result.videoInfo });
      choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "loaded" });
      setSaveStatus("changed");
      return;
    }
    choreoDispatch({ type: "SET_VIDEO_STATUS", payload: "none" });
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
      expectedPeople: dancerCount > 0 ? dancerCount : 4,
      index: markers.length + 1,
    });
    choreoDispatch({ type: "ADD_FORMATION_MARKER", payload: marker });
    setSaveStatus("changed");
  };

  const handleMarkerPress = (marker: FormationMarker) => {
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
    setSaveStatus("changed");
  };

  const handleBatchGenerateMarkers = async () => {
    if (!choreo.videoInfo?.uri || isBatchRunning) return;
    const pendingMarkers = choreo.choreography.formationMarkers.filter(
      (marker) => marker.status === "new" || marker.status === "error",
    );
    if (pendingMarkers.length === 0) {
      Alert.alert("没有待生成标记", "请先在进度条右键添加队形标记。");
      return;
    }

    setIsBatchRunning(true);
    try {
      for (const marker of pendingMarkers) {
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

        if (result.status === "error" || result.candidates.length === 0) {
          choreoDispatch({
            type: "UPDATE_FORMATION_MARKER",
            payload: {
              markerId: marker.markerId,
              patch: {
                status: "error",
                lastRun: {
                  engine: "docker-yolo-pose",
                  model: result.summary.model,
                  rawDetected: result.summary.rawDetected,
                  accepted: result.summary.acceptedCount,
                  degraded: result.summary.degradedCount,
                  rejected: result.summary.rejected.length,
                  calibrated: result.summary.calibrated,
                  error:
                    result.status === "error"
                      ? result.error
                      : "No usable candidates",
                },
              },
            },
          });
          continue;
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
          type: "SET_SELECTED_FORMATION_ID",
          payload: formation.formationId,
        });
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
              },
            },
          },
        });
      }
      setSaveStatus("changed");
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleConfirmSelectedMarkerDraft = () => {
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
    setSaveStatus("changed");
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
            <button className="toolbar-button" onClick={handleExport}>
              <Feather name="upload" size={15} color="#1f2428" />
              导出
            </button>
          </div>
        </header>

        <main className="studio-grid">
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
                  <span>
                    {choreo.choreography.formationMarkers.length} 个标记 ·{" "}
                    {choreo.choreography.formationMarkers.filter((m) => m.status === "draft").length} 个待确认
                  </span>
                  <button
                    className="toolbar-button primary"
                    onClick={handleBatchGenerateMarkers}
                    disabled={isBatchRunning}
                  >
                    <Feather name="zap" size={15} color="#ffffff" />
                    {isBatchRunning ? "批量生成中" : "批量 AI 生成"}
                  </button>
                </div>
                <button className="wide-action" onClick={handleCreateFormation}>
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

          <AICandidateProvider>
            <section className="studio-panel stage-panel">
              <div className="panel-header">
                <div>
                  <h2>{selectedFormation?.name ?? "队形"}</h2>
                  <p>{dancerCount} 人 · 点击空白添加，拖动调整站位</p>
                </div>
                <div className="panel-actions">
                  <button className="toolbar-button" onClick={handleConfirmSelectedMarkerDraft}>
                    <Feather name="check" size={15} color="#1f2428" />
                    确认草稿
                  </button>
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
              />
              <FormationEditor />
            </section>

            <aside className="studio-panel ai-panel">
              <div className="panel-header">
                <div>
                  <h2>AI Inspector</h2>
                  <p>Docker YOLO Pose 优先，MediaPipe 显式 fallback</p>
                </div>
              </div>
              <AIAssistPanel />
            </aside>
          </AICandidateProvider>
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
              {formatSaveStatus(saveStatus)}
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
}: {
  hasVideo: boolean;
  calibrated: boolean;
  calibrationQuality: CalibrationQualityResult | null;
  selectedFormation?: Formation;
  dancerCount: number;
  currentTime: number;
  saveStatus: SaveStatus;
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
      <span className={candidates.length > 0 ? "workflow-pill active" : "workflow-pill muted"}>
        AI {aiLabel}
      </span>
      <span className="workflow-pill muted">
        {selectedFormation?.name ?? "未选队形"} · {dancerCount} 人 · {formatTime(currentTime)}
      </span>
      <span className={`workflow-pill save ${saveStatus}`}>
        {formatSaveStatus(saveStatus)}
      </span>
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
    grid-template-columns: minmax(380px, 0.88fr) minmax(520px, 1.38fr) minmax(260px, 0.5fr);
    gap: 12px;
    padding: 12px;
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
    border-top: 1px solid var(--studio-border);
    background: var(--studio-panel);
  }

  .studio-timeline.collapsed {
    min-height: 42px;
  }

  .timeline-toggle {
    margin: 6px 12px;
    padding: 0 12px;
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
