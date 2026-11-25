import { FORMATION_MIN_GAP } from "../state/ChoreographyContext";
import { planMomentSave, withFormationDancers, withMomentInserted, type SnapshotFailure } from "../cv/identityAnalysis";
import { formatTime } from "../utils/formatTime";
import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Platform, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from "react-native";

import AnalysisStep from "../components/workflow/AnalysisStep";
import PoseDebugBar from "../components/workflow/PoseDebugBar";
import ProjectOverflowMenu from "../components/workflow/ProjectOverflowMenu";
import ReviewStep from "../components/workflow/ReviewStep";
import VideoStep from "../components/workflow/VideoStep";
import WorkflowProgress from "../components/workflow/WorkflowProgress";
import {
  STUDIO_COLORS,
  STUDIO_SPACE,
} from "../constants/theme";
import { DEFAULT_COLOUR_CUES, useAutoFormationAnalysis } from "../hooks/useAutoFormationAnalysis";
import { DEFAULT_TRACKING_MODE, type TrackingMode } from "../cv/identity";
import { useLeaveGuard } from "../hooks/useLeaveGuard";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import ProjectChangeDialog from "../components/workflow/ProjectChangeDialog";
import { useVideoPicker } from "../hooks/useVideoPicker";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import type { Formation } from "../types/formation";
import type { StagePoint } from "../types";
import { withoutFormation } from "../cv/identityAnalysis";
import { deriveGuidedProjectPhase } from "../workflow/guidedProjectFlow";
import { queueEditorEntryNotice } from "./editorEntryNotice";
import { areValidCalibrationCorners } from "../utils/stageCoords";
import { tx, txMark } from "../i18n/tx";
import { displayFormationName, displayProjectTitle } from "../i18n/displayNames";

/** 手动改过队形以后就不能再整体对调编号，所以进编辑之前提醒一次。 */
const SWAP_BEFORE_EDIT = txMark("如果有人的编号从某一刻起串了，请先用「对调两个编号」改好再编辑：手动改过队形之后就不能整体对调了。");

export default function GuidedProjectEditor() {
  const editorDispatch = useEditorDispatch();
  const editorState = useEditorStateRef();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo } = useVideoPicker();
  const analysis = useAutoFormationAnalysis();
  const projectActions = useProjectFileActions({ beforeProjectRestore: analysis.cancel, autoSave: true });
  const { cancelPendingProjectChange } = projectActions;
  // 右滑返回也要经过保存；识别 / 标记编号进行到一半时离开会全部作废，先问一句。
  const analysisBusy = analysis.status === "running" || Boolean(analysis.anchorNaming);
  const allowLeave = useLeaveGuard({
    save: projectActions.save,
    busyMessage: analysisBusy ? tx("识别还没完成。现在离开会中止识别，已经标记的编号不会保留。") : null,
  });
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);
  const [isPreparingVideo, setIsPreparingVideo] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [colourCues, setColourCues] = useState(DEFAULT_COLOUR_CUES);
  const [tracking, setTracking] = useState<TrackingMode>(DEFAULT_TRACKING_MODE);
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
    isPreparingVideo: isPreparingVideo || Boolean(analysis.anchorNaming) || Boolean(analysis.identityNotice),
  });

  // 作品名：点标题就地改，回车或点别处保存；空名字不保存。
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const titleDraftRef = useRef(titleDraft);
  titleDraftRef.current = titleDraft;
  const saveTitle = () => {
    const draft = titleDraftRef.current;
    if (draft === null) return;
    titleDraftRef.current = null;
    setTitleDraft(null);
    choreoDispatch({ type: "RENAME_PROJECT", payload: draft });
  };

  const openFormation = (formationId: string) => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
    router.push({ pathname: "/formation/[formationId]", params: { formationId } });
  };

  /**
   * 编辑一个队形。识别结果还只是预览时，队形还不属于作品：
   * 作品里还没有队形（没有东西会被替换）就直接采用并打开，不多问一步；
   * 作品里已经有队形时，采用会把它们换掉，先问一句。
   */
  const editFormation = (formationId: string) => {
    const preview = choreo.reviewSource === "preview" ? choreo.analysisPreview : null;
    if (!preview || preview.applicationStatus !== "preview") {
      openFormation(formationId);
      return;
    }
    const adopt = () => {
      choreoDispatch({
        type: "APPLY_AUTO_FORMATION_ANALYSIS",
        payload: preview,
        replaceExisting: true,
        sourceRevision: choreo.sourceRevision,
        expectedPreview: preview,
      });
      openFormation(formationId);
    };
    if (choreo.choreography.formations.length === 0) {
      // 作品里还没有队形，没有东西会丢，所以不拦着问；但「采用」这一步替用户做了，进编辑页时说一声。
      queueEditorEntryNotice(tx("已采用识别出的队形，现在改的就是作品里的队形了"));
      adopt();
      return;
    }
    Alert.alert(
      tx("先采用这些队形，再编辑"),
      tx("识别出的队形现在还是预览。采用后，当前作品里的 {0} 个队形会被这些队形替换，替换后找不回来（想保留请点取消），然后打开你选的这个队形。{1}", choreo.choreography.formations.length, tx(SWAP_BEFORE_EDIT)),
      [
        { text: tx("取消"), style: "cancel" },
        { text: tx("采用并编辑"), onPress: adopt },
      ],
    );
  };

  /** 这个队形不对：可以去改，也可以直接删掉（预览里删的是这次识别结果里的这一个，作品不受影响）。 */
  const rejectFormation = (formationId: string) => {
    const preview = choreo.reviewSource === "preview" ? choreo.analysisPreview : null;
    const inPreview = Boolean(preview && preview.applicationStatus === "preview");
    const name = (inPreview ? preview!.formations : choreo.choreography.formations)
      .find((formation) => formation.formationId === formationId)?.name ?? tx("这个队形");
    const remove = () => {
      if (inPreview) {
        const next = withoutFormation(preview!, formationId);
        choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: next });
        // 预览不走编辑历史：撤销就是把删之前的这份识别结果放回去（期间没有别的改动时）。
        offerUndo(() => { if (latestChoreo.current.analysisPreview === next) choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: preview }); });
      } else {
        const depth = choreo.formationEditHistoryPast.length;
        choreoDispatch({ type: "DELETE_FORMATION", payload: formationId });
        offerUndo(() => { if (latestChoreo.current.formationEditHistoryPast.length === depth + 1) choreoDispatch({ type: "UNDO_FORMATION_EDIT" }); });
      }
    };
    // 复核页没有撤销按钮，删完当场给一条撤销的路。
    const offerUndo = (undo: () => void) => Alert.alert(
      tx("已删掉“{0}”", name),
      tx("删错了可以马上撤销。"),
      [{ text: tx("好"), style: "cancel" }, { text: tx("撤销"), onPress: undo }],
    );
    // 作品里只剩这一个队形时不给删：删了作品就空了，会被送回「准备舞蹈视频」页，舞者和名字都找不回来。
    const onlyOne = !inPreview && choreo.choreography.formations.length <= 1;
    Alert.alert(
      tx("这个队形不对"),
      onlyOne
        ? tx("可以打开编辑把它改对。它是作品里唯一的队形，所以不能删。")
        : tx("可以打开编辑把它改对，也可以直接删掉这个队形。"),
      [
        { text: tx("取消"), style: "cancel" },
        { text: tx("去改这个队形"), onPress: () => editFormation(formationId) },
        ...(onlyOne ? [] : [{ text: tx("删掉这个队形"), style: "destructive" as const, onPress: remove }]),
      ],
    );
  };

  /**
   * 「存此刻」：把视频此刻识别到的每个人的位置存成队形。预览里改预览，采用后改作品。
   * - 这一刻还不属于任何队形：新建一个。
   * - 这一刻已经属于某个队形（复核页选中队形时视频就停在它的时刻上，这是最常见的情形）：
   *   问一句，用此刻的站位替换那个队形。以前这里要么弹「这一刻已经有队形了」，要么（手动加的队形没有站定段）
   *   新建被 reducer 以「同一时刻已有队形」静默拒绝，用户点了没反应。
   * 存好后调用 select(formationId)，复核页停到这个队形上，看得见存了什么。
   */
  const latestChoreo = useRef(choreo);
  latestChoreo.current = choreo;
  const snapshotFormation = (select?: (formationId: string) => void) => {
    const time = editorState.current.currentTime;
    const preview = choreo.reviewSource === "preview" && choreo.analysisPreview?.applicationStatus === "preview"
      ? choreo.analysisPreview : null;
    const explain = (failure: SnapshotFailure) => Alert.alert(
      tx("这一刻存不了"),
      failure === "not-everyone-visible"
        ? tx("这一刻不是每个人都认出来了（有人被挡住或没编号），位置不全。可以前后拖一两秒再试") +
          (preview ? "。" : tx("，或者先复制最近一个队形的站位、再手动摆。"))
        : tx("这个项目没有可用的识别结果。"),
      // 已经是作品里的队形时，给一条不用再找的出路：复制最近的站位进编辑页手动摆。
      failure === "not-everyone-visible" && !preview
        ? [{ text: tx("知道了"), style: "cancel" }, { text: tx("复制最近的站位手动摆"), onPress: createManualFormation }]
        : undefined,
    );
    const run = preview ?? choreo.autoAnalysis;
    if (!run) { explain("not-identity"); return; }
    const plan = planMomentSave(run, preview ? preview.formations : choreo.choreography.formations, choreo.calibration, time, FORMATION_MIN_GAP);
    if ("failure" in plan) { explain(plan.failure); return; }
    if (plan.kind === "replace") {
      const { target, dancers } = plan;
      const replace = () => {
        // 弹窗开着时结果可能已经变了（预览被重算、队形被删）：只改弹窗问的那一份。
        const latest = latestChoreo.current;
        if (preview) {
          if (latest.analysisPreview !== preview) return;
          choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: withFormationDancers(preview, target.formationId, dancers) });
        } else {
          if (!latest.choreography.formations.some((formation) => formation.formationId === target.formationId)) return;
          choreoDispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: target.formationId, dancers } });
        }
        select?.(target.formationId);
      };
      Alert.alert(
        tx("用此刻的站位替换这个队形？"),
        tx("视频停在 {0}，这一刻属于「{1}」。替换后它的站位改成此刻识别到的位置，名字和颜色不变。", formatTime(time), target.name) +
          tx("要另加一个队形，请先把视频拖到时间条上两个队形之间的空档。"),
        [{ text: tx("取消"), style: "cancel" }, { text: tx("替换"), onPress: replace }],
      );
      return;
    }
    if (preview) {
      const result = withMomentInserted(preview, plan);
      choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: result.run });
      select?.(result.formationId);
      return;
    }
    const minutes = Math.floor(time / 60);
    const label = plan.formation.name.split(" · ")[1];
    const formationId = `form-${Date.now()}`;
    choreoDispatch({ type: "INSERT_FORMATION", payload: {
      ...plan.formation,
      formationId,
      name: `新队形 ${minutes}:${String(Math.floor(time - minutes * 60)).padStart(2, "0")}${label ? ` · ${label}` : ""}`,
    } });
    // 离已有队形不到 FORMATION_MIN_GAP 秒的时刻上面已经走了替换，reducer 不会再因为撞时刻而静默不收。
    select?.(formationId);
  };

  const createManualFormation = () => {
    analysis.cancel();
    setIsPreparingVideo(false);
    const existing = choreo.choreography.formations;
    const videoTime = editorState.current.currentTime;
    const formationId = `form-${Date.now()}`;
    if (existing.length === 0) {
      const formation: Formation = {
        formationId, name: "队形 1", videoTime, dancers: [], isAIGenerated: false, isManuallyEdited: true,
      };
      choreoDispatch({ type: "ADD_FORMATION", payload: formation });
      openFormation(formationId);
      return;
    }
    // 已经有队形：新队形放在视频此刻，带上时间上最近的那个队形的全部舞者和站位（同一批人，改位置即可）。
    const clash = existing.find((formation) => Math.abs(formation.videoTime - videoTime) < FORMATION_MIN_GAP);
    if (clash) {
      Alert.alert(tx("这个时刻已经有队形了"), tx("{0} 就在这个时刻。要改它请直接编辑；要另加一个，请先把视频拖到别的时刻。", clash.name), [
        { text: tx("知道了"), style: "cancel" },
        { text: tx("编辑这个队形"), onPress: () => openFormation(clash.formationId) },
      ]);
      return;
    }
    const source = existing.reduce((best, formation) =>
      Math.abs(formation.videoTime - videoTime) < Math.abs(best.videoTime - videoTime) ? formation : best);
    const minutes = Math.floor(videoTime / 60);
    const formation: Formation = {
      formationId,
      name: `新队形 ${minutes}:${String(Math.floor(videoTime - minutes * 60)).padStart(2, "0")}`,
      videoTime,
      dancers: source.dancers.map((dancer) => ({ ...dancer })),
      isAIGenerated: false,
      isManuallyEdited: true,
    };
    choreoDispatch({ type: "INSERT_FORMATION", payload: formation });
    openFormation(formationId);
  };

  const relinkVideo = async () => {
    const request = ++pickRequest.current;
    const revision = sourceRevision.current;
    setInputError(null);
    const result = await pickVideo();
    if (request !== pickRequest.current || revision !== sourceRevision.current) return;
    if (result.status !== "success") {
      if (result.status === "permission_denied") setInputError(tx("没有视频访问权限，请在 iPhone 设置中允许照片访问后重试。"));
      if (result.status === "load_failed") setInputError(tx("无法读取所选视频，请确认文件已下载到本机后重试。"));
      if (result.status === "unsupported") setInputError(tx("当前平台不支持导入视频，请在 iPhone 客户端中选择视频。"));
      return;
    }
    analysis.cancel();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    choreoDispatch({ type: "RELINK_VIDEO", payload: result.videoInfo });
  };

  const handleCalibrationPoint = (point: StagePoint) => {
    const nextPoints = [...calibrationPoints, point];
    if (nextPoints.length < 4) {
      setCalibrationPoints(nextPoints);
      return;
    }

    if (!areValidCalibrationCorners(nextPoints)) {
      setInputError(tx("校准点无效：请按左上、右上、右下、左下重新选择四个不同的舞台角点，避免交叉或共线。"));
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
        <Pressable accessibilityRole="button" accessibilityLabel={tx("返回首页")}
          style={styles.headerIcon} onPress={async () => {
            if (!(await projectActions.confirmProjectChange())) return;
            allowLeave();
            projectActions.cancelPendingImport();
            pickRequest.current += 1;
            analysis.cancel();
            editorDispatch({ type: "SET_PLAYING", payload: false });
            router.dismissTo("/");
          }}>
          <Feather name="chevron-left" size={22} color={STUDIO_COLORS.accent} />
        </Pressable>
        {titleDraft === null ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tx("修改作品名称")} accessibilityHint={choreo.choreography.title}
            style={styles.titleButton} onPress={() => setTitleDraft(choreo.choreography.title)}>
            <Text numberOfLines={1} style={styles.projectTitleText}>{displayProjectTitle(choreo.choreography.title)}</Text>
            <Feather name="edit-2" size={13} color={STUDIO_COLORS.muted} />
          </Pressable>
        ) : (
          <TextInput accessibilityLabel={tx("作品名称")} style={styles.titleInput} value={titleDraft} maxLength={40}
            autoFocus selectTextOnFocus returnKeyType="done" placeholder={tx("作品名称")} placeholderTextColor={STUDIO_COLORS.muted}
            onChangeText={setTitleDraft} onSubmitEditing={saveTitle} onBlur={saveTitle} />
        )}
        <ProjectOverflowMenu actions={projectActions} />
      </View>

      {projectActions.saveStatus === "error" && Platform.OS !== "web" ? (
        <Pressable accessibilityRole="alert" accessibilityLabel={tx("未能保存到本机，点此重试")} style={styles.inputError}
          onPress={() => void projectActions.save()}>
          <Text style={styles.inputErrorText}>{tx("未能保存到本机：最近的修改还没存上。点此重试。")}</Text>
        </Pressable>
      ) : null}
      <PoseDebugBar />
      {/* 手工 / 示例项目没有视频也没有识别：「视频 → 分析 → 复核」不是它走的路，不显示三步进度。 */}
      {phase === "review" && choreo.videoStatus === "none" && !choreo.videoInfo && !choreo.videoMetadata && !choreo.videoError &&
        !choreo.autoAnalysis && !choreo.analysisPreview &&
        choreo.choreography.formations.every((formation) => !formation.isAIGenerated && !formation.needsReview)
        ? null
        // 点名和预检卡属于「分析」这一步：以前这时进度条退回到「1 视频」，分析中途来回跳。
        : <WorkflowProgress phase={analysis.anchorNaming || analysis.identityNotice ? "analysis" : phase} />}
      {inputError ? <View accessibilityRole="alert" style={styles.inputError}>
        <Text style={styles.inputErrorText}>{inputError}</Text>
      </View> : null}

      {phase === "video" ? (
        <VideoStep
          anchorNaming={analysis.anchorNaming}
          onSkipTarget={analysis.skipTarget}
          onChangeMoment={analysis.changeMoment}
          onClearNaming={analysis.clearNaming}
          onSelectDancer={analysis.selectDancer}
          identityNotice={analysis.identityNotice}
          onAnswerIdentityNotice={analysis.answerIdentityNotice}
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
              void analysis.run(choreo.videoInfo, undefined, { colourCues, tracking });
            }
          }}
          colourCues={colourCues}
          onToggleColourCues={setColourCues}
          tracking={tracking}
          onChangeTracking={setTracking}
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
          stage={analysis.stage}
          progress={analysis.progress}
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
          onApplyAnalysis={analysis.apply}
          onSwapDancers={analysis.swapDancersFrom}
          onSwapDancersInFormation={analysis.swapDancersInFormation}
          onUndoSwap={analysis.undoSwap}
          canUndoSwap={analysis.canUndoSwap}
          onOpenSync={(tab) => {
            editorDispatch({ type: "SET_PLAYING", payload: false });
            router.push({ pathname: "/formation-sync", params: { tab } });
          }}
          onEditFormation={editFormation}
          onRejectFormation={rejectFormation}
          onOpenFormation={openFormation}
          onCreateFormation={createManualFormation}
          onSnapshotFormation={snapshotFormation}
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
  titleButton: { flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  projectTitleText: { flexShrink: 1, color: STUDIO_COLORS.text, fontSize: 17, fontWeight: "800" },
  titleInput: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    color: STUDIO_COLORS.text,
    fontSize: 17,
    fontWeight: "800",
  },
});
