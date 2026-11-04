import { Feather } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import { useEditor, useEditorDispatch } from "../../state/useEditor";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import VideoPanel from "../VideoPanel";
import FadeInView from "../motion/FadeInView";
import FormationReviewSequence from "./FormationReviewSequence";
import { buildReviewSequence, type ReviewSequenceItem } from "./reviewSequenceModel";
import {
  buildFormationReviewPresentation,
  buildIdentityResolutionSteps,
  type FormationReviewGroup,
  type FormationReviewPresentation,
  type IdentityReviewDecision,
} from "./reviewPresentation";
import { buildReviewVideoLabels, type ReviewVideoLabel } from "./reviewVideoOverlay";
import { formatTimeRange } from "../../utils/formatTime";

export interface ReviewStepProps {
  pendingApplication: boolean;
  onSelectReviewSource?: (source: "current" | "preview") => void;
  analysisError?: string | null;
  onRetryAnalysis?: () => void;
  onPrepareVideo?: () => void;
  onApplyAnalysis: () => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: () => void;
  onResolveIssue: (formationId: string, issueId: string, dancerId?: number) => void;
  onConfirmFormationReview: (formationId: string) => void;
  onConfirmTransitionReview: (transitionId: string) => void;
  onRelinkVideo: () => void;
}

type ReviewLabelSource = Omit<Parameters<typeof buildReviewVideoLabels>[0], "currentTime">;

/**
 * The only part of the review step that follows the playhead. It subscribes to
 * the full editor state so the labels track the video at ~10 Hz while the rest
 * of ReviewStep (sequence, decisions, cards) only re-renders on real changes.
 */
function ReviewVideo({
  labelSource,
  showEmptyHint,
  onRelinkVideo,
}: {
  labelSource: ReviewLabelSource | null;
  showEmptyHint: boolean;
  onRelinkVideo: () => void;
}) {
  const { state: editor } = useEditor();
  const currentTime = editor.currentTime;
  const reviewLabels: ReviewVideoLabel[] = useMemo(
    () => labelSource ? buildReviewVideoLabels({ ...labelSource, currentTime }) : [],
    [labelSource, currentTime],
  );
  return (
    <>
      <VideoPanel reviewLabels={reviewLabels} onRelinkVideo={onRelinkVideo} />
      {showEmptyHint && reviewLabels.length === 0 ? (
        <Text style={styles.videoHint}>这个时刻没有看清人物，请前后拖动视频再确认。</Text>
      ) : null}
    </>
  );
}

export default function ReviewStep({
  pendingApplication,
  onSelectReviewSource,
  analysisError,
  onRetryAnalysis,
  onPrepareVideo,
  onApplyAnalysis,
  onOpenFormation,
  onCreateFormation,
  onResolveIssue,
  onConfirmFormationReview,
  onConfirmTransitionReview,
  onRelinkVideo,
}: ReviewStepProps) {
  const { state } = useChoreography();
  const editorDispatch = useEditorDispatch();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const emptyPreview = state.analysisPreview != null && state.analysisPreview.formations.length === 0;
  const previewAnalysis = state.reviewSource === "preview" && !emptyPreview
    ? state.analysisPreview
    : null;
  const canApplyAnalysis = pendingApplication && previewAnalysis !== null;
  const displayedAnalysis = previewAnalysis ?? state.autoAnalysis;
  const coverage = (state.reviewSource === "preview" ? state.analysisPreview : state.autoAnalysis)?.targetCoverage;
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
    () => buildReviewSequence(formations, transitions, videoDuration),
    [formations, transitions, videoDuration],
  );
  const pendingTransitionCount = sequence.filter(
    (item) => item.type === "transition" && item.transition.needsReview,
  ).length;
  const preferredItemId = reviewPresentation.groups[0]?.formation.formationId ??
    sequence[0]?.id ?? null;
  const selectedItem = sequence.find((item) => item.id === selectedItemId) ?? null;
  const selectedFormation = formationForItem(selectedItem);
  const currentGroup = reviewPresentation.groups.find(
    (group) => group.formation.formationId === selectedFormation?.formationId,
  ) ?? null;
  const currentDecision = currentGroup?.identityDecisions[0] ?? null;
  const selectedFormationIndex = selectedFormation
    ? sequence.findIndex((item) =>
        item.type === "formation" && item.formation.formationId === selectedFormation.formationId,
      )
    : -1;
  const previousItem = selectedFormationIndex > 0 ? sequence[selectedFormationIndex - 1] : null;
  const inboundTransition = previousItem?.type === "transition" ? previousItem : null;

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

  const confirmCurrentFormation = () => {
    if (!hasPlayableVideo) return;
    if (selectedItem?.type === "transition") {
      if (selectedItem.transition.needsReview) onConfirmTransitionReview(selectedItem.transition.transitionId);
      return;
    }
    if (!selectedFormation) return;
    onConfirmFormationReview(selectedFormation.formationId);
    if (inboundTransition?.transition.needsReview) {
      onConfirmTransitionReview(inboundTransition.transition.transitionId);
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <View style={styles.column}>
      <View style={styles.heading}>
        <Text style={styles.eyebrow}>复核</Text>
        <Text style={styles.title}>
          {state.reviewSource === "preview" && emptyPreview ? "未生成可用队形"
            : formations.length === 0 ? "还没有队形"
            : previewAnalysis ? "分析预览 · 尚未采用" : reviewPresentation.affectedFormationCount > 0
            ? `${reviewPresentation.affectedFormationCount} 个队形需要你确认`
            : pendingTransitionCount > 0 ? `${pendingTransitionCount} 段过渡需要你确认`
            : "队形已经准备好"}
        </Text>
        <Text style={styles.subtitle}>{state.reviewSource === "preview" && emptyPreview
          ? "本次分析没有生成可用队形，原始记录和现有作品均已保留。"
          : previewAnalysis
          ? state.choreography.formations.length > 0
            ? "当前作品保持不变。采用预览后才会替换当前队形。"
            : "预览采用后才能编辑，可先核对下方队形。"
          : hasPlayableVideo ? "先看视频里的真人，再核对下方队形。" : "可以浏览和编辑队形；人物身份复核需要原视频。"}</Text>
        {pendingTransitionCount > 0 && (previewAnalysis || reviewPresentation.affectedFormationCount > 0) ? (
          <Text style={styles.subtitle}>{pendingTransitionCount} 段过渡需要你确认，请选择过渡卡对照视频。</Text>
        ) : null}
        {state.analysisPreview && onSelectReviewSource ? (
          <View accessibilityRole="tablist" style={styles.actions}>
            {(["current", "preview"] as const).map((source) => (
              <Pressable key={source} accessibilityRole="tab"
                accessibilityLabel={source === "current" ? "当前队形" : "分析预览"}
                accessibilityState={{ selected: state.reviewSource === source }}
                aria-selected={state.reviewSource === source}
                style={state.reviewSource === source ? styles.primaryButton : styles.secondaryButton}
                onPress={() => { setSelectedItemId(null); onSelectReviewSource(source); }}>
                <Text style={state.reviewSource === source ? styles.selectedSourceText : styles.secondaryButtonText}>{source === "current" ? "当前队形" : "分析预览"}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {previewAnalysis && state.choreography.formations.length > 0 && onSelectReviewSource ? (
          <Pressable accessibilityRole="button" accessibilityLabel="返回当前队形"
            style={styles.secondaryButton}
            onPress={() => { setSelectedItemId(null); onSelectReviewSource("current"); }}>
            <Text style={styles.secondaryButtonText}>返回当前队形</Text>
          </Pressable>
        ) : null}
        {onPrepareVideo ? (
          <Pressable accessibilityRole="button" accessibilityLabel="视频与分析"
            style={({ pressed }) => [styles.chipButton, pressed && styles.pressed]} onPress={onPrepareVideo}>
            <Feather name="film" size={14} color={STUDIO_COLORS.accent} />
            <Text style={styles.secondaryButtonText}>视频与分析</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.videoCard}>
        {coverage ? (
          <View accessibilityRole="alert" style={styles.questionCard}>
            <Text style={styles.questionTitle}>跟踪覆盖：{coverage.usableFrameCount}/{coverage.totalFrameCount} 帧</Text>
            <Text style={styles.questionText}>
              {coverage.firstRejectedTime !== undefined
                ? `从 ${coverage.firstRejectedTime.toFixed(1)} 秒起存在未跟住的片段；这些片段没有生成队形，跟丢的人不会自动接回。原始记录已保留，可导出项目排查。`
                : "所选舞者在抽样帧中都有跟踪结果，仍需对照视频检查是否串人。"}
              {state.calibration?.calibrated ? "" : " 尚未校准舞台，当前只是画面投影，不是准确俯视位置。"}
            </Text>
          </View>
        ) : null}
        {analysisError || emptyPreview ? (
          <View accessibilityRole="alert" style={styles.questionCard}>
            <Text style={styles.questionTitle}>上次分析未完成</Text>
            <Text style={styles.questionText}>
              {analysisError ?? "没有可用的分析队形，现有队形已保留。"}
            </Text>
            {onRetryAnalysis && hasPlayableVideo ? (
              <Pressable accessibilityRole="button" accessibilityLabel="重新分析"
                style={styles.secondaryButton} onPress={onRetryAnalysis}>
                <Text style={styles.secondaryButtonText}>重新分析</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <ReviewVideo
          labelSource={reviewLabelSource}
          showEmptyHint={hasPlayableVideo && currentDecision !== null}
          onRelinkVideo={onRelinkVideo}
        />
      </View>
      {!hasPlayableVideo && state.videoStatus !== "loading" ? (
        <View style={styles.noticeRow}>
          <Feather name="link-2" size={16} color={STUDIO_COLORS.warning} />
          <Text style={styles.noticeText}>
            {state.videoError?.message ?? "重新关联原视频后即可继续复核人物身份。"}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="重新关联视频"
            style={({ pressed }) => [styles.chipButton, pressed && styles.pressed]} onPress={onRelinkVideo}>
            <Text style={styles.secondaryButtonText}>重新关联</Text>
          </Pressable>
        </View>
      ) : null}

      <FadeInView key={selectedItemId ?? "none"}>
      <CurrentReviewQuestion
        item={selectedItem}
        group={currentGroup}
        decision={currentDecision}
        formation={selectedFormation}
        detailsExpanded={detailsExpanded}
        canOpenFormation={previewAnalysis === null}
        canReviewVideo={hasPlayableVideo}
        confirmIncludesTransition={inboundTransition?.transition.needsReview === true}
        onToggleDetails={() => setDetailsExpanded((value) => !value)}
        onResolve={resolveCurrentDecision}
        onConfirm={confirmCurrentFormation}
        onOpenFormation={onOpenFormation}
      />
      </FadeInView>

      <FormationReviewSequence
        formations={formations}
        transitions={transitions}
        videoDuration={videoDuration}
        selectedItemId={selectedItemId}
        onSelect={selectItem}
      />

      {canApplyAnalysis ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="使用这些队形"
          style={({ pressed }) => [styles.applyButton, pressed && styles.pressed]}
          onPress={onApplyAnalysis}
        >
          <Feather name="check" size={18} color={STUDIO_COLORS.text} />
          <Text style={styles.applyText}>使用这些队形</Text>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="手动创建队形"
          style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}
          onPress={onCreateFormation}
        >
          <Feather name="plus" size={18} color={STUDIO_COLORS.accent} />
          <Text style={styles.createText}>手动创建队形</Text>
        </Pressable>
      )}
      </View>
    </ScrollView>
  );
}

function CurrentReviewQuestion({
  item,
  group,
  decision,
  formation,
  detailsExpanded,
  canOpenFormation,
  canReviewVideo,
  confirmIncludesTransition,
  onToggleDetails,
  onResolve,
  onConfirm,
  onOpenFormation,
}: {
  item: ReviewSequenceItem | null;
  group: FormationReviewGroup | null;
  decision: IdentityReviewDecision | null;
  formation: Formation | null;
  detailsExpanded: boolean;
  canOpenFormation: boolean;
  canReviewVideo: boolean;
  confirmIncludesTransition: boolean;
  onToggleDetails: () => void;
  onResolve: (dancerId?: number) => void;
  onConfirm: () => void;
  onOpenFormation: (formationId: string) => void;
}) {
  if (item?.type === "transition") {
    return (
      <View style={item.transition.needsReview ? styles.questionCard : styles.infoCard}>
        <Text style={styles.questionTitle}>{item.transition.needsReview ? "这个过渡需要你确认" : "这个过渡已经确认"}</Text>
        <Text style={styles.questionText}>{canReviewVideo
          ? "正在查看两个队形之间的移动。播放视频，观察舞者怎样从上一个队形走到下一个队形。"
          : "重新关联原视频后，才能确认这段过渡。"}</Text>
        {canReviewVideo && item.transition.needsReview ? (
          <Pressable accessibilityRole="button" accessibilityLabel="过渡正确"
            style={styles.primaryButton} onPress={onConfirm}>
            <Text style={styles.primaryButtonText}>过渡正确</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
  if (!formation) {
    return <View style={styles.clearCard}><Text style={styles.clearText}>还没有可预览的队形</Text></View>;
  }
  const editButton = canOpenFormation ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="打开编辑"
      accessibilityState={{ disabled: false }}
      disabled={false}
      style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
      onPress={() => onOpenFormation(formation.formationId)}
    >
      <Text style={styles.secondaryButtonText}>打开编辑</Text>
    </Pressable>
  ) : null;

  const needsDecision = canReviewVideo && (decision !== null || Boolean(group?.diagnosticSummary) || formation.needsReview);
  return (
    <View style={needsDecision ? styles.questionCard : styles.infoCard}>
      {!canReviewVideo ? (
        <>
          <Text style={styles.questionTitle}>{canOpenFormation ? "可以继续编辑队形" : "正在查看待采用队形"}</Text>
          <Text style={styles.questionText}>队形可以直接编辑；视频可播放后再确认人物身份。</Text>
          {editButton}
        </>
      ) : decision ? (
        <>
          <Text style={styles.questionTitle}>画面中标记为 {decision.dancerId} 的人是谁？</Text>
          <Text style={styles.questionText}>播放视频，确认编号是否贴在正确的人身上。</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`就是舞者 ${decision.dancerId}`}
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
              onPress={() => onResolve()}
            >
              <Text style={styles.primaryButtonText}>就是舞者 {decision.dancerId}</Text>
            </Pressable>
            {decision.candidateDancerIds.map((candidate) => (
              <Pressable
                key={candidate}
                accessibilityRole="button"
                accessibilityLabel={`改为舞者 ${candidate}`}
                style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                onPress={() => onResolve(candidate)}
              >
                <Text style={styles.secondaryButtonText}>改为舞者 {candidate}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : group?.diagnosticSummary || formation.needsReview ? (
        <>
          <Text style={styles.questionTitle}>{group?.diagnosticSummary ? "这里有一段没看清" : "这个队形需要你确认"}</Text>
          <Text style={styles.questionText}>{confirmIncludesTransition
            ? "播放视频检查这个队形，以及从上一队形移动到这里的过渡。"
            : "播放视频看看这个队形是否正确。"}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={confirmIncludesTransition ? "队形与过渡正确" : "队形正确"}
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
              onPress={onConfirm}
            >
              <Text style={styles.primaryButtonText}>{confirmIncludesTransition ? "队形与过渡正确" : "队形正确"}</Text>
            </Pressable>
            {editButton}
          </View>
        </>
      ) : (
        <>
          <Text style={styles.questionTitle}>这个队形已经确认</Text>
          <Text style={styles.questionText}>{canOpenFormation ? "可以继续查看下一个队形，或进入编辑页微调。" : "可以继续查看下一个队形，确认后采用预览。"}</Text>
          {editButton}
        </>
      )}

      {group ? (
        <View style={styles.details}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="识别详情"
            accessibilityState={{ expanded: detailsExpanded }}
            style={styles.detailsButton}
            onPress={onToggleDetails}
          >
            <Text style={styles.detailsButtonText}>识别详情</Text>
            <Feather name={detailsExpanded ? "chevron-up" : "chevron-down"} size={16} color={STUDIO_COLORS.muted} />
          </Pressable>
          {detailsExpanded ? (
            <View style={styles.detailsBody}>
              {decision ? (
                <>
                  <Text style={styles.detailText}>时间：{formatTimeRange(decision.startTime, decision.endTime)}</Text>
                  <Text style={styles.detailText}>参考来源：{decision.sourceTrackIds.join("、") || "无"}</Text>
                  <Text style={styles.detailText}>识别值：{decision.confidence.toFixed(2)}</Text>
                </>
              ) : null}
              {group.diagnosticSummary ? (
                <>
                  <Text style={styles.detailText}>时间：{formatTimeRange(group.diagnosticSummary.startTime, group.diagnosticSummary.endTime)}</Text>
                  <Text style={styles.detailText}>标记：{group.diagnosticSummary.reasons.join("、")}</Text>
                </>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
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
  scroll: { flex: 1 },
  content: { paddingVertical: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.xl },
  column: { width: "100%", maxWidth: 960, alignSelf: "center", gap: STUDIO_SPACE.md },
  heading: { gap: STUDIO_SPACE.xxs, paddingHorizontal: STUDIO_SPACE.md },
  eyebrow: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  title: { color: STUDIO_COLORS.text, fontSize: 22, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  videoCard: {
    marginHorizontal: STUDIO_SPACE.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  videoHint: { marginHorizontal: STUDIO_SPACE.md, color: STUDIO_COLORS.warning, fontSize: 12, lineHeight: 18 },
  questionCard: {
    marginHorizontal: STUDIO_SPACE.md,
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.warning,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  infoCard: {
    marginHorizontal: STUDIO_SPACE.md,
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  noticeRow: {
    marginHorizontal: STUDIO_SPACE.md,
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
  chipButton: {
    minHeight: 44,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentSoft,
  },
  questionTitle: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  questionText: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  primaryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.onAccent, fontSize: 13, fontWeight: "800" },
  secondaryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  secondaryButtonText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
  selectedSourceText: { color: STUDIO_COLORS.onAccent, fontSize: 13, fontWeight: "800" },
  details: { borderTopWidth: 1, borderTopColor: STUDIO_COLORS.hairline, paddingTop: STUDIO_SPACE.xs },
  detailsButton: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  detailsButtonText: { color: STUDIO_COLORS.muted, fontSize: 12, fontWeight: "700" },
  detailsBody: { gap: STUDIO_SPACE.xxs, paddingBottom: STUDIO_SPACE.xs },
  detailText: { color: STUDIO_COLORS.muted, fontSize: 11, lineHeight: 16 },
  clearCard: { marginHorizontal: STUDIO_SPACE.md, padding: STUDIO_SPACE.sm, borderRadius: STUDIO_RADIUS.compact, backgroundColor: STUDIO_COLORS.surface },
  clearText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  applyButton: {
    minHeight: 52,
    marginHorizontal: STUDIO_SPACE.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  applyText: { color: STUDIO_COLORS.onAccent, fontSize: 15, fontWeight: "800" },
  createButton: {
    minHeight: 48,
    marginHorizontal: STUDIO_SPACE.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  createText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.74 },
});
