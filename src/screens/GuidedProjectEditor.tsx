import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";

import AnalysisStep from "../components/workflow/AnalysisStep";
import ProjectOverflowMenu from "../components/workflow/ProjectOverflowMenu";
import ReviewStep from "../components/workflow/ReviewStep";
import VideoStep from "../components/workflow/VideoStep";
import WorkflowProgress from "../components/workflow/WorkflowProgress";
import { countIdentityReviewDecisions } from "../components/workflow/reviewPresentation";
import {
  STUDIO_COLORS,
  STUDIO_SPACE,
} from "../constants/theme";
import { useAutoFormationAnalysis } from "../hooks/useAutoFormationAnalysis";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import ProjectChangeDialog from "../components/workflow/ProjectChangeDialog";
import { useVideoPicker } from "../hooks/useVideoPicker";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import type { Formation } from "../types/formation";
import type { StagePoint } from "../types";
import { deriveGuidedProjectPhase } from "../workflow/guidedProjectFlow";
import { areValidCalibrationCorners } from "../utils/stageCoords";

export default function GuidedProjectEditor() {
  const editorDispatch = useEditorDispatch();
  const editorState = useEditorStateRef();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo } = useVideoPicker();
  const analysis = useAutoFormationAnalysis();
  const projectActions = useProjectFileActions({ beforeProjectRestore: analysis.cancel });
  const { cancelPendingProjectChange } = projectActions;
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);
  const [isPreparingVideo, setIsPreparingVideo] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const pickRequest = useRef(0);
  const sourceRevision = useRef(choreo.sourceRevision);
  sourceRevision.current = choreo.sourceRevision;
  useFocusEffect(useCallback(() => () => {
    pickRequest.current += 1;
    cancelPendingProjectChange();
  }, [cancelPendingProjectChange]));
  useEffect(() => {
    setIsPreparingVideo(false);
    setCalibrationMode(false);
    setCalibrationPoints([]);
    setInputError(null);
  }, [choreo.sourceRevision]);
  const reviewTarget = {
    source: choreo.reviewSource,
    processedAt: (choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis)?.processedAt,
  };

  const phase = deriveGuidedProjectPhase({
    hasVideo: choreo.videoStatus === "loaded" && choreo.videoInfo !== null,
    analysisStatus: analysis.status,
    hasAnalysis: choreo.autoAnalysis !== null || choreo.analysisPreview !== null,
    hasFormations: choreo.choreography.formations.length > 0,
    isPreparingVideo: isPreparingVideo || Boolean(analysis.targetSelection),
  });

  const openFormation = (formationId: string) => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
    router.push({ pathname: "/formation/[formationId]", params: { formationId } });
  };

  const createManualFormation = () => {
    analysis.cancel();
    setIsPreparingVideo(false);
    const existingCount = choreo.choreography.formations.length;
    const formationId = `form-${Date.now()}`;
    const formation: Formation = {
      formationId,
      name: `队形 ${existingCount + 1}`,
      videoTime: editorState.current.currentTime,
      dancers: [],
      isAIGenerated: false,
      isManuallyEdited: true,
    };
    choreoDispatch({ type: "ADD_FORMATION", payload: formation });
    openFormation(formationId);
  };

  const relinkVideo = async () => {
    const request = ++pickRequest.current;
    const revision = sourceRevision.current;
    setInputError(null);
    const result = await pickVideo();
    if (request !== pickRequest.current || revision !== sourceRevision.current) return;
    if (result.status !== "success") {
      if (result.status === "permission_denied") setInputError("没有视频访问权限，请在 iPhone 设置中允许照片访问后重试。");
      if (result.status === "load_failed") setInputError("无法读取所选视频，请确认文件已下载到本机后重试。");
      if (result.status === "unsupported") setInputError("当前平台不支持导入视频，请在 iPhone 客户端中选择视频。");
      return;
    }
    analysis.cancel();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    choreoDispatch({ type: "RELINK_VIDEO", payload: result.videoInfo });
  };

  const applyReviewedAnalysis = () => {
    const previewFormations = choreo.analysisPreview
      ? choreo.analysisPreview.formations
      : choreo.choreography.formations;
    const unresolvedIdentityCount = countIdentityReviewDecisions(
      previewFormations,
      choreo.videoInfo?.duration,
    );
    if (unresolvedIdentityCount === 0) {
      analysis.apply();
      return;
    }
    Alert.alert(
      `还有 ${unresolvedIdentityCount} 个人没有确认`,
      "仍使用当前编号吗？",
      [
        { text: "返回检查", style: "cancel" },
        { text: "仍然使用", onPress: analysis.apply },
      ],
    );
  };

  const handleCalibrationPoint = (point: StagePoint) => {
    const nextPoints = [...calibrationPoints, point];
    if (nextPoints.length < 4) {
      setCalibrationPoints(nextPoints);
      return;
    }

    if (!areValidCalibrationCorners(nextPoints)) {
      setInputError("校准点无效：请按左上、右上、右下、左下重新选择四个不同的舞台角点，避免交叉或共线。");
      setCalibrationPoints([]);
      return;
    }
    setInputError(null);
    choreoDispatch({
      type: "APPLY_EDIT_PATCH",
      payload: {
        calibration: {
          calibrated: true,
          corners: [nextPoints[0], nextPoints[1], nextPoints[2], nextPoints[3]],
          targetRect: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 100 },
            { x: 0, y: 100 },
          ],
          sourceSize: {
            width: choreo.videoInfo?.width ?? 1920,
            height: choreo.videoInfo?.height ?? 1080,
          },
        },
      },
    });
    setCalibrationMode(false);
    setCalibrationPoints([]);
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ProjectChangeDialog actions={projectActions} />
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回首页"
          style={styles.headerIcon} onPress={async () => {
            if (!(await projectActions.confirmProjectChange())) return;
            projectActions.cancelPendingImport();
            pickRequest.current += 1;
            analysis.cancel();
            editorDispatch({ type: "SET_PLAYING", payload: false });
            router.dismissTo("/");
          }}>
          <Feather name="chevron-left" size={22} color={STUDIO_COLORS.accent} />
        </Pressable>
        <Text numberOfLines={1} style={styles.projectTitle}>
          {choreo.choreography.title}
        </Text>
        <ProjectOverflowMenu actions={projectActions} />
      </View>

      <WorkflowProgress phase={phase} />
      {inputError ? <View accessibilityRole="alert" style={styles.inputError}>
        <Text style={styles.inputErrorText}>{inputError}</Text>
      </View> : null}

      {phase === "video" ? (
        <VideoStep
          targetSelection={analysis.targetSelection}
          onSelectTarget={analysis.selectTarget}
          onUndoTarget={analysis.undoTarget}
          onConfirmTargets={analysis.confirmTargets}
          onCancelTargets={analysis.cancel}
          analysisError={analysis.error}
          calibrationMode={calibrationMode}
          calibrationPoints={calibrationPoints}
          onStartAnalysis={() => {
            if (choreo.videoInfo) {
              setCalibrationMode(false);
              editorDispatch({ type: "SET_PLAYING", payload: false });
              editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
              setIsPreparingVideo(false);
              void analysis.run(choreo.videoInfo);
            }
          }}
          onReviewFormations={choreo.autoAnalysis || choreo.analysisPreview || choreo.choreography.formations.length > 0
            ? () => setIsPreparingVideo(false)
            : undefined}
          onCreateManually={createManualFormation}
          onRelinkVideo={() => void relinkVideo()}
          onToggleCalibration={() => {
            setInputError(null);
            setCalibrationMode((value) => !value);
            setCalibrationPoints([]);
          }}
          onClearCalibration={() => {
            choreoDispatch({ type: "CLEAR_CALIBRATION" });
            setCalibrationMode(false);
            setCalibrationPoints([]);
          }}
          onCalibrationPoint={handleCalibrationPoint}
        />
      ) : null}
      {phase === "analysis" ? (
        <AnalysisStep
          engineLabel={analysis.engineLabel}
          onCancel={analysis.cancel}
        />
      ) : null}
      {phase === "review" ? (
        <ReviewStep
          pendingApplication={choreo.reviewSource === "preview" && choreo.analysisPreview !== null}
          onSelectReviewSource={(source) => choreoDispatch({ type: "SET_REVIEW_SOURCE", payload: source })}
          analysisError={analysis.error}
          onRetryAnalysis={() => {
            editorDispatch({ type: "SET_PLAYING", payload: false });
            editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
            void analysis.retry();
          }}
          onPrepareVideo={() => setIsPreparingVideo(true)}
          onApplyAnalysis={applyReviewedAnalysis}
          onOpenFormation={openFormation}
          onCreateFormation={createManualFormation}
          onResolveIssue={(formationId, issueId, dancerId) => {
            choreoDispatch({
              type: "RESOLVE_FORMATION_REVIEW_ISSUE",
              target: reviewTarget,
              payload: { formationId, issueId, dancerId },
            });
          }}
          onConfirmFormationReview={(formationId) => {
            choreoDispatch({
              type: "CONFIRM_FORMATION_REVIEW",
              target: reviewTarget,
              payload: formationId,
            });
          }}
          onConfirmTransitionReview={(transitionId) => {
            choreoDispatch({
              type: "CONFIRM_TRANSITION_REVIEW",
              target: reviewTarget,
              payload: transitionId,
            });
          }}
          onRelinkVideo={() => void relinkVideo()}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: STUDIO_COLORS.background },
  inputError: { padding: STUDIO_SPACE.md, backgroundColor: "#331f24" },
  inputErrorText: { color: "#ffb7bd", fontSize: 14, lineHeight: 20 },
  header: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    paddingHorizontal: STUDIO_SPACE.md,
    backgroundColor: STUDIO_COLORS.background,
    zIndex: 10,
  },
  headerIcon: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  projectTitle: {
    flex: 1,
    color: STUDIO_COLORS.text,
    fontSize: 17,
    fontWeight: "800",
  },
});
