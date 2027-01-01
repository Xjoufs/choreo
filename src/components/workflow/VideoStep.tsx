import { useState } from "react";
import { Feather } from "@expo/vector-icons";
import { Pressable, ScrollView, StyleSheet, Switch, Text, useWindowDimensions, View } from "react-native";

import {
  STUDIO_COLORS,
  STUDIO_RADIUS,
  STUDIO_SPACE,
} from "../../constants/theme";
import { useChoreography } from "../../state/useChoreography";
import type { StagePoint } from "../../types";
import VideoPanel from "../VideoPanel";
import { dancerNames } from "../../text/dancerNames";
import PressableScale from "../motion/PressableScale";
import { AnchorNamingScroll, type AnchorNamingPanelProps } from "./AnchorNamingPanel";
import { bestVideoText } from "./expectedPeople";
import { tx, txMark } from "../../i18n/tx";

export type TrackingModeChoice = "auto" | "tracker" | "conservative";

/** 窗口至少这么宽，底部按钮条才把「我自己摆队形 / 改队形」「返回队形」和主按钮排成一行。 */
const WIDE_ACTIONS_MIN_WIDTH = 700;

/** 分析入口「怎么跟人」三个选项的名字和说明。 */
export const TRACKING_MODE_TEXT: Record<TrackingModeChoice, { label: string; text: string }> = {
  auto: { label: txMark("自动"), text: txMark("人分得开时按位置和速度接得更远，挤在一起或交叉时改成保守。推荐。") },
  tracker: { label: txMark("积极"), text: txMark("一律按位置和速度往下接，没编号的最少；人挤在一起时更容易认错。") },
  conservative: { label: txMark("保守"), text: txMark("人一靠近就断开，认错最少，但没编号的时段最多。") },
};

/** 作品里已经有队形时点下去是打开现有的，不是从头摆：按钮照这样叫（盲审第十轮 4.24）。 */
const handworkLabel = (hasFormations: boolean) => hasFormations ? tx("改队形") : tx("我自己摆队形");

/** 视频太短（文案见 docs/video-identity-import.md 2.2）。点完名后的预检不再拦，改在编排谱顶部提示。 */
export type IdentityNoticeCard = { kind: "short-video"; durationSeconds: number };

export function describeIdentityNotice(notice: IdentityNoticeCard, hasFormations = false): {
  title: string; text: string; proceedLabel: string; declineLabel: string;
} {
  return {
    title: tx("视频太短"),
    text: tx("这段视频不到 20 秒，只放得下一个点名时刻，识别后无法自查。直接自己摆队形更快：在舞台上摆出每个人。"),
    proceedLabel: tx("仍要识别"),
    declineLabel: handworkLabel(hasFormations),
  };
}

export interface VideoStepProps {
  anchorNaming?: AnchorNamingPanelProps["naming"] | null;
  onSkipNaming?: () => void;
  onChangeAnchor?: () => void;
  onClearNaming?: () => void;
  onSelectDancer?: (dancer: number) => void;
  identityNotice?: IdentityNoticeCard | null;
  onAnswerIdentityNotice?: (proceed: boolean) => void;
  onPlaceNaming?: (point: StagePoint) => void;
  onUndoNaming?: () => void;
  onConfirmNamings?: () => void;
  /** 回上一次点名去看、去改。 */
  onPreviousNaming?: () => void;
  /** 第 3 次起这一页点完后就用已点的几次开始推断。 */
  onFinishNamingsEarly?: () => void;
  onCancelTargets?: () => void;
  /** 点名页"改人数"：当前人数与打开改人数卡片。 */
  expectedPeople?: number | null;
  onChangePeople?: () => void;
  /** 镜子线（新视频适配设计稿第四节）。 */
  mirror?: AnchorNamingPanelProps["mirror"];
  analysisError: string | null;
  calibrationMode: boolean;
  calibrationPoints: StagePoint[];
  onStartAnalysis: () => void;
  /**
   * 逐帧找人已经做完、还没出过结果（取消了，或者退出作品又打开）：按钮写「接着填人数」，点了直接问「几位舞者？」，不用再等一遍。
   * 以前照样写「开始识别」，看不出上次等的那几分钟还在。
   */
  scanDone?: boolean;
  /** 上次找完人了，但那份结果已经被系统清掉：说清为什么又要从头找（首页的卡片写着「点开接着做」）。 */
  scanLost?: boolean;
  /**
   * 点名点到一半的那一份（每点完一次就存；主人 2026-12-25，盲审第七轮 1.4）：按钮写「接着点名」，旁边留一个「重新点名」。
   * finished：上次说过「就用这几次」，接着就是推断，不再要人点。
   */
  savedNaming?: { rounds: number; people: number; finished: boolean } | null;
  /** 丢掉点到一半的那一份，从填人数开始。 */
  onRestartNaming?: () => void;
  /** 这个项目识别过（有识别结果）：按钮写「重新识别」，没识别过写「开始识别」。 */
  recognisedBefore?: boolean;
  /** 项目里已经有队形或识别结果时，按钮上方的一句话：再识别一次，原有的队形会怎样。 */
  existingWorkNote?: string;
  /** 测试选项：身份推断时用服装颜色辅助认人。不传 onToggleColourCues 时不显示开关。 */
  colourCues?: boolean;
  onToggleColourCues?: (value: boolean) => void;
  /** 主模型的跟踪方式（测试选项）。不传 onChangeTracking 时不显示。 */
  tracking?: TrackingModeChoice;
  onChangeTracking?: (mode: TrackingModeChoice) => void;
  onCreateManually: () => void;
  /** 这个作品开着镜像看：点名页据此说明画面没有翻。 */
  viewMirrored?: boolean;
  onReviewFormations?: () => void;
  onRelinkVideo: () => void;
  onToggleCalibration: () => void;
  onClearCalibration: () => void;
  onCalibrationPoint: (point: StagePoint) => void;
  /** 校准时撤销上一点、全部重来。 */
  onUndoCalibrationPoint?: () => void;
  onResetCalibrationPoints?: () => void;
  /**
   * 这一页现在只用来标地面（识别途中从「几位舞者？」卡片进来，标完回卡片）。传了就只留视频和标地面的东西：
   * 不写「准备舞蹈视频」、不放「开始识别」「我自己摆队形」。以前照搬整页，看上去像识别作废、要从头来（2026-12-24 盲审第四轮 3.7）。
   * 第 4 个角点完不马上走：先看到围出来的地面，不对可以重标，点「标好了，继续」才回去（同轮 3.8）。
   */
  floorOnly?: { onDone: () => void; onCancel: () => void };
}

export default function VideoStep({
  anchorNaming, onSkipNaming, onChangeAnchor, onClearNaming, onSelectDancer, identityNotice, onAnswerIdentityNotice,
  onPlaceNaming, onUndoNaming, onConfirmNamings, onPreviousNaming, onFinishNamingsEarly, onCancelTargets, expectedPeople = null, onChangePeople, mirror,
  analysisError,
  calibrationMode,
  calibrationPoints,
  onStartAnalysis,
  scanDone = false,
  scanLost = false,
  savedNaming = null,
  onRestartNaming,
  recognisedBefore = false,
  existingWorkNote,
  colourCues = false,
  onToggleColourCues,
  tracking = "auto",
  onChangeTracking,
  onCreateManually,
  viewMirrored,
  onReviewFormations,
  onRelinkVideo,
  onToggleCalibration,
  onClearCalibration,
  onCalibrationPoint,
  onUndoCalibrationPoint,
  onResetCalibrationPoints,
  floorOnly,
}: VideoStepProps) {
  const { state } = useChoreography();
  const hasPlayableVideo = Boolean(
    state.videoStatus === "loaded" &&
      state.videoInfo?.uri &&
      !state.videoInfo.uri.startsWith("mock://"),
  );
  const hasCalibration = state.calibration?.calibrated === true;
  const hasFormations = state.choreography.formations.length > 0;
  const hasVideoError = state.videoStatus === "error";
  // 缺片时只显示下面的重新选卡片。有地址的播放错误仍要留着播放器，才能点「重试」。
  const missingVideo = hasVideoError && !state.videoInfo?.uri;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  // 宽屏（iPad）底部一行放得下三个按钮；手机上只钉主按钮。
  const wideActions = windowWidth >= WIDE_ACTIONS_MIN_WIDTH;
  // 标地面是可选的一行入口，不再弹卡拦在「开始识别」前面（.workflow/dec-delivery/20-design.md 1.2）。
  const advancedSummary = [
    colourCues ? tx("已开服装颜色") : null,
    tracking !== "auto" ? tx(TRACKING_MODE_TEXT[tracking].label) : null,
  ].filter(Boolean).join(" · ");

  if (anchorNaming && onPlaceNaming && onUndoNaming && onSkipNaming && onConfirmNamings && onCancelTargets) {
    return (
      <AnchorNamingScroll
        style={styles.scroll}
        naming={anchorNaming}
        viewMirrored={viewMirrored}
        onPoint={onPlaceNaming}
        onUndo={onUndoNaming}
        onSkip={onSkipNaming}
        onChangeAnchor={onChangeAnchor}
        onClear={onClearNaming}
        onSelectDancer={onSelectDancer}
        onConfirm={onConfirmNamings}
        onPrevious={onPreviousNaming}
        onFinishEarly={onFinishNamingsEarly}
        onCancel={onCancelTargets}
        expectedPeople={expectedPeople}
        onChangePeople={onChangePeople}
        mirror={mirror}
        names={dancerNames(state.choreography.formations)}
      />
    );
  }

  if (identityNotice && onAnswerIdentityNotice) {
    const copy = describeIdentityNotice(identityNotice, hasFormations);
    return (
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View accessibilityRole="alert" style={styles.noticeCard}>
          <Text style={styles.title}>{copy.title}</Text>
          <Text style={styles.subtitle}>{copy.text}</Text>
        </View>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.proceedLabel}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
            onPress={() => onAnswerIdentityNotice(true)}>
            <Text style={styles.primaryButtonText}>{copy.proceedLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={copy.declineLabel}
            style={({ pressed }) => [styles.manualButton, pressed && styles.pressed]}
            onPress={() => {
              onAnswerIdentityNotice(false); onCreateManually();
            }}>
            <Text style={styles.manualButtonText}>{copy.declineLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tx("换一段视频")}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
            onPress={() => { onAnswerIdentityNotice(false); onRelinkVideo(); }}>
            <Text style={styles.secondaryButtonText}>{tx("换一段视频")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  const backButton = onReviewFormations ? (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("返回队形")}
      style={({ pressed }) => [styles.secondaryButton, wideActions && styles.barSecondary, pressed && styles.pressed]} onPress={onReviewFormations}>
      <Text style={styles.secondaryButtonText}>{tx("返回队形")}</Text>
    </Pressable>
  ) : null;
  const resuming = Boolean(savedNaming) || (scanDone && !recognisedBefore);
  const startLabel = savedNaming ? savedNaming.finished ? tx("接着识别") : tx("接着点名")
    : recognisedBefore ? tx("重新识别") : resuming ? tx("接着填人数") : tx("开始识别");
  // 接着点的时候说清上次点到哪、还剩什么要做；找人的结果被系统清掉时要先等它重新找一遍，点过的不受影响。
  const resumeText = savedNaming
    ? scanLost ? tx("上次按 {0} 位舞者点完了 {1} 次，编号都留着。只是找人的结果已经不在这台设备上了，要先重新逐帧找一遍，再接着往下做。", savedNaming.people, savedNaming.rounds)
      : savedNaming.finished ? tx("上次按 {0} 位舞者点完了 {1} 次，编号都留着。不用再点，接着就出结果。", savedNaming.people, savedNaming.rounds)
        : tx("上次按 {0} 位舞者点完了 {1} 次，编号都留着。从下一次接着点就行。", savedNaming.people, savedNaming.rounds)
    : tx("这段视频已经逐帧找完人了，不用再等。填上舞者人数，就接着点名。");
  const primaryButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={startLabel}
      accessibilityState={{ disabled: !hasPlayableVideo }}
      disabled={!hasPlayableVideo}
      style={({ pressed }) => [
        styles.primaryButton,
        wideActions && styles.barPrimary,
        !hasPlayableVideo && styles.disabled,
        pressed && styles.pressed,
      ]}
      onPress={onStartAnalysis}
    >
      <Feather name={resuming ? "users" : "activity"} size={18} color={STUDIO_COLORS.text} />
      <Text style={styles.primaryButtonText}>{startLabel}</Text>
    </Pressable>
  );
  const restartButton = savedNaming && onRestartNaming ? (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("重新点名")}
      accessibilityState={{ disabled: !hasPlayableVideo }} disabled={!hasPlayableVideo}
      style={({ pressed }) => [styles.secondaryButton, wideActions && styles.barSecondary, !hasPlayableVideo && styles.disabled, pressed && styles.pressed]}
      onPress={onRestartNaming}>
      <Text style={styles.secondaryButtonText}>{tx("重新点名")}</Text>
    </Pressable>
  ) : null;
  const manualButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={handworkLabel(hasFormations)}
      style={({ pressed }) => [styles.manualButton, wideActions && styles.barSecondary, pressed && styles.pressed]}
      onPress={onCreateManually}
    >
      <Feather name={hasFormations ? "edit-3" : "plus"} size={18} color={STUDIO_COLORS.accent} />
      <Text style={styles.manualButtonText}>{handworkLabel(hasFormations)}</Text>
    </Pressable>
  );

  // 标地面用的那一行（重标 / 清除 / 撤销上一点 / 全部重来 / 已选几个角）。平常跟在视频下面；
  // 只标地面的那一页把它钉在底部按钮上面：矮屏和横屏 iPad 上这一行原来被底栏压住一半，
  // 「撤销上一点」点不到（盲审第四轮 1.13 / 4.11）。
  const floorTools = hasPlayableVideo ? (
        <View testID="video-step-floor-tools" style={[styles.calibrationRow, floorOnly && wideActions && styles.floorToolsWide]}>
          {floorOnly && calibrationMode ? null : <Pressable
            accessibilityRole="button"
            accessibilityLabel={calibrationMode ? tx("取消标地面") : hasCalibration ? tx("重标地面") : tx("标地面四角")}
            accessibilityState={{ selected: calibrationMode }}
            style={({ pressed }) => [
              styles.secondaryButton,
              calibrationMode && styles.secondaryButtonActive,
              pressed && styles.pressed,
            ]}
            onPress={onToggleCalibration}
          >
            <Feather name="maximize" size={16} color={STUDIO_COLORS.text} />
            <Text style={styles.secondaryButtonText}>
              {calibrationMode ? tx("取消标地面") : hasCalibration ? tx("重标") : tx("标地面四角")}
            </Text>
          </Pressable>}
          {hasCalibration ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("清除标地面")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={onClearCalibration}
            >
              <Text style={styles.secondaryButtonText}>{tx("清除标地面")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode && onUndoCalibrationPoint ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("撤销上一点")}
              accessibilityState={{ disabled: calibrationPoints.length === 0 }}
              disabled={calibrationPoints.length === 0}
              style={({ pressed }) => [styles.secondaryButton, calibrationPoints.length === 0 && styles.disabledButton, pressed && styles.pressed]}
              onPress={onUndoCalibrationPoint}
            >
              <Text style={styles.secondaryButtonText}>{tx("撤销上一点")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode && onResetCalibrationPoints && calibrationPoints.length > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("全部重来")}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={onResetCalibrationPoints}
            >
              <Text style={styles.secondaryButtonText}>{tx("全部重来")}</Text>
            </Pressable>
          ) : null}
          {calibrationMode ? (
            <Text style={styles.calibrationHint}>{tx("已选")} {calibrationPoints.length}{tx("/4 个角点")}</Text>
          ) : hasCalibration ? (
            <Text style={styles.calibrationDone}>{tx("已标地面")}</Text>
          ) : null}
        </View>
  ) : null;
  return (
    <View style={styles.page}>
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {floorOnly ? (
        <View style={styles.intro}>
          <Text style={styles.eyebrow}>{tx("识别")}</Text>
          <Text style={styles.title}>{tx("标舞台地面")}</Text>
          <Text style={styles.subtitle}>{tx("在画面上点出地面的 4 个角。标完回到「几位舞者？」，已经找到的人不用重找。")}</Text>
        </View>
      ) : (
        <View style={styles.intro}>
          <Text style={styles.eyebrow}>{tx("视频")}</Text>
          <Text style={styles.title}>{resuming ? tx("接着识别") : tx("准备舞蹈视频")}</Text>
          <Text style={styles.subtitle}>{resuming ? resumeText
            : scanLost && !recognisedBefore ? tx("上次找人的结果已经不在这台设备上了，要重新逐帧找一遍。确认画面可播放，再开始识别。")
              : tx("确认画面可播放，再开始识别队形。")}</Text>
        </View>
      )}

      {missingVideo ? null : (
        <View style={styles.videoCard}>
          <VideoPanel
            calibrationMode={calibrationMode}
            calibrationPoints={calibrationPoints}
            markedFloor={hasCalibration && state.calibration ? { corners: state.calibration.corners, sourceSize: state.calibration.sourceSize } : null}
            onCalibrationPoint={onCalibrationPoint}
            onRelinkVideo={onRelinkVideo}
          />
        </View>
      )}

      {!hasPlayableVideo || hasVideoError ? (
        <View accessibilityRole={hasVideoError ? "alert" : undefined} style={styles.mediaCard}>
          <Feather
            name={hasVideoError ? "alert-triangle" : "video"}
            size={20}
            color={hasVideoError ? STUDIO_COLORS.error : STUDIO_COLORS.accent}
          />
          <View style={styles.mediaCopy}>
            {missingVideo ? null : (
              <Text style={styles.mediaTitle}>
                {hasVideoError ? tx("视频需要重新选") : tx("还没有选择视频")}
              </Text>
            )}
            <Text style={missingVideo ? styles.mediaTitle : styles.mediaText}>
              {hasVideoError
                ? state.videoError?.message ?? tx("原视频不可用，请重新选择。")
                : tx("从照片图库选择一段完整舞台视频。")}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hasVideoError ? tx("重新选视频") : tx("选择视频")}
            style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
            onPress={onRelinkVideo}
          >
            <Text style={styles.smallButtonText}>
              {hasVideoError ? tx("重新选") : tx("选择视频")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {floorOnly ? null : floorTools}
      {hasPlayableVideo ? (
        <Text style={styles.calibrationNote}>
          {calibrationMode
            ? tx("按视频画面的方向点舞台地面 4 个角：左后（远处左边）→ 右后 → 右前 → 左前（近处左边）。点错了可以撤销上一点；看不清地面时可先拖动进度条。")
            : hasCalibration
            ? floorOnly ? tx("绿色的框就是你标的地面，队形的前后左右按它换算。不对可以重标。")
            : tx("已标好地面，可以开始识别。队形的前后左右按你点的四个角换算。")
            : tx("标一下舞台地面，前后排更准（点 4 个角，约 10 秒）。可以不做。")}
        </Text>
      ) : null}

      {analysisError && !floorOnly ? (
        <View accessibilityRole="alert" style={styles.analysisError}>
          <Text style={styles.analysisErrorTitle}>{tx("上次识别未完成")}</Text>
          <Text style={styles.analysisErrorText}>{analysisError}</Text>
        </View>
      ) : null}

      {wideActions || floorOnly ? null : (
        <View style={styles.actions}>
          {restartButton}
          {backButton}
          {manualButton}
        </View>
      )}

      {/* 说明和测试选项放在最后：进来先看到自己的视频和「开始分析」，要调选项的人再往下翻。 */}
      {hasPlayableVideo && !floorOnly ? (
        <View style={styles.noticeCard}>
          <View style={styles.betaRow}>
            <Text style={styles.mediaTitle}>{tx("从视频识别队形")}</Text>
            <Text style={styles.betaTag}>Beta</Text>
          </View>
          <Text style={styles.mediaText}>{tx("你在几个关键时刻点出每位舞者（一般 3–5 次），其余时间的位置和编号自动推断。")}</Text>
          <Text style={styles.mediaText}>{bestVideoText()}</Text>
          <Text style={styles.mediaText}>{tx("识别结果可以逐段修改。")}</Text>
          {onChangeTracking || onToggleColourCues ? (
            // 测试用的识别选项默认收起，第一次用不用管（设计稿 L-04）；改过默认值时标题旁写出来，收起也看得到。
            <PressableScale accessibilityRole="button" accessibilityState={{ expanded: advancedOpen }}
              accessibilityLabel={advancedSummary ? tx("高级选项（{0}）", advancedSummary) : tx("高级选项")}
              onPress={() => setAdvancedOpen((open) => !open)} style={styles.advancedToggle}>
              <Feather name={advancedOpen ? "chevron-down" : "chevron-right"} size={16} color={STUDIO_COLORS.muted} />
              <Text style={styles.optionTitle}>{tx("高级选项")}</Text>
              {advancedSummary ? <Text numberOfLines={1} style={styles.advancedSummary}>{advancedSummary}</Text> : null}
            </PressableScale>
          ) : null}
          {advancedOpen && onChangeTracking ? (
            <View style={styles.optionBlock}>
              <View style={styles.betaRow}>
                <Text style={styles.optionTitle}>{tx("怎么跟人")}</Text>
                <Text style={styles.betaTag}>{tx("测试")}</Text>
              </View>
              <View accessibilityRole="radiogroup" style={styles.segmentRow}>
                {(["auto", "tracker", "conservative"] as const).map((mode) => (
                  <PressableScale
                    key={mode}
                    accessibilityRole="radio"
                    accessibilityLabel={tx("跟人方式：{0}", tx(TRACKING_MODE_TEXT[mode].label))}
                    accessibilityState={{ checked: tracking === mode }}
                    style={[styles.segment, tracking === mode && styles.segmentActive]}
                    onPress={() => onChangeTracking(mode)}
                  >
                    <Text style={[styles.segmentText, tracking === mode && styles.segmentTextActive]}>
                      {tx(TRACKING_MODE_TEXT[mode].label)}
                    </Text>
                  </PressableScale>
                ))}
              </View>
              <Text style={styles.mediaText}>{tx(TRACKING_MODE_TEXT[tracking].text)}{tx("点名时尽量选每个人都看得清的时刻，编号会更准。")}</Text>
            </View>
          ) : null}
          {advancedOpen && onToggleColourCues ? (
            <View style={styles.optionRow}>
              <View style={styles.optionCopy}>
                <View style={styles.betaRow}>
                  <Text style={styles.optionTitle}>{tx("用服装颜色辅助认人")}</Text>
                  <Text style={styles.betaTag}>{tx("测试")}</Text>
                </View>
                <Text style={styles.mediaText}>
                  {colourCues
                    ? tx("已开启：按位置和动作认人，衣服颜色帮着补上认不出来的时段，并纠正跟错的人。服装相近时，颜色帮不上多少。")
                    : tx("已关闭：只按位置和动作认人。认错的少，但人被挡住或走散后接不回来，那些时段没有编号。")}
                </Text>
              </View>
              <Switch
                accessibilityLabel={tx("用服装颜色辅助认人（测试）")}
                accessibilityState={{ checked: colourCues }}
                value={colourCues}
                onValueChange={onToggleColourCues}
                trackColor={{ false: STUDIO_COLORS.hairline, true: STUDIO_COLORS.accent }}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
    {/* 「开始识别」钉在页面底部：以前跟着内容排在视频下面，横屏 iPad 和小手机上被屏幕底边切掉，要滑一下才找得到
        （2026-12-24 盲审第二轮）。宽屏上另外两条路排在它左边；手机上它们留在上面的内容里，底部只占一行。 */}
    {floorOnly ? (
      <View testID="video-step-actions" style={styles.actionsBar}>
        <View style={[styles.actionsBarInner, wideActions && styles.actionsBarRow]}>
          {/* 手机上工具一行在按钮上面；宽屏上按钮在最右，工具排在它左边（这一行是反着排的）。 */}
          {wideActions ? null : floorTools}
          {hasCalibration && !calibrationMode ? (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("标好了，回到几位舞者")}
              style={({ pressed }) => [styles.primaryButton, wideActions && styles.barPrimary, pressed && styles.pressed]}
              onPress={floorOnly.onDone}>
              <Feather name="check" size={18} color={STUDIO_COLORS.text} />
              <Text style={styles.primaryButtonText}>{tx("标好了，继续")}</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel={tx("不标地面了，回到几位舞者")}
              style={({ pressed }) => [styles.secondaryButton, styles.floorCancel, wideActions && styles.barSecondary, pressed && styles.pressed]}
              onPress={floorOnly.onCancel}>
              <Text style={styles.secondaryButtonText}>{calibrationPoints.length > 0 ? tx("不标了，回去") : tx("先不标，回去")}</Text>
            </Pressable>
          )}
          {wideActions ? floorTools : null}
        </View>
      </View>
    ) : (
    <View testID="video-step-actions" style={styles.actionsBar}>
      {/* 再识别一次原有的队形会怎样：跟着按钮一起钉在底部，按下去之前看得到。 */}
      {existingWorkNote ? <Text style={[styles.calibrationNote, styles.actionsBarNote]}>{existingWorkNote}</Text> : null}
      <View style={[styles.actionsBarInner, wideActions && styles.actionsBarRow]}>
        {primaryButton}
        {wideActions ? restartButton : null}
        {wideActions ? manualButton : null}
        {wideActions ? backButton : null}
      </View>
    </View>
    )}
    </View>
  );
}

const styles = StyleSheet.create({
  advancedToggle: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  advancedSummary: { flexShrink: 1, color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
  scroll: { flex: 1 },
  content: {
    // iPad 上不铺满：和视频面板一样最多 960 宽、居中。
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
    gap: STUDIO_SPACE.md,
    padding: STUDIO_SPACE.md,
    paddingBottom: STUDIO_SPACE.xl,
  },
  intro: { gap: STUDIO_SPACE.xxs },
  eyebrow: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "800" },
  title: { color: STUDIO_COLORS.text, fontSize: 22, fontWeight: "800" },
  subtitle: { color: STUDIO_COLORS.muted, fontSize: 13, lineHeight: 19 },
  videoCard: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  mediaCard: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  noticeCard: {
    gap: STUDIO_SPACE.xs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  betaRow: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: STUDIO_SPACE.sm,
    marginTop: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  optionCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  optionBlock: {
    gap: STUDIO_SPACE.xs,
    marginTop: STUDIO_SPACE.xs,
    paddingTop: STUDIO_SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: STUDIO_COLORS.hairline,
  },
  segmentRow: { flexDirection: "row", gap: STUDIO_SPACE.xs },
  segment: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
  },
  segmentActive: { borderColor: STUDIO_COLORS.accent, backgroundColor: STUDIO_COLORS.accentSoft },
  segmentText: { color: STUDIO_COLORS.muted, fontSize: 13, fontWeight: "700" },
  segmentTextActive: { color: STUDIO_COLORS.text },
  optionTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  betaTag: {
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    color: STUDIO_COLORS.text,
    backgroundColor: STUDIO_COLORS.accentFill,
    fontSize: 12,
    fontWeight: "800",
  },
  mediaCopy: { flex: 1, gap: STUDIO_SPACE.xxs },
  mediaTitle: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "800" },
  mediaText: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 16 },
  smallButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.sm,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  smallButtonText: { color: STUDIO_COLORS.text, fontSize: 12, fontWeight: "800" },
  disabledButton: { opacity: 0.4 },
  calibrationRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: STUDIO_SPACE.xs,
  },
  secondaryButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    paddingHorizontal: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.hairline,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  secondaryButtonActive: { borderColor: STUDIO_COLORS.warning },
  secondaryButtonText: { color: STUDIO_COLORS.text, fontSize: 13, fontWeight: "700" },
  calibrationHint: { color: STUDIO_COLORS.warning, fontSize: 12, fontWeight: "700" },
  calibrationDone: { color: STUDIO_COLORS.success, fontSize: 12, fontWeight: "800" },
  calibrationNote: { color: STUDIO_COLORS.muted, fontSize: 12, lineHeight: 17 },
  analysisError: {
    gap: STUDIO_SPACE.xxs,
    padding: STUDIO_SPACE.sm,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.error,
    borderRadius: STUDIO_RADIUS.compact,
    backgroundColor: STUDIO_COLORS.surface,
  },
  analysisErrorTitle: { color: STUDIO_COLORS.error, fontSize: 13, fontWeight: "800" },
  analysisErrorText: { color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 18 },
  actions: { gap: STUDIO_SPACE.sm },
  page: { flex: 1 },
  actionsBar: {
    paddingVertical: STUDIO_SPACE.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: STUDIO_COLORS.hairline,
    backgroundColor: STUDIO_COLORS.background,
  },
  actionsBarInner: { width: "100%", maxWidth: 960, alignSelf: "center", paddingHorizontal: STUDIO_SPACE.md, gap: STUDIO_SPACE.sm },
  // 主按钮写在最前（读屏先读到它），排出来在最右边。
  actionsBarRow: { flexDirection: "row-reverse", alignItems: "center" },
  actionsBarNote: { width: "100%", maxWidth: 960, alignSelf: "center", paddingHorizontal: STUDIO_SPACE.md, paddingBottom: STUDIO_SPACE.sm },
  barPrimary: { flex: 1 },
  barSecondary: { minHeight: 52, paddingHorizontal: STUDIO_SPACE.md },
  // 只标地面时底部唯一的按钮：和主按钮一样高、一样宽，免得标完换成「标好了，继续」时底栏跳一下。
  floorCancel: { minHeight: 52, justifyContent: "center" },
  floorToolsWide: { flex: 1 },
  primaryButton: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  primaryButtonText: { color: STUDIO_COLORS.text, fontSize: 15, fontWeight: "800" },
  manualButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: STUDIO_SPACE.xs,
    borderWidth: 1,
    borderColor: STUDIO_COLORS.accent,
    borderRadius: STUDIO_RADIUS.control,
  },
  manualButtonText: { color: STUDIO_COLORS.accent, fontSize: 14, fontWeight: "800" },
  pressed: { opacity: 0.76 },
  disabled: { opacity: 0.38 },
});
