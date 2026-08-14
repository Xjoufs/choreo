import { Feather } from "@expo/vector-icons";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import type { Formation } from "../../types/formation";
import type { FormationTransition } from "../../types/nativePose";
import FormationTimeline from "../FormationTimeline";
import FormationViewerStage from "../FormationViewerStage";
import {
  buildFormationReviewPresentation,
  buildIdentityResolutionSteps,
  toggleExpandedPreviewFormation,
  type FormationReviewGroup,
  type IdentityReviewDecision,
} from "./reviewPresentation";

export interface ReviewStepProps {
  pendingApplication: boolean;
  onApplyAnalysis: () => void;
  onOpenFormation: (formationId: string) => void;
  onCreateFormation: () => void;
  onResolveIssue: (formationId: string, issueId: string, dancerId?: number) => void;
  onConfirmFormationReview: (formationId: string) => void;
  onConfirmTransitionReview: (transitionId: string) => void;
}

export default function ReviewStep({
  pendingApplication,
  onApplyAnalysis,
  onOpenFormation,
  onCreateFormation,
  onResolveIssue,
  onConfirmFormationReview,
  onConfirmTransitionReview,
}: ReviewStepProps) {
  const { state } = useChoreography();
  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null);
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
  const reviewPresentation = buildFormationReviewPresentation(
    formations,
    videoDuration,
  );
  const summary = `${formations.length} 个队形，${reviewPresentation.affectedFormationCount} 个需要复核`;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <View style={styles.heading}>
        <Text style={styles.eyebrow}>复核</Text>
        <Text style={styles.title}>{summary}</Text>
        <Text style={styles.subtitle}>
          {pendingApplication
            ? "先确认识别结果，再进入每个队形的独立编辑页面。"
            : "点击队形进入全屏编辑；长按可多选管理。"}
        </Text>
      </View>

      {pendingApplication ? (
        <>
          <View style={styles.previewList}>
            {formations.map((formation, index) => (
              <PreviewFormation
                key={formation.formationId}
                formation={formation}
                index={index}
                expanded={expandedPreviewId === formation.formationId}
                onToggle={() => {
                  setExpandedPreviewId((current) =>
                    toggleExpandedPreviewFormation(current, formation.formationId),
                  );
                }}
              />
            ))}
          </View>
          <IssueGroups
            groups={reviewPresentation.groups}
            onResolveIssue={onResolveIssue}
            onConfirmFormationReview={onConfirmFormationReview}
          />
          <TransitionGroups
            formations={formations}
            transitions={transitions}
            videoDuration={videoDuration}
            onConfirmTransitionReview={onConfirmTransitionReview}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="使用这些队形"
            style={({ pressed }) => [styles.applyButton, pressed && styles.pressed]}
            onPress={onApplyAnalysis}
          >
            <Feather name="check" size={18} color={STUDIO_COLORS.text} />
            <Text style={styles.applyText}>使用这些队形</Text>
          </Pressable>
        </>
      ) : (
        <>
          <IssueGroups
            groups={reviewPresentation.groups}
            onResolveIssue={onResolveIssue}
            onConfirmFormationReview={onConfirmFormationReview}
          />
          <TransitionGroups
            formations={formations}
            transitions={transitions}
            videoDuration={videoDuration}
            onConfirmTransitionReview={onConfirmTransitionReview}
          />
          <View style={styles.timelineCard}>
            <FormationTimeline onFormationPress={onOpenFormation} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="手动创建队形"
            style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}
            onPress={onCreateFormation}
          >
            <Feather name="plus" size={18} color={STUDIO_COLORS.accent} />
            <Text style={styles.createText}>手动创建队形</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

function PreviewFormation({
  formation,
  index,
  expanded,
  onToggle,
}: {
  formation: Formation;
  index: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <View style={styles.previewDisclosure}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`队形 ${index + 1}，只读预览`}
        accessibilityState={{ expanded }}
        style={({ pressed }) => [styles.previewCard, pressed && styles.pressed]}
        onPress={onToggle}
      >
        <View style={styles.previewIcon}>
          <Feather name="users" size={18} color={STUDIO_COLORS.accent} />
        </View>
        <View style={styles.previewCopy}>
          <Text style={styles.previewTitle}>{formation.name}</Text>
          <Text style={styles.previewMeta}>
            {formatTime(formation.videoTime)} · {formation.dancers.length} 人
          </Text>
        </View>
        <Text style={styles.readOnlyLabel}>预览</Text>
        <Feather
          name={expanded ? "chevron-up" : "chevron-down"}
          size={18}
          color={STUDIO_COLORS.accent}
        />
      </Pressable>
      {expanded ? (
        <View style={styles.previewStage}>
          <FormationViewerStage dancers={formation.dancers} />
        </View>
      ) : null}
    </View>
  );
}

function IssueGroups({
  groups,
  onResolveIssue,
  onConfirmFormationReview,
}: {
  groups: FormationReviewGroup[];
  onResolveIssue: ReviewStepProps["onResolveIssue"];
  onConfirmFormationReview: ReviewStepProps["onConfirmFormationReview"];
}) {
  if (groups.length === 0) {
    return (
      <View style={styles.clearCard}>
        <Feather name="check-circle" size={20} color={STUDIO_COLORS.success} />
        <Text style={styles.clearText}>当前没有需要确认的队形</Text>
      </View>
    );
  }

  return (
    <View style={styles.issueGroups}>
      {groups.map(({ formation, diagnosticSummary, identityDecisions }) => (
        <View key={formation.formationId} style={styles.issueGroup}>
          <Text style={styles.issueGroupTitle}>{formation.name}</Text>
          {diagnosticSummary ? (
            <View style={styles.diagnosticSummary}>
              <View style={styles.issueHeader}>
                <Text style={styles.issueTitle}>识别质量需要确认</Text>
                <Text style={styles.issueTime}>
                  {formatRange(diagnosticSummary.startTime, diagnosticSummary.endTime)}
                </Text>
              </View>
              <Text style={styles.issueReason}>
                低置信度和暂时漏检已合并为队形级提示。请查看预览后确认，不需要逐条处理。
              </Text>
            </View>
          ) : null}
          {identityDecisions.map((decision) => (
            <IdentityDecisionCard
              key={`${formation.formationId}-${decision.dancerId}`}
              decision={decision}
              onResolve={(dancerId) => {
                for (const step of buildIdentityResolutionSteps(
                  decision.issueIds,
                  dancerId,
                )) {
                  onResolveIssue(
                    formation.formationId,
                    step.issueId,
                    step.dancerId,
                  );
                }
              }}
            />
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`接受此队形：${formation.name}`}
            style={({ pressed }) => [styles.confirmButton, pressed && styles.pressed]}
            onPress={() => onConfirmFormationReview(formation.formationId)}
          >
            <Feather name="check" size={16} color={STUDIO_COLORS.text} />
            <Text style={styles.confirmButtonText}>接受此队形</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

function TransitionGroups({
  formations,
  transitions,
  videoDuration,
  onConfirmTransitionReview,
}: {
  formations: Formation[];
  transitions: FormationTransition[];
  videoDuration?: number;
  onConfirmTransitionReview: ReviewStepProps["onConfirmTransitionReview"];
}) {
  const pendingTransitions = transitions.filter((transition) => transition.needsReview);
  if (pendingTransitions.length === 0) return null;

  const names = new Map(
    formations.map((formation) => [formation.formationId, formation.name]),
  );

  return (
    <View style={styles.transitionGroups}>
      <Text style={styles.transitionHeading}>过渡待确认</Text>
      {pendingTransitions.map((transition) => (
        <View key={transition.transitionId} style={styles.transitionCard}>
          <View style={styles.transitionCopy}>
            <Text style={styles.transitionTitle}>
              {names.get(transition.fromFormationId) ?? "上一队形"}
              {" → "}
              {names.get(transition.toFormationId) ?? "下一队形"}
            </Text>
            <Text style={styles.transitionTime}>
              {formatRange(transition.startTime, transition.endTime, videoDuration)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="确认过渡"
            style={({ pressed }) => [styles.confirmButton, pressed && styles.pressed]}
            onPress={() => onConfirmTransitionReview(transition.transitionId)}
          >
            <Text style={styles.confirmButtonText}>确认过渡</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

function IdentityDecisionCard({
  decision,
  onResolve,
}: {
  decision: IdentityReviewDecision;
  onResolve: (dancerId?: number) => void;
}) {
  return (
    <View style={styles.issueCard}>
      <View style={styles.issueHeader}>
        <Text style={styles.issueTitle}>舞者 {decision.dancerId} 的身份</Text>
        <Text style={styles.issueTime}>
          {formatRange(decision.startTime, decision.endTime)}
        </Text>
      </View>
      <Text style={styles.issueReason}>选择正确的舞者，重复时段会一起处理。</Text>
      <View style={styles.issueActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="接受当前判断"
          style={({ pressed }) => [styles.issueButton, pressed && styles.pressed]}
          onPress={() => onResolve()}
        >
          <Text style={styles.issueButtonText}>接受</Text>
        </Pressable>
        {decision.candidateDancerIds
          .filter((candidate) => candidate !== decision.dancerId)
          .map((candidate) => (
            <Pressable
              key={candidate}
              accessibilityRole="button"
              accessibilityLabel={`更正为舞者 ${candidate}`}
              style={({ pressed }) => [styles.issueButton, styles.correctButton, pressed && styles.pressed]}
              onPress={() => onResolve(candidate)}
            >
              <Text style={styles.correctButtonText}>更正为舞者 {candidate}</Text>
            </Pressable>
          ))}
      </View>
    </View>
  );
}

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatRange(
  rawStartTime: number,
  rawEndTime: number,
  videoDuration?: number,
): string {
  const maximum = Number.isFinite(videoDuration) && (videoDuration ?? 0) > 0
    ? videoDuration!
    : Number.POSITIVE_INFINITY;
  const safeStartTime = Number.isFinite(rawStartTime) ? rawStartTime : 0;
  const safeEndTime = Number.isFinite(rawEndTime) ? rawEndTime : safeStartTime;
  const startTime = Math.min(maximum, Math.max(0, safeStartTime));
  const endTime = Math.max(startTime, Math.min(maximum, Math.max(0, safeEndTime)));
  if (startTime === endTime) return formatTime(startTime);
  return `${formatTime(startTime)}–${formatTime(endTime)}`;
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { gap: STUDIO_SPACE.md, padding: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.xl },
  heading: { gap: STUDIO_SPACE.xxs },
  eyebrow: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  title: { color: STUDIO_COLORS.text, fontSize: 22, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  previewList: { gap: STUDIO_SPACE.xs },
  previewDisclosure: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  previewCard: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
  },
  previewStage: { padding: STUDIO_SPACE.sm, paddingTop: 0 },
  previewIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  previewCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  previewTitle: { color: STUDIO_COLORS.text, fontSize: 14, fontWeight: "800" },
  previewMeta: { color: STUDIO_COLORS.muted, fontSize: 11 },
  readOnlyLabel: { color: STUDIO_COLORS.accent, fontSize: 11, fontWeight: "800" },
  issueGroups: { gap: STUDIO_SPACE.sm },
  issueGroup: {
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.warning,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  issueGroupTitle: { color: STUDIO_COLORS.warning, fontSize: 13, fontWeight: "800" },
  diagnosticSummary: {
    gap: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.xs,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  issueCard: {
    gap: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.xs,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  issueHeader: { flexDirection: "row", justifyContent: "space-between", gap: STUDIO_SPACE.sm },
  issueTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  issueTime: { color: STUDIO_COLORS.muted, fontSize: 11, fontWeight: "700" },
  issueReason: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 18 },
  issueActions: { flexDirection: "row", flexWrap: "wrap", gap: STUDIO_SPACE.xs },
  issueButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accent,
  },
  issueButtonText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  correctButton: { borderWidth: 1, borderColor: STUDIO_COLORS.accent, backgroundColor: "transparent" },
  correctButtonText: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  confirmButton: {
    minHeight: 44,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xxs,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accent,
  },
  confirmButtonText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  transitionGroups: { gap: STUDIO_SPACE.xs },
  transitionHeading: { color: STUDIO_COLORS.warning, fontSize: 13, fontWeight: "800" },
  transitionCard: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.warning,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  transitionCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  transitionTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  transitionTime: { color: STUDIO_COLORS.muted, fontSize: 11, fontWeight: "700" },
  clearCard: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  clearText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  timelineCard: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
  },
  applyButton: {
    minHeight: 52,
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
