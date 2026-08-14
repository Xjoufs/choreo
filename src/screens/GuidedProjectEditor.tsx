import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, SafeAreaView, StyleSheet, Text, View } from "react-native";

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
import { useVideoPicker } from "../hooks/useVideoPicker";
import { useChoreography } from "../state/useChoreography";
import { useEditor } from "../state/useEditor";
import type { Formation } from "../types/formation";
import type { StagePoint } from "../types";
import { deriveGuidedProjectPhase } from "../workflow/guidedProjectFlow";

export default function GuidedProjectEditor() {
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo } = useVideoPicker();
  const analysis = useAutoFormationAnalysis();
  const projectActions = useProjectFileActions({ beforeProjectRestore: analysis.cancel });
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);

  const phase = deriveGuidedProjectPhase({
    hasVideo: choreo.videoStatus === "loaded" && choreo.videoInfo !== null,
    analysisStatus: analysis.status,
    hasAnalysis: choreo.autoAnalysis !== null,
  });

  const openFormation = (formationId: string) => {
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
    router.push({ pathname: "/formation/[formationId]", params: { formationId } });
  };

  const createManualFormation = () => {
    const existingCount = choreo.choreography.formations.length;
    const formationId = `form-${Date.now()}`;
    const formation: Formation = {
      formationId,
      name: `队形 ${existingCount + 1}`,
      videoTime: editor.currentTime,
      dancers: [],
      isAIGenerated: false,
      isManuallyEdited: true,
    };
    choreoDispatch({ type: "ADD_FORMATION", payload: formation });
    openFormation(formationId);
  };

  const relinkVideo = async () => {
    const result = await pickVideo();
    if (result.status !== "success") return;
    analysis.cancel();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    choreoDispatch({ type: "REPLACE_VIDEO", payload: result.videoInfo });
  };

  const applyReviewedAnalysis = () => {
    const previewFormations = choreo.autoAnalysis?.applicationStatus === "preview"
      ? choreo.autoAnalysis.formations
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
      <View style={styles.header}>
        <View style={styles.headerIcon}>
          <Feather name="film" size={18} color={STUDIO_COLORS.accent} />
        </View>
        <Text numberOfLines={1} style={styles.projectTitle}>
          {choreo.choreography.title}
        </Text>
        <ProjectOverflowMenu actions={projectActions} />
      </View>

      <WorkflowProgress phase={phase} />

      {phase === "video" ? (
        <VideoStep
          analysisError={analysis.error}
          calibrationMode={calibrationMode}
          calibrationPoints={calibrationPoints}
          onStartAnalysis={() => {
            if (choreo.videoInfo) void analysis.run(choreo.videoInfo);
          }}
          onCreateManually={createManualFormation}
          onRelinkVideo={() => void relinkVideo()}
          onToggleCalibration={() => {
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
          pendingApplication={choreo.autoAnalysis?.applicationStatus === "preview"}
          onApplyAnalysis={applyReviewedAnalysis}
          onOpenFormation={openFormation}
          onCreateFormation={createManualFormation}
          onResolveIssue={(formationId, issueId, dancerId) => {
            choreoDispatch({
              type: "RESOLVE_FORMATION_REVIEW_ISSUE",
              payload: { formationId, issueId, dancerId },
            });
          }}
          onConfirmFormationReview={(formationId) => {
            choreoDispatch({
              type: "CONFIRM_FORMATION_REVIEW",
              payload: formationId,
            });
          }}
          onConfirmTransitionReview={(transitionId) => {
            choreoDispatch({
              type: "CONFIRM_TRANSITION_REVIEW",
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
    width: 36,
    height: 36,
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
