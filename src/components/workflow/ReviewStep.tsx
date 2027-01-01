import { Feather } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import { useFocusEffect, useIsFocused } from "expo-router";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE, STUDIO_WEIGHT } from "../../constants/theme";
import { blockAtTime, buildFormationTimeline, stageAtTime, timelineDuration, type TimelineBlock } from "../../cv/formationTimeline";
import { detectShapeHints, shapeCardIdFor, shapeHintsEnabled, visibleShapeHints } from "../../cv/shapeHolds";
import { resolveRemovedSpans } from "../../cv/slotOccupancy";
import { mirrorDancers } from "../../cv/mirrorView";
import { MiniFormationStage } from "../FormationMotionStage";
import { reviewIdentityFrames } from "../../cv/unidentifiedHolds";
import { describeIdentityCoverage, describeStagePositions } from "../../text/identityText";
import { describePlayheadAway } from "../../text/stageMomentText";
import { canReverseScopedSwap, dancersInDance, doubtsAmong, formationOwningMoment, identityDoubtEvents, identityDoubts, swapRangeAt } from "../../cv/runCorrections";
import { swapCovers } from "../../cv/swapRecords";
import { handPlacedFormations, rawDiffers, withPositionDoubts } from "../../cv/viewOptions";
import { describeLastingRing, describeReviewReason } from "./reviewReasonText";
import { callDancers, dancerNames } from "../../text/dancerNames";
import { useDancerReference } from "../../hooks/useDancerReference";
import { useMirrorView } from "../../hooks/useMirrorView";
import { formationsForView, useProjectViewFlag } from "../../hooks/useProjectViewFlag";
import { takeReviewAtPlayhead } from "../../state/pendingFormationOpen";
import { useChoreography } from "../../state/useChoreography";
import { useEditor, useEditorDispatch, useEditorStateRef } from "../../state/useEditor";
import type { Formation } from "../../types/formation";
import type { FormationTransition, ShapeFormationHint } from "../../types/nativePose";
import type { ReviewSource } from "../../types/project";
import { FORMATION_MIN_GAP, hasWatchableVideo } from "../../utils/addFormation";
import { dancerMarkerLabel } from "../../utils/dancerAppearance";
import { formatTime, formatTimeRange } from "../../utils/formatTime";
import { isManualProject } from "../../utils/projectKind";
import { formationsWithPendingMove, pendingReviewWork } from "../../utils/reviewPending";
import { WIDE_MAX_WIDTH, phoneReviewHeights, workspaceLayout, tabletReviewVideoHeight } from "../../utils/screenLayout";
import BottomSheet, { sheetStyles } from "../BottomSheet";
import VideoPanel from "../VideoPanel";
import FormationReviewSequence from "./FormationReviewSequence";
import IdentityCorrectionBar, { BESIDE_NAMED_WIDTH, BESIDE_PEOPLE_WIDTH, type SaidLine, type SwapHandlers } from "./IdentityCorrectionBar";
import SwapButtons from "./SwapButtons";
import ReviewTransport from "./ReviewTransport";
import { landingAtTime } from "./reviewLanding";
import { buildReviewSequence, landingAfterRemoval, type ReviewSequenceItem } from "./reviewSequenceModel";
import { buildReviewVideoLabels, type ReviewVideoLabel } from "./reviewVideoOverlay";
import { tx } from "../../i18n/tx";
import type { AddNamingOutcome, SwapSettled } from "../../hooks/useAutoFormationAnalysis";
import { briefAddNaming, describeAddNaming } from "./addNamingText";
import { describeUnidentified, unidentifiedCountOf, type UnidentifiedContext } from "./unidentifiedText";
import { maxNamingsFor } from "../../cv/anchorChoice";
import { displayFormationName, displayFormationNameIn, numberedFormationName } from "../../text/displayNames";
import { hapticSelect, hapticSuccess } from "../motion/haptics";
import PressableScale from "../motion/PressableScale";
import Button from "../ui/Button";
import IconButton from "../ui/IconButton";

/** 「没有人没把握」：用同一个空数组，下面的 useMemo 才不会每次重画都重算。 */
const NOBODY: number[] = [];

export interface ReviewStepProps {
  /**
   * 这一页正被别的页盖着（打开作品直接进了编排谱、刚识别完进了编排谱）。
   * 盖着时不替用户选队形、不动播放时间；露出来时再选第一个待确认的。
   * 以前它在底下把时间拨到第一个待确认的队形，编排谱一打开就不在开头，「一起播放」从 0:08 放起。
   */
  inBackground?: boolean;
  pendingApplication: boolean;
  onSelectReviewSource?: (source: "current" | "preview") => void;
  analysisError?: string | null;
  onRetryAnalysis?: () => void;
  /** 去视频页（「视频与识别」）；带上眼下停着的队形，回来时停在它身上（startAt）。 */
  onPrepareVideo?: (formationId?: string | null) => void;
  /** 从视频页回来：一打开就停在这个队形上，不从第一个待确认的开始，也不动视频。它不在了就照常。 */
  startAt?: string | null;
  onApplyAnalysis: () => void;
  /** 改错：从 time 起对调两个编号（只对 3 次点名的识别预览有效）。 */
  onSwapDancers?: (time: number, a: number, b: number, endTime?: number) => boolean;
  /** 上一次对调算完的结果（改错条等它才说「已对调」）。 */
  lastSwap?: SwapSettled | null;
  /** 「此处补点名」（设计稿 R-2）；不能补时不传。 */
  onAddNamingAt?: (time: number) => Promise<AddNamingOutcome>;
  /** 补点名后正在重新认人。 */
  repairing?: boolean;
  /** 对调或补点名正在算时写给用户看的那句话；null = 没在算。 */
  busyText?: string | null;
  /** 只在一个队形里对调两人。 */
  onSwapDancersInFormation?: (formationId: string, a: number, b: number) => boolean;
  onUndoSwap?: () => boolean;
  canUndoSwap?: boolean;
  /** 打开同步播放 / 队形一览。 */
  /**
   * play：明确点了「从头跟视频看」或手工作品的「播放队形」，到同步页就绪后就播。
   * beforeOpen：真的要过去时先做的事（记下回来停在哪、把视频拨到要看的那一刻）。过去之前可能先问一句，人选了留下就什么都不能动。
   */
  onOpenSync?: (tab: "sync" | "overview", options?: { play?: boolean; beforeOpen?: () => void }) => void;
  /** 编辑选中的队形（预览状态下由上层决定要不要先问一句）。 */
  onEditFormation?: (formationId: string) => void;
  /** 这个队形不对：由上层给出「去改 / 删掉」的选择。 */
  onRejectFormation?: (formationId: string) => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: (select: (formationId: string) => void, shown?: Formation) => void;
  /**
   * 「存此刻」：把视频此刻识别到的位置存成队形（这一刻已经属于某个队形时由上层问一句再替换它）。
   * 存好后上层调用 select(formationId)，复核页停到这个队形上。
   */
  onSnapshotFormation?: (select: (formationId: string) => void) => void;
  onConfirmFormationReview: (formationId: string) => void;
  onConfirmTransitionReview: (transitionId: string) => void;
  onRelinkVideo: () => void;
}

/** 复核只列队形；队形之间的换位不单独成卡。 */
const NO_TRANSITION_CARDS: FormationTransition[] = [];
const NO_SHAPE_HINTS: ShapeFormationHint[] = [];
const NO_FORMATIONS: Formation[] = [];

/** 视频最多占复核区这么高，剩下的留给编号对照、队形图和按钮，保证一屏放得下。 */
const VIDEO_HEIGHT_SHARE = 0.4;
/** 复核区矮于这个高度（小屏手机、横屏）时一屏放不下：这时才允许整页上下滚，队形图用固定高度。 */
const MIN_ONE_SCREEN_HEIGHT = 600;
const TIGHT_STAGE_HEIGHT = 220;
/**
 * 上下排（手机）而且有视频时，视频以外的东西（快捷按钮、标题、时间条、编号对照、队形图、操作）至少要这么高，
 * 队形图才看得清。不够就不再硬塞进一屏：整页可滚、队形图给足高度、操作按钮固定在底部。
 * 2026-11-14 定的是「一屏不滚」；2026-11-24 五位盲审员都报手机上队形图只有约 185pt（对调后 125pt），改成这样。
 */
const STACK_REST_MIN = 560;
const READABLE_STAGE_MIN = 280;
const READABLE_STAGE_MAX = 360;
/** 视频还没关联上时，画面区只留这么高。 */
const VIDEO_PLACEHOLDER_HEIGHT = 120;
/**
 * 横着的大屏（iPad 横屏）左右两栏：左边视频 + 时间条 + 编号对照，右边队形图 + 操作。
 * 左栏占的份额；视频最多占复核区这么高（左栏下面还要放时间条和对照）；矮于这个高度才整页滚。
 */
const SPLIT_MEDIA_FLEX = 1.25;
const SPLIT_STAGE_FLEX = 1;
const SPLIT_VIDEO_HEIGHT_SHARE = 0.62;
const SPLIT_MIN_ONE_SCREEN_HEIGHT = 420;

/** 手机排法里，上面多出来的一排占多高（含间距）：切换两份结果，或者「上次识别未完成」。算视频和队形图时先扣掉。 */
const PHONE_TOP_ROW = 52;

/** 队形图那一栏窄于这个宽度时标题用短的写法（英文的长形状名写全要三百多点，还要留出时间和状态）。 */
const CAPTION_FULL_NAME_WIDTH = 560;

type ReviewLabelSource = Omit<Parameters<typeof buildReviewVideoLabels>[0], "currentTime">;

/**
 * The only part of the review step that follows the playhead for labels. It subscribes to
 * the full editor state so the labels track the video at ~10 Hz while the rest
 * of ReviewStep (stage, buttons) only re-renders on real changes.
 */
function ReviewVideo({
  labelSource,
  onRelinkVideo,
  height,
  highlightIds,
  timelineEnd,
  mirrored,
}: {
  labelSource: ReviewLabelSource | null;
  onRelinkVideo: () => void;
  height: number;
  highlightIds: number[];
  /** 最后一个队形的结束：队形排到视频之后时，视频放完接着只走队形到这里（下面的队形图跟着时间换）。 */
  timelineEnd: number;
  mirrored: boolean;
}) {
  const { state: editor } = useEditor();
  const currentTime = editor.currentTime;
  const reviewLabels: ReviewVideoLabel[] = useMemo(() => {
    if (!labelSource) return [];
    // 牌子上的字和下面圆点里的一样：短名字（「JK」）写名字，和「跟视频看」那一页同一个写法。
    const marks = new Map(labelSource.dancers.filter((dancer) => !dancer.unidentified).map((dancer) => [dancer.id, dancerMarkerLabel(dancer).inside]));
    return buildReviewVideoLabels({ ...labelSource, currentTime })
      .map((label) => ({ ...label, text: (marks.get(label.dancerId) ?? String(label.dancerId)) + (label.suggested ? "?" : ""),
        ...(highlightIds.includes(label.dancerId) ? { highlighted: true } : {}) }));
  }, [labelSource, currentTime, highlightIds]);
  return <VideoPanel reviewLabels={reviewLabels} reviewFrames={labelSource?.frames} onRelinkVideo={onRelinkVideo} fillHeight={height} hideControls mirrored={mirrored} timelineEnd={timelineEnd} playsTail />;
}

/** 刚点过「正确」的那一次：标题下面留一句「已确认 · 撤销」用。 */
interface JustConfirmed {
  itemId: string;
  /** 确认后页面停在哪个队形上（自动跳到的下一个待确认的；没有下一个就是它自己）。 */
  landedItemId: string;
  name: string;
  /** 确认的只是走到它的那段过渡，队形本身没有在问。 */
  transitionOnly: boolean;
  /** 这次确认在编辑历史里占了几步（队形一步、换位一步）。 */
  steps: number;
  /** 确认后的草稿版本和历史深度。不同识别结果可能有相同的队形 ID。 */
  projectId: string;
  sourceRevision: number;
  reviewSource: ReviewSource;
  revision: number;
  depth: number;
}
/** 确认后自动跳到下一个队形：这么久之内「正确」不接第二下。比有意的下一次判断短，比手指连点长。 */
const CONFIRM_SETTLE_MS = 400;
/** 「播完了，停在这儿」那句话：视频离停下的那一刻不到这么远时才说。 */
const HELD_NOTE_REACH_SECONDS = 0.3;

/**
 * 视频此刻的情形有没有话要说：held = 播到待确认队形的末尾自己停下了，note = 视频不在画着的那个队形上。
 * 标题下面那一行和改错条都用它：做完一件事的那句话什么时候让位，两处算出来要一样，不然会一处都不写或者写两份。
 */
interface PlayheadSituation {
  timeline: TimelineBlock[];
  /** 这一刻点「存此刻」会不会多出一个队形。会替换现有队形时按钮不叫这个名字，那句话也就不提它。 */
  savesNew: (time: number) => boolean;
  /** 视频播到待确认队形的末尾自己停下的那一刻；人还停在那儿时说一句为什么停了。 */
  heldAt: number | null;
  /** 页面选中的那个队形（下面画的就是它）。 */
  shownId?: string;
}
interface PlayheadNow { currentTime: number; isPlaying: boolean }
function playheadSays({ timeline, savesNew, heldAt, shownId }: PlayheadSituation, now: PlayheadNow): { held: boolean; note: string | null } {
  // 下面画的是页面选中的那个队形：提示里的「下面是队形几」照它写，不自己另算。
  const shown = timeline.find((block) => block.formationId === shownId)?.index ?? null;
  return {
    held: heldAt !== null && !now.isPlaying && Math.abs(now.currentTime - heldAt) < HELD_NOTE_REACH_SECONDS,
    note: describePlayheadAway(stageAtTime(timeline, now.currentTime), savesNew(now.currentTime), shown),
  };
}
/** 说的是在 at 那一刻做完的事：之后视频又动过、而且眼下有别的话要说，就让位。 */
function givesWay(at: number | undefined, now: PlayheadNow, says: { held: boolean; note: string | null }): boolean {
  return at !== undefined && Math.abs(now.currentTime - at) > HELD_NOTE_REACH_SECONDS && (says.held || says.note !== null);
}

/**
 * 说明那一行里能点的字。那一行只有 16 高，触区往下伸到 44，盖在下面那句说明上：不占高度、不推舞台
 *（盲审第十轮 1.24：以前只有字那么大能点；写 hitSlop 不管用，网页不认它，手机上又被后画的东西盖住）。
 */
function NoteAction({ label, text, onPress }: { label: string; text: string; onPress: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} style={styles.noteAction} onPress={onPress}>
      <Text style={styles.noteActionText}>{text}</Text>
    </PressableScale>
  );
}

/**
 * 标题下面固定的一行（一直占着这一行的高度，出现和消失都不推动舞台），单独订阅播放位置：
 * 视频不在这个队形的时刻上时说明这一点；否则刚确认过的话留一句「已确认 · 撤销」，留到用户做下一件事为止。
 */
function PlayheadNote({ situation, confirmed = null, onUndoConfirm, say = null }: {
  situation: PlayheadSituation;
  confirmed?: JustConfirmed | null;
  onUndoConfirm?: () => void;
  /**
   * 用户刚在「几号是谁」里做的事要说的话（手机）：选了一个人、对调完了。说的是手上这件事，排在别的提示前面。
   * at：说的是已经做完的那件事，说的时候视频停在这一刻。之后视频又动过，就让给说「视频现在怎样」的话：
   * 不然对调完点播放核对，停下来没人说为什么停，拖到空档也没人说画面和队形图对不上。
   */
  say?: { text: string; undone?: boolean; onUndo?: () => void; onExtend?: () => void; at?: number } | null;
}) {
  const { state: editor } = useEditor();
  const says = playheadSays(situation, editor);
  const { held, note } = says;
  if (say && !givesWay(say.at, editor, says)) {
    return (
      <View testID="review-say-note" style={styles.confirmedNote} accessibilityLiveRegion="polite">
        <Text numberOfLines={1} style={styles.confirmedText}>{say.text}</Text>
        {say.onUndo ? <NoteAction label={tx("撤销上一次对调或补点名")} text={say.undone ? tx("再撤销一次") : tx("撤销")} onPress={say.onUndo} /> : null}
        {say.onExtend ? <NoteAction label={tx("后面也错？一直改到结尾")} text={tx("一直改到结尾")} onPress={say.onExtend} /> : null}
      </View>
    );
  }
  // 停下以后再点播放、或者拖到别处，这句话就不再说。
  if (held) {
    return <Text testID="review-held-note" accessibilityLiveRegion="polite" numberOfLines={1} style={styles.playheadNote}>
      {tx("这个队形播完了，停在这儿等你确认；再点播放接着看")}
    </Text>;
  }
  if (!note && confirmed && onUndoConfirm) {
    return (
      <View style={styles.confirmedNote} accessibilityLiveRegion="polite">
        <Feather name="check" size={12} color={STUDIO_COLORS.success} style={styles.confirmedCheck} />
        <Text numberOfLines={1} style={styles.confirmedText}>{confirmed.transitionOnly
          ? tx("走到「{0}」的过渡已确认", confirmed.name) : tx("{0} 已确认", confirmed.name)}</Text>
        <NoteAction label={tx("撤销刚才的确认")} text={tx("撤销")} onPress={onUndoConfirm} />
      </View>
    );
  }
  return <Text accessibilityLiveRegion="polite" numberOfLines={1} style={styles.playheadNote}>{note ?? ""}</Text>;
}

/**
 * 复核工作台：视频、编号对照、队形图和操作按钮在同一屏里，不用上下翻。
 * 从上到下：视频（编号贴在脚下）→ 播放键 + 全曲队形时间条 → 「几号是谁」对照（点两个人对调编号）
 * → 选中队形的俯视图 → 一排操作（正确 / 不对 / 编辑 / 把此刻存成队形）。
 * 播放时队形图跟着视频走；点「正确」自动跳到下一个待确认的队形。
 */
export default function ReviewStep({
  pendingApplication,
  onSelectReviewSource,
  analysisError,
  onRetryAnalysis,
  onPrepareVideo,
  startAt = null,
  onApplyAnalysis,
  onSwapDancers,
  lastSwap = null,
  onAddNamingAt,
  repairing = false,
  busyText = null,
  onSwapDancersInFormation,
  onUndoSwap,
  canUndoSwap,
  onOpenSync,
  inBackground = false,
  onEditFormation,
  onRejectFormation,
  onOpenFormation,
  onCreateFormation,
  onSnapshotFormation,
  onConfirmFormationReview,
  onConfirmTransitionReview,
  onRelinkVideo,
}: ReviewStepProps) {
  const { state, dispatch } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const editorNow = useEditorStateRef();
  const isFocused = useIsFocused();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(startAt);
  /** 刚点「正确」确认的那个队形：标题下面留一句「队形 2 已确认 · 撤销」，页面自动跳走以后也看得见刚才确认了谁。 */
  const [justConfirmed, setJustConfirmed] = useState<JustConfirmed | null>(null);
  /** 确认后自动跳到下一个队形，这之前「正确」不接第二下（毫秒时间戳）。 */
  const confirmLockUntil = useRef(0);
  /** 手机底部那一条从对调按钮换回「正确」一排：刚换回来的这一小会儿整排都不接，连点的第二下不会落在「存此刻」「不对」上。 */
  const dockLockUntil = useRef(0);
  /** 视频播到待确认队形的末尾自己停下了：哪个队形、停在哪一刻。 */
  const [heldAtEnd, setHeldAtEnd] = useState<{ formationId: string; time: number } | null>(null);
  /** 这一趟点了几次确认：对照条上「已撤销上一次修改。」那类话，确认过一次或换了队形就收起来。 */
  const handledCount = useRef(0);
  const sawPending = useRef(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // 「几号是谁」里选中的编号：视频上的编号牌和队形图里的圆点跟着标出来。
  const [pickedIds, setPickedIds] = useState<number[]>([]);
  /** 手机：对调按钮画在底部固定的一条里，按下去走改错条的这几件事；它说的话也在队形图上面写一遍。 */
  const swapDock = useRef<SwapHandlers | null>(null);
  const [said, setSaid] = useState<(SaidLine & { at: number }) | null>(null);
  /** 从舞台点"?"补点名之后的提示：显示在舞台下面（页面可滚时上方对照条可能已经滚出屏幕）。 */
  const [unknownNote, setUnknownNote] = useState<{ formationId: string; text: string } | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  /**
   * 形状队形标记（D10o）：点中的那条（舞台预览它的站位、标题下面出「加为队形」条），
   * 刚升成卡的那条（「已添加为队形 · 撤销」）。两件事放在一个状态里，不多占钩子槽位。
   */
  // promoted.depth：升卡后撤销栈的深度。之后又做了别的修改（例如点了「正确」），「撤销刚才添加的队形」就不再出现（D10t 审查 6）。
  const [shapeMark, setShapeMark] = useState<{ activeId: string | null; promoted: { hintId: string; formationId: string; label: string; depth: number } | null }>(
    { activeId: null, promoted: null });
  const emptyPreview = state.analysisPreview != null && state.analysisPreview.formations.length === 0;
  const previewAnalysis = state.reviewSource === "preview" && !emptyPreview
    ? state.analysisPreview
    : null;
  const canApplyAnalysis = pendingApplication && previewAnalysis !== null;
  const displayedAnalysis = previewAnalysis ?? state.autoAnalysis;
  const coverageRun = state.reviewSource === "preview" ? state.analysisPreview : state.autoAnalysis;
  const coverage = coverageRun?.targetCoverage;
  const positionNote = useMemo(() => describeStagePositions(state.calibration?.calibrated === true, coverageRun?.frames ?? []),
    [state.calibration?.calibrated, coverageRun?.frames]);
  const identityRun = coverageRun?.identity ?? null;
  const correctablePreview = state.reviewSource === "preview" && state.analysisPreview?.identity &&
    state.analysisPreview.applicationStatus === "preview" ? state.analysisPreview : null;
  // 采用之后仍然可以对调编号。
  const appliedIdentity = state.reviewSource !== "preview" && state.autoAnalysis?.identity &&
    state.autoAnalysis.applicationStatus === "applied" ? state.autoAnalysis : null;
  // 手动改过队形以后也能对调：这时直接在作品的队形上交换两人站位（手动改动保留），不再重建分析结果。
  const correctableRun = correctablePreview ?? appliedIdentity;
  const identityAnalysis = correctablePreview ?? appliedIdentity;
  const hasPlayableVideo = state.videoStatus === "loaded" &&
    Boolean(state.videoInfo?.uri && !state.videoInfo.uri.startsWith("mock://"));
  /** 作品里有没有视频（放不放得出来另说）：没有时「跟视频看」那一页叫「播放队形」（盲审第十轮 2.18）。 */
  const hasVideoSource = hasWatchableVideo(state.videoInfo?.uri);
  const storedFormations = previewAnalysis
    ? previewAnalysis.formations
    : state.choreography.formations;
  // 「标准队形 | 原始站位」：和同步播放页共用同一个按项目记住的偏好（设计稿第四节）。
  const [rawPreference, setRawView] = useProjectViewFlag("raw", state.projectId);
  // 在「跟视频看 / 一览」里开了镜像，这一页的视频和舞台也跟着翻（盲审第九轮 3.7：两页左右相反）。只翻显示：
  // 确认、对调、存此刻用的都是没翻过的那一份。
  const [mirrored] = useMirrorView(state.projectId);
  const hasRaw = storedFormations.some((formation) => Boolean(formation.rawDancers));
  const rawView = rawPreference && hasRaw;
  const placedByHand = useMemo(() => handPlacedFormations(storedFormations, displayedAnalysis?.formations ?? []), [storedFormations, displayedAnalysis?.formations]);
  const formations = useMemo(() => formationsForView(storedFormations, rawView, placedByHand), [storedFormations, rawView, placedByHand]);
  /** 自己起的名字：说到人的句子、小图和对调按钮都带上。 */
  const names = useMemo(() => dancerNames(storedFormations), [storedFormations]);
  const transitions = previewAnalysis
    ? previewAnalysis.formationTransitions
    : state.formationTransitions;
  const videoDuration = state.videoInfo?.duration;
  const holds = displayedAnalysis?.segments;
  const removed = useMemo(() => resolveRemovedSpans(displayedAnalysis), [displayedAnalysis]);
  const timeline = useMemo(() => buildFormationTimeline(formations, holds, videoDuration, removed), [formations, holds, videoDuration, removed]);
  // 卡与卡之间「这里可能有一个队形」：现算、不存盘，默认不出卡；被现有卡挡住的不画，最多 30 条（visibleShapeHints）。
  // D10t（审查 7）：标记和升卡始终用同一份选定的识别结果：看预览时就是预览（零卡预览也是它，不回退到原作品的分析）。
  const hintAnalysis = state.reviewSource === "preview" ? state.analysisPreview : state.autoAnalysis;
  const hintFormations = state.reviewSource === "preview" ? state.analysisPreview?.formations ?? NO_FORMATIONS : state.choreography.formations;
  // D11b：形状提示入口关闭时不计算、不画标记，也就没有可点选升卡的目标。
  const shapeHints = useMemo(() => shapeHintsEnabled() && hintAnalysis && hasPlayableVideo
    ? visibleShapeHints(detectShapeHints(hintAnalysis, state.calibration), hintFormations) : NO_SHAPE_HINTS,
  [hintAnalysis, state.calibration, hintFormations, hasPlayableVideo]);
  const activeHint = shapeMark.activeId ? shapeHints.find((hint) => hint.hintId === shapeMark.activeId) ?? null : null;
  // D10u（审查 M3）：零卡新预览时页面还显示原作品，但时间条上画的标记属于新预览。时间条的卡和段、标记的点中都用同一份选定来源，
  // 不能让原作品的卡挡住（吸附）新预览的标记。
  const previewTimeline = useMemo(() => state.reviewSource === "preview" && emptyPreview && state.analysisPreview
    ? buildFormationTimeline(state.analysisPreview.formations, state.analysisPreview.segments, videoDuration, resolveRemovedSpans(state.analysisPreview))
    : null, [state.reviewSource, emptyPreview, state.analysisPreview, videoDuration]);
  const sequence = useMemo(
    // 只列队形。队形之间的换位不单独成卡（用户反馈：23–24 秒那种一两秒的过渡卡是多余的）；
    // 换位在「同步播放」里看。
    () => buildReviewSequence(formations, [], timeline),
    [formations, timeline],
  );
  const duration = timelineDuration(timeline, videoDuration);
  // 识别出来、还没点「正确」的队形。
  const pendingWork = pendingReviewWork(formations, transitions);
  const pendingCount = pendingWork.formations;
  // 这一趟里见过待确认的东西：全部点完以后标题说「待确认的都看完了」；本来就没有待确认的作品不这么说。
  // 不说「都确认好了」：识别有把握、没列进待确认的队形没有人看过（盲审第十轮 4.2）。
  if (pendingWork.cards > 0) sawPending.current = true;
  /** 没有要确认的了，而且有编排谱可看：主按钮换成出口，不再是灰着的「最后一个」（2026-12-23 走查：全部检查完没有去处）。 */
  const allChecked = previewAnalysis === null && hasPlayableVideo && Boolean(onOpenSync) && formations.length > 0 && pendingWork.cards === 0;
  const preferredItemId = formations.find((formation) => formation.needsReview === true)?.formationId ??
    sequence[0]?.id ?? null;
  // 还没选过（第一次渲染）时先显示会被选中的那个，免得闪一下「没有队形」。
  const selectedItem = sequence.find((item) => item.id === selectedItemId) ??
    sequence.find((item) => item.id === preferredItemId) ?? sequence[0] ?? null;
  const selectedFormation = formationForItem(selectedItem);
  const reference = useDancerReference(identityAnalysis, hasPlayableVideo ? state.videoInfo?.uri : null, selectedFormation);
  const selectedBlock = selectedFormation ? timeline.find((block) => block.formationId === selectedFormation.formationId) : undefined;
  // 那句「N 号…站位可能偏 / 被挡住」点到的人，队形图上也画橙色虚线圈，和「前后位置没把握」的人同一个记号。
  const stageFormations = useMemo(() => formations.map(withPositionDoubts), [formations]);
  /** 选中队形存着的那一份（不随「原始站位」开关换站位）。 */
  const selectedStored = selectedFormation
    ? storedFormations.find((formation) => formation.formationId === selectedFormation.formationId) ?? null : null;
  const selectedIndex = selectedItem ? sequence.indexOf(selectedItem) : -1;
  // 走到选中队形的那段过渡（仍待确认时）：不单独成卡，在这个队形上一并确认。
  const inboundTransition = selectedFormation
    ? transitions.find((transition) =>
        transition.toFormationId === selectedFormation.formationId && transition.needsReview) ?? null
    : null;
  const inboundFrom = inboundTransition ? formations.find((formation) => formation.formationId === inboundTransition.fromFormationId) : undefined;
  const inboundFromName = inboundFrom ? displayFormationNameIn(inboundFrom, formations) : "";
  /**
   * 去「跟视频看」之前停着的那个待确认的队形：回来时回到它身上。视频在那边被播到了别处，这期间页面不跟着走。
   * 以前回来落在视频停着的那个队形上：从「7/7 过渡待确认」去看一遍，回来是「6/7 已确认」，要再点一下才能确认（盲审第五轮 4.8）。
   * 停着的是已确认的队形时不记：回来照旧跟着视频，在那边看到哪儿这边就是哪儿。
   */
  const returnToItemId = useRef<string | null>(null);
  const sequenceRef = useRef(sequence);
  sequenceRef.current = sequence;
  const openSync = (tab: "sync" | "overview") => {
    const stayingOn = selectedItem && selectedFormation && isPending(selectedFormation) ? selectedItem.id : null;
    onOpenSync?.(tab, { beforeOpen: () => { returnToItemId.current = stayingOn; } });
  };
  const watchInboundTransition = () => {
    if (!inboundTransition || !onOpenSync) return;
    // 从这段过渡开始的那一刻看起；回来时还停在这张卡上，看完点「过渡正确」。
    const { startTime } = inboundTransition;
    onOpenSync("sync", { beforeOpen: () => {
      returnToItemId.current = selectedItem?.id ?? null;
      editorDispatch({ type: "SET_CURRENT_TIME", payload: startTime });
    } });
  };
  const pendingInbound = useMemo(() => new Set(
    transitions.filter((transition) => transition.needsReview).map((transition) => transition.toFormationId),
  ), [transitions]);

  const selectItem = useCallback((item: ReviewSequenceItem) => {
    setShapeMark((mark) => (mark.activeId || mark.promoted ? { activeId: null, promoted: null } : mark));
    setSelectedItemId(item.id);
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: item.time });
  }, [editorDispatch]);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const hasSelection = useRef(false);
  hasSelection.current = selectedItemId !== null;
  // 从「跟视频看」返回：回到走之前停着的那个待确认的队形，视频也拨回它的时刻。
  // 在那边点的是「检查编号 / 去检查」：打开视频此刻的那个队形，视频不动。
  useFocusEffect(useCallback(() => {
    const id = returnToItemId.current;
    returnToItemId.current = null;
    // 还没选过任何队形时不在这里取：下面第一次选队形的那一步会用它（两处都选的话，后跑的那个会把视频拨走）。
    if (hasSelection.current && takeReviewAtPlayhead() && editorNow.current.currentTime > 0.05) {
      const here = blockAtTime(timelineRef.current, editorNow.current.currentTime);
      if (here) { setSelectedItemId(here.formationId); return; }
    }
    const item = id !== null ? sequenceRef.current.find((entry) => entry.id === id) : undefined;
    if (item) selectItem(item);
  }, [selectItem]));

  /** 上一次确实停在的那个队形、它的时刻和当时的队形顺序；它不在了时用来决定停到哪。 */
  const lastSelected = useRef<{ id: string; time: number; ids: string[] } | null>(null);
  /**
   * 换一份结果看：停在同一刻、同一个队形上，只换站位（见 landingAtTime）。在点的这一下里就定好，不等换完再挑，
   * 不然中间会闪一帧别的队形。
   */
  const switchSource = (source: "current" | "preview") => {
    if (source === state.reviewSource) return;
    // 新的那份一个队形都没有时，这一页画的仍是现在的队形：按画出来的那份挑，不然视频会跳到第一个待确认的。
    const preview = source === "preview" && !emptyPreview ? state.analysisPreview : null;
    const shown = preview ? preview.formations : state.choreography.formations;
    const segments = (preview ?? state.autoAnalysis)?.segments;
    const now = editorNow.current.currentTime;
    const landing = landingAtTime(buildFormationTimeline(shown, segments, videoDuration), now);
    editorDispatch({ type: "SET_PLAYING", payload: false });
    if (landing && landing.time !== now) editorDispatch({ type: "SET_CURRENT_TIME", payload: landing.time });
    setSelectedItemId(landing?.formationId ?? null);
    onSelectReviewSource?.(source);
  };

  /** 停着的队形被删掉后落到了哪个：撤销把它放回来时，只要人还停在落点上，就回到它身上。 */
  const removedSelection = useRef<{ id: string; landedOn: string } | null>(null);
  useEffect(() => {
    if (sequence.length === 0) return;
    const current = selectedItemId ? sequence.find((item) => item.id === selectedItemId) : undefined;
    if (current) {
      const removed = removedSelection.current;
      removedSelection.current = null;
      if (removed && removed.landedOn === current.id) {
        const restored = sequence.find((item) => item.id === removed.id);
        // 撤销把刚删的队形放回来了：回到它身上，标题、视频时刻、队形图一起回去。
        if (restored) { selectItem(restored); return; }
        removedSelection.current = removed;
      }
      lastSelected.current = { id: current.id, time: current.time, ids: sequence.map((item) => item.id) };
      return;
    }
    // 盖在别的页下面、还没选过：先不选（画面上显示的已经是会被选中的那个），等露出来再选、再拨时间。
    if (inBackground && selectedItemId === null) return;
    // 停着的队形不在了：只是它被删掉，就停到补上它位置的那个；整份识别结果换了，就停到时间上最近的那个。
    // 都不跳回开头。只有还没选过任何队形时，才从第一个待确认的开始。
    const from = selectedItemId !== null ? lastSelected.current : null;
    // 改队形页盖在上面时，视频归它管：那边撤销「添加」、删队形，自己会把视频放好，这里只跟着显示它开着的那个。
    // 以前这里又把视频拨到补位的下一个队形，再点「添加」就加错了地方（盲审第十轮 1.3 / 4.9）。
    const edited = !isFocused && from?.ids.includes(state.selectedFormationId ?? "") ? sequence.find((item) => item.id === state.selectedFormationId) : undefined;
    if (edited) { setSelectedItemId(edited.id); return; }
    // 在盖着这一页的编排谱里点了「检查编号」：那边停在哪一刻，这里就打开哪个队形，视频不动（盲审第七轮 2.14：停在 0:44 点过来，
    // 打开的是 0:10 的队形）。视频还在开头没动过，就照旧从第一个待确认的开始。
    if (from === null && takeReviewAtPlayhead() && editorNow.current.currentTime > 0.05) {
      const here = blockAtTime(timeline, editorNow.current.currentTime);
      if (here) { setSelectedItemId(here.formationId); return; }
    }
    const initialItem = from !== null
      ? landingAfterRemoval(sequence, from)
      : sequence.find((item) => item.id === preferredItemId) ?? sequence[0];
    removedSelection.current = from !== null ? { id: from.id, landedOn: initialItem.id } : null;
    selectItem(initialItem);
  }, [inBackground, preferredItemId, selectItem, selectedItemId, sequence]);

  // 从编辑页回来：编辑页里最后停在哪个队形，这里就显示哪个。没有视频的项目没有播放头带着队形图走，
  // 以前回来后时间条停在刚编辑的队形上，标题和队形图却还是进编辑页之前的那个。
  const editedFormationId = state.selectedFormationId;
  const followedEdit = useRef(editedFormationId);
  useEffect(() => {
    // 第一次挂载只记下、不跟：这时的「选中队形」是打开项目时默认的第一个，不是用户刚在编辑页改的那个。
    // 以前挂载时也跟，结果页面停在队形 1、视频却已经拨到第一个待确认的队形（2026-12-23 走查）。
    if (followedEdit.current === editedFormationId) return;
    followedEdit.current = editedFormationId;
    // 这一页正在眼前时「选中队形」变了，不是人在编辑页换的：点「换成新的」会把它放回第一个队形。跟过去的话，
    // 视频停在 0:08，标题和队形图却是队形 1（盲审第七轮 3.6 / 4.5 / 4.6）。
    if (isFocused) return;
    // 在那边进了编辑页、换了队形：用户自己换了地方，回来不再拉回走之前的那个。
    returnToItemId.current = null;
    if (!editedFormationId) return;
    // 这一页停着的队形刚被删掉时，作品里的「选中队形」也会跟着换一个（换成最后一个）。那不是用户在编辑页换的，不跟：
    // 以前跟了，标题和队形图跳到最后一个队形，视频却停在别的时刻（2026-12-24 盲审第四轮 3.1）。停到哪由上面那一段定。
    if (selectedItemId !== null && !sequence.some((item) => item.id === selectedItemId)) return;
    setSelectedItemId((current) =>
      current !== null && current !== editedFormationId && sequence.some((item) => item.id === editedFormationId)
        ? editedFormationId : current);
    // 只在编辑页换了队形时跟一次；复核页自己翻页不受影响。
  }, [editedFormationId]);

  // 视频播放或被拖到另一个队形的时段：队形图跟过去，不暂停、不改时间。
  const followPlayhead = useCallback((formationId: string) => {
    // 人在「跟视频看」那一页：这边先不跟，回来时回到走之前的队形。
    if (returnToItemId.current !== null) return;
    setSelectedItemId((current) => current === null ? current : formationId);
  }, []);

  const reviewLabelSource: ReviewLabelSource | null = useMemo(
    () => state.videoStatus === "loaded" && selectedFormation && displayedAnalysis
      ? {
          frames: reviewIdentityFrames(displayedAnalysis,[selectedFormation]),
          dancers: selectedFormation.dancers,
          sampleFps: displayedAnalysis.sampleFps,
        }
      : null,
    [state.videoStatus, selectedFormation, displayedAnalysis],
  );

  const isPending = (formation: Formation) => formation.needsReview === true ||
    pendingInbound.has(formation.formationId);
  // 编号没把握的人：只在还待确认的队形上提示（已确认的说明用户看过了）。
  const doubts = useMemo(() => identityDoubts(identityAnalysis), [identityAnalysis]);
  const recognisedDoubtful = selectedFormation && isPending(selectedFormation) ? doubts.get(selectedFormation.formationId) ?? NOBODY : NOBODY;
  // 没把握的人在哪一刻挤到一起过（修串号第 2 步）：改错条写原因，时刻可点。
  const recognisedDoubtEvents = useMemo(() => selectedFormation && recognisedDoubtful.length > 0
    ? identityDoubtEvents(identityAnalysis, selectedFormation.formationId) : [],
  [identityAnalysis, selectedFormation, recognisedDoubtful.length]);
  // 这些提示只对眼下这个队形里还在的人说；「几号是谁」的小图只列这支舞里还有的人（盲审第六轮 3.3：去掉的人还在小图和提示里）。
  // 卡上可能只恢复了待核编号，原帧没补号，分享文件也可能没有逐帧记录。
  const unknownCount = selectedFormation ? unidentifiedCountOf(selectedFormation) : 0;
  const pendingNumbers = useMemo(() => selectedFormation?.needsReview && unknownCount > 0
    ? selectedFormation.dancers.filter(d => !d.unidentified && d.trackingState !== "lost" &&
      d.identityConfidence !== undefined && d.identityConfidence > 0 && d.identityConfidence < 1 &&
      selectedFormation.reviewReasons?.some(r => r.kind === "identity" && r.dancerIds.includes(d.id))).map(d => d.id).sort((a,b) => a-b)
    : NOBODY, [selectedFormation, unknownCount]);
  const { doubtful, events: doubtEvents } = useMemo(() => {
    const present = selectedFormation?.dancers.filter(d => !d.unidentified).map(d => d.id) ?? [];
    const ids = [...new Set([...recognisedDoubtful, ...pendingNumbers])].sort((a,b) => a-b);
    const here = doubtsAmong(present, ids, recognisedDoubtEvents);
    // 去掉离场者和问号后，只剩一人或已没有待核编号的组不能解释这张卡的疑点。
    return { doubtful: here.doubtful, events: here.events.filter(e =>
      e.dancers.length >= 2 && e.dancers.some(id => here.doubtful.includes(id))) };
  }, [selectedFormation, recognisedDoubtful, recognisedDoubtEvents, pendingNumbers]);
  const roster = useMemo(() => identityAnalysis ? dancersInDance(identityAnalysis, storedFormations) : [], [identityAnalysis, storedFormations]);

  /** 选中队形之后（转一圈）第一个还待确认的队形；没有就是 null。 */
  const nextPendingItem = (): ReviewSequenceItem | null => {
    for (let offset = 1; offset < sequence.length; offset += 1) {
      const item = sequence[(Math.max(0, selectedIndex) + offset) % sequence.length];
      if (item.type === "formation" && isPending(item.formation)) return item;
    }
    return null;
  };

  // 点名上限按人数：9 人以上 12 次，否则 8 次（主人 2026-12-19「放宽到12次」）。
  const maxNamings = maxNamingsFor(identityAnalysis?.expectedPeople ?? 0);
  const namingFull = (identityAnalysis?.identity?.clicks?.length ?? 0) >= maxNamings;
  const unidentifiedContext: UnidentifiedContext = !hasPlayableVideo ? "no-video" : namingFull ? "limit" : "review";
  const unidentifiedHint = !hasPlayableVideo && pendingNumbers.length > 0
    ? tx("{0}的编号待确认，另有 {1} 人没认出来。重选原视频后可补点名。", callDancers(pendingNumbers, names), unknownCount)
    : selectedFormation && describeUnidentified(selectedFormation, unidentifiedContext, maxNamings);
  /** 点舞台上的"?"：跳到这张卡的时刻，走现有的「此处补点名」（cards-snap 设计稿第三、六节）。 */
  const pressUnidentified = async (formation: Formation) => {
    const say = (text: string) => setUnknownNote({ formationId: formation.formationId, text });
    if (!hasPlayableVideo) { say(tx("重新选原视频后可以补点名。")); return; }
    if (!onAddNamingAt) { say(tx("这个结果不能补点名，可以重新识别后再补。")); return; }
    if (repairing) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: formation.videoTime });
    // 改错条上还留着的「已对调……撤销」收起来：补完以后，那个「撤销」撤的就是这次补点名了。
    handledCount.current += 1;
    say(tx("把这一刻台上的人都点一遍，前后的\"?\"会一起补上。"));
    const text = describeAddNaming(formation.videoTime, await onAddNamingAt(formation.videoTime), maxNamings);
    if (text) say(text); else setUnknownNote(null);
  };

  const confirmCurrentFormation = () => {
    if (!hasPlayableVideo) return;
    if (selectedItem?.type === "transition") {
      if (selectedItem.transition.needsReview) onConfirmTransitionReview(selectedItem.transition.transitionId);
      return;
    }
    if (!selectedFormation || !selectedItem) return;
    // 手指连点两下时，第二下会落在刚自动跳过来、还没看过的队形上：这一下不算（2026-12-23 走查）。
    if (Date.now() < confirmLockUntil.current) return;
    let steps = 0;
    // 队形本身不用确认、只剩过渡待确认时，只处理过渡，说的也只是过渡：没人点过「正确」的队形不写「已确认」（盲审第十轮 4.2）。
    const transitionOnly = !selectedFormation.needsReview && inboundTransition !== null;
    if (!transitionOnly) {
      onConfirmFormationReview(selectedFormation.formationId);
      steps += 1;
    }
    if (inboundTransition) {
      onConfirmTransitionReview(inboundTransition.transitionId);
      steps += 1;
    }
    setHeldAtEnd(null);
    handledCount.current += 1;
    // 少点一下：确认完直接去下一个待确认的队形。
    const next = nextPendingItem();
    setJustConfirmed({
      itemId: selectedItem.id, landedItemId: next?.id ?? selectedItem.id, name: displayFormationNameIn(selectedFormation, formations),
      transitionOnly, steps, projectId: state.projectId, sourceRevision: state.sourceRevision, reviewSource: state.reviewSource,
      revision: state.revision + steps, depth: state.formationEditHistoryPast.length + steps,
    });
    if (next) {
      confirmLockUntil.current = Date.now() + CONFIRM_SETTLE_MS;
      hapticSelect();
      selectItem(next);
    } else {
      // 最后一个确认完，同一位置换成「从头看」：连点的第二下也不算，免得没看见结果就被带走。
      confirmLockUntil.current = Date.now() + CONFIRM_SETTLE_MS;
      hapticSuccess();
    }
  };
  /** 待确认的都看完了：去编排谱从头跟视频看一遍。上面的「跟视频看」小按钮仍然从视频此刻看。 */
  const watchFromStart = () => {
    if (!onOpenSync || Date.now() < confirmLockUntil.current) return;
    onOpenSync("sync", { play: true, beforeOpen: () => editorDispatch({ type: "SET_CURRENT_TIME", payload: 0 }) });
  };

  // 这句话不计时消失（不用赶着看），留到用户做下一件事：再改了别的、或者自己换到别的队形，就不再提。
  // 撤销后再手摆，历史的长度可以与刚确认时相同。只有同一份结果的同一次修改可以从这里撤回。
  const confirmedNote = justConfirmed && selectedItemId === justConfirmed.landedItemId &&
    state.projectId === justConfirmed.projectId && state.sourceRevision === justConfirmed.sourceRevision &&
    state.reviewSource === justConfirmed.reviewSource && state.revision === justConfirmed.revision &&
    state.formationEditHistoryPast.length === justConfirmed.depth ? justConfirmed : null;
  const undoableConfirm = useRef<JustConfirmed | null>(null);
  undoableConfirm.current = confirmedNote;
  useEffect(() => {
    if (justConfirmed && !confirmedNote) setJustConfirmed(null);
  }, [justConfirmed, confirmedNote]);
  // 「播完了，停在这儿」只属于停下的那一回：换了队形、或者已经确认了，就不再留着。
  useEffect(() => { setHeldAtEnd(null); }, [selectedItemId]);
  const undoConfirm = () => {
    if (!confirmedNote || undoableConfirm.current !== confirmedNote) return;
    undoableConfirm.current = null;
    for (let step = 0; step < confirmedNote.steps; step += 1) dispatch({ type: "UNDO_FORMATION_EDIT" });
    // 原路回去：回到刚才那个队形，视频也拨回它的时刻。
    const item = sequence.find((entry) => entry.id === confirmedNote.itemId);
    if (item) selectItem(item);
    confirmLockUntil.current = 0;
    setJustConfirmed(null);
  };

  const stepFormation = (direction: -1 | 1) => {
    const target = sequence[Math.max(0, selectedIndex) + direction];
    if (target) selectItem(target);
  };

  const handleAreaLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // 「此处补点名」盖在上面时这一页先藏起来，量到的是 0：不算。以前照 0 重排，手机上改错条整个重建，
    // 补完回来「已按补点重新认人」那句没了，只剩一个不知道撤什么的「撤销」（第九轮网页预览里看到的）。
    if (!(width > 0) || !(height > 0)) return;
    setArea((current) => current.width === width && current.height === height ? current : { width, height });
  };
  const videoAspect = state.videoInfo?.width && state.videoInfo?.height
    ? state.videoInfo.width / state.videoInfo.height : 16 / 9;
  // 按复核区实际量到的大小判断（不是整个窗口）：分屏、旋转后跟着变。
  const { sideBySide } = workspaceLayout(area.width, area.height);
  const contentWidth = Math.min(area.width, sideBySide ? WIDE_MAX_WIDTH : 960);
  const mediaWidth = sideBySide
    ? (contentWidth - STUDIO_SPACE.xs) * SPLIT_MEDIA_FLEX / (SPLIT_MEDIA_FLEX + SPLIT_STAGE_FLEX)
    : contentWidth;
  const stageWidth = sideBySide ? contentWidth - STUDIO_SPACE.xs - mediaWidth : contentWidth;
  // 手工 / 示例项目从来没有视频：不留空的视频框，不提「重新关联」「人物身份」，那些都不是它的事。
  const noVideoProject = isManualProject(state);
  /** 视频画面铺满这一栏的宽度、又不超过页面该占的那一份时的高度。上下排时站位图不够大，还要再让一些，见下面的 videoHeight。 */
  const videoMax = noVideoProject ? 0 : !hasPlayableVideo && state.videoStatus !== "loading" ? VIDEO_PLACEHOLDER_HEIGHT
    : mediaWidth > 0 && area.height > 0
      ? Math.round(Math.min(mediaWidth / videoAspect, area.height * (sideBySide ? SPLIT_VIDEO_HEIGHT_SHARE : VIDEO_HEIGHT_SHARE)))
      : 0;
  const short = area.height > 0 && area.height < (sideBySide ? SPLIT_MIN_ONE_SCREEN_HEIGHT : MIN_ONE_SCREEN_HEIGHT);
  // 手机上有视频：一屏里留给队形图的地方不够看清，改成可滚。
  const crowded = !sideBySide && hasPlayableVideo && area.height > 0 && area.height - videoMax < STACK_REST_MIN;
  // 手机（窄的上下排）：视频、队形图、操作要同时看得到，别的让路。整页可滚、操作固定在底部，队形图给固定边长。
  const phone = !sideBySide && area.width > 0 && area.width < 600;
  const showCorrection = Boolean(identityAnalysis && hasPlayableVideo);
  /** 队形图和编号小图左右并排。 */
  const besideStage = phone && showCorrection;
  // 手机上重算完，底部那一条从「正在算」换回「正确」一排：同样先不接。平板上那一排一直没换过，照常接。
  const dockWasBusy = useRef(false);
  if (dockWasBusy.current && !busyText) dockLockUntil.current = Date.now() + CONFIRM_SETTLE_MS;
  dockWasBusy.current = besideStage && Boolean(busyText);
  const hasSourceControls = Boolean((state.analysisPreview && onSelectReviewSource) || canApplyAnalysis);
  /** 「上次识别未完成」。手机上已经有「现在的 / 新识别的」一排时不再加一排：两排都放，站位图的前排就在底栏后面（盲审第十轮 3.3）。 */
  const showBanner = Boolean(analysisError) && !(phone && hasSourceControls);
  /** 并排那一行的宽度：队形图占一个方，剩下的全给小图那一栏，起了名字的写得下。 */
  const besideWidth = contentWidth - STUDIO_SPACE.sm * 2 - STUDIO_SPACE.xs;
  const phoneHeights = phoneReviewHeights({
    height: area.height, videoMax,
    stageMax: besideStage ? besideWidth - (names.size > 0 ? BESIDE_NAMED_WIDTH : BESIDE_PEOPLE_WIDTH) : contentWidth - STUDIO_SPACE.sm * 2,
    extraRows: hasSourceControls || showBanner ? PHONE_TOP_ROW : 0,
  });
  const videoHeight = phone ? phoneHeights.video : sideBySide || crowded ? videoMax : tabletReviewVideoHeight(area.height, videoMax);
  const tight = short || crowded || phone;
  // 可滚时队形图的高度：手机上跟着屏宽走（图是方的，两边各有一个翻页箭头），不再被上面的东西挤小。
  const tightStageHeight = sideBySide ? TIGHT_STAGE_HEIGHT
    : Math.max(short && !crowded ? TIGHT_STAGE_HEIGHT : READABLE_STAGE_MIN, Math.min(READABLE_STAGE_MAX, contentWidth - 100));
  // 上下排又要滚的时候，操作按钮不跟着滚走：固定在底部，随时点得到。
  const pinActions = tight && !sideBySide;
  /** 手机和竖着的 iPad 上下排（原样）；横屏大屏把视频这一组和队形这一组左右并排。
   *  两种排法用同一套节点，只换方向：旋转、分屏、折叠屏开合时视频播放器不重建。 */
  const splitColumns = (media: ReactNode, stage: ReactNode) => (
    <View testID={sideBySide ? "review-side-by-side" : undefined}
      style={[styles.split, sideBySide && styles.splitRow, tight && styles.columnTight]}>
      <View style={sideBySide ? styles.splitMedia : styles.stackMedia}>{media}</View>
      <View style={[sideBySide ? styles.splitStage : styles.stackStage, !sideBySide && tight && styles.columnTight]}>{stage}</View>
    </View>
  );

  const title = state.reviewSource === "preview" && emptyPreview ? tx("未生成可用队形")
    : formations.length === 0 ? tx("还没有队形")
    : previewAnalysis
    // 新识别的结果也只报一个数：要点几下。以前标题下面另有一行把所有过渡再数一遍，
    // 「5 个队形、1 段过渡」下面写「6 段过渡」，两行对不上（2026-12-24 盲审第三轮 2.3、4.4）。
    ? pendingCount > 0 && pendingWork.transitionsAlone > 0
      ? tx("新识别的结果 · 还有 {0} 个队形、{1} 段过渡待确认", pendingCount, pendingWork.transitionsAlone)
      : pendingCount > 0
      ? tx("新识别的结果 · 还有 {0} 个队形待确认", pendingCount)
      : pendingWork.transitionsAlone > 0
      ? tx("新识别的结果 · 还有 {0} 段过渡待确认", pendingWork.transitionsAlone)
      : tx("新识别的结果")
    // 只剩过渡待确认的卡一开始就一起报，不等队形都确认完了再冒出来。
    : pendingCount > 0 && pendingWork.transitionsAlone > 0
    ? tx("{0} 个队形、{1} 段过渡需要你确认", pendingCount, pendingWork.transitionsAlone)
    : pendingCount > 0
    ? tx("{0} 个队形需要你确认", pendingCount)
    : pendingWork.transitionsAlone > 0 ? tx("{0} 段过渡需要你确认", pendingWork.transitionsAlone)
    : allChecked && sawPending.current ? tx("待确认的都看完了")
    : tx("队形已经准备好");
  const subtitle = state.reviewSource === "preview" && emptyPreview
    ? tx("没有找到大家同时站定 1.5 秒以上的片段，可以手动添加队形。原始记录和现有作品都已保留。")
    : previewAnalysis
    ? state.choreography.formations.length > 0
      ? tx("原来的队形还没动，满意再换。")
      : tx("对着视频看下面的队形，没问题就点「换成新的」。")
    // 两份之间来回比较时，这一份也写一行：少一行的话标题下面整页上移，两边对不齐（盲审第七轮 4.9）。
    : state.analysisPreview && !emptyPreview && onSelectReviewSource ? tx("作品里现在用的是这一份。")
    : hasPlayableVideo || noVideoProject ? null : tx("可以浏览和编辑队形；检查编号需要原视频。");

  const coverageInfo = coverage ? {
    headline: identityRun
      ? tx("编号覆盖：{0}", describeIdentityCoverage(coverage).headline)
      : tx("跟踪覆盖：{0}/{1} 帧", coverage.usableFrameCount, coverage.totalFrameCount),
    detail: (identityRun
      ? tx("{0}编号是推断的，仍需对照视频检查是否串人。", describeIdentityCoverage(coverage).detail)
      : coverage.firstRejectedTime !== undefined
      ? tx("从 {0} 秒起存在未跟住的片段；这些片段没有生成队形，跟丢的人不会自动接回。原始记录已保留，可导出项目排查。", coverage.firstRejectedTime.toFixed(1))
      : tx("所选舞者在抽样帧中都有跟踪结果，仍需对照视频检查是否串人。")) +
      (positionNote ? ` ${positionNote}` : ""),
  } : null;

  /** 存好以后停到那个队形上（不动视频）：存了什么一眼看得见，计数「4/30」也跟着变。 */
  const showSaved = useCallback((formationId: string) => setSelectedItemId(formationId), []);
  // 一个队形都没切出来时也能「存此刻」（设计稿 R-03、审查 C-11）：识别帧还在预览里。
  // 只在看的是预览页签时才算（审查 D-01：切到「当前队形」时不能拿空预览去存此刻）。
  const inEmptyPreview = state.reviewSource === "preview" && emptyPreview;
  const snapshotSource = displayedAnalysis ?? (inEmptyPreview ? state.analysisPreview : null);
  const canSnapshot = Boolean(snapshotSource?.identity && hasPlayableVideo && onSnapshotFormation);
  /** 视频停在这一刻时，存下来会换掉哪个队形；不属于任何队形（存成新的）是 null。和真正存的时候用的是同一条规则（planMomentSave）。 */
  const momentOwner = (time: number) => snapshotSource && !inEmptyPreview
    ? formationOwningMoment(storedFormations, snapshotSource.segments, time, FORMATION_MIN_GAP, snapshotSource) : null;
  const momentOwnerName = (time: number) => {
    const owner = momentOwner(time);
    return owner && displayFormationNameIn(owner, formations);
  };
  const editSelected = selectedFormation
    ? onEditFormation
      ? () => onEditFormation(selectedFormation.formationId)
      : previewAnalysis === null ? () => onOpenFormation(selectedFormation.formationId) : undefined
    : undefined;

  // 手工 / 示例作品：这一页的舞台是静止的，看队形怎么换要去编排谱。主按钮就叫「播放队形」，
  // 不再是一个灰着的播放键加「下一个」（盲审三轮：以为手工作品不能播放）。
  const playsFormationsOnly = noVideoProject && Boolean(onOpenSync) && formations.length > 0 && previewAnalysis === null;
  const swapStart = correctableRun ? (time: number, a: number, b: number) => swapRangeAt(correctableRun, time, a, b, timeline).start : undefined;
  const swapEnd = correctableRun ? (time: number, a: number, b: number) => swapRangeAt(correctableRun, time, a, b, timeline).end : undefined;
  /**
   * 手机：对着小图选的人。选好两个，底部固定的一条从「正确」那一排换成两个对调按钮（同高，上面什么都不动）；正在算时写着在算什么。
   * 以前按钮排在队形图下面，正好在底栏后面，点完两个人看着像没反应（盲审第八轮 1.5）。滚上来也不行：视频会滚走，小图从手指下面跑开。
   */
  const lockDock = () => { dockLockUntil.current = Date.now() + CONFIRM_SETTLE_MS; };
  const unlessDockLocked = <Args extends unknown[]>(act: ((...args: Args) => void) | undefined) =>
    act && ((...args: Args) => { if (Date.now() >= dockLockUntil.current) act(...args); });
  const picks = besideStage && correctableRun && onSwapDancers ? pickedIds : NOBODY;
  const swapDockRow = !besideStage ? null : busyText ? (
    <View style={styles.decision}><View style={styles.dockBusy}>
      <Text testID="review-dock-busy" numberOfLines={2} accessibilityLiveRegion="polite" style={styles.dockBusyText}>{busyText}</Text>
    </View></View>
  ) : picks.length === 2 ? (
    <View style={styles.decision}>
      <SwapButtons a={picks[0]} b={picks[1]} names={names} startFor={swapStart} endFor={swapEnd}
        onSwap={(from, end) => { lockDock(); swapDock.current?.swap(from, end); }}
        onSwapHere={selectedFormation && onSwapDancersInFormation ? () => { lockDock(); swapDock.current?.swapHere(); } : undefined}
        onClear={() => { lockDock(); swapDock.current?.clear(); }} />
    </View>
  ) : null;
  // 撤完一次，同一个地方换成「再撤销一次」：连点的第二下不算，免得多撤了一次还没看见。
  const undoneAt = useRef(0);
  const undoOnce = () => {
    if (Date.now() < undoneAt.current + CONFIRM_SETTLE_MS) return;
    undoneAt.current = Date.now();
    swapDock.current?.undo();
  };
  const heldAt = heldAtEnd && heldAtEnd.formationId === selectedFormation?.formationId ? heldAtEnd.time : null;
  const situation: PlayheadSituation = { timeline, savesNew: (time) => canSnapshot && momentOwner(time) === null, heldAt, shownId: selectedFormation?.formationId };
  /** 改错条说的这句话，队形图上面是不是正写着。刚换的一句要等改错条告诉这一页（下一拍）才写得上去，也算写着，免得下面闪一下。 */
  const saidAbove = (text: string, now: PlayheadNow) => besideStage && !busyText && picks.length !== 1 &&
    (said?.text !== text || !givesWay(said.at, now, playheadSays(situation, now)));
  const say = !besideStage || busyText ? null
    : picks.length === 1 ? { text: tx("{0}和谁对调？再点一个人", callDancers([picks[0]], names)) }
    : said ? { text: said.text, at: said.at, undone: said.undone, onUndo: (said.canUndo || said.undone) && canUndoSwap ? undoOnce : undefined,
      onExtend: said.canExtend ? () => swapDock.current?.extend() : undefined } : null;
  // 舞台在预览标记时，底下的「正确 / 不对 / 编辑」对的是原来选中的另一张卡：先收起，只留标记条上的「加为队形 / ×」（D10t 审查 5）。
  const actions = activeHint ? null : swapDockRow ?? (
        <ReviewActions
          item={selectedItem}
          formation={selectedFormation}
          isPreview={previewAnalysis !== null}
          canReviewVideo={hasPlayableVideo}
          showVideoHint={!noVideoProject}
          confirmIncludesTransition={inboundTransition !== null}
          hasFormations={formations.length > 0}
          hasNext={selectedIndex >= 0 && selectedIndex < sequence.length - 1}
          onConfirm={unlessDockLocked(confirmCurrentFormation)!}
          onNext={unlessDockLocked(() => stepFormation(1))!}
          onWatch={unlessDockLocked(allChecked || playsFormationsOnly ? watchFromStart : undefined)}
          watchFormationsOnly={playsFormationsOnly}
          // 「不对」问的是识别结果（重认、换一个队形）；自己手摆的队形没有这回事。
          onReject={unlessDockLocked(!noVideoProject && onRejectFormation && selectedFormation
            ? () => onRejectFormation(selectedFormation.formationId) : undefined)}
          onEdit={unlessDockLocked(editSelected)}
          // 存好、替换好了才会叫回来：改错条上的「已撤销上一次修改」说的是更早的事，跟着收掉（盲审第十轮 3.5）。
          onSnapshot={unlessDockLocked(canSnapshot ? () => onSnapshotFormation?.((id) => { handledCount.current += 1; showSaved(id); }) : undefined)}
          momentOwnerName={momentOwnerName}
          onCreate={unlessDockLocked(canApplyAnalysis ? undefined : () => onCreateFormation(showSaved, selectedFormation ?? undefined))}
        />
  );

  /**
   * 「详情」用底部弹层：以前插在页面里，手机上把刚点的那个按钮推到底栏后面，横着的 iPad 上又盖住队形标题
   *（盲审第十轮 3.17 / 4.20）。弹层不动页面，点哪儿都能收，收起来还是刚才那一屏。
   */
  const detailsSheet = coverageInfo ? (
    <BottomSheet visible={detailsOpen} title={tx("识别详情")} onCancel={() => setDetailsOpen(false)}>
      <Text style={styles.detailsHeadline}>{coverageInfo.headline}</Text>
      <Text style={sheetStyles.body}>{coverageInfo.detail}</Text>
      <Button label={tx("知道了")} onPress={() => setDetailsOpen(false)} />
    </BottomSheet>
  ) : null;
  /** 看哪一份（现在的 / 新识别的）和「换成新的」：决定眼前是什么，一直放在最上面。 */
  const sourceControls = (
    <>
          {state.analysisPreview && onSelectReviewSource ? (
            <View accessibilityRole="tablist" style={styles.tabs}>
              {(["current", "preview"] as const).map((source) => (
                <PressableScale key={source} accessibilityRole="tab"
                  accessibilityLabel={source === "current" ? tx("现在的") : tx("新识别的")}
                  accessibilityState={{ selected: state.reviewSource === source }}
                  aria-selected={state.reviewSource === source}
                  style={state.reviewSource === source ? styles.tabSelected : styles.tab}
                  onPress={() => switchSource(source)}>
                  <Text style={state.reviewSource === source ? styles.selectedSourceText : styles.chipText}>{source === "current" ? tx("现在的") : tx("新识别的")}</Text>
                </PressableScale>
              ))}
            </View>
          ) : null}
          {canApplyAnalysis ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("换成新的")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
              style={({ pressed }) => [styles.chip, styles.chipFilled, pressed && styles.pressed]}
              onPress={onApplyAnalysis}>
              <Feather name="check" size={14} color={STUDIO_COLORS.onAccent} />
              <Text style={styles.chipFilledText}>{tx("换成新的")}</Text>
            </Pressable>
          ) : null}
    </>
  );
  /** 去别处、看说明的入口：手机上排在队形图下面，不占视频上方的地方。 */
  const links = (
    <>
          {onOpenSync && formations.length > 0 ? (
            <>
              {/* 没有视频的作品不提「跟视频看」：底部主按钮「播放队形」去的是同一页。识别过、视频没带过来的，和那一页的页签叫同一个名字。 */}
              {noVideoProject ? null : <Pressable accessibilityRole="button" accessibilityLabel={hasVideoSource ? tx("跟视频看") : tx("播放队形")}
                hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => openSync("sync")}>
                <Feather name="play-circle" size={14} color={STUDIO_COLORS.accent} />
                <Text style={styles.chipText}>{hasVideoSource ? tx("跟视频看") : tx("播放队形")}</Text>
              </Pressable>}
              <Pressable accessibilityRole="button" accessibilityLabel={tx("一览")}
                hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => openSync("overview")}>
                <Feather name="grid" size={14} color={STUDIO_COLORS.accent} />
                <Text style={styles.chipText}>{tx("一览")}</Text>
              </Pressable>
            </>
          ) : null}
          {onPrepareVideo ? (
            <Pressable accessibilityRole="button" accessibilityLabel={noVideoProject ? tx("导入视频来识别队形") : tx("视频与识别")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
              disabled={repairing} accessibilityState={{ disabled: repairing }}
              style={({ pressed }) => [styles.chip, repairing && styles.chipDisabled, pressed && styles.pressed]}
              onPress={repairing ? undefined : () => onPrepareVideo(selectedItem?.id)}>
              <Feather name="film" size={14} color={STUDIO_COLORS.accent} />
              <Text style={styles.chipText}>{noVideoProject ? tx("导入视频") : tx("视频与识别")}</Text>
            </Pressable>
          ) : null}
          {coverageInfo ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("识别详情")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => setDetailsOpen(true)}>
              <Feather name="info" size={14} color={STUDIO_COLORS.accent} />
              <Text style={styles.chipText}>{tx("详情")}</Text>
            </Pressable>
          ) : null}
    </>
  );
  /** 「几号是谁」对照条。手机上把队形图包在里面（左右并排），其余排法是视频下面的一条。 */
  const correctionBar = (beside?: ReactNode) => identityAnalysis ? (
    <IdentityCorrectionBar
      expectedPeople={identityAnalysis.expectedPeople}
      roster={roster}
      corrections={identityAnalysis.identity?.corrections}
      canSwapBackHere={!!selectedStored && canReverseScopedSwap(identityAnalysis, selectedStored, storedFormations)}
      swapsHere={selectedFormation ? identityAnalysis.identity?.scopedSwaps?.filter((swap) => swapCovers(swap, selectedFormation.videoTime)) : undefined}
      onSwap={onSwapDancers ?? (() => false)}
      onUndo={onUndoSwap}
      canUndo={canUndoSwap}
      reference={reference}
      lockedReason={correctableRun && onSwapDancers ? undefined : tx("现在不能对调编号。")}
      resetKey={`${state.reviewSource}:${selectedItemId ?? ""}:${handledCount.current}`}
      onSwapInFormation={selectedFormation && onSwapDancersInFormation
        ? (a, b) => onSwapDancersInFormation(selectedFormation.formationId, a, b) : undefined}
      presentHere={selectedFormation?.dancers.filter((dancer) => !dancer.unidentified).map((dancer) => dancer.id)}
      doubtful={doubtful}
      doubtEvents={doubtEvents}
      startFor={swapStart}
      endFor={swapEnd}
      onSeek={(time) => {
        editorDispatch({ type: "SET_PLAYING", payload: false });
        editorDispatch({ type: "SET_CURRENT_TIME", payload: time });
      }}
      onPick={setPickedIds}
      large={area.width >= 700}
      lastSwap={lastSwap}
      busyText={busyText}
      onAddNaming={onAddNamingAt ? async (time) => {
        const outcome = await onAddNamingAt(time);
        const text = describeAddNaming(time, outcome, maxNamings);
        return text ? { text, ...briefAddNaming(time, outcome, maxNamings), done: outcome.kind === "done" } : null;
      } : undefined}
      beside={beside}
      besideHeight={beside ? phoneHeights.stage : undefined}
      besidePeopleWidth={beside ? besideWidth - phoneHeights.stage : undefined}
      names={names}
      dock={beside ? swapDock : undefined}
      onSay={(line) => setSaid(line && { ...line, at: editorNow.current.currentTime })}
      saidAbove={saidAbove}
    />
  ) : null;
  // 标准队形 / 原始站位。手机上排在队形图下面（少用，不占视频和队形图之间的地方）；其余排法在标题行下面独立一行。
  // 这个队形没有原始站位（手工、旧项目）时不出；原始站位和标准站位一样（自由队形、形状待确认）时切了也没变化，也不出（审查建议 8）。
  // 站位是你改过的也不出：两边画的都是你改过的那一份（见 formationsForView）。
  // 用存着的队形来比：切到「原始站位」后眼前这份的站位已经换成原始的，拿它比永远「一样」，开关会自己消失、切不回来（2026-12-23 盲审）。
  const viewSwitch = selectedStored && rawDiffers(selectedStored) && !placedByHand.has(selectedStored.formationId) ? (
      <View style={styles.viewSwitch} accessibilityRole="radiogroup">
        {([false, true] as const).map((raw) => (
          <PressableScale key={raw ? "raw" : "standard"} accessibilityRole="radio" accessibilityState={{ selected: rawView === raw }}
            accessibilityLabel={raw ? tx("显示识别到的原始站位") : tx("显示标准队形")}
            style={[styles.viewSwitchItem, rawView === raw && styles.viewSwitchItemOn]} onPress={() => setRawView(raw)}>
            <Text style={[styles.viewSwitchText, rawView === raw && styles.viewSwitchTextOn]}>{raw ? tx("原始站位") : tx("标准队形")}</Text>
          </PressableScale>
        ))}
      </View>
  ) : null;
  /** 点中标记：视频已由时间条跳到它的代表时刻，这里记下选中的是哪条。 */
  const selectShapeHint = (hint: ShapeFormationHint) => {
    editorDispatch({ type: "SET_PLAYING", payload: false });
    setShapeMark({ activeId: hint.hintId, promoted: null });
  };
  /** 「加为队形」：升成一张待确认卡并选中它；预览里点的只改预览。 */
  const promoteActiveHint = () => {
    if (!activeHint) return;
    if (!hintAnalysis) return;
    const formationId = shapeCardIdFor(activeHint, [...hintFormations, ...hintAnalysis.formations]);
    dispatch({ type: "PROMOTE_SHAPE_HINT", payload: { hintId: activeHint.hintId },
      ...(state.reviewSource === "preview" ? { target: { source: "preview" as const, processedAt: hintAnalysis.processedAt } } : {}) });
    setShapeMark({ activeId: null,
      promoted: { hintId: activeHint.hintId, formationId, label: activeHint.label, depth: state.formationEditHistoryPast.length + 1 } });
    setSelectedItemId(formationId);
  };
  /** 撤销刚才的升卡：卡去掉，虚线标记回来并重新选中。 */
  const undoPromotion = () => {
    const promoted = shapeMark.promoted;
    if (!promoted || state.formationEditHistoryPast.length !== promoted.depth) return;
    dispatch({ type: "UNDO_FORMATION_EDIT" });
    setShapeMark({ activeId: promoted.hintId, promoted: null });
  };
  // 升卡以后又做过别的修改（撤销栈不再停在升卡这一步）：撤销按钮撤的已经不是这张卡了，不再显示。
  const promotedIndex = shapeMark.promoted && state.formationEditHistoryPast.length === shapeMark.promoted.depth
    ? sequence.findIndex((item) => item.id === shapeMark.promoted!.formationId) : -1;
  const shapeHintBar = activeHint ? (
    <View testID="review-shape-hint-bar" style={styles.confirmedNote} accessibilityLiveRegion="polite">
      <Text numberOfLines={1} style={styles.confirmedText}>
        {activeHint.missingDancerIds?.length
          ? tx("{0} 可能是队形 · {1}（{2} 人待核）", formatTimeRange(activeHint.startTime, activeHint.endTime), activeHint.label, activeHint.missingDancerIds.length)
          : tx("{0} 可能是队形 · {1}", formatTimeRange(activeHint.startTime, activeHint.endTime), activeHint.label)}
      </Text>
      <NoteAction label={tx("把这一段加为队形")} text={tx("加为队形")} onPress={promoteActiveHint} />
      <NoteAction label={tx("收起这条提示")} text="×" onPress={() => setShapeMark({ activeId: null, promoted: null })} />
    </View>
  ) : shapeMark.promoted && promotedIndex >= 0 ? (
    <View testID="review-shape-hint-promoted" style={styles.confirmedNote} accessibilityLiveRegion="polite">
      <Feather name="check" size={12} color={STUDIO_COLORS.success} style={styles.confirmedCheck} />
      <Text numberOfLines={1} style={styles.confirmedText}>{tx("已添加为队形 {0} · {1}", promotedIndex + 1, shapeMark.promoted.label)}</Text>
      <NoteAction label={tx("撤销刚才添加的队形")} text={tx("撤销")} onPress={undoPromotion} />
    </View>
  ) : null;
  // 选中标记时舞台先预览它的站位（含「?」匿名位），对着视频看要不要加。
  const hintStage = activeHint ? (
    // 开着镜像时和视频、正式卡同向：只翻显示，不改标记坐标（D10t 审查 8）。
    <View testID="review-shape-hint-stage" style={styles.hintStage}><MiniFormationStage dancers={mirrored ? mirrorDancers(activeHint.dancers) : activeHint.dancers} /></View>
  ) : null;
  const stageView = hintStage ?? (
    <FormationReviewSequence
      formations={stageFormations}
      transitions={NO_TRANSITION_CARDS}
      selectedItemId={selectedItemId}
      onSelect={selectItem}
      highlightIds={pickedIds}
      onPressUnidentified={pressUnidentified}
      hideArrows={phone}
      mirrored={mirrored}
    />
  );
  const captionTime = (
    // 一个队形是从几秒到几秒的一段（Winter 2026-12-25），各页都这么写；以前这里只写代表画面的那一刻。
    // 不缩、不折行：那一行放不下时让后面的「还剩几个」短一点（SE 英文折成「0:42–」「0:47」两行，盲审第十轮 5.5）。
    <Text testID="review-caption-time" numberOfLines={1} style={styles.captionTime}>
      {selectedBlock ? formatTimeRange(selectedBlock.start, selectedBlock.end) : formatTime(selectedItem?.time ?? 0)}
    </Text>
  );
  const captionState = noVideoProject || !selectedFormation ? null
    : isPending(selectedFormation) ? (
      // 只差走到它的那段过渡时写明白（盲审第三轮 3.12）。
      <View style={[styles.statePill, styles.statePending]}>
        <Text style={styles.statePendingText}>{selectedFormation.needsReview === true ? tx("待确认") : tx("过渡待确认")}</Text>
      </View>
    ) : selectedFormation.confirmed ? (
      <View style={[styles.statePill, styles.stateDone]}><Text style={styles.stateDoneText}>{tx("已确认")}</Text></View>
    ) : (
      // 没人点过「正确」的：识别有把握、没列进待确认，或者旧作品分不出来。不用绿色，也不说「已确认」：
      // 以前一律写「已确认」，接手的人以为都有人核对过（盲审第十轮 4.2）。
      <View style={[styles.statePill, styles.stateNeutral]}><Text style={styles.stateNeutralText}>{tx("不用确认")}</Text></View>
    );
  const captionName = selectedFormation ? (
    <Text testID="review-caption-name" numberOfLines={2} style={phone ? styles.captionNamePhone : styles.captionName}>
      {selectedIndex + 1}/{sequence.length} · {phone || (stageWidth > 0 && stageWidth < CAPTION_FULL_NAME_WIDTH)
        ? captionShortName(selectedFormation.name, selectedIndex + 1) : displayFormationName(selectedFormation.name, selectedIndex + 1)}
    </Text>
  ) : null;
  /** 手机上放不下标题那一行时（SE），还剩几个写在队形名下面，挨着「待确认 / 已确认」。还没有队形时标题就是这一页要说的话，照写。 */
  const phoneTitle = phoneHeights.titleRow || !selectedFormation;
  const phoneProgress = phoneTitle ? null : pendingCount + pendingWork.transitionsAlone > 0
    ? tx("还剩 {0} 个", pendingCount + pendingWork.transitionsAlone) : allChecked && sawPending.current ? tx("都看完了") : null;
  const body = (
      <View style={[styles.column, sideBySide && styles.columnWide, tight && styles.columnTight]}>
        {phone ? (
          // 手机：标题只留一行，小屏上连这一行也让给站位图；副标题不写，入口按钮排到队形图下面。
          <>
            {phoneTitle ? <Text numberOfLines={1} style={styles.phoneTitle}>{title}</Text> : null}
            {hasSourceControls ? <View style={styles.toolbarWrap}>{sourceControls}</View> : null}
          </>
        ) : (
          <>
        <View style={styles.heading}>
          <View style={styles.headingText}>
            <Text numberOfLines={1} style={styles.title}>{title}</Text>
            {subtitle ? <Text numberOfLines={2} style={[styles.subtitle, area.width >= 700 && styles.subtitleWide]}>{subtitle}</Text> : null}
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.toolbarScroll}
          contentContainerStyle={styles.toolbar}>
          {sourceControls}
          {links}
        </ScrollView>
          </>
        )}

        {showBanner ? (
          <View testID="review-analysis-error" accessibilityRole="alert" style={[styles.banner, phone && styles.bannerPhone]}>
            <View style={styles.bannerText}>
              <Text style={styles.bannerTitle}>{tx("上次识别未完成")}</Text>
              {/* 手机上只留一行，为什么没完成在「视频与识别」那一页写着：地方要留给站位图（盲审第十轮 3.3）。 */}
              {phone ? null : <Text numberOfLines={3} style={styles.bannerDetail}>
                {analysisError ?? tx("没有识别出可用的队形，现有队形已保留。")}
              </Text>}
            </View>
            {onRetryAnalysis && hasPlayableVideo ? (
              <Pressable accessibilityRole="button" accessibilityLabel={tx("重新识别")}
                hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={onRetryAnalysis}>
                <Text style={styles.chipText}>{tx("重新识别")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {splitColumns(<>
        {noVideoProject ? null : <View style={styles.videoCard}>
          <ReviewVideo
            labelSource={reviewLabelSource}
            onRelinkVideo={onRelinkVideo}
            height={videoHeight}
            highlightIds={pickedIds}
            mirrored={mirrored}
            timelineEnd={duration}
          />
        </View>}
        {!noVideoProject && !hasPlayableVideo && state.videoStatus !== "loading" ? (
          <View style={styles.noticeRow}>
            <Feather name="link-2" size={16} color={STUDIO_COLORS.warning} />
            <Text numberOfLines={2} style={styles.noticeText}>
              {/* 上面的视频框已经写了「需要重新关联」，这里只说关联以后能做什么，不再把同一句话写两遍。 */}
              {tx("重新选原视频后即可继续检查编号。")}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tx("重新选视频")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={onRelinkVideo}>
              <Text style={styles.chipText}>{tx("重新选")}</Text>
            </Pressable>
          </View>
        ) : null}

        {formations.length > 0 || (inEmptyPreview && hasPlayableVideo) ? (
          <View style={styles.padded}>
            <ReviewTransport
              timeline={previewTimeline ?? timeline}
              duration={duration}
              canPlay={hasPlayableVideo}
              timelineOnly={noVideoProject}
              onPlayheadFormation={hasPlayableVideo ? followPlayhead : undefined}
              holdFormationId={hasPlayableVideo && selectedFormation && isPending(selectedFormation) ? selectedFormation.formationId : null}
              onHeldAtEnd={(formationId, time) => setHeldAtEnd({ formationId, time })}
              onStep={stepFormation}
              pendingMoves={formationsWithPendingMove(formations, transitions)}
              shapeHints={shapeHints}
              activeHintId={shapeMark.activeId}
              onSelectShapeHint={selectShapeHint}
            />
          </View>
        ) : null}

        {showCorrection && !besideStage ? <View style={styles.padded}>{correctionBar()}</View> : null}
        </>, <>
        <View style={[styles.stageArea, phone ? styles.stageAreaPhone : tight && styles.stageAreaTight, !phone && tight && { height: tightStageHeight }]}>
          {selectedFormation ? (
            <View style={styles.caption}>
              {/* 手机上翻页箭头在这一行两头，队形图两边不再各占 52 点。 */}
              {phone ? (
                <IconButton icon="chevron-left" variant="raised" accessibilityLabel={tx("上一个队形或过渡")}
                  disabled={selectedIndex <= 0} onPress={() => stepFormation(-1)} />
              ) : null}
              {/* 手机上名字自己占一行，时间和状态在它下面：两行加起来仍在箭头按钮的高度以内，队形图不往下挪。 */}
              {phone ? (
                <View style={styles.captionStack}>{captionName}
                  <View style={styles.captionMeta}>
                    {captionTime}{captionState}
                    {phoneProgress ? <Text testID="review-progress" numberOfLines={1} style={styles.captionProgress}>{phoneProgress}</Text> : null}
                  </View>
                </View>
              ) : <>{captionName}{captionTime}{captionState}</>}
              {phone ? (
                <IconButton icon="chevron-right" variant="raised" accessibilityLabel={tx("下一个队形或过渡")}
                  disabled={selectedIndex >= sequence.length - 1} onPress={() => stepFormation(1)} />
              ) : null}
            </View>
          ) : null}
          {phone ? null : viewSwitch}
          {hasPlayableVideo && (formations.length > 0 || shapeHintBar) ? (shapeHintBar ?? <PlayheadNote situation={situation} confirmed={confirmedNote} onUndoConfirm={undoConfirm} say={say} />) : null}
          {/* 为什么待确认（被挡住、蹲下弯腰）：一行，确认后不再显示（设计稿 R-01、R-02）。 */}
          {/* 有"?"位的卡（cards-snap 设计稿第六节）：这句排在其它待确认原因前面；不待确认的卡上"?"也照样能点。 */}
          {unidentifiedHint ? (
            <Text numberOfLines={2} style={styles.reviewReason}>{unidentifiedHint}</Text>
          ) : selectedFormation && selectedFormation.needsReview === true && describeReviewReason(selectedFormation.reviewReasons) ? (
            <Text testID="review-reason" numberOfLines={2} style={styles.reviewReason}>{describeReviewReason(selectedFormation.reviewReasons, names)}</Text>
          ) : selectedFormation && !selectedFormation.needsReview && inboundTransition ? (
            // 队形不待确认、只差走到它的那段过渡：这一页的舞台是静止的，看不出路线。说清在问什么，并给一个去看的地方。
            // 不说「队形已确认」：多半是识别有把握，没有人看过（盲审第十轮 4.2）。
            <Text numberOfLines={2} style={styles.reviewReason}>
              {inboundFromName ? tx("只剩从「{0}」走到这里的这段过渡要确认。", inboundFromName) : tx("只剩走到这里的这段过渡要确认。")}
              {onOpenSync ? <Text accessibilityRole="link" accessibilityLabel={hasVideoSource ? tx("跟视频看这段过渡") : tx("播放这段过渡")} onPress={watchInboundTransition} style={styles.reasonLink}>{hasVideoSource ? tx("跟视频看一遍") : tx("播放一遍")}</Text> : null}
            </Text>
          ) : selectedFormation && selectedFormation.needsReview !== true && describeLastingRing(selectedFormation.dancers) ? (
            // 不用确认的队形上带着的圈（点过「正确」的队形圈已经去掉了）：不是待办（不用黄色），是一句说明，圈是什么、要改怎么改。
            <Text testID="review-ring-note" numberOfLines={2} style={styles.ringNote}>{describeLastingRing(selectedFormation.dancers, names)}</Text>
          ) : null}
          {formations.length > 0 || hintStage ? (
            besideStage ? correctionBar(stageView)
              : phone ? <View style={{ height: phoneHeights.stage }}>{stageView}</View> : stageView
          ) : (
            <View style={styles.emptyStage}><Text style={styles.emptyText}>{tx("还没有识别出队形")}</Text></View>
          )}
          {unknownNote && unknownNote.formationId === selectedFormation?.formationId ? (
            <Text numberOfLines={3} style={styles.reviewReason} accessibilityLiveRegion="polite">{unknownNote.text}</Text>
          ) : null}
          {phone ? viewSwitch : null}
          {phone ? <View style={styles.phoneLinks}>{links}</View> : null}
        </View>

        {pinActions ? null : actions}
        </>)}
      </View>
  );
  return (
    // 还没量到这块区域多大时先不显示：以前第一帧按「不知道多大」排一遍（大标题、头像横排一行），
    // 量到之后整页跳成手机或左右两栏的排法，每次进来都闪一下（2026-12-24 盲审第二轮）。
    <View style={[styles.root, area.width === 0 && area.height === 0 && styles.unmeasured]} onLayout={handleAreaLayout}>
      {/* 一直是同一个 ScrollView，放得下时不滚、内容正好一屏；放不下（矮屏、Duo 合上）才能滚。
          折叠屏开合、旋转时不换外层节点，视频不重新载入。 */}
      <ScrollView scrollEnabled={tight} bounces={tight} contentContainerStyle={tight ? styles.tightContent : styles.fillContent}>{body}</ScrollView>
      {pinActions ? <View style={styles.pinnedActions}>{actions}</View> : null}
      {detailsSheet}
    </View>
  );
}

function ActionButton({
  label, text, icon, primary, wide, confirm, disabled = false, onPress,
}: {
  label: string;
  text: string;
  icon: ComponentProps<typeof Feather>["name"];
  primary?: boolean;
  /** 字比「不对」「编辑」长的次要按钮。 */
  wide?: boolean;
  /** 「正确」：和同一位置的「下一个」用不同的颜色，连点「下一个」时看得出这一下变成了确认。 */
  confirm?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const tint = disabled ? STUDIO_COLORS.muted : confirm ? STUDIO_COLORS.background : primary ? STUDIO_COLORS.onAccent : STUDIO_COLORS.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={({ pressed }) => [styles.action, wide && styles.actionWide, primary && styles.actionPrimary, confirm && styles.actionConfirm, disabled && styles.actionOff, pressed && styles.pressed]}
      onPress={onPress}
    >
      <Feather name={icon} size={16} color={tint} />
      <Text numberOfLines={2} style={disabled ? styles.actionOffText : confirm ? styles.actionConfirmText : primary ? styles.actionPrimaryText : styles.actionText}>{text}</Text>
    </Pressable>
  );
}

/**
 * 把视频此刻的站位存下来。视频停在一个队形里时（最常见），存就是把它换掉，按钮照实写；停在空档里才是存成新的
 *（盲审第十轮 4.8：一律写「存此刻」/ Save，点下去问的却是要不要替换）。只有这个按钮跟着播放时间重画。
 */
function SnapshotButton({ ownerName, onPress }: { ownerName: (time: number) => string | null; onPress: () => void }) {
  const { state: editor } = useEditor();
  const owner = ownerName(editor.currentTime);
  return owner === null
    ? <ActionButton label={tx("把视频此刻存成一个队形")} text={tx("存此刻")} icon="camera" wide onPress={onPress} />
    : <ActionButton label={tx("用此刻的站位替换「{0}」", owner)} text={tx("用此刻\n替换")} icon="camera" wide onPress={onPress} />;
}

/**
 * 窄处的标题：前面已经写了「2/7」，名字里不再写「队形 2」，地方留给形状名（「2/7 · V 字形」）。
 * 没有形状的「队形 2」和用户起的名字照原样。
 */
function captionShortName(name: string, position: number): string {
  const numbered = numberedFormationName(name, position);
  return numbered.startsWith(`${position} · `) ? numbered.slice(`${position} · `.length) : numbered;
}

/** 最下面固定的一排操作：对选中的队形，一下点完。 */
function ReviewActions({
  item,
  formation,
  isPreview,
  canReviewVideo,
  showVideoHint,
  confirmIncludesTransition,
  hasFormations,
  hasNext,
  onConfirm,
  onNext,
  onWatch,
  watchFormationsOnly = false,
  onReject,
  onEdit,
  onSnapshot,
  momentOwnerName,
  onCreate,
}: {
  item: ReviewSequenceItem | null;
  formation: Formation | null;
  isPreview: boolean;
  canReviewVideo: boolean;
  showVideoHint: boolean;
  confirmIncludesTransition: boolean;
  hasFormations: boolean;
  hasNext: boolean;
  onConfirm: () => void;
  onNext: () => void;
  /** 都确认好了以后的出口：去编排谱从头看。给了它，主按钮的位置就是它。 */
  onWatch?: () => void;
  /** 没有视频的作品：出口叫「播放队形」，和编排谱上那个页签同名。 */
  watchFormationsOnly?: boolean;
  onReject?: () => void;
  onEdit?: () => void;
  onSnapshot?: () => void;
  momentOwnerName: (time: number) => string | null;
  onCreate?: () => void;
}) {
  const addButton = onSnapshot ? (
    <SnapshotButton ownerName={momentOwnerName} onPress={onSnapshot} />
  ) : onCreate ? (
    <ActionButton
      label={hasFormations ? tx("在视频此刻加一个队形") : tx("我自己摆队形")}
      text={hasFormations ? tx("加队形") : tx("我自己摆队形")} icon="plus" onPress={onCreate} />
  ) : null;
  const watchButton = !onWatch ? null : watchFormationsOnly ? (
    <ActionButton label={tx("去编排谱播放队形")} text={tx("播放队形")} icon="play" primary onPress={onWatch} />
  ) : (
    <ActionButton label={tx("从头跟视频看")} text={tx("从头看")} icon="play" primary onPress={onWatch} />
  );

  if (item?.type === "transition") {
    return (
      <View style={styles.decision}>
        <View style={styles.actionBar}>
          {canReviewVideo && item.transition.needsReview ? (
            <ActionButton label={tx("过渡正确")} text={tx("过渡正确")} icon="check" primary onPress={onConfirm} />
          ) : watchButton}
          {addButton}
        </View>
      </View>
    );
  }
  if (!formation) return <View style={styles.decision}><View style={styles.actionBar}>{addButton}</View></View>;

  const formationPending = formation.needsReview === true;
  const confirmLabel = !formationPending ? tx("过渡正确") : confirmIncludesTransition ? tx("队形与过渡正确") : tx("队形正确");
  const editButton = onEdit ? (
    <ActionButton label={tx("编辑这个队形")} text={tx("编辑")} icon="edit-2" onPress={onEdit} />
  ) : null;
  const rejectButton = onReject ? (
    <ActionButton label={tx("这个队形不对")} text={tx("不对")} icon="x" onPress={onReject} />
  ) : null;

  const needsConfirm = canReviewVideo && (formationPending || confirmIncludesTransition);
  return (
    <View style={styles.decision}>
      {!canReviewVideo && showVideoHint ? (
        <Text numberOfLines={2} style={styles.decisionHint}>
          {isPreview ? tx("正在看新识别的队形；视频可播放后再检查编号。") : tx("队形可以直接编辑；视频可播放后再确认人物身份。")}
        </Text>
      ) : null}
      <View style={styles.actionBar}>
        {needsConfirm ? (
          <ActionButton label={confirmLabel} text={formationPending ? tx("正确") : confirmLabel} icon="check" primary confirm onPress={onConfirm} />
        ) : watchButton ? watchButton : hasNext ? (
          <ActionButton label={tx("下一个队形")} text={tx("下一个")} icon="chevron-right" primary onPress={onNext} />
        ) : (
          // 最后一个队形：这个位置留着（关掉并写明原因），后面的「不对」不往前挪到手指下面。
          <ActionButton label={tx("已经是最后一个队形")} text={tx("最后一个")} icon="chevron-right" primary disabled />
        )}
        {rejectButton}
        {editButton}
        {addButton}
      </View>
    </View>
  );
}

function formationForItem(
  item: ReviewSequenceItem | null,
): Formation | null {
  if (!item) return null;
  if (item.type === "transition") return null;
  return item.formation;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  unmeasured: { opacity: 0 },
  column: { flex: 1, width: "100%", maxWidth: 960, alignSelf: "center", gap: STUDIO_SPACE.xs, paddingBottom: STUDIO_SPACE.xs },
  columnWide: { maxWidth: WIDE_MAX_WIDTH },
  split: { flex: 1, minHeight: 0, gap: STUDIO_SPACE.xs },
  splitRow: { flexDirection: "row" },
  stackMedia: { gap: STUDIO_SPACE.xs },
  stackStage: { flex: 1, minHeight: 0, gap: STUDIO_SPACE.xs },
  splitMedia: { flex: SPLIT_MEDIA_FLEX, minWidth: 0, gap: STUDIO_SPACE.xs },
  splitStage: { flex: SPLIT_STAGE_FLEX, minWidth: 0, gap: STUDIO_SPACE.xs },
  // 不写 flex: 0：网页上它等于 flex-basis 0，会把固定高度压没。
  columnTight: { flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  tightContent: { paddingBottom: STUDIO_SPACE.md },
  pinnedActions: {
    width: "100%", maxWidth: 960, alignSelf: "center", paddingTop: STUDIO_SPACE.xs, paddingBottom: STUDIO_SPACE.xs,
    borderTopWidth: 1, borderTopColor: STUDIO_COLORS.hairline, backgroundColor: STUDIO_COLORS.background,
  },
  // 放得下时内容区就是一屏高（不是 flexGrow），里面的队形图照旧按剩下的高度收放。
  fillContent: { flex: 1 },
  stageAreaTight: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", height: TIGHT_STAGE_HEIGHT },
  stageAreaPhone: { flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  phoneTitle: { paddingHorizontal: STUDIO_SPACE.sm, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.label, lineHeight: 18, fontWeight: STUDIO_WEIGHT.medium },
  phoneLinks: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: STUDIO_SPACE.xs, paddingTop: STUDIO_SPACE.sm },
  padded: { paddingHorizontal: STUDIO_SPACE.sm },
  heading: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  headingText: { flex: 1, gap: 2 },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  subtitleWide: { fontSize: 14, lineHeight: 19 },
  toolbarScroll: { flexGrow: 0, flexShrink: 0 },
  toolbar: { alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  toolbarWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  tabs: { flexDirection: "row", gap: STUDIO_SPACE.xxs },
  tab: {
    minHeight: STUDIO_TOUCH.min,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  tabSelected: {
    minHeight: STUDIO_TOUCH.min,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  selectedSourceText: { color: STUDIO_COLORS.onAccent, fontSize: 13, fontWeight: "800" },
  chipDisabled: { opacity: 0.45 },
  chip: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentSoft,
  },
  chipText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  chipFilled: { backgroundColor: STUDIO_COLORS.accentFill },
  chipFilledText: { color: STUDIO_COLORS.onAccent, fontSize: 13, fontWeight: "800" },
  banner: {
    marginHorizontal: STUDIO_SPACE.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.warning,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.surface,
  },
  // 连边框 44 高，和「现在的 / 新识别的」那一排一样（PHONE_TOP_ROW）。
  bannerPhone: { paddingVertical: 3 },
  bannerText: { flex: 1, gap: 2 },
  bannerTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  bannerDetail: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  videoCard: { overflow: "hidden", backgroundColor: STUDIO_COLORS.surface },
  noticeRow: {
    marginHorizontal: STUDIO_SPACE.sm,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
    paddingVertical: STUDIO_SPACE.xxs,
    paddingLeft: STUDIO_SPACE.sm,
    paddingRight: STUDIO_SPACE.xxs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: "rgba(241,198,109,0.10)",
  },
  noticeText: { flex: 1, color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 17 },
  stageArea: { flex: 1, minHeight: 96, gap: STUDIO_SPACE.xxs, paddingHorizontal: STUDIO_SPACE.sm },
  caption: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  playheadNote: { minHeight: 16, color: STUDIO_COLORS.warning, fontSize: 12, lineHeight: 16, fontWeight: "700" },
  // zIndex：里面的 noteAction 比这一行高，伸出来的部分要压在下面那句说明上面才点得到。
  confirmedNote: { height: 16, zIndex: 1, flexDirection: "row", alignItems: "flex-start", gap: STUDIO_SPACE.xxs },
  hintStage: { flex: 1, minHeight: 120, alignItems: "center", justifyContent: "center" },
  confirmedCheck: { marginTop: 2 },
  confirmedText: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  noteAction: { height: STUDIO_TOUCH.min, minWidth: STUDIO_TOUCH.min, marginTop: -STUDIO_SPACE.xxs, paddingTop: STUDIO_SPACE.xxs, paddingHorizontal: STUDIO_SPACE.sm, alignItems: "center" },
  noteActionText: { color: STUDIO_COLORS.accentText, fontSize: STUDIO_TYPE.caption, lineHeight: 16, fontWeight: STUDIO_WEIGHT.strong },
  captionName: { flex: 1, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  captionNamePhone: { color: STUDIO_COLORS.text, fontSize: 14, lineHeight: 18, fontWeight: "800" },
  captionStack: { flex: 1, minWidth: 0, gap: 2 },
  captionMeta: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  captionProgress: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption },
  captionTime: { flexShrink: 0, color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  reviewReason: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  ringNote: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 17 },
  reasonLink: { color: STUDIO_COLORS.accent, fontWeight: STUDIO_WEIGHT.strong, textDecorationLine: "underline" },
  viewSwitch: { flexDirection: "row", alignSelf: "flex-start", padding: 2, gap: 2, borderRadius: STUDIO_RADIUS.control, backgroundColor: STUDIO_COLORS.raised },
  viewSwitchItem: { minHeight: STUDIO_TOUCH.min, justifyContent: "center", paddingHorizontal: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.control },
  viewSwitchItemOn: { backgroundColor: STUDIO_COLORS.accentSoft },
  viewSwitchText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "700" },
  viewSwitchTextOn: { color: STUDIO_COLORS.text },
  statePill: { paddingHorizontal: STUDIO_SPACE.xs, paddingVertical: 2, borderRadius: 10 },
  statePending: { backgroundColor: "rgba(241,198,109,0.16)" },
  stateDone: { backgroundColor: "rgba(104,221,187,0.14)" },
  stateNeutral: { backgroundColor: STUDIO_COLORS.control },
  statePendingText: { color: STUDIO_COLORS.warning, fontSize: STUDIO_TYPE.caption, fontWeight: "800" },
  stateDoneText: { color: STUDIO_COLORS.success, fontSize: STUDIO_TYPE.caption, fontWeight: "800" },
  stateNeutralText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, fontWeight: "800" },
  emptyStage: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  detailsHeadline: { color: STUDIO_COLORS.text, fontSize: STUDIO_TYPE.body, lineHeight: 21, fontWeight: STUDIO_WEIGHT.strong },
  decision: { gap: STUDIO_SPACE.xxs, paddingHorizontal: STUDIO_SPACE.sm },
  dockBusy: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  dockBusyText: { color: STUDIO_COLORS.text, fontSize: 13, lineHeight: 17, fontWeight: "700", textAlign: "center" },
  decisionHint: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  actionBar: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  action: {
    flexGrow: 1,
    flexBasis: 64,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 2,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accentLine,
    borderRadius: STUDIO_RADIUS.control,
  },
  // 主按钮的字一个都不能少（盲审第九轮 1.10 / 4.15「过渡正…」）：按最长的一个英文词（Transition、formations）留宽，两个词就折成两行。
  // 宽度不跟着字变：「正确」和「过渡正确」之间换来换去时，右边的「不对」「编辑」不挪地方。
  actionPrimary: { flexBasis: 104, paddingHorizontal: 6, borderColor: STUDIO_COLORS.accentFill, backgroundColor: STUDIO_COLORS.accentFill },
  // 「用此刻替换」「Save as new」：小屏上三个字一行、两行写完。两种写法换来换去宽度不变。
  actionWide: { flexBasis: 76 },
  actionConfirm: { borderColor: STUDIO_COLORS.success, backgroundColor: STUDIO_COLORS.success },
  actionOff: { borderColor: STUDIO_COLORS.hairline, backgroundColor: "transparent" },
  actionConfirmText: { flexShrink: 1, color: STUDIO_COLORS.background, fontSize: 14, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  actionOffText: { flexShrink: 1, color: STUDIO_COLORS.muted, fontSize: 14, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  actionText: { flexShrink: 1, color: STUDIO_COLORS.accent, fontSize: 13, lineHeight: 16, fontWeight: "800", textAlign: "center" },
  actionPrimaryText: { flexShrink: 1, color: STUDIO_COLORS.onAccent, fontSize: 14, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  pressed: { opacity: 0.74 },
});
