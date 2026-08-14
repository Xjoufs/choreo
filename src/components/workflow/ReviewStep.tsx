import { Feather } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE } from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import { useEditor } from "../../state/useEditor";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import VideoPanel from "../VideoPanel";
import FormationReviewSequence from "./FormationReviewSequence";
import { buildReviewSequence, type ReviewSequenceItem } from "./reviewSequenceModel";
import {
  buildFormationReviewPresentation,
  buildIdentityResolutionSteps,
  type FormationReviewGroup,
  type IdentityReviewDecision,
} from "./reviewPresentation";
import { buildReviewVideoLabels } from "./reviewVideoOverlay";

export interface ReviewStepProps {
  pendingApplication: boolean;
  onApplyAnalysis: () => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: () => void;
  onResolveIssue: (formationId: string, issueId: string, dancerId?: number) => void;
  onConfirmFormationReview: (formationId: string) => void;
  onConfirmTransitionReview: (transitionId: string) => void;
  onRelinkVideo: () => void;
}

export default function ReviewStep({
  pendingApplication,
  onApplyAnalysis,
  onOpenFormation,
  onCreateFormation,
  onResolveIssue,
  onConfirmFormationReview,
  onConfirmTransitionReview,
  onRelinkVideo,
}: ReviewStepProps) {
  const { state } = useChoreography();
  const { state: editor, dispatch: editorDispatch } = useEditor();
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const previewAnalysis = state.autoAnalysis?.applicationStatus === "preview"
    ? state.autoAnalysis
    : null;
  const formations = previewAnalysis
    ? previewAnalysis.formations
    : state.choreography.formations;
  const transitions = previewAnalysis
    ? previewAnalysis.formationTransitions
    : state.formationTransitions;
  const videoDuration = state.videoInfo?.duration;
  const reviewPresentation = buildFormationReviewPresentation(formations, videoDuration);
  const sequence = useMemo(
    () => buildReviewSequence(formations, transitions, videoDuration),
    [formations, transitions, videoDuration],
  );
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
  const reviewLabels = state.videoStatus === "loaded" && selectedFormation && state.autoAnalysis
    ? buildReviewVideoLabels({
        frames: state.autoAnalysis.frames,
        dancers: selectedFormation.dancers,
        currentTime: editor.currentTime,
        sampleFps: state.autoAnalysis.sampleFps,
        highlightedTrackIds: currentDecision?.sourceTrackIds,
        reviewTrackLabels,
      })
    : [];

  const resolveCurrentDecision = (dancerId?: number) => {
    if (!selectedFormation || !currentDecision) return;
    for (const step of buildIdentityResolutionSteps(currentDecision.issueIds, dancerId)) {
      onResolveIssue(selectedFormation.formationId, step.issueId, step.dancerId);
    }
  };

  const confirmCurrentFormation = () => {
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
          {reviewPresentation.affectedFormationCount > 0
            ? `${reviewPresentation.affectedFormationCount} 个队形需要你确认`
            : "队形已经准备好"}
        </Text>
        <Text style={styles.subtitle}>先看视频里的真人，再核对下方队形。</Text>
      </View>

      <View style={styles.videoCard}>
        <VideoPanel reviewLabels={reviewLabels} onRelinkVideo={onRelinkVideo} />
      </View>
      {currentDecision && reviewLabels.length === 0 ? (
        <Text style={styles.videoHint}>这个时刻没有看清人物，请前后拖动视频再确认。</Text>
      ) : null}

      <CurrentReviewQuestion
        item={selectedItem}
        group={currentGroup}
        decision={currentDecision}
        formation={selectedFormation}
        detailsExpanded={detailsExpanded}
        canOpenFormation={!pendingApplication}
        onToggleDetails={() => setDetailsExpanded((value) => !value)}
        onResolve={resolveCurrentDecision}
        onConfirm={confirmCurrentFormation}
        onOpenFormation={onOpenFormation}
      />

      <FormationReviewSequence
        formations={formations}
        transitions={transitions}
        videoDuration={videoDuration}
        selectedItemId={selectedItemId}
        onSelect={selectItem}
      />

      {pendingApplication ? (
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
  onToggleDetails: () => void;
  onResolve: (dancerId?: number) => void;
  onConfirm: () => void;
  onOpenFormation: (formationId: string) => void;
}) {
  if (item?.type === "transition") {
    return (
      <View style={styles.questionCard}>
        <Text style={styles.questionTitle}>正在查看两个队形之间的移动</Text>
        <Text style={styles.questionText}>播放视频，观察舞者怎样从上一个队形走到下一个队形。</Text>
      </View>
    );
  }
  if (!formation) {
    return <View style={styles.clearCard}><Text style={styles.clearText}>还没有可预览的队形</Text></View>;
  }

  return (
    <View style={styles.questionCard}>
      {decision ? (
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
      ) : group?.diagnosticSummary ? (
        <>
          <Text style={styles.questionTitle}>这里有一段没看清</Text>
          <Text style={styles.questionText}>播放视频看看这个队形是否正确。</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="队形正确"
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
              onPress={onConfirm}
            >
              <Text style={styles.primaryButtonText}>队形正确</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开编辑"
              accessibilityState={{ disabled: !canOpenFormation }}
              disabled={!canOpenFormation}
              style={({ pressed }) => [styles.secondaryButton, !canOpenFormation && styles.disabled, pressed && styles.pressed]}
              onPress={() => onOpenFormation(formation.formationId)}
            >
              <Text style={styles.secondaryButtonText}>打开编辑</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <>
          <Text style={styles.questionTitle}>这个队形已经确认</Text>
          <Text style={styles.questionText}>可以继续查看下一个队形，或进入编辑页微调。</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开编辑"
            accessibilityState={{ disabled: !canOpenFormation }}
            disabled={!canOpenFormation}
            style={({ pressed }) => [styles.secondaryButton, !canOpenFormation && styles.disabled, pressed && styles.pressed]}
            onPress={() => onOpenFormation(formation.formationId)}
          >
            <Text style={styles.secondaryButtonText}>打开编辑</Text>
          </Pressable>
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
                  <Text style={styles.detailText}>时间：{formatRange(decision.startTime, decision.endTime)}</Text>
                  <Text style={styles.detailText}>参考来源：{decision.sourceTrackIds.join("、") || "无"}</Text>
                  <Text style={styles.detailText}>识别值：{decision.confidence.toFixed(2)}</Text>
                </>
              ) : null}
              {group.diagnosticSummary ? (
                <>
                  <Text style={styles.detailText}>时间：{formatRange(group.diagnosticSummary.startTime, group.diagnosticSummary.endTime)}</Text>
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

function formatRange(startTime: number, endTime: number): string {
  return `${formatTime(startTime)}–${formatTime(endTime)}`;
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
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
  questionTitle: { color: STUDIO_COLORS.text, fontSize: 16, fontWeight: "800" },
  questionText: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  primaryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accent,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  secondaryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  secondaryButtonText: { color: STUDIO_COLORS.accent, fontSize: 13, fontWeight: "800" },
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
    backgroundColor: STUDIO_COLORS.accent,
  },
  applyText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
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
  disabled: { opacity: 0.35 },
});
