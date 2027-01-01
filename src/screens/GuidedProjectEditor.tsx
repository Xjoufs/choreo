import { addedFormationName, availableFormationId, FORMATION_MIN_GAP, hasWatchableVideo, nearestInTime, planAddedFormation } from "../utils/addFormation";
import { buildFormationTimeline } from "../cv/formationTimeline";
import { addedFormationEffect, withFormationAdded } from "../cv/planFormationRange";
import { measuredFormationForAddition, planMomentSave, withFormationDancers, withMomentInserted, type SnapshotFailure } from "../cv/runCorrections";
import { clockLabel, formatTime, formatTimeRange, snapToTenth } from "../utils/formatTime";
import { Feather } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import AnalysisStep from "../components/workflow/AnalysisStep";
import ExpectedPeopleSheet from "../components/workflow/ExpectedPeopleSheet";
import { hasProjectContent, isSameDraftRevision } from "../state/projectDraft";
import { confirmAsync } from "../utils/confirm";
import { setAnalysisBusy } from "../state/analysisBusy";
import { peekPendingHandover, setWizardLeaveHandler, takePendingFormationOpen, takePendingWizardAction, takeReviewOrigin, type ScoreTab } from "../state/pendingFormationOpen";
import { showPickFailure } from "../utils/videoPickAlerts";
import { confirmVideoRelink } from "../hooks/confirmVideoRelink";
import PoseDebugBar from "../components/workflow/PoseDebugBar";
import ProjectOverflowMenu from "../components/workflow/ProjectOverflowMenu";
import ReviewStep from "../components/workflow/ReviewStep";
import VideoStep from "../components/workflow/VideoStep";
import { AnchorNamingScroll } from "../components/workflow/AnchorNamingPanel";
import WorkflowProgress from "../components/workflow/WorkflowProgress";
import {
  STUDIO_COLORS,
  STUDIO_SPACE,
} from "../constants/theme";
import { DEFAULT_COLOUR_CUES, useAutoFormationAnalysis, type AnalysisStage } from "../hooks/useAutoFormationAnalysis";
import { DEFAULT_TRACKING_MODE, type TrackingMode } from "../cv/identity";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import { leaveQuestion, useLeaveGuard } from "../hooks/useLeaveGuard";
import { useMirrorView } from "../hooks/useMirrorView";
import { useProjectFileActions } from "../hooks/useProjectFileActions";
import ProjectChangeDialog from "../components/workflow/ProjectChangeDialog";
import { useVideoPicker } from "../hooks/useVideoPicker";
import type { ChoreographyState } from "../state/ChoreographyContext";
import { useChoreography } from "../state/useChoreography";
import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";
import type { StagePoint } from "../types";
import type { Formation } from "../types/formation";
import { withoutFormation } from "../cv/runCorrections";
import { handPlacedFormations } from "../cv/viewOptions";
import { deriveGuidedProjectPhase, deriveGuidedProjectStep } from "../workflow/guidedProjectFlow";
import { markEditorEntryEdit, queueEditorEntryNotice } from "./editorEntryNotice";
import PressableScale from "../components/motion/PressableScale";
import ProjectTitle, { useProjectTitleEdit } from "../components/ui/ProjectTitle";
import { hasRecognisedFormation } from "../utils/projectKind";
import { areValidCalibrationCorners } from "../utils/stageCoords";
import { tx, txList, txMark } from "../i18n/tx";
import { dancerNames, replacementRosterNote } from "../text/dancerNames";
import { displayFormationName, displayFormationNameIn, formationShortName } from "../text/displayNames";
import { addedFormationText } from "../text/formationTimeText";

/** 手动改过的队形之后对调时不会被自动重算（只标待确认），所以进编辑之前提醒一次。 */
const SWAP_BEFORE_EDIT = txMark("如果后面一整段编号串了，建议先用「对调」或「补点名」改好再手动编辑。手动改过的队形之后不会被自动重算，编号一变会标成待确认。");

/** 接着打开的那一页盖上来要多久（页面转场不超过 300 毫秒，留一点余量）；之后这一页才在底下画出自己的内容。 */
const HANDOVER_COVER_MS = 500;

/** 打开已有队形的作品时直接进编排谱；有还没换上的新识别结果时留在检查页。 */
function canOpenScore(state: Pick<ChoreographyState, "choreography" | "reviewSource" | "analysisPreview">): boolean {
  return state.choreography.formations.length > 0 && !(state.reviewSource === "preview" && state.analysisPreview);
}

/**
 * 「取消识别」前确认框的说明（设计稿第七节确认表）。
 * 不写「逐帧找人已完成百分之几」：框开着的时候识别还在往下跑，系统框里的字改不了，数字一出来就是旧的。
 */
function cancelRecognitionMessage(stage: AnalysisStage | null, waitingForPeople: boolean, scanSurvives: boolean, savedNamings: number, scanKeptOnceDone: boolean): string {
  if (stage === "preparing" || stage === "checking" || stage === "identifying") {
    if (savedNamings > 0) return tx("已经点完的 {0} 次点名会留着，回到视频页可以接着做。", savedNamings);
    return scanSurvives ? tx("已经点好的编号不会保留。找人的结果留着，重新开始不用再等。")
      : tx("已经点好的编号不会保留。留在这一页重新开始，不用再等逐帧找人。");
  }
  // 逐帧找人做完了、还没填人数（「几位舞者？」被收起）：找人的结果留着，不是从头再来。按钮的名字和视频页上的一致。
  if (waitingForPeople) {
    return tx("逐帧找人的结果会留着：回到视频页再点「{0}」，不用重新等。", scanSurvives ? tx("接着填人数") : tx("重新识别"));
  }
  // 框开着的时候可能正好找完：两种情形都写上，什么时候读都对（盲审第八轮 1.9）。
  // 已经有识别结果的作品重新识别：这次找人的结果只在留在这一页时还在，退出作品就没了。
  return scanKeptOnceDone ? tx("逐帧找人没做完就取消，要从头再来；做完了再取消，结果会留着，不用重新等。")
    : tx("逐帧找人没做完就取消，要从头再来；做完了再取消，留在这一页重新识别不用再等。");
}

/**
 * 还没换上的新识别结果，而且里面有队形。再识别一次，出结果时它会被新的替换，在它上面确认、对调、删掉、补点名的都找不回来
 * （reducer 的 SET_AUTO_FORMATION_ANALYSIS）。项目里现在的队形不在此列：新结果只放在一边，点「换成新的」才替换。
 */
function hasUnappliedResult(state: Pick<ChoreographyState, "analysisPreview">): boolean {
  return state.analysisPreview?.applicationStatus === "preview" && state.analysisPreview.formations.length > 0;
}

export default function GuidedProjectEditor() {
  const editorDispatch = useEditorDispatch();
  const editorState = useEditorStateRef();
  const { state: choreo, dispatch: choreoDispatch } = useChoreography();
  const { pickVideo, isLoading: isPickingVideo } = useVideoPicker();
  const analysis = useAutoFormationAnalysis();
  // 镜子线（新视频适配设计稿第四节）：点名和补点名共用同一条线。
  const mirrorProps = {
    line: analysis.mirrorExclusion,
    suggestion: analysis.mirrorSuggestion,
    typicalCount: analysis.mirrorTypicalCount,
    onSet: analysis.setMirrorExclusion,
  };
  const projectActions = useProjectFileActions({ beforeProjectRestore: analysis.cancel });
  const shareSession = useRef(0);
  const { cancelPendingProjectChange } = projectActions;
  const latestChoreo = useRef(choreo);
  latestChoreo.current = choreo;
  const latestAnalysis = useRef(analysis);
  latestAnalysis.current = analysis;
  // 这一次识别从开始到出结果 / 取消 / 失败 / 被打断之间，作品里一直记着它的请求号：等用户填人数、点名、
  // 回答中途的提示时 analysis.status 是 idle，但识别没有结束。页面停在哪一步、离开要不要问，都看这一个值。
  const recognitionInFlight = choreo.activeAnalysisRequestId !== null;
  // 右滑返回和左上角返回都要经过保存；分析、点名、停在预检卡时离开会全部作废，先问一句（两处用同一套文字）。
  // 已经被打断（提示卡上）时分析其实已经停了，离开不用再问一遍（审查 C-05）。
  // 停在「几位舞者？」也是这次识别还没做完（离开丢不丢东西另算，见 leavingLoses）。复核页补点名不算一次识别，单列。
  const analysisBusy = recognitionInFlight || Boolean(analysis.anchorNaming);
  /**
   * 找人的结果退出作品以后还在，下次打开能接着填人数（主人 2026-12-25：识别一做完就存项目）。
   * 还没出过识别结果的作品、或者点名点到一半的作品是这样；别的作品重开后不读回这一份（见 useAutoFormationAnalysis），
   * 重新识别到一半离开就要重找。
   */
  const scanKeptOnceDone = analysis.savedNamings > 0 || (choreo.autoAnalysis === null && choreo.analysisPreview === null);
  const scanSurvives = analysis.hasDetectionCache && scanKeptOnceDone;
  // 停在「几位舞者？」：没有东西在跑，也没有点过编号。找人的结果留得住（或者还没开始找）时离开什么都不丢，不用问。
  const waitingForPeople = Boolean(analysis.peopleRequest);
  // 点过没有，除了看能不能撤销，还要看画面上有没有点：标一次镜子线会清空撤销的那几步，点过的人都还在。自动编好的不算点过。
  const naming = analysis.anchorNaming;
  // 回上一个时刻看到的那一页，上面的点早就存着了，也不算。
  const nobodyMarked = analysis.namingHistoryLength === 0 &&
    (naming?.autoNumbered === true || naming?.allSaved === true || !naming?.points.some((point) => point !== undefined));
  // 停在点名页、这一次还什么都没点：前面点完的都存好了，走了什么都不丢，也不用问。点到一半退回前面的，那一半会丢。
  const nothingMarkedYet = Boolean(naming) && !naming?.repair && nobodyMarked && naming?.allSaved !== false && analysis.savedNamings >= analysis.namingIndex - 1;
  /** 回到了前面点过的一次：存着的比「前面几次」多，丢的也不一定是这一页的。 */
  const steppedBack = Boolean(naming) && !naming?.repair && analysis.savedNamings >= analysis.namingIndex;
  // 「此处补点名」打开了、一个人都没点、镜子线也没动：原来的编号和点名都在，离开什么都不丢。
  const repairedRun = choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis;
  const repairUntouched = naming?.repair === true && nobodyMarked &&
    (naming.repairMirror ?? null) === (repairedRun?.identity?.mirrorExclusion ?? null);
  const leavingLoses = analysisBusy && !repairUntouched && !(nothingMarkedYet && scanSurvives) &&
    !(waitingForPeople && (scanSurvives || !analysis.hasDetectionCache));
  /** 还在逐帧找人。问的框开着时它可能正好找完，系统框里的字改不了：这一句要写成找完前后都对的（盲审第八轮 1.9）。 */
  const searching = analysis.stage === "detecting" && !analysis.hasDetectionCache;
  // 点完的每一次点名都已经存进作品（主人 2026-12-25）；复核页补的那一次没有。
  const leaveBusyMessage = analysis.anchorNaming?.repair ? tx("这次补点的不会保留，原来的编号和队形不受影响。")
    : analysis.savedNamings > 0
      ? steppedBack ? tx("点完的 {0} 次点名会留着，下次打开接着点；刚改的、点到一半的不留。", analysis.savedNamings)
        : analysis.anchorNaming ? tx("前面点完的 {0} 次点名会留着，下次打开接着点；这一次点的不留。", analysis.savedNamings)
        : tx("现在离开会中止识别。已经点完的 {0} 次点名会留着，下次打开可以接着做。", analysis.savedNamings)
      // 刚选好视频、第一次找人还没做完：作品里什么都没有，离开后作品库里不会有它（见 hasProjectContent）。
      : searching && scanKeptOnceDone && !hasProjectContent(choreo) ? tx("逐帧找人没做完就离开，这个作品不会留下，下次要重新选视频、从头找；做完了再离开，结果会留着，下次打开接着填人数。")
      : searching && scanKeptOnceDone ? tx("逐帧找人没做完就离开，下次要从头找；做完了再离开，结果会留着，下次打开接着填人数。")
        : scanSurvives ? tx("已经点好的编号不会保留。找人的结果留着，下次打开接着填人数。")
          : searching || waitingForPeople || nothingMarkedYet ? tx("这次找人的结果不会保留，下次要从头找。作品里现在的队形不受影响。")
            : tx("现在离开会中止识别，已经点好的编号不会保留。");
  // 根布局收到外部打开的 .dance 时据此先问一句（设计稿 R-28）。
  useEffect(() => { setAnalysisBusy(leavingLoses); return () => setAnalysisBusy(false); }, [leavingLoses]);
  // 编排谱压在这一页上面时，它的返回键也用这一页的「返回作品库」（见 pendingFormationOpen.ts）。
  const leaveRef = useRef<() => void>(() => {});
  useEffect(() => setWizardLeaveHandler(() => leaveRef.current()), []);
  const [calibrationMode, setCalibrationMode] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<StagePoint[]>([]);
  /** 地面标到一半：4 个角都点完才存进作品，离开这一页点过的就没了，也先问一句（盲审第八轮 1.12）。一个都没点就不问。 */
  const cornersMarked = calibrationMode ? calibrationPoints.length : 0;
  const floorMarked = choreo.calibration?.calibrated === true;
  // 补点名点完了，正在按它重新认人（几秒）：这一页一被盖住就不算了。问的框开着时它可能正好算完，这一句要写成算完前后都对的。
  const rerecognisingQuestion = {
    message: tx("正在重新认人，几秒就好。没算完就离开，这一次不算进去，原来的编号和队形不变。"),
    kind: "partial" as const,
  };
  /** 离开会丢东西时要问的那一句；什么都不丢是 null。左上角返回和右滑返回用同一份。 */
  const leaving = leavingLoses ? {
    message: leaveBusyMessage,
    kind: analysis.anchorNaming?.repair ? "partial" as const
      : analysis.savedNamings > 0 || (searching && scanKeptOnceDone) ? "resumable" as const : "abandon" as const,
  } : analysis.rerecognising ? rerecognisingQuestion : cornersMarked > 0 ? {
    // 重标：以前标好的地面在点满 4 个之前一直有效。
    message: floorMarked ? tx("重标的 4 个角点了 {0} 个，标满才会换掉原来的。现在离开，还用以前标好的地面。", cornersMarked)
      : hasProjectContent(choreo) ? tx("地面的 4 个角标了 {0} 个，标满才会存下来。现在离开，下次要重新标。", cornersMarked)
      : tx("地面的 4 个角标了 {0} 个，标满才会存下来。现在离开，这个作品不会留下，下次要重新选视频、重新标。", cornersMarked),
    kind: "partial" as const,
  } : null;
  const allowLeave = useLeaveGuard({ save: projectActions.save, busyMessage: leaving?.message, busyKind: leaving?.kind });
  // 「放弃这次识别？」开着的时候识别照样往下跑，而系统框在 iPhone 上没法从代码里收掉（2026-12 盲审 2.9：
  // 逐帧找人跑完，「几位舞者？」叠在了它上面）。所以它开着时人数卡先不出，答完再出；回答怎么算见 cancelRecognition。
  // 记个数而不是真假：「取消识别」和左上角返回各问一句时，要两句都答完才算没在问。
  const [abandonQuestions, setAbandonQuestions] = useState(0);
  const askAbandon = async (message: string, { title = tx("放弃这次识别？"), confirmText, cancelText = tx("继续识别") }: { title?: string; confirmText: string; cancelText?: string }) => {
    setAbandonQuestions((open) => open + 1);
    try {
      return await confirmAsync({ title, message, cancelText, confirmText, destructive: true });
    } finally {
      setAbandonQuestions((open) => open - 1);
    }
  };
  /** 「正在识别」页的「取消识别」：先问一句。 */
  const cancelRecognition = async () => {
    const asked = latestChoreo.current.activeAnalysisRequestId;
    const abandon = await askAbandon(cancelRecognitionMessage(analysis.stage, waitingForPeople && analysis.hasDetectionCache, scanSurvives, analysis.savedNamings, scanKeptOnceDone), { confirmText: tx("放弃识别") });
    // 问的是点下去时的那一次识别。回答时它可能已经出了结果、失败、被打断，或者换成了另一次：那就什么都不做，
    // 出来的结果不丢，也不误伤后来的那一次。它还在（比如逐帧找人跑完、正等着问人数）才放弃。
    if (abandon && latestChoreo.current.activeAnalysisRequestId === asked) analysis.cancel();
  };
  // 逐帧找人做完后问「几位舞者？」，点了「取消」：只把卡片收起（主人 2026-12-25，盲审第五轮 2.8）。这次识别还等着，
  // 「正在识别」页上的「填舞者人数」再打开；真要放弃走「取消识别」。换了一次提问（重新识别）就重新出卡片。
  const [peopleSheetClosed, setPeopleSheetClosed] = useState(false);
  useEffect(() => { setPeopleSheetClosed(false); }, [analysis.peopleRequest]);
  // 点名页改人数：卡片开着时为 true；提交失败的原因显示在卡片里。
  const [changingPeople, setChangingPeople] = useState(false);
  const [changePeopleError, setChangePeopleError] = useState<string | null>(null);
  /** 从检查编号页去别的页：只有正在重新认人的那一次会因为这一页被盖住而作废，先问。标到一半的地面还在这一页上，不问。 */
  const askThen = (go: () => void) => {
    if (!latestAnalysis.current.rerecognising) { go(); return; }
    void askAbandon(rerecognisingQuestion.message, leaveQuestion(rerecognisingQuestion.kind)).then((left) => { if (left) go(); });
  };
  // 「···」里打开别的 .dance：眼前的识别、点到一半的编号同样会没，先问（从外面打开文件时根布局也问）。
  const menuActions = { ...projectActions, importProject: async () => {
    if (leaving) {
      if (!(await askAbandon(leaving.message, leaveQuestion(leaving.kind)))) return false;
      // 答应了不要：先停下来。不然它在人选文件的时候算完，作品变了，选好的文件会被一声不响地丢掉。
      if (latestAnalysis.current.rerecognising || latestChoreo.current.activeAnalysisRequestId !== null || latestAnalysis.current.anchorNaming) latestAnalysis.current.cancel();
    }
    return projectActions.importProject();
  } };
  /** 地面标到一半就点「开始识别」：点过的角这次用不上，先说一声（盲审第八轮 1.12 的另一半）。 */
  const askFloorThen = (go: () => void) => {
    if (cornersMarked === 0) { go(); return; }
    void confirmAsync({
      title: tx("地面还没标完"),
      message: floorMarked ? tx("重标的 4 个角点了 {0} 个，标满才会换掉原来的。现在开始，还用以前标好的地面。", cornersMarked)
        : tx("4 个角标了 {0} 个，标满才算数。现在开始，点过的这几个不算。", cornersMarked),
      cancelText: tx("接着标"),
      confirmText: tx("直接开始"),
    }).then((proceed) => { if (proceed) go(); });
  };
  const cancelNaming = async () => {
    // 复核页补点名：取消就回复核页，原来的点名不受影响，不用问。
    if (analysis.anchorNaming?.repair) {
      analysis.cancel();
      return;
    }
    // 这一次一个都没点（前面点完的都存着）：直接退出，不问。
    if (nothingMarkedYet) {
      analysis.cancel();
      return;
    }
    const proceed = await confirmAsync({
      title: tx("放弃点名？"),
      message: steppedBack ? tx("点完的 {0} 次会留着，回到视频页可以接着点；刚改的、点到一半的不留。", analysis.savedNamings)
        : analysis.savedNamings > 0
        ? tx("前面点完的 {0} 次会留着，回到视频页可以接着点；这一次点的不留。", analysis.savedNamings)
        : scanSurvives ? tx("这次点好的编号会丢掉。找人的结果留着，重新开始不用再等。")
          : tx("这次点好的编号会丢掉。留在这一页重新开始，不用再等逐帧找人。"),
      cancelText: tx("继续点名"),
      confirmText: tx("放弃点名"),
      destructive: true,
    });
    if (proceed) analysis.cancel();
  };
  // 点名结束（确认、取消、被打断）时，改人数卡片跟着收起（审查 C-03）。
  useEffect(() => {
    if (!analysis.anchorNaming) { setChangingPeople(false); setChangePeopleError(null); }
  }, [analysis.anchorNaming]);
  const submitChangedPeople = async (people: number) => {
    setChangePeopleError(null);
    const result = await analysis.changeExpectedPeople(people);
    if (result.ok) {
      setChangingPeople(false);
      setChangePeopleError(null);
    } else {
      setChangePeopleError(result.reason);
    }
  };
  /** 识别途中从「几位舞者？」卡片去标地面：借视频页来标，一直借到用户点「标好了，继续」或「不标了」。 */
  const [sheetFloor, setSheetFloor] = useState(false);
  const [isPreparingVideo, setIsPreparingVideo] = useState(false);
  /**
   * 视频页是从检查编号页点「视频与识别」过来的：当时停在哪个队形、视频在哪一刻。返回先回那里，还停在原处，
   * 以前一下回到一览，要再从菜单进来、重新翻到那个队形（主人定过「返回回到来的那一页」，盲审第十轮 4.19）。
   * 从编排谱点「重新识别」过来的是 null。
   */
  const [videoFrom, setVideoFrom] = useState<{ formationId: string | null; time: number } | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [colourCues, setColourCues] = useState(DEFAULT_COLOUR_CUES);
  const [tracking, setTracking] = useState<TrackingMode>(DEFAULT_TRACKING_MODE);
  const pickRequest = useRef(0);
  const finishRelink = useRef<((current: ChoreographyState) => void) | null>(null);
  useLayoutEffect(() => {
    const finish = finishRelink.current;
    finishRelink.current = null;
    finish?.(choreo);
  }, [choreo.sourceRevision, choreo.projectId]);
  // 回到这一页时接着做首页 / 编排谱交代的事（见下面 entryActions）；离开时作废还没回来的选视频。
  const onFocusRef = useRef<() => void>(() => {});
  useFocusEffect(useCallback(() => {
    onFocusRef.current();
    return () => {
      shareSession.current += 1;
      pickRequest.current += 1;
      cancelPendingProjectChange();
    };
  }, [cancelPendingProjectChange]));
  useEffect(() => {
    setIsPreparingVideo(false);
    setVideoFrom(null);
    setCalibrationMode(false);
    setSheetFloor(false);
    setCalibrationPoints([]);
    setInputError(null);
  }, [choreo.sourceRevision]);
  const reviewTarget = {
    source: choreo.reviewSource,
    processedAt: (choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis)?.processedAt,
  };

  const projectProgress = {
    hasVideo: choreo.videoStatus === "loaded" && choreo.videoInfo !== null,
    analysisStatus: analysis.status,
    recognitionInFlight,
    hasAnalysis: choreo.autoAnalysis !== null || choreo.analysisPreview !== null,
    hasFormations: choreo.choreography.formations.length > 0,
  };
  /** 项目里已经有识别结果或队形（不是第一次识别）。 */
  const hasResult = projectProgress.hasAnalysis || projectProgress.hasFormations;
  // 第一次识别时，人数卡里可以顺手去标地面：标的时候借视频页，卡片先收起。已有队形的项目在「视频与识别」页上标。
  const canCalibrateFromSheet = Boolean(analysis.peopleRequest) && !hasResult;
  // 人数卡没了（识别被取消、出了错）：借来标地面的页面一起还回去，下次人数卡出来不会直接落在标地面页上。
  useEffect(() => {
    if (!sheetFloor || canCalibrateFromSheet) return;
    setSheetFloor(false);
    setCalibrationMode(false);
    setCalibrationPoints([]);
  }, [sheetFloor, canCalibrateFromSheet]);
  // 「视频与识别」页按钮上方的那句话：再识别一次，原有的队形会怎样。什么都还没有的新项目不说。
  const formationCount = choreo.choreography.formations.length;
  const existingWorkNote = !hasResult ? undefined
    : formationCount === 0 ? tx("项目里还没有队形，识别出的队形会直接用上。")
    : hasUnappliedResult(choreo) ? tx("现在的 {0} 个队形不会动。上一次新识别的结果还没换上，重新识别出结果后会替换它。", formationCount)
    : tx("现在的 {0} 个队形不会动。新识别的结果先放在一边，对比后点「换成新的」才会替换。", formationCount);
  // 步骤条只看项目走到哪一步；页面主体另外看要不要借视频页（见 guidedProjectFlow.ts）。
  // 自己摆的队形不算走过「视频」「识别」：手工作品到这里来导入视频，是从第 1 步开始。
  const step = deriveGuidedProjectStep({ ...projectProgress,
    hasFormations: hasRecognisedFormation(choreo.choreography.formations) });
  const phase = deriveGuidedProjectPhase({
    ...projectProgress,
    // 复核页「此处补点名」不离开复核页：点名页盖在上面，复核页一直挂着，回来还停在原处（审查 41-7）。
    isPreparingVideo: isPreparingVideo || Boolean(analysis.anchorNaming && !analysis.anchorNaming.repair) || Boolean(analysis.identityNotice) ||
      (sheetFloor && canCalibrateFromSheet),
  });
  const repairNaming = analysis.anchorNaming?.repair ? analysis.anchorNaming : null;
  const [viewMirrored] = useMirrorView(choreo.projectId);

  const titleEdit = useProjectTitleEdit();

  /**
   * direct：首页点「手工创建 / 示例」直接进编辑页，这一页只是路过、用户没见过。那时编辑页的返回键回作品库
   *（主人 2026-12-25 定：返回回到来的那一页；盲审第六轮 4.26 B），和自动打开的编排谱一样带 entry=auto。
   */
  const openFormation = (formationId: string, direct = false) => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    choreoDispatch({ type: "SET_SELECTED_FORMATION_ID", payload: formationId });
    router.push({ pathname: "/formation/[formationId]", params: direct ? { formationId, entry: "auto" } : { formationId } });
  };

  const openScore = useCallback((tab: ScoreTab = "overview", justRecognised = false) => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    // entry=auto：这一页是自动打开的，它的返回键直接回作品库，不停在检查编号页。done=1：刚识别完，那一页说一句「识别好了」。
    router.push({ pathname: "/formation-sync", params: { tab, entry: "auto", ...(justRecognised ? { done: "1" } : {}) } });
  }, [editorDispatch]);
  // 这一页是从自动打开的编排谱点「去检查 / 检查编号 / 重新识别」过来的：记下是哪个页签，返回键回那里（见 takeReviewOrigin）。
  const [cameFromScore, setCameFromScore] = useState<ScoreTab | null>(null);
  const startRecognition = (naming?: "resume" | "restart") => {
    const videoInfo = latestChoreo.current.videoInfo;
    if (!videoInfo) return;
    setCalibrationMode(false);
    setSheetFloor(false);
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    setIsPreparingVideo(false);
    setVideoFrom(null);
    void analysis.run(videoInfo, undefined, { colourCues, tracking, ...(naming ? { naming } : {}) });
  };
  /** 「重新点名」：点完的那几次一按就没了，先问。 */
  const restartNaming = async () => {
    const proceed = await confirmAsync({
      title: tx("从头点名？"),
      message: tx("上次点完的 {0} 次会丢掉，从填舞者人数重新开始。", analysis.savedNamings),
      cancelText: tx("先留着"),
      confirmText: tx("重新点名"),
      destructive: true,
    });
    if (proceed && !latestChoreo.current.activeAnalysisRequestId) startRecognition("restart");
  };
  // 「丢掉还没换上的识别结果？」开着的时候再点，不排第二次起跑。
  const askingRerun = useRef(false);
  /**
   * 页面上的「开始识别 / 重新识别」按钮都先过这里（2026-12 盲审 2.8，依据见 tests/rerunRecognition.test.mjs）。
   * 只在有东西会被悄悄替换时才问（见 hasUnappliedResult）；其余时候再识别一次不动项目里的任何东西，直接开始。
   */
  const startFromButton = async (start: () => void) => {
    if (!hasUnappliedResult(latestChoreo.current)) { start(); return; }
    if (askingRerun.current) return;
    askingRerun.current = true;
    try {
      const kept = latestChoreo.current.choreography.formations.length;
      const proceed = await confirmAsync({
        title: tx("丢掉还没换上的识别结果？"),
        message: tx("上一次新识别的结果还没换上。重新识别出结果后会替换它，在它上面确认、对调、删掉、补点名的内容都找不回来。") +
          (kept > 0 ? tx("现在的 {0} 个队形不受影响。", kept) : ""),
        cancelText: tx("先不识别"),
        confirmText: tx("重新识别"),
        destructive: true,
      });
      if (proceed) start();
    } finally {
      askingRerun.current = false;
    }
  };

  /**
   * 点名页「换一个时刻」：这一刻上已经点过人（有能撤销的一步）时先问一句。换了以后这一刻点的不会带过去，也回不来
   *（2026-12-24 盲审第三轮 1.8：点到一半手滑，整屏重点）。还没点过就直接换，不多一步。
   */
  const changeNamingMoment = async () => {
    // 回到以前点过的一次：没有能撤销的一步，可是点过的人一样会没。
    if (naming && (naming.canUndo || naming.leadsLater || (!naming.autoNumbered && naming.points.some((point) => point !== undefined)))) {
      const proceed = await confirmAsync({
        title: tx("换一个时刻？"),
        message: naming.leadsLater ? tx("这一刻已经点好的人不会带到新的时刻。后面点过的几次是照着这一张认人的，也要重新点。")
          : tx("这一刻已经点好的人不会带到新的时刻，要在新画面上重新点。"),
        cancelText: tx("留在这一刻"),
        confirmText: tx("换一个时刻"),
        destructive: true,
      });
      // 问的时候点名被打断或取消了：没有可换的了。
      if (!proceed || !latestAnalysis.current.anchorNaming) return;
    }
    latestAnalysis.current.changeAnchor();
  };

  // 首页"手工创建 / 示例"进来：挂载后直接进那个队形的编辑页（审查 D-01）。
  // 首页选好视频进来：直接开始识别；打开已有队形的项目：直接进编排谱；编排谱点「重新识别」回来：到视频页。
  // 回到这一页时用的是当时最新的函数，不是第一次渲染时的。
  const entryActions = useRef({ openFormation, startRecognition });
  entryActions.current = { openFormation, startRecognition };
  // 这一页只是路过（马上接着打开编辑页 / 编排谱）时先不画自己的内容：以前打开示例会先闪一下检查页（2026-12-24 盲审第二轮）。
  // 下一页盖上来之后再画，这样从那边滑回来时底下已经是检查页，不是空的。
  const [passingThrough, setPassingThrough] = useState(() => {
    const handover = peekPendingHandover();
    return handover === "formation" || (handover === "score" && canOpenScore(choreo));
  });
  // 这一页正被自己打开的下一页盖着（上面两种，还有刚识别完进编排谱）。盖着时检查页不选队形、不动播放时间，
  // 不然编排谱一打开时间就被拨到第一个待确认的队形，「一起播放」不从头放（走查 H-4）。回到这一页时解除。
  const [covered, setCovered] = useState(false);
  const coverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (coverTimer.current) clearTimeout(coverTimer.current); }, []);
  const showOnceCovered = () => {
    setCovered(true);
    if (coverTimer.current) clearTimeout(coverTimer.current);
    coverTimer.current = setTimeout(() => { coverTimer.current = null; setPassingThrough(false); }, HANDOVER_COVER_MS);
  };
  onFocusRef.current = () => {
    setCovered(false);
    // 每次回到这一页都取走（取走即清空）；没有新的就留着原来的：从这里进改队形页再回来，返回键还是回编排谱。
    const origin = takeReviewOrigin();
    if (origin) setCameFromScore(origin);
    const formationId = takePendingFormationOpen();
    if (formationId) { takePendingWizardAction(); entryActions.current.openFormation(formationId, true); showOnceCovered(); return; }
    const action = takePendingWizardAction();
    // 有还没换上的新识别结果：停在检查页，那里分得清「现在的 / 新识别的」（审查 41-1a 建议 1）。
    if (action === "open-score" && canOpenScore(latestChoreo.current)) { openScore(); showOnceCovered(); return; }
    if (coverTimer.current) { clearTimeout(coverTimer.current); coverTimer.current = null; }
    setPassingThrough(false);
    if (action === "start-recognition") entryActions.current.startRecognition();
    else if (action === "prepare-video") { setVideoFrom(null); setIsPreparingVideo(true); }
    // 每次回到这一页取一次；取走即清空。
  };

  // 第一次识别完（结果已直接写进作品）：打开编排谱，不停在检查页（.workflow/dec-delivery/20-design.md 1.4）。
  const openedCompletion = useRef<string | number | null>(null);
  useEffect(() => {
    const done = analysis.completion;
    if (!done || !done.applied || done.formations === 0 || openedCompletion.current === done.processedAt) return;
    openedCompletion.current = done.processedAt;
    // 第一次看到这份编排谱：从头看起（时间还停在最后一次点名的那一刻）。
    setCovered(true);
    editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    openScore("overview", true);
  }, [analysis.completion, editorDispatch, openScore]);
  // 上面那个 effect 要等这次渲染之后才跑；检查页在这次渲染里就挂上了，所以这里先算出「马上要被盖住」。
  const completionOpening = Boolean(analysis.completion?.applied && analysis.completion.formations > 0 &&
    openedCompletion.current !== analysis.completion.processedAt);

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
    const adopt = (carryByNumber = false) => {
      // 问的框开着时这份结果可能刚算出新的一版（补点名、对调）：换上的得是人看着的那一份。
      if (latestChoreo.current.analysisPreview !== preview || latestChoreo.current.sourceRevision !== choreo.sourceRevision ||
          latestChoreo.current.autoAnalysis !== choreo.autoAnalysis || latestChoreo.current.choreography.formations !== choreo.choreography.formations) {
        Alert.alert(tx("队形刚更新过"), tx("新识别的队形刚重新算过一遍。看一眼，再点一次「编辑」。"));
        return;
      }
      choreoDispatch({
        type: "APPLY_AUTO_FORMATION_ANALYSIS",
        payload: preview,
        replaceExisting: true,
        sourceRevision: choreo.sourceRevision,
        expectedPreview: preview,
        ...(carryByNumber ? { carryByNumber: true } : {}),
      });
      openFormation(formationId);
    };
    if (choreo.choreography.formations.length === 0) {
      // 作品里还没有队形，没有东西会丢，所以不拦着问；但「采用」这一步替用户做了，进编辑页时说一声。
      queueEditorEntryNotice(tx("已换成新识别的队形，现在改的就是作品里的队形了"));
      adopt();
      return;
    }
    const roster = replacementRosterNote(choreo.choreography.formations, choreo.autoAnalysis, preview, choreo.videoInfo);
    Alert.alert(
      tx("先换成新的队形，再编辑"),
      // 换下来的那一份留着（和「换成新的」同一条路）：两处说同样的话。
      tx("新识别的队形还没换上。换上后，当前作品里的 {0} 个队形会被这些队形替换，然后打开你选的这个队形。", choreo.choreography.formations.length) +
        roster.note +
        tx("换下来的会留着，随时能换回来。") + (choreo.replacedWork ? tx("只留最近一份：上次换下来的 {0} 个就不留了。", choreo.replacedWork.formations.length) : "") +
        `\n${tx(SWAP_BEFORE_EDIT)}`,
      [
        { text: tx("取消"), style: "cancel" },
        { text: tx("换成新的并编辑"), onPress: () => adopt() },
        ...(roster.offerNumbers ? [{ text: tx("按同号沿用"), onPress: () => adopt(true) }] : []),
      ],
    );
  };

  // 系统弹窗可能跨过重新识别、改站位或打开另一份作品。不同结果可能恰好有相同的队形编号。
  const reviewUnchanged = () => {
    const latest = latestChoreo.current;
    return isSameDraftRevision(choreo, latest) && latest.reviewSource === choreo.reviewSource &&
      latest.choreography.formations === choreo.choreography.formations && latest.analysisPreview === choreo.analysisPreview;
  };
  const isNextReviewRevision = (latest: ChoreographyState) =>
    latest.projectId === choreo.projectId && latest.sourceRevision === choreo.sourceRevision &&
    latest.reviewSource === choreo.reviewSource && latest.revision === (choreo.revision ?? 0) + 1;
  const undoPreviewEdit = (edited: ChoreographyState["analysisPreview"]) => {
    const latest = latestChoreo.current;
    if (isNextReviewRevision(latest) && latest.analysisPreview === edited) {
      choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: choreo.analysisPreview });
    }
  };
  // 先撤销再做另一次编辑，历史长度也会相同。只允许撤销从提问时的站位出发的那一步。
  const undoReviewEdit = () => {
    const latest = latestChoreo.current;
    const past = latest.formationEditHistoryPast;
    if (isNextReviewRevision(latest) && past.length === choreo.formationEditHistoryPast.length + 1 &&
        past[past.length - 1]?.formations === choreo.choreography.formations) {
      choreoDispatch({ type: "UNDO_FORMATION_EDIT" });
    }
  };

  /** 这个队形不对：可以去改，也可以直接删掉（预览里删的是这次识别结果里的这一个，作品不受影响）。 */
  const rejectFormation = (formationId: string) => {
    const preview = choreo.reviewSource === "preview" ? choreo.analysisPreview : null;
    const inPreview = Boolean(preview && preview.applicationStatus === "preview");
    const shown = inPreview ? preview!.formations : choreo.choreography.formations;
    const rejected = shown.find((formation) => formation.formationId === formationId);
    const name = (rejected && displayFormationNameIn(rejected, shown)) || tx("这个队形");
    const remove = () => {
      if (!rejected || !reviewUnchanged()) return;
      if (inPreview) {
        const next = withoutFormation(preview!, formationId);
        choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: next });
        // 预览不走编辑历史：撤销就是把删之前的这份识别结果放回去（期间没有别的改动时）。
        offerUndo(() => undoPreviewEdit(next));
      } else {
        choreoDispatch({ type: "DELETE_FORMATION", payload: formationId });
        offerUndo(undoReviewEdit);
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
        { text: tx("去改这个队形"), onPress: () => askThen(() => reviewPage.current.editFormation(formationId)) },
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
  const snapshotFormation = (select?: (formationId: string) => void) => {
    const time = editorState.current.currentTime;
    const preview = choreo.reviewSource === "preview" && choreo.analysisPreview?.applicationStatus === "preview"
      ? choreo.analysisPreview : null;
    const explain = (failure: SnapshotFailure) => Alert.alert(
      tx("这一刻存不了"),
      failure === "not-everyone-visible"
        ? tx("这一刻不是每个人都认出来了（有人被挡住或没编号），位置不全。可以前后拖一两秒再试") +
          (preview ? tx("。") : tx("，或者先复制最近一个队形的站位、再手动摆。"))
        : tx("这个项目没有可用的识别结果。"),
      // 已经是作品里的队形时，给一条不用再找的出路：复制最近的站位进编辑页手动摆。
      failure === "not-everyone-visible" && !preview
        ? [{ text: tx("知道了"), style: "cancel" }, { text: tx("复制最近的站位手动摆"), onPress: () => {
          if (reviewUnchanged()) reviewPage.current.createManualFormation(undefined, undefined, true);
        } }]
        : undefined,
    );
    // 停在排到视频之后的队形上（Winter 2026-12-25 起可以）：没有画面，说「不是每个人都认出来了」是错的。
    const videoEnd = choreo.videoInfo?.duration ?? 0;
    if (videoEnd > 0 && time > videoEnd + 0.05) {
      Alert.alert(tx("这一刻存不了"), tx("视频已放完，这一刻没有画面。先把视频拖回去再存；要排后面的队形，点「编辑」进去再点「添加」。"));
      return;
    }
    const run = preview ?? choreo.autoAnalysis;
    if (!run) { explain("not-identity"); return; }
    const plan = planMomentSave(run, preview ? preview.formations : choreo.choreography.formations, choreo.calibration, time, FORMATION_MIN_GAP);
    if ("failure" in plan) { explain(plan.failure); return; }
    if (plan.kind === "replace") {
      const { target, dancers, omitted } = plan;
      const name = displayFormationNameIn(target, preview ? preview.formations : choreo.choreography.formations);
      const replace = () => {
        // 弹窗开着时结果可能已经变了（预览被重算、队形被删）：只改弹窗问的那一份。
        if (!reviewUnchanged()) return;
        let undo: () => void;
        if (preview) {
          const next = withFormationDancers(preview, target.formationId, dancers);
          choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: next });
          // 预览不走编辑历史：撤销就是把替换之前的这份识别结果放回去（期间没有别的改动时）。
          undo = () => undoPreviewEdit(next);
        } else {
          choreoDispatch({ type: "REFIT_FORMATIONS", payload: { patches: [{ formationId: target.formationId, dancers }] } });
          undo = undoReviewEdit;
        }
        select?.(target.formationId);
        // 复核页没有撤销按钮，编辑页的撤销只管进编辑页以后的改动：换完当场给一条撤销的路（盲审第五轮 3.7）。
        Alert.alert(
          tx("“{0}”已换成此刻的站位", name),
          tx("换错了可以马上撤销。"),
          [{ text: tx("好"), style: "cancel" }, { text: tx("撤销"), onPress: undo }],
        );
      };
      const handPlaced = handPlacedFormations([target], run.formations).has(target.formationId);
      Alert.alert(
        tx("用此刻的站位替换这个队形？"),
        // 「名字和颜色」说的是舞者的：队形名字里的形状会跟着新站位变（盲审第六轮 3.2）。
        tx("视频停在 {0}，这一刻属于「{1}」。替换后它的站位改成此刻识别到的位置，舞者的名字和颜色不变。", formatTime(time), name) +
          (handPlaced ? tx("这个队形你自己摆过，摆的位置会没有。") : "") +
          (omitted.length > 0 ? tx("你去掉的 {0} 号不会加回来。", txList(omitted)) : "") +
          tx("要另加一个队形，请先把视频拖到时间条上两个队形之间的空档。"),
        // 不会丢东西的那个是主按钮：以前「替换」是蓝的，看也没看就点下去，手工摆的站位就没了（盲审第十轮 4.8）。
        [{ text: tx("先不换"), style: "cancel", isPreferred: true }, { text: tx("替换"), style: handPlaced ? "destructive" : "default", onPress: replace }],
      );
      return;
    }
    // 视频里没有的人（自己加的）也照前后队形放进来了：位置是照搬的，当场说一声。
    const { carried } = plan;
    if (carried.length > 0) {
      Alert.alert(tx("已存下此刻的队形"), tx("{0} 号不在视频里，先照旁边队形的位置放好了，请看一眼对不对。", txList(carried)));
    }
    if (preview) {
      const result = withMomentInserted(preview, plan);
      choreoDispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: result.run });
      select?.(result.formationId);
      return;
    }
    const formationId = availableFormationId(choreo.choreography.formations, `form-${Date.now()}`);
    choreoDispatch({ type: "INSERT_FORMATION", payload: {
      ...plan.formation,
      formationId,
      name: addedFormationName(time, plan.formation.name.split(" · ")[1]),
    } });
    // 离已有队形不到 FORMATION_MIN_GAP 秒的时刻上面已经走了替换，reducer 不会再因为撞时刻而静默不收。
    select?.(formationId);
  };

  /** select：从检查编号页加的，告诉它加了哪个，从改队形页回来就停在它身上。shown：那一页正开着的队形。 */
  const createManualFormation = (select?: (formationId: string) => void, shown?: Formation, copyOnly = false) => {
    analysis.cancel();
    setIsPreparingVideo(false);
    // 放在哪、叫什么由 planAddedFormation 定，和编辑器的「添加队形」是同一套：有视频加在视频此刻，
    // 实测不可靠或明确要复制时取最近卡；没有视频（手工项目）接在正开着的那个后面，站位也从它复制。
    const { formations } = choreo.choreography;
    const holds = choreo.autoAnalysis?.segments;
    const duration = choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration;
    const ranges = buildFormationTimeline(formations, holds, duration);
    const shownSource = hasWatchableVideo(choreo.videoInfo?.uri) ? undefined : shown;
    const plan = planAddedFormation({
      formations,
      ranges,
      videoUri: choreo.videoInfo?.uri,
      videoTime: snapToTenth(editorState.current.currentTime, duration),
      videoDuration: duration,
      copyFrom: shownSource,
      measure: !copyOnly && choreo.videoStatus === "loaded" && choreo.reviewSource !== "preview"
        ? (at, source) => measuredFormationForAddition(choreo.autoAnalysis, formations, choreo.calibration, choreo.videoInfo, at, source)
        : undefined,
      formationId: `form-${Date.now()}`,
    });
    if (plan.kind === "no-room") {
      const { previous, next } = plan;
      Alert.alert(tx("这个时刻已经有队形了"), tx("{0} 就在这个时刻，它和 {1} 中间放不下另一个（走过来、站住、走开至少要 3 秒）。要改它请直接编辑；要另加一个，先把后一个往后挪。",
        displayFormationNameIn(previous, formations), displayFormationNameIn(next, formations)), [
        { text: tx("知道了"), style: "cancel" },
        { text: tx("编辑这个队形"), onPress: () => openFormation(previous.formationId) },
      ]);
      return;
    }
    if (plan.kind === "out-of-range") {
      Alert.alert(tx("这里加不了队形"), tx("视频当前的时刻不在视频范围内，请先把视频拖到要加队形的位置。"));
      return;
    }
    if (plan.placement === "insert") choreoDispatch({ type: "INSERT_FORMATION", payload: plan.formation });
    else choreoDispatch({ type: "ADD_FORMATION", payload: plan.formation });
    // 没加在视频停的那一刻，或者前一个队形定好的结束时间提前了：当场说清加到了哪、动了谁。
    const after = withFormationAdded(formations, plan.formation, ranges);
    const effect = addedFormationEffect(ranges, after, holds, duration, plan.formation.formationId);
    if (plan.formation.isAIGenerated || plan.after || effect.neighbours.some((change) => !change.estimated)) {
      const source = shownSource ?? nearestInTime(formations, plan.formation.videoTime)!;
      Alert.alert(tx("已添加队形"), addedFormationText(plan, effect, formationShortName, displayFormationName(source.name, 1 + after.findIndex((formation) => formation.formationId === source.formationId))));
    }
    // 作品里的第一个队形不算：撤掉它，编辑页就没有东西可改了。
    if (formations.length > 0) markEditorEntryEdit();
    select?.(plan.formation.formationId);
    openFormation(plan.formation.formationId);
  };

  /**
   * 视频页的「我自己摆队形」（已经有队形时写「改队形」）：作品里已经有队形时只打开改队形页，停在视频此刻所在（或离得最近）的那个，
   * 什么都不加。以前照样新建：视频停在一个队形里就塞进一个半秒的队形，还不说（盲审第九轮 4.9）。要加，改队形页里有「添加」。
   * 视频页不收起：改队形页的返回回到这里，不跳到没来过的检查编号页。
   */
  const arrangeByHand = () => {
    const time = editorState.current.currentTime;
    const away = (block: { start: number; end: number }) => Math.max(block.start - time, time - block.end, 0);
    const [nearest] = buildFormationTimeline(choreo.choreography.formations, choreo.autoAnalysis?.segments,
      choreo.videoInfo?.duration ?? choreo.videoMetadata?.duration).sort((a, b) => away(a) - away(b));
    if (!nearest) { createManualFormation(); return; }
    analysis.cancel();
    // 视频不停在它里面（停在开头不算，那是还没动过）：打开它会把视频带到它那一刻，说清打开的是哪个、想在原来那一刻加怎么加，不然像是要摆新的，一拖就把它改了。
    if (time > 0.05 && away(nearest) > 0.05) queueEditorEntryNotice(tx("打开的是离得最近的{0}（{1}）。要在 {2} 另加一个，把视频拖到那里再点「添加」。",
      displayFormationName(nearest.name, nearest.index), formatTimeRange(nearest.start, nearest.end), formatTime(time)));
    openFormation(nearest.formationId);
  };

  // 问完再去的那几件事，照回答那一刻的作品做，不照点下去那一刻的：中间可能刚好重新认完人。
  const reviewPage = useRef({ editFormation, openFormation, createManualFormation });
  reviewPage.current = { editFormation, openFormation, createManualFormation };

  const relinkVideo = async () => {
    const request = ++pickRequest.current;
    const { projectId, sourceRevision } = choreo;
    setInputError(null);
    const result = await pickVideo();
    const isCurrent = () => request === pickRequest.current && projectId === latestChoreo.current.projectId &&
      sourceRevision === latestChoreo.current.sourceRevision;
    if (!isCurrent()) return;
    if (result.status !== "success") {
      if (result.status !== "cancel") await showPickFailure(result);
      return;
    }
    if (!(await confirmVideoRelink(latestChoreo.current, result.videoInfo)) || !isCurrent()) return;
    // 同一批更新中，先到的换作品或换视频可能让 reducer 拒收本次选择。
    // 只有确实接收了这个选片结果，且人还在这一页，才能停止识别和归零播放头。
    finishRelink.current = (current) => {
      if (request !== pickRequest.current || current.projectId !== projectId || current.videoInfo !== result.videoInfo) return;
      analysis.cancel();
      editorDispatch({ type: "SET_PLAYING", payload: false });
      editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
    };
    choreoDispatch({ type: "RELINK_VIDEO", payload: result.videoInfo, origin: { projectId, sourceRevision } });
  };

  const handleCalibrationPoint = (point: StagePoint) => {
    const nextPoints = [...calibrationPoints, point];
    if (nextPoints.length < 4) {
      setCalibrationPoints(nextPoints);
      return;
    }

    if (!areValidCalibrationCorners(nextPoints)) {
      // 只拒绝第 4 点，前 3 点留着（设计稿 M-04、R-17）。
      setInputError(tx("地面没标好：第 4 点和前 3 点连起来交叉了，请重新点「左前」角，或撤销上一点。"));
      setCalibrationPoints(calibrationPoints);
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

  /** 返回作品库：左上角返回用；编排谱自动打开时它的返回键也走这里。 */
  const leaveToLibrary = async () => {
    if (leaving && !(await askAbandon(leaving.message, leaveQuestion(leaving.kind)))) return;
    if (!(await projectActions.confirmProjectChange())) return;
    allowLeave();
    projectActions.cancelPendingImport();
    shareSession.current += 1;
    pickRequest.current += 1;
    analysis.cancel();
    editorDispatch({ type: "SET_PLAYING", payload: false });
    router.dismissTo("/");
  };
  leaveRef.current = () => { void leaveToLibrary(); };
  /**
   * 左上角返回。视频页是从检查编号页点过来的，先回检查编号页；从编排谱点过来的，回编排谱的那个页签
   *（主人 2026-12-25 定：返回回到来的那一页）；别的时候回作品库。
   * 只在这一页安安静静的时候这样回：正在识别、点名、停在预检卡上时，离开就是放弃这一次，照旧问一句再回作品库。
   * 编排谱重新打开时还是「自动打开」的那一个，它的返回键回作品库，和点过来之前一样。
   */
  const quiet = !analysisBusy && !analysis.identityNotice && !isPickingVideo;
  const backToCheck = isPreparingVideo && videoFrom !== null && hasResult && quiet;
  const backTarget = cameFromScore && quiet && canOpenScore(choreo) ? cameFromScore : null;
  const goBack = () => titleEdit.saveThen(() => {
    if (backToCheck) returnToCheck();
    else void (backTarget ? returnToScore(backTarget) : leaveToLibrary());
  });
  /** 从视频页回检查编号页，停在点过来之前的那个队形和时刻。地面标到一半的角还留着，再进视频页接着标，不用问。 */
  const returnToCheck = () => {
    setIsPreparingVideo(false);
    if (!videoFrom) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: videoFrom.time });
  };
  const returnToScore = async (tab: ScoreTab) => {
    // 停在视频页上、地面标到一半：点过的角同样留不下来，先问。
    if (leaving && !(await askAbandon(leaving.message, leaveQuestion(leaving.kind)))) return;
    setCameFromScore(null);
    // 是点「重新识别」过来、停在视频页上的：收起视频页，下次点「去检查」过来看到的是检查编号页。
    setIsPreparingVideo(false);
    setCalibrationMode(false);
    setCalibrationPoints([]);
    setSheetFloor(false);
    // 和编排谱自动打开时一样：被它盖着的时候检查编号页不选队形、不动播放时间。
    setCovered(true);
    openScore(tab);
  };

  if (passingThrough) return <SafeAreaView testID="guided-passing-through" style={styles.safeArea} />;

  return (
    <SafeAreaView style={styles.safeArea}>
      <ProjectChangeDialog actions={projectActions} />
      <View style={styles.header}>
        <PressableScale accessibilityRole="button" accessibilityLabel={backToCheck || backTarget ? tx("返回上一页") : tx("返回首页")}
          style={styles.headerIcon} onPress={goBack}>
          <Feather name="chevron-left" size={22} color={STUDIO_COLORS.accent} />
        </PressableScale>
        <ProjectTitle edit={titleEdit} />
        <ProjectOverflowMenu actions={menuActions} shareSession={shareSession} replacedCount={analysis.replacedCount} onBringBackReplaced={analysis.bringBackReplaced} />
      </View>

      {projectActions.saveStatus === "error" && Platform.OS !== "web" ? (
        <PressableScale accessibilityRole="alert" accessibilityLabel={tx("未能保存到本机，点此重试")} style={styles.inputError}
          onPress={() => void projectActions.save()}>
          <Text style={styles.inputErrorText}>{tx("未能保存到本机：最近的修改还没存上。点此重试。")}</Text>
        </PressableScale>
      ) : null}
      <PoseDebugBar />
      {/* 三步进度只在走「视频 → 识别」这段路时出现。到了检查页这条路已经走完（识别完先到编排谱，检查是用户自己点进来的），
          不再占一行：手机上这 45 点留给视频和队形图（2026-12-23 走查）。手工 / 示例项目本来就不走这条路。
          识别过的作品回到视频页也不显示：亮「1」像要从头来（盲审 2.8），亮「3」又和页面对不上（3.35）；重新识别一开始就有了。 */}
      {phase === "review" || step === "review"
        ? null
        // 亮哪一步只由 deriveGuidedProjectStep 定：以前这里按「在不在点名」另判一次，问人数和中途的提示漏在外面，进度条就退回「1 视频」。
        : <WorkflowProgress phase={step} />}
      {inputError ? <View accessibilityRole="alert" style={styles.inputError}>
        <Text style={styles.inputErrorText}>{inputError}</Text>
      </View> : null}

      {phase === "video" ? (
        <VideoStep
          anchorNaming={analysis.anchorNaming}
          onSkipNaming={analysis.skipNaming}
          onChangeAnchor={analysis.anchorNaming?.repair ? undefined : () => void changeNamingMoment()}
          onClearNaming={analysis.clearNaming}
          onSelectDancer={analysis.selectDancer}
          identityNotice={analysis.identityNotice}
          onAnswerIdentityNotice={analysis.answerIdentityNotice}
          onPlaceNaming={analysis.placeNaming}
          onUndoNaming={analysis.undoNaming}
          onConfirmNamings={analysis.confirmNamings}
          onPreviousNaming={analysis.previousNaming}
          onFinishNamingsEarly={analysis.finishNamingsEarly}
          onCancelTargets={() => void cancelNaming()}
          expectedPeople={analysis.expectedPeople}
          onChangePeople={analysis.anchorNaming?.repair ? undefined : () => { setChangePeopleError(null); setChangingPeople(true); }}
          mirror={mirrorProps}
          analysisError={analysis.error}
          calibrationMode={calibrationMode}
          calibrationPoints={calibrationPoints}
          // 接着上次的点名：会不会替换还没换上的结果，上次开始识别时已经问过，按钮上面那句话也写着，不再拦一道。
          onStartAnalysis={() => askFloorThen(() => { if (choreo.unfinishedNaming) startRecognition("resume"); else void startFromButton(startRecognition); })}
          savedNaming={choreo.unfinishedNaming ? {
            rounds: choreo.unfinishedNaming.clicks.length, people: choreo.unfinishedNaming.expectedPeople, finished: choreo.unfinishedNaming.finished,
          } : null}
          onRestartNaming={() => askFloorThen(() => void restartNaming())}
          scanDone={scanSurvives}
          scanLost={analysis.scanLost}
          recognisedBefore={projectProgress.hasAnalysis}
          existingWorkNote={existingWorkNote}
          colourCues={colourCues}
          onToggleColourCues={setColourCues}
          tracking={tracking}
          onChangeTracking={setTracking}
          onReviewFormations={hasResult ? returnToCheck : undefined}
          onCreateManually={arrangeByHand}
          viewMirrored={viewMirrored}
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
          onUndoCalibrationPoint={() => { setInputError(null); setCalibrationPoints((points) => points.slice(0, -1)); }}
          onResetCalibrationPoints={() => { setInputError(null); setCalibrationPoints([]); }}
          floorOnly={sheetFloor && canCalibrateFromSheet ? {
            onDone: () => { setInputError(null); setSheetFloor(false); },
            // 标到一半不标了：点过的角不留；以前标好的地面不动。
            onCancel: () => { setInputError(null); setSheetFloor(false); setCalibrationMode(false); setCalibrationPoints([]); },
          } : undefined}
        />
      ) : null}
      {phase === "analysis" ? (
        <AnalysisStep
          engineLabel={analysis.engineLabel}
          stage={analysis.stage}
          progress={analysis.progress}
          detected={analysis.hasDetectionCache}
          onAskPeople={analysis.peopleRequest && peopleSheetClosed ? () => setPeopleSheetClosed(false) : undefined}
          awaitingPeople={Boolean(analysis.peopleRequest)}
          onCancel={() => void cancelRecognition()}
          interrupted={analysis.interrupted}
          onRestart={analysis.restart}
          onBackToVideo={analysis.cancel}
        />
      ) : null}
      {phase === "review" && repairNaming ? (
        <AnchorNamingScroll
          style={styles.repairNaming}
          viewMirrored={viewMirrored}
          naming={repairNaming}
          onPoint={analysis.placeNaming}
          onUndo={analysis.undoNaming}
          onSkip={analysis.skipNaming}
          onClear={analysis.clearNaming}
          onSelectDancer={analysis.selectDancer}
          onConfirm={analysis.confirmNamings}
          onCancel={() => analysis.cancel()}
          mirror={mirrorProps}
          names={dancerNames((choreo.reviewSource === "preview" ? choreo.analysisPreview : null)?.formations ?? choreo.choreography.formations)}
        />
      ) : null}
      {phase === "review" ? (
        <View style={[styles.reviewWrap, repairNaming && styles.hiddenStep]}>
        <ReviewStep
          inBackground={covered || completionOpening}
          pendingApplication={choreo.reviewSource === "preview" && choreo.analysisPreview !== null}
          onSelectReviewSource={(source) => choreoDispatch({ type: "SET_REVIEW_SOURCE", payload: source })}
          analysisError={analysis.error}
          onRetryAnalysis={() => void startFromButton(() => {
            editorDispatch({ type: "SET_PLAYING", payload: false });
            editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 });
            void analysis.retry();
          })}
          onPrepareVideo={(formationId = null) => {
            setVideoFrom({ formationId, time: editorState.current.currentTime });
            setIsPreparingVideo(true);
          }}
          startAt={videoFrom?.formationId}
          onApplyAnalysis={analysis.apply}
          onSwapDancers={analysis.swapDancersFrom}
          lastSwap={analysis.lastSwap}
          onAddNamingAt={analysis.canAddNaming ? analysis.addNamingAt : undefined}
          repairing={analysis.repairing}
          busyText={analysis.busyText}
          onSwapDancersInFormation={analysis.swapDancersInFormation}
          onUndoSwap={analysis.undoSwap}
          canUndoSwap={analysis.canUndoSwap}
          // 正在按补点重新认人时去别的页，这一次就不算了：和左上角返回一样先问。
          onOpenSync={(tab, options) => askThen(() => {
            options?.beforeOpen?.();
            editorDispatch({ type: "SET_PLAYING", payload: false });
            router.push({ pathname: "/formation-sync", params: options?.play ? { tab, play: "1" } : { tab } });
          })}
          onEditFormation={(formationId) => askThen(() => reviewPage.current.editFormation(formationId))}
          onRejectFormation={rejectFormation}
          onOpenFormation={(formationId) => askThen(() => reviewPage.current.openFormation(formationId))}
          onCreateFormation={(select, shown) => askThen(() => reviewPage.current.createManualFormation(select, shown))}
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
        </View>
      ) : null}
      {/* 准备视频（拷贝到本机）期间整页挡一层，免得误点别的入口（设计稿 H-11、R-14）。 */}
      {isPickingVideo ? (
        <View accessibilityRole="progressbar" accessibilityLabel={tx("正在准备视频…")} style={styles.busyOverlay}>
          <View style={styles.busyCard}>
            <ActivityIndicator color={STUDIO_COLORS.accent} />
            <Text style={styles.busyText}>{tx("正在准备视频…")}</Text>
          </View>
        </View>
      ) : null}
      {/* 填人数（点"开始识别"后）和点名页改人数共用一张底部卡片。 */}
      <ExpectedPeopleSheet
        // 标地面只在视频页上做得完也取消得了：只有那时才把卡片收起，别处残留的标地面状态不挡卡片（审查 41-1a 建议 2）。
        visible={(Boolean(analysis.peopleRequest) && !peopleSheetClosed && abandonQuestions === 0 && !(sheetFloor && phase === "video")) || changingPeople}
        requestKey={analysis.peopleRequest}
        // 标地面挪到这里做次要入口：只在第一次识别时给，标的时候这张卡先收起、借视频页来标。
        onCalibrate={canCalibrateFromSheet && choreo.videoStatus === "loaded"
          ? () => { setInputError(null); setCalibrationPoints([]); setCalibrationMode(true); setSheetFloor(true); } : undefined}
        calibrated={choreo.calibration?.calibrated === true}
        mode={analysis.peopleRequest ? "start" : "change"}
        initial={analysis.peopleRequest ? analysis.peopleRequest.initial : analysis.expectedPeople}
        max={analysis.peopleRequest?.max ?? MAX_EXPECTED_PEOPLE}
        typicalDetectedCount={analysis.typicalDetectedCount}
        requireConfirm={!(analysis.namingIndex <= 1 && analysis.namingHistoryLength === 0) || analysis.savedNamings > 0}
        errorText={analysis.peopleRequest ? null : changePeopleError}
        onSubmit={(people) => {
          if (analysis.peopleRequest) analysis.peopleRequest.submit(people);
          else void submitChangedPeople(people);
        }}
        onCancel={() => {
          // 找完人以后问的：收起卡片，识别留着。还没找人就问的（模拟检测要先知道人数）没有东西可留，照旧取消这次识别。
          if (analysis.peopleRequest && analysis.hasDetectionCache) setPeopleSheetClosed(true);
          else if (analysis.peopleRequest) analysis.peopleRequest.cancel();
          setChangingPeople(false);
          setChangePeopleError(null);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  reviewWrap: { flex: 1 },
  hiddenStep: { display: "none" },
  repairNaming: { flex: 1 },
  busyOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(9,10,15,0.55)" },
  busyCard: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.sm, paddingHorizontal: STUDIO_SPACE.lg, paddingVertical: STUDIO_SPACE.md, borderRadius: 16, backgroundColor: STUDIO_COLORS.surface },
  busyText: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "700" },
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
});
