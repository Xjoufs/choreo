import { Feather } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import { buildFormationTimeline, timelineDuration } from "../../cv/formationTimeline";
import { describeIdentityCoverage, identityDoubts } from "../../cv/identityAnalysis";
import { useDancerReference } from "../../hooks/useDancerReference";
import { useChoreography } from "../../state/useChoreography";
import { useEditor, useEditorDispatch } from "../../state/useEditor";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import { formatTime, formatTimeRange } from "../../utils/formatTime";
import { WIDE_MAX_WIDTH, screenLayout } from "../../utils/screenLayout";
import VideoPanel from "../VideoPanel";
import FormationReviewSequence from "./FormationReviewSequence";
import IdentityCorrectionBar from "./IdentityCorrectionBar";
import ReviewTransport from "./ReviewTransport";
import { buildReviewSequence, type ReviewSequenceItem } from "./reviewSequenceModel";
import {
  buildFormationReviewPresentation,
  buildIdentityResolutionSteps,
  type FormationReviewGroup,
  type FormationReviewPresentation,
  type IdentityReviewDecision,
} from "./reviewPresentation";
import { buildReviewVideoLabels, type ReviewVideoLabel } from "./reviewVideoOverlay";

export interface ReviewStepProps {
  pendingApplication: boolean;
  onSelectReviewSource?: (source: "current" | "preview") => void;
  analysisError?: string | null;
  onRetryAnalysis?: () => void;
  onPrepareVideo?: () => void;
  onApplyAnalysis: () => void;
  /** 改错：从 time 起对调两个编号（只对 3 次点名的识别预览有效）。 */
  onSwapDancers?: (time: number, a: number, b: number) => boolean;
  /** 只在一个队形里对调两人。 */
  onSwapDancersInFormation?: (formationId: string, a: number, b: number) => boolean;
  onUndoSwap?: () => boolean;
  canUndoSwap?: boolean;
  /** 打开同步播放 / 队形一览。 */
  onOpenSync?: (tab: "sync" | "overview") => void;
  /** 编辑选中的队形（预览状态下由上层决定要不要先问一句）。 */
  onEditFormation?: (formationId: string) => void;
  /** 这个队形不对：由上层给出「去改 / 删掉」的选择。 */
  onRejectFormation?: (formationId: string) => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: () => void;
  /** 把视频此刻存成一个队形（用这一刻识别到的位置）。 */
  onSnapshotFormation?: () => void;
  onResolveIssue: (formationId: string, issueId: string, dancerId?: number) => void;
  onConfirmFormationReview: (formationId: string) => void;
  onConfirmTransitionReview: (transitionId: string) => void;
  onRelinkVideo: () => void;
}

/** 复核只列队形；队形之间的换位不单独成卡。 */
const NO_TRANSITION_CARDS: FormationTransition[] = [];

/** 视频最多占复核区这么高，剩下的留给编号对照、队形图和按钮，保证一屏放得下。 */
const VIDEO_HEIGHT_SHARE = 0.4;
/** 复核区矮于这个高度（小屏手机、横屏）时一屏放不下：这时才允许整页上下滚，队形图用固定高度。 */
const MIN_ONE_SCREEN_HEIGHT = 600;
const TIGHT_STAGE_HEIGHT = 220;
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

type ReviewLabelSource = Omit<Parameters<typeof buildReviewVideoLabels>[0], "currentTime">;

/**
 * The only part of the review step that follows the playhead for labels. It subscribes to
 * the full editor state so the labels track the video at ~10 Hz while the rest
 * of ReviewStep (stage, decisions, buttons) only re-renders on real changes.
 */
function ReviewVideo({
  labelSource,
  showEmptyHint,
  onRelinkVideo,
  height,
}: {
  labelSource: ReviewLabelSource | null;
  showEmptyHint: boolean;
  onRelinkVideo: () => void;
  height: number;
}) {
  const { state: editor } = useEditor();
  const currentTime = editor.currentTime;
  const reviewLabels: ReviewVideoLabel[] = useMemo(
    () => labelSource ? buildReviewVideoLabels({ ...labelSource, currentTime }) : [],
    [labelSource, currentTime],
  );
  return (
    <>
      <VideoPanel reviewLabels={reviewLabels} onRelinkVideo={onRelinkVideo} fillHeight={height} hideControls />
      {showEmptyHint && reviewLabels.length === 0 ? (
        <Text style={styles.videoHint}>这个时刻没有看清人物，请前后拖动视频再确认。</Text>
      ) : null}
    </>
  );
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
  onApplyAnalysis,
  onSwapDancers,
  onSwapDancersInFormation,
  onUndoSwap,
  canUndoSwap,
  onOpenSync,
  onEditFormation,
  onRejectFormation,
  onOpenFormation,
  onCreateFormation,
  onSnapshotFormation,
  onResolveIssue,
  onConfirmFormationReview,
  onConfirmTransitionReview,
  onRelinkVideo,
}: ReviewStepProps) {
  const { state } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const emptyPreview = state.analysisPreview != null && state.analysisPreview.formations.length === 0;
  const previewAnalysis = state.reviewSource === "preview" && !emptyPreview
    ? state.analysisPreview
    : null;
  const canApplyAnalysis = pendingApplication && previewAnalysis !== null;
  const displayedAnalysis = previewAnalysis ?? state.autoAnalysis;
  const coverageRun = state.reviewSource === "preview" ? state.analysisPreview : state.autoAnalysis;
  const coverage = coverageRun?.targetCoverage;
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
  const formations = previewAnalysis
    ? previewAnalysis.formations
    : state.choreography.formations;
  const transitions = previewAnalysis
    ? previewAnalysis.formationTransitions
    : state.formationTransitions;
  const videoDuration = state.videoInfo?.duration;
  const reviewPresentation: FormationReviewPresentation = useMemo(
    () => buildFormationReviewPresentation(formations, videoDuration),
    [formations, videoDuration],
  );
  const sequence = useMemo(
    // 只列队形。队形之间的换位不单独成卡（用户反馈：23–24 秒那种一两秒的过渡卡是多余的）；
    // 换位在「同步播放」里看。
    () => buildReviewSequence(formations, [], videoDuration),
    [formations, videoDuration],
  );
  const holds = displayedAnalysis?.segments;
  const timeline = useMemo(() => buildFormationTimeline(formations, holds), [formations, holds]);
  const duration = timelineDuration(timeline, videoDuration);
  const reference = useDancerReference(identityAnalysis, hasPlayableVideo ? state.videoInfo?.uri : null);
  const pendingTransitionCount = transitions.filter((transition) => transition.needsReview).length;
  const preferredItemId = reviewPresentation.groups[0]?.formation.formationId ??
    sequence[0]?.id ?? null;
  // 还没选过（第一次渲染）时先显示会被选中的那个，免得闪一下「没有队形」。
  const selectedItem = sequence.find((item) => item.id === selectedItemId) ??
    sequence.find((item) => item.id === preferredItemId) ?? sequence[0] ?? null;
  const selectedFormation = formationForItem(selectedItem);
  const currentGroup = reviewPresentation.groups.find(
    (group) => group.formation.formationId === selectedFormation?.formationId,
  ) ?? null;
  const currentDecision = currentGroup?.identityDecisions[0] ?? null;
  const selectedIndex = selectedItem ? sequence.indexOf(selectedItem) : -1;
  // 走到选中队形的那段过渡（仍待确认时）：不单独成卡，在这个队形上一并确认。
  const inboundTransition = selectedFormation
    ? transitions.find((transition) =>
        transition.toFormationId === selectedFormation.formationId && transition.needsReview) ?? null
    : null;
  const pendingInbound = useMemo(() => new Set(
    transitions.filter((transition) => transition.needsReview).map((transition) => transition.toFormationId),
  ), [transitions]);

  const selectItem = useCallback((item: ReviewSequenceItem) => {
    setSelectedItemId(item.id);
    setDetailsExpanded(false);
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: item.time });
  }, [editorDispatch]);

  useEffect(() => {
    if (sequence.length === 0) return;
    if (selectedItemId && sequence.some((item) => item.id === selectedItemId)) return;
    const initialItem = sequence.find((item) => item.id === preferredItemId) ?? sequence[0];
    selectItem(initialItem);
  }, [preferredItemId, selectItem, selectedItemId, sequence]);

  useEffect(() => {
    if (!currentDecision) return;
    editorDispatch({ type: "SET_PLAYING", payload: false });
    editorDispatch({ type: "SET_CURRENT_TIME", payload: currentDecision.startTime });
  }, [currentDecision?.dancerId, currentDecision?.startTime, editorDispatch]);

  // 视频播放或被拖到另一个队形的时段：队形图跟过去，不暂停、不改时间。
  // 正在回答「这个人是谁」时不跟：那时视频停在出问题的地方，可能不在这个队形的时段里。
  const followPlayhead = useCallback((formationId: string) => {
    if (currentDecision) return;
    setSelectedItemId((current) => {
      if (current === null || current === formationId) return current;
      setDetailsExpanded(false);
      return formationId;
    });
  }, [currentDecision]);

  const reviewTrackLabels = useMemo(() => new Map(
    (currentDecision?.sourceTrackIds ?? []).map((sourceTrackId) => [
      sourceTrackId,
      currentDecision!.dancerId,
    ]),
  ), [currentDecision]);
  const reviewLabelSource: ReviewLabelSource | null = useMemo(
    () => state.videoStatus === "loaded" && selectedFormation && displayedAnalysis
      ? {
          frames: displayedAnalysis.frames,
          dancers: selectedFormation.dancers,
          sampleFps: displayedAnalysis.sampleFps,
          highlightedTrackIds: currentDecision?.sourceTrackIds,
          reviewTrackLabels,
        }
      : null,
    [state.videoStatus, selectedFormation, displayedAnalysis, currentDecision?.sourceTrackIds, reviewTrackLabels],
  );

  const resolveCurrentDecision = (dancerId?: number) => {
    if (!hasPlayableVideo || !selectedFormation || !currentDecision) return;
    for (const step of buildIdentityResolutionSteps(currentDecision.issueIds, dancerId, selectedFormation.reviewIssues)) {
      onResolveIssue(selectedFormation.formationId, step.issueId, step.dancerId);
    }
  };

  const isPending = (formation: Formation) => formation.needsReview === true ||
    pendingInbound.has(formation.formationId) ||
    reviewPresentation.groups.some((group) => group.formation.formationId === formation.formationId);
  // 编号没把握的人：只在还待确认的队形上提示（已确认的说明用户看过了）。
  const doubts = useMemo(() => identityDoubts(identityAnalysis), [identityAnalysis]);
  const doubtful = selectedFormation && isPending(selectedFormation) ? doubts.get(selectedFormation.formationId) ?? [] : [];

  /** 选中队形之后（转一圈）第一个还待确认的队形；没有就是 null。 */
  const nextPendingItem = (): ReviewSequenceItem | null => {
    for (let offset = 1; offset < sequence.length; offset += 1) {
      const item = sequence[(Math.max(0, selectedIndex) + offset) % sequence.length];
      if (item.type === "formation" && isPending(item.formation)) return item;
    }
    return null;
  };

  const confirmCurrentFormation = () => {
    if (!hasPlayableVideo) return;
    if (selectedItem?.type === "transition") {
      if (selectedItem.transition.needsReview) onConfirmTransitionReview(selectedItem.transition.transitionId);
      return;
    }
    if (!selectedFormation) return;
    // 队形本身已经确认过、只剩过渡待确认时，只处理过渡。
    if (selectedFormation.needsReview || currentGroup?.diagnosticSummary || !inboundTransition) {
      onConfirmFormationReview(selectedFormation.formationId);
    }
    if (inboundTransition) onConfirmTransitionReview(inboundTransition.transitionId);
    // 少点一下：确认完直接去下一个待确认的队形。
    const next = nextPendingItem();
    if (next) selectItem(next);
  };

  const stepFormation = (direction: -1 | 1) => {
    const target = sequence[Math.max(0, selectedIndex) + direction];
    if (target) selectItem(target);
  };

  const handleAreaLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setArea((current) => current.width === width && current.height === height ? current : { width, height });
  };
  const videoAspect = state.videoInfo?.width && state.videoInfo?.height
    ? state.videoInfo.width / state.videoInfo.height : 16 / 9;
  // 按复核区实际量到的大小判断（不是整个窗口）：分屏、旋转后跟着变。
  const sideBySide = screenLayout(area.width, area.height).sideBySide;
  const tight = area.height > 0 && area.height < (sideBySide ? SPLIT_MIN_ONE_SCREEN_HEIGHT : MIN_ONE_SCREEN_HEIGHT);
  const contentWidth = Math.min(area.width, sideBySide ? WIDE_MAX_WIDTH : 960);
  const mediaWidth = sideBySide
    ? (contentWidth - STUDIO_SPACE.xs) * SPLIT_MEDIA_FLEX / (SPLIT_MEDIA_FLEX + SPLIT_STAGE_FLEX)
    : contentWidth;
  const videoHeight = !hasPlayableVideo && state.videoStatus !== "loading" ? VIDEO_PLACEHOLDER_HEIGHT
    : mediaWidth > 0 && area.height > 0
      ? Math.round(Math.min(mediaWidth / videoAspect, area.height * (sideBySide ? SPLIT_VIDEO_HEIGHT_SHARE : VIDEO_HEIGHT_SHARE)))
      : 0;
  /** 手机和竖着的 iPad 上下排（原样）；横屏大屏把视频这一组和队形这一组左右并排。
   *  两种排法用同一套节点，只换方向：旋转、分屏、折叠屏开合时视频播放器不重建。 */
  const splitColumns = (media: ReactNode, stage: ReactNode) => (
    <View testID={sideBySide ? "review-side-by-side" : undefined}
      style={[styles.split, sideBySide && styles.splitRow, tight && styles.columnTight]}>
      <View style={sideBySide ? styles.splitMedia : styles.stackMedia}>{media}</View>
      <View style={[sideBySide ? styles.splitStage : styles.stackStage, !sideBySide && tight && styles.columnTight]}>{stage}</View>
    </View>
  );

  const pendingCount = reviewPresentation.affectedFormationCount;
  const title = state.reviewSource === "preview" && emptyPreview ? "未生成可用队形"
    : formations.length === 0 ? "还没有队形"
    : previewAnalysis
    ? pendingCount > 0
      ? `分析预览 · 还有 ${pendingCount} 个队形待确认`
      : "分析预览 · 尚未采用"
    : pendingCount > 0
    ? `${pendingCount} 个队形需要你确认`
    : pendingTransitionCount > 0 ? `${pendingTransitionCount} 段过渡需要你确认`
    : "队形已经准备好";
  const subtitle = state.reviewSource === "preview" && emptyPreview
    ? "本次分析没有生成可用队形，原始记录和现有作品均已保留。"
    : previewAnalysis
    ? state.choreography.formations.length > 0
      ? "当前作品保持不变。采用预览后才会替换当前队形。"
      : "对着视频看下面的队形，没问题就点「使用这些队形」。"
    : hasPlayableVideo ? null : "可以浏览和编辑队形；人物身份复核需要原视频。";

  const coverageInfo = coverage ? {
    headline: identityRun
      ? `编号覆盖：${describeIdentityCoverage(coverage).headline}`
      : `跟踪覆盖：${coverage.usableFrameCount}/${coverage.totalFrameCount} 帧`,
    detail: (identityRun
      ? `${describeIdentityCoverage(coverage).detail}编号是推断的，仍需对照视频检查是否串人。`
      : coverage.firstRejectedTime !== undefined
      ? `从 ${coverage.firstRejectedTime.toFixed(1)} 秒起存在未跟住的片段；这些片段没有生成队形，跟丢的人不会自动接回。原始记录已保留，可导出项目排查。`
      : "所选舞者在抽样帧中都有跟踪结果，仍需对照视频检查是否串人。") +
      (state.calibration?.calibrated ? "" : " 尚未校准舞台，当前只是画面投影，不是准确俯视位置。"),
  } : null;

  const canSnapshot = Boolean(displayedAnalysis?.identity && hasPlayableVideo && onSnapshotFormation && formations.length > 0);
  const editSelected = selectedFormation
    ? onEditFormation
      ? () => onEditFormation(selectedFormation.formationId)
      : previewAnalysis === null ? () => onOpenFormation(selectedFormation.formationId) : undefined
    : undefined;

  const body = (
      <View style={[styles.column, sideBySide && styles.columnWide, tight && styles.columnTight]}>
        <View style={styles.heading}>
          <View style={styles.headingText}>
            <Text numberOfLines={1} style={styles.title}>{title}</Text>
            {subtitle ? <Text numberOfLines={2} style={styles.subtitle}>{subtitle}</Text> : null}
            {pendingTransitionCount > 0 && (previewAnalysis || pendingCount > 0) ? (
              <Text numberOfLines={1} style={styles.subtitle}>{pendingTransitionCount} 段过渡需要你确认，在它走向的那个队形上一并确认。</Text>
            ) : null}
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.toolbarScroll}
          contentContainerStyle={styles.toolbar}>
          {state.analysisPreview && onSelectReviewSource ? (
            <View accessibilityRole="tablist" style={styles.tabs}>
              {(["current", "preview"] as const).map((source) => (
                <Pressable key={source} accessibilityRole="tab"
                  accessibilityLabel={source === "current" ? "当前队形" : "分析预览"}
                  accessibilityState={{ selected: state.reviewSource === source }}
                  aria-selected={state.reviewSource === source}
                  style={state.reviewSource === source ? styles.tabSelected : styles.tab}
                  onPress={() => { setSelectedItemId(null); onSelectReviewSource(source); }}>
                  <Text style={state.reviewSource === source ? styles.selectedSourceText : styles.chipText}>{source === "current" ? "当前队形" : "分析预览"}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {previewAnalysis && state.choreography.formations.length > 0 && onSelectReviewSource ? (
            <Pressable accessibilityRole="button" accessibilityLabel="返回当前队形"
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
              onPress={() => { setSelectedItemId(null); onSelectReviewSource("current"); }}>
              <Text style={styles.chipText}>返回当前队形</Text>
            </Pressable>
          ) : null}
          {canApplyAnalysis ? (
            <Pressable accessibilityRole="button" accessibilityLabel="使用这些队形"
              style={({ pressed }) => [styles.chip, styles.chipFilled, pressed && styles.pressed]}
              onPress={onApplyAnalysis}>
              <Feather name="check" size={14} color={STUDIO_COLORS.onAccent} />
              <Text style={styles.chipFilledText}>使用这些队形</Text>
            </Pressable>
          ) : null}
          {onOpenSync && formations.length > 0 ? (
            <>
              <Pressable accessibilityRole="button" accessibilityLabel="同步播放"
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => onOpenSync("sync")}>
                <Feather name="play-circle" size={14} color={STUDIO_COLORS.accent} />
                <Text style={styles.chipText}>同步播放</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="队形一览"
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={() => onOpenSync("overview")}>
                <Feather name="grid" size={14} color={STUDIO_COLORS.accent} />
                <Text style={styles.chipText}>一览</Text>
              </Pressable>
            </>
          ) : null}
          {onPrepareVideo ? (
            <Pressable accessibilityRole="button" accessibilityLabel="视频与分析"
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={onPrepareVideo}>
              <Feather name="film" size={14} color={STUDIO_COLORS.accent} />
              <Text style={styles.chipText}>视频与分析</Text>
            </Pressable>
          ) : null}
          {coverageInfo || currentGroup ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="识别详情"
              accessibilityState={{ expanded: detailsExpanded }}
              style={({ pressed }) => [styles.chip, detailsExpanded && styles.chipActive, pressed && styles.pressed]}
              onPress={() => setDetailsExpanded((value) => !value)}
            >
              <Feather name="info" size={14} color={STUDIO_COLORS.accent} />
              <Text style={styles.chipText}>详情</Text>
            </Pressable>
          ) : null}
        </ScrollView>

        {analysisError || emptyPreview ? (
          <View accessibilityRole="alert" style={styles.banner}>
            <View style={styles.bannerText}>
              <Text style={styles.bannerTitle}>上次分析未完成</Text>
              <Text numberOfLines={3} style={styles.bannerDetail}>
                {analysisError ?? "没有可用的分析队形，现有队形已保留。"}
              </Text>
            </View>
            {onRetryAnalysis && hasPlayableVideo ? (
              <Pressable accessibilityRole="button" accessibilityLabel="重新分析"
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={onRetryAnalysis}>
                <Text style={styles.chipText}>重新分析</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {splitColumns(<>
        <View style={styles.videoCard}>
          <ReviewVideo
            labelSource={reviewLabelSource}
            showEmptyHint={hasPlayableVideo && currentDecision !== null}
            onRelinkVideo={onRelinkVideo}
            height={videoHeight}
          />
        </View>
        {!hasPlayableVideo && state.videoStatus !== "loading" ? (
          <View style={styles.noticeRow}>
            <Feather name="link-2" size={16} color={STUDIO_COLORS.warning} />
            <Text numberOfLines={2} style={styles.noticeText}>
              {state.videoError?.message ?? "重新关联原视频后即可继续复核人物身份。"}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="重新关联视频"
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]} onPress={onRelinkVideo}>
              <Text style={styles.chipText}>重新关联</Text>
            </Pressable>
          </View>
        ) : null}

        {formations.length > 0 ? (
          <View style={styles.padded}>
            <ReviewTransport
              timeline={timeline}
              duration={duration}
              canPlay={hasPlayableVideo}
              onPlayheadFormation={hasPlayableVideo ? followPlayhead : undefined}
              onStep={stepFormation}
            />
          </View>
        ) : null}

        {identityAnalysis && hasPlayableVideo ? (
          <View style={styles.padded}>
            <IdentityCorrectionBar
              expectedPeople={identityAnalysis.expectedPeople}
              correctionCount={identityAnalysis.identity?.corrections?.length ?? 0}
              onSwap={onSwapDancers ?? (() => false)}
              onUndo={onUndoSwap}
              canUndo={canUndoSwap}
              reference={reference}
              lockedReason={correctableRun && onSwapDancers ? undefined : "现在不能对调编号。"}
              onSwapInFormation={selectedFormation && onSwapDancersInFormation
                ? (a, b) => onSwapDancersInFormation(selectedFormation.formationId, a, b) : undefined}
              doubtful={doubtful}
            />
          </View>
        ) : null}
        </>, <>
        <View style={[styles.stageArea, tight && styles.stageAreaTight]}>
          {selectedFormation ? (
            <View style={styles.caption}>
              <Text numberOfLines={1} style={styles.captionName}>
                {selectedIndex + 1}/{sequence.length} · {selectedFormation.name}
              </Text>
              <Text style={styles.captionTime}>{formatTime(selectedItem?.time ?? 0)}</Text>
              <View style={[styles.statePill, isPending(selectedFormation) ? styles.statePending : styles.stateDone]}>
                <Text style={isPending(selectedFormation) ? styles.statePendingText : styles.stateDoneText}>
                  {isPending(selectedFormation) ? "待确认" : "已确认"}
                </Text>
              </View>
            </View>
          ) : null}
          {formations.length > 0 ? (
            <FormationReviewSequence
              formations={formations}
              transitions={NO_TRANSITION_CARDS}
              videoDuration={videoDuration}
              selectedItemId={selectedItemId}
              onSelect={selectItem}
            />
          ) : (
            <View style={styles.emptyStage}><Text style={styles.emptyText}>还没有可预览的队形</Text></View>
          )}
          {detailsExpanded ? (
            <View style={styles.detailsPanel}>
              {coverageInfo ? (
                <>
                  <Text style={styles.detailsTitle}>{coverageInfo.headline}</Text>
                  <Text style={styles.detailText}>{coverageInfo.detail}</Text>
                </>
              ) : null}
              {currentDecision ? (
                <>
                  <Text style={styles.detailText}>时间：{formatTimeRange(currentDecision.startTime, currentDecision.endTime)}</Text>
                  <Text style={styles.detailText}>参考来源：{currentDecision.sourceTrackIds.join("、") || "无"}</Text>
                  <Text style={styles.detailText}>识别值：{currentDecision.confidence.toFixed(2)}</Text>
                </>
              ) : null}
              {currentGroup?.diagnosticSummary ? (
                <>
                  <Text style={styles.detailText}>时间：{formatTimeRange(currentGroup.diagnosticSummary.startTime, currentGroup.diagnosticSummary.endTime)}</Text>
                  <Text style={styles.detailText}>标记：{currentGroup.diagnosticSummary.reasons.join("、")}</Text>
                </>
              ) : null}
            </View>
          ) : null}
        </View>

        <ReviewActions
          item={selectedItem}
          group={currentGroup}
          decision={currentDecision}
          formation={selectedFormation}
          isPreview={previewAnalysis !== null}
          canReviewVideo={hasPlayableVideo}
          confirmIncludesTransition={inboundTransition !== null}
          hasFormations={formations.length > 0}
          hasNext={selectedIndex >= 0 && selectedIndex < sequence.length - 1}
          onResolve={resolveCurrentDecision}
          onConfirm={confirmCurrentFormation}
          onNext={() => stepFormation(1)}
          onReject={onRejectFormation && selectedFormation
            ? () => onRejectFormation(selectedFormation.formationId) : undefined}
          onEdit={editSelected}
          onSnapshot={canSnapshot ? onSnapshotFormation : undefined}
          onCreate={canApplyAnalysis ? undefined : onCreateFormation}
        />
        </>)}
      </View>
  );
  return (
    <View style={styles.root} onLayout={handleAreaLayout}>
      {/* 一直是同一个 ScrollView，放得下时不滚、内容正好一屏；放不下（矮屏、Duo 合上）才能滚。
          折叠屏开合、旋转时不换外层节点，视频不重新载入。 */}
      <ScrollView scrollEnabled={tight} bounces={tight} contentContainerStyle={tight ? styles.tightContent : styles.fillContent}>{body}</ScrollView>
    </View>
  );
}

function ActionButton({
  label, text, icon, primary, onPress,
}: {
  label: string;
  text: string;
  icon: ComponentProps<typeof Feather>["name"];
  primary?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: false }}
      disabled={false}
      style={({ pressed }) => [styles.action, primary && styles.actionPrimary, pressed && styles.pressed]}
      onPress={onPress}
    >
      <Feather name={icon} size={16} color={primary ? STUDIO_COLORS.onAccent : STUDIO_COLORS.accent} />
      <Text numberOfLines={1} style={primary ? styles.actionPrimaryText : styles.actionText}>{text}</Text>
    </Pressable>
  );
}

/** 最下面固定的一排操作：对选中的队形，一下点完。 */
function ReviewActions({
  item,
  group,
  decision,
  formation,
  isPreview,
  canReviewVideo,
  confirmIncludesTransition,
  hasFormations,
  hasNext,
  onResolve,
  onConfirm,
  onNext,
  onReject,
  onEdit,
  onSnapshot,
  onCreate,
}: {
  item: ReviewSequenceItem | null;
  group: FormationReviewGroup | null;
  decision: IdentityReviewDecision | null;
  formation: Formation | null;
  isPreview: boolean;
  canReviewVideo: boolean;
  confirmIncludesTransition: boolean;
  hasFormations: boolean;
  hasNext: boolean;
  onResolve: (dancerId?: number) => void;
  onConfirm: () => void;
  onNext: () => void;
  onReject?: () => void;
  onEdit?: () => void;
  onSnapshot?: () => void;
  onCreate?: () => void;
}) {
  const addButton = onSnapshot ? (
    <ActionButton label="把视频此刻存成一个队形" text="存此刻" icon="camera" onPress={onSnapshot} />
  ) : onCreate ? (
    <ActionButton
      label={hasFormations ? "在视频此刻加一个队形" : "手动创建队形"}
      text={hasFormations ? "加队形" : "手动创建队形"} icon="plus" onPress={onCreate} />
  ) : null;

  if (item?.type === "transition") {
    return (
      <View style={styles.decision}>
        <View style={styles.actionBar}>
          {canReviewVideo && item.transition.needsReview ? (
            <ActionButton label="过渡正确" text="过渡正确" icon="check" primary onPress={onConfirm} />
          ) : null}
          {addButton}
        </View>
      </View>
    );
  }
  if (!formation) return <View style={styles.decision}><View style={styles.actionBar}>{addButton}</View></View>;

  const formationPending = Boolean(group?.diagnosticSummary) || formation.needsReview === true;
  const confirmLabel = !formationPending ? "过渡正确" : confirmIncludesTransition ? "队形与过渡正确" : "队形正确";
  const editButton = onEdit ? (
    <ActionButton label="编辑这个队形" text="编辑" icon="edit-2" onPress={onEdit} />
  ) : null;
  const rejectButton = onReject ? (
    <ActionButton label="这个队形不对" text="不对" icon="x" onPress={onReject} />
  ) : null;

  if (canReviewVideo && decision) {
    return (
      <View style={styles.decision}>
        <Text style={styles.decisionTitle}>画面中标记为 {decision.dancerId} 的人是谁？</Text>
        <View style={styles.actionBar}>
          <ActionButton label={`就是舞者 ${decision.dancerId}`} text={`就是 ${decision.dancerId} 号`} icon="check" primary
            onPress={() => onResolve()} />
          {decision.candidateDancerIds.map((candidate) => (
            <ActionButton key={candidate} label={`改为舞者 ${candidate}`} text={`改为 ${candidate} 号`} icon="repeat"
              onPress={() => onResolve(candidate)} />
          ))}
          {editButton}
        </View>
      </View>
    );
  }

  const needsConfirm = canReviewVideo && (formationPending || confirmIncludesTransition);
  return (
    <View style={styles.decision}>
      {!canReviewVideo ? (
        <Text numberOfLines={2} style={styles.decisionHint}>
          {isPreview ? "正在查看待采用队形；视频可播放后再确认人物身份。" : "队形可以直接编辑；视频可播放后再确认人物身份。"}
        </Text>
      ) : group?.diagnosticSummary ? (
        <Text numberOfLines={1} style={styles.decisionHint}>这里有一段没看清，对着视频看看这个队形对不对。</Text>
      ) : null}
      <View style={styles.actionBar}>
        {needsConfirm ? (
          <ActionButton label={confirmLabel} text={formationPending ? "正确" : confirmLabel} icon="check" primary onPress={onConfirm} />
        ) : hasNext ? (
          <ActionButton label="下一个队形" text="下一个" icon="chevron-right" primary onPress={onNext} />
        ) : null}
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
  // 放得下时内容区就是一屏高（不是 flexGrow），里面的队形图照旧按剩下的高度收放。
  fillContent: { flex: 1 },
  stageAreaTight: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", height: TIGHT_STAGE_HEIGHT },
  padded: { paddingHorizontal: STUDIO_SPACE.sm },
  heading: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  headingText: { flex: 1, gap: 2 },
  title: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  toolbarScroll: { flexGrow: 0, flexShrink: 0 },
  toolbar: { alignItems: "center", gap: STUDIO_SPACE.xs, paddingHorizontal: STUDIO_SPACE.sm },
  tabs: { flexDirection: "row", gap: STUDIO_SPACE.xxs },
  tab: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  tabSelected: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  selectedSourceText: { color: STUDIO_COLORS.onAccent, fontSize: 13, fontWeight: "800" },
  chip: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentSoft,
  },
  chipActive: { borderWidth: 1, borderColor: STUDIO_COLORS.accent },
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
  bannerText: { flex: 1, gap: 2 },
  bannerTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  bannerDetail: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  videoCard: { overflow: "hidden", backgroundColor: STUDIO_COLORS.surface },
  videoHint: { marginHorizontal: STUDIO_SPACE.sm, color: STUDIO_COLORS.warning, fontSize: 12, lineHeight: 18 },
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
  captionName: { flex: 1, color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  captionTime: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  statePill: { paddingHorizontal: STUDIO_SPACE.xs, paddingVertical: 2, borderRadius: 10 },
  statePending: { backgroundColor: "rgba(241,198,109,0.16)" },
  stateDone: { backgroundColor: "rgba(104,221,187,0.14)" },
  statePendingText: { color: STUDIO_COLORS.warning, fontSize: 11, fontWeight: "800" },
  stateDoneText: { color: STUDIO_COLORS.success, fontSize: 11, fontWeight: "800" },
  emptyStage: { flex: 1, alignItems: "center", justifyContent: "center" },
  emptyText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  detailsPanel: {
    position: "absolute",
    left: STUDIO_SPACE.sm,
    right: STUDIO_SPACE.sm,
    top: 0,
    gap: STUDIO_SPACE.xxs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.raised,
    zIndex: 5,
  },
  detailsTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  detailText: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 17 },
  decision: { gap: STUDIO_SPACE.xxs, paddingHorizontal: STUDIO_SPACE.sm },
  decisionTitle: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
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
    paddingHorizontal: STUDIO_SPACE.xxs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accentLine,
    borderRadius: STUDIO_RADIUS.control,
  },
  actionPrimary: { flexGrow: 1.3, borderColor: STUDIO_COLORS.accentFill, backgroundColor: STUDIO_COLORS.accentFill },
  actionText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  actionPrimaryText: { color: STUDIO_COLORS.onAccent, fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.74 },
});
