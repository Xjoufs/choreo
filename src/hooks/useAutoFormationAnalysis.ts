import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import { useFocusEffect } from "expo-router";

import {
  anchorBoxesAt,
  DEFAULT_TRACKING_MODE,
  identityPrecheck,
  prepareIdentityVideo,
  runIdentityAsync,
  selectAnchorTimes,
  type AnchorClicks,
  type IdentityLabel,
  type TrackingMode,
} from "../cv/identity";
import { autoNumberBoxes, describeClickProblems, labelCoverage, pickNextAnchorTime } from "../cv/anchorChoice";
import { describeAnalysisError } from "../utils/analysisErrorText";
import {
  buildAnchoredAnalysisRun,
  deriveIdentityHints,
  deriveIdentityPrecheckTier,
  IDENTITY_HINT_TEXT,
  isShortVideo,
  rebuildWithSwap,
  swapInFormation,
  canSwapAppliedAnalysis,
  type IdentityPrecheckTier,
  describeIdentityCoverage,
} from "../cv/identityAnalysis";
import {
  getConfiguredNativePoseEngine,
  runNativeAutoFormationAnalysis,
} from "../native/ChoreoPose";
import {
  createMockVideoDetection,
  isMockVideoDetectionEnabled,
  loadVideoDetectionModule,
  normalizeVideoDetectionResponse,
  normalizeVideoFrameImage,
  readDetectionProgress,
  supportsVideoDetection,
  toIdentityFrames,
  type VideoDetectionNativeModule,
  type VideoDetectionResult,
} from "../native/videoDetection";
import { useChoreography } from "../state/useChoreography";
import type { VideoInfo } from "../types";
import type {
  AutoFormationAnalysisRun,
  NativePoseBBox,
  NativePoseEngine,
  NativePosePoint,
} from "../types/nativePose";
import type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

export type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

/** 3 次点名中的一次：在这个时刻的画面上按编号顺序点每个人；null = 这个人看不见。 */
export interface AnchorNamingState {
  expectedPeople: number;
  anchorIndex: number;
  anchorCount: number;
  time: number;
  imageUri: string | null;
  imageSize: { width: number; height: number };
  /** 这一帧的检测框（归一化），只作提示。 */
  boxes: NativePoseBBox[];
  /** 按编号存放（下标 = 编号 − 1）：点 = 已点，null = 看不见，undefined = 还没标。 */
  points: Array<NativePosePoint | null | undefined>;
  /** 现在要标的编号；用户可以自己选先标几号。 */
  activeDancer: number;
  /** 第一次点名时应用已按从左到右编好了号（用户确认或改）。 */
  autoNumbered?: boolean;
  /** 每个编号的点有没有问题（没问题为 null）；有问题时不能进下一步。 */
  problems: Array<string | null>;
  /** 导入后的提示行（遮挡 / 画面里有不参与的人 / 人数较多）。 */
  hints: string[];
  /** 还有别的时刻可换。 */
  canChangeMoment: boolean;
  /** 第一次点名的画面和编号，后两次对照着点。 */
  reference: { imageUri: string | null; imageSize: { width: number; height: number };
    boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> } | null;
}

/** 下一个还没标的编号（从 from 起往后找，找不到再从头找）；都标完了返回 from。 */
export function nextUnmarkedDancer(points: Array<unknown>, expectedPeople: number, from: number): number {
  for (let step = 0; step < expectedPeople; step += 1) {
    const dancer = ((from - 1 + step) % expectedPeople) + 1;
    if (points[dancer - 1] === undefined) return dancer;
  }
  return from;
}

/** 需要用户决定是否继续的卡片：视频太短，或点完名后的预检结果。 */
export type IdentityNotice =
  | { kind: "short-video"; durationSeconds: number }
  | { kind: "precheck"; expectedPeople: number; tier: IdentityPrecheckTier; reason: string | null };

export type AnalysisStage = "detecting" | "preparing" | "identifying";

/**
 * 测试选项「用服装颜色辅助认人」的默认值：关。
 * 研究里服装相近时颜色容易认错人（studio-06 认错 31 次，同条件下 OSNet 只有 5 次），所以由用户自己打开。
 */
export const DEFAULT_COLOUR_CUES = false;

/** 点名总次数上限（Winter 2026-11-18：最多不要超过 6 次）。 */
export const MAX_NAMINGS = 6;
/** 3 次点名后覆盖低于这个比例（且没开颜色）就建议再点名。 */
export const EXTRA_NAMING_COVERAGE = 0.7;


export interface AnalysisRunOptions {
  /** 身份推断时用不用服装颜色；不传时沿用上一次的选择（初始为 DEFAULT_COLOUR_CUES）。 */
  colourCues?: boolean;
  /** 主模型的跟踪方式；不传时沿用上一次的选择（初始为 DEFAULT_TRACKING_MODE）。 */
  tracking?: TrackingMode;
}

export interface AutoFormationAnalysisController {
  targetSelection: { expectedPeople: number; points: NativePosePoint[] } | null;
  anchorNaming: AnchorNamingState | null;
  identityNotice: IdentityNotice | null;
  answerIdentityNotice: (proceed: boolean) => void;
  skipTarget: () => void;
  /** 选择现在要标几号（已标过的编号选中后可以重标）。 */
  selectDancer: (dancer: number) => void;
  /** 这个时刻不合适（比如有人被挡住），换一个。 */
  changeMoment: () => void;
  /** 检测进度 0..1（拿不到时为 null）与当前阶段。 */
  progress: number | null;
  stage: AnalysisStage | null;
  /** 改错：从 time 起对调 a 号与 b 号（只对尚未应用的识别预览有效）。返回是否已执行。 */
  swapDancersFrom: (time: number, a: number, b: number) => boolean;
  /** 第一次点名不用自动编好的号，清空后自己点。 */
  clearNaming: () => void;
  /** 只在一个队形里对调两人（复核时「只改这个队形」）。 */
  swapDancersInFormation: (formationId: string, a: number, b: number) => boolean;
  /** 撤销上一次对调；结果在那之后又变过时返回 false。 */
  undoSwap: () => boolean;
  canUndoSwap: boolean;
  selectTarget: (point: NativePosePoint) => void;
  undoTarget: () => void;
  confirmTargets: () => void;
  status: AutoAnalysisStatus;
  error: string | null;
  engineLabel: string;
  run: (videoInfo: VideoInfo, presetPeople?: number, options?: AnalysisRunOptions) => Promise<void>;
  apply: () => void;
  retry: () => Promise<void>;
  cancel: () => void;
}

export interface AutoAnalysisLifecycleReset {
  status: "idle";
  error: null;
  runToken: number;
}

export function resetAutoAnalysisLifecycle(
  runToken: number,
): AutoAnalysisLifecycleReset {
  return { status: "idle", error: null, runToken: runToken + 1 };
}

export function shouldSyncStoredAnalysis(
  localStatus: AutoAnalysisStatus,
  previousAnalysis: unknown,
  nextAnalysis: unknown,
): boolean {
  return localStatus === "idle" && previousAnalysis !== nextAnalysis;
}

export function deriveEffectiveAutoAnalysisStatus(
  localStatus: AutoAnalysisStatus,
  hasStoredAnalysis: boolean,
): AutoAnalysisStatus {
  return localStatus === "idle" && hasStoredAnalysis
    ? "success"
    : localStatus;
}

async function requestExpectedPeople(isCurrent: () => boolean): Promise<number | null> {
  if (!isCurrent()) return null;
  if (Platform.OS === "ios") {
    const prompt = (Alert as typeof Alert & {
      prompt?: (
        title: string,
        message?: string,
        callbackOrButtons?: unknown,
        type?: string,
        defaultValue?: string,
        keyboardType?: string,
      ) => void;
    }).prompt;

    if (prompt) {
      return new Promise((resolve) => {
        // 不预填数字（预填"4"时直接敲 5 会变成 45）；填错了原地再问一次，不用从头点"开始分析"。
        const ask = (retry: boolean) => prompt(
          "要编号的舞者有几位？",
          `${retry ? "刚才填的不是 1 到 8 的整数，请重新输入。" : ""}只算要编号的主舞（1–8 人），伴舞和路过的人不算。人数填错了可以在点名时改。`,
          [
            { text: "取消", style: "cancel", onPress: () => resolve(null) },
            {
              text: "下一步",
              onPress: (value?: string) => {
                if (!isCurrent()) { resolve(null); return; }
                const people = parseExpectedPeople(value);
                if (people !== null) {
                  resolve(people);
                  return;
                }
                ask(true);
              },
            },
          ],
          "plain-text",
          "",
          "number-pad",
        );
        ask(false);
      });
    }
  }

  return 4;
}

/** 人数输入：1–8 的整数，容忍空格和全角数字；其余返回 null。 */
export function parseExpectedPeople(value: string | undefined): number | null {
  const input = (value ?? "").trim().replace(/[\uff10-\uff19]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  return /^[1-8]$/.test(input) ? Number(input) : null;
}

export function nativeEngineDisplayName(engine: NativePoseEngine): string {
  return engine === "mediapipe" ? "MediaPipe Pose"
    : engine === "coreml" ? "Core ML"
      : "Apple Vision 2D";
}

/**
 * Prefer what the native module reported for the latest run (response.engine / response.model);
 * before any native result exists, fall back to the build-time configuration and say so.
 */
export function resolveEngineLabel(
  latestRun: Pick<AutoFormationAnalysisRun, "engine" | "model"> | null | undefined,
): string {
  if (latestRun) {
    return `${nativeEngineDisplayName(latestRun.engine)}（${latestRun.model}）`;
  }
  try {
    return `${nativeEngineDisplayName(getConfiguredNativePoseEngine())}（配置，待原生返回）`;
  } catch {
    return "未配置";
  }
}

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function normalizeBoxes(
  boxes: Array<{ bbox: [number, number, number, number] }>,
  imageSize: { width: number; height: number },
): NativePoseBBox[] {
  if (!(imageSize.width > 0) || !(imageSize.height > 0)) return [];
  return boxes.map(({ bbox }) => ({
    x1: bbox[0] / imageSize.width, y1: bbox[1] / imageSize.height,
    x2: bbox[2] / imageSize.width, y2: bbox[3] / imageSize.height,
  }));
}

export function useAutoFormationAnalysis(): AutoFormationAnalysisController {
  const { state: choreo, dispatch } = useChoreography();
  const [localStatus, setLocalStatus] = useState<AutoAnalysisStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [targetSelection, setTargetSelection] = useState<AutoFormationAnalysisController["targetSelection"]>(null);
  const [anchorNaming, setAnchorNaming] = useState<AnchorNamingState | null>(null);
  const [identityNotice, setIdentityNotice] = useState<IdentityNotice | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [stage, setStage] = useState<AnalysisStage | null>(null);
  const namingRef = useRef<{
    state: AnchorNamingState;
    /** 每一步标的是谁、标之前是什么，撤销用。 */
    history: Array<{ dancer: number; previous: NativePosePoint | null | undefined }>;
    /** 用户刚刚自己选了要标的编号（全部标完后，只有这种情况下点画面才会改点）。 */
    explicit: boolean;
    resolve: (points: Array<NativePosePoint | null> | "change" | null) => void; isCurrent: () => boolean;
  } | null>(null);
  const noticeRef = useRef<((proceed: boolean) => void) | null>(null);
  const detectionCacheRef = useRef<{ uri: string; sourceRevision: number; detection: VideoDetectionResult } | null>(null);
  const runRef = useRef<((videoInfo: VideoInfo, presetPeople?: number, options?: AnalysisRunOptions) => Promise<void>) | null>(null);
  // 上一次开始分析时选的「用服装颜色辅助认人」；改人数重来、重新分析时沿用。默认关。
  const colourCuesRef = useRef(DEFAULT_COLOUR_CUES);
  const trackingRef = useRef<TrackingMode>(DEFAULT_TRACKING_MODE);
  const detectionModuleRef = useRef<VideoDetectionNativeModule | null>(null);
  const selectionRef = useRef<{
    expectedPeople: number; points: NativePosePoint[];
    resolve: (points: NativePosePoint[] | null) => void; isCurrent: () => boolean;
  } | null>(null);
  const runTokenRef = useRef(0);
  const currentRequestRef = useRef<string | null>(null);
  const latestState = useRef(choreo);
  const focused = useRef(true);
  if (latestState.current.sourceRevision !== choreo.sourceRevision) {
    runTokenRef.current += 1;
    currentRequestRef.current = null;
  }
  latestState.current = choreo;
  const previousAnalysisRef = useRef(choreo.autoAnalysis);

  const cancel = useCallback(() => {
    selectionRef.current?.resolve(null);
    selectionRef.current = null;
    setTargetSelection(null);
    namingRef.current?.resolve(null);
    namingRef.current = null;
    setAnchorNaming(null);
    noticeRef.current?.(false);
    noticeRef.current = null;
    setIdentityNotice(null);
    setProgress(null);
    setStage(null);
    try { detectionModuleRef.current?.cancelDetection?.(); } catch { /* 取消只是尽力而为 */ }
    const reset = resetAutoAnalysisLifecycle(runTokenRef.current);
    runTokenRef.current = reset.runToken;
    if (currentRequestRef.current) {
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: currentRequestRef.current });
      currentRequestRef.current = null;
    }
    setLocalStatus(reset.status);
    setError(reset.error);
  }, [dispatch]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      cancel();
    };
  }, [cancel]));

  useEffect(() => {
    setLocalStatus("idle");
    setError(null);
    return cancel;
  }, [choreo.sourceRevision, cancel]);

  useEffect(() => {
    if (!shouldSyncStoredAnalysis(
      localStatus,
      previousAnalysisRef.current,
      choreo.autoAnalysis,
    )) return;
    previousAnalysisRef.current = choreo.autoAnalysis;
    setLocalStatus(choreo.autoAnalysis ? "success" : "idle");
    setError(null);
  }, [choreo.autoAnalysis, localStatus]);

  const askNotice = useCallback((notice: IdentityNotice) => new Promise<boolean>((resolve) => {
    noticeRef.current = (proceed) => {
      noticeRef.current = null;
      setIdentityNotice(null);
      resolve(proceed);
    };
    setIdentityNotice(notice);
  }), []);

  /**
   * 新流程：全片 10 Hz 检测 → 选出最多 3 个画面清楚的时刻 → 用户逐个点名 → 预检卡 →
   * 离线身份阶段（短轨迹、交叉判定、硬锚、外观全局分配、二次认领）→ 队形预览。
   */
  const runAnchored = useCallback(async (
    videoInfo: VideoInfo,
    expectedPeople: number,
    ticket: { sourceRevision: number; requestId: string },
    isCurrent: () => boolean,
    detectionModule: VideoDetectionNativeModule | null,
    colourCues: boolean,
    tracking: TrackingMode,
  ) => {
    const fail = (caught: unknown) => {
      if (!isCurrent()) return;
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      const message = describeAnalysisError(caught);
      setStage(null);
      setProgress(null);
      setLocalStatus("failed");
      setError(message);
      Alert.alert("分析没有完成", message);
    };
    try {
      const engine = getConfiguredNativePoseEngine();
      setError(null);
      setProgress(null);
      setStage("detecting");
      setLocalStatus("running");
      let detection: VideoDetectionResult;
      const cached = detectionCacheRef.current;
      if (cached && cached.uri === videoInfo.uri && cached.sourceRevision === ticket.sourceRevision) {
        // 同一段视频已经检测过（检测与人数无关）：取消、改人数、失败后重来都不用再等一遍。
        detection = cached.detection;
      } else if (detectionModule && supportsVideoDetection(detectionModule)) {
        const poll = setInterval(() => {
          if (isCurrent()) setProgress(readDetectionProgress(detectionModule));
        }, 500);
        try {
          detection = normalizeVideoDetectionResponse(
            await detectionModule.detectVideo!({
              uri: videoInfo.uri, engine,
              ...(process.env.EXPO_PUBLIC_CHOREO_DEBUG === "1" ? { debug: true } : {}),
            }), engine,
          );
        } finally {
          clearInterval(poll);
        }
        detectionCacheRef.current = { uri: videoInfo.uri, sourceRevision: ticket.sourceRevision, detection };
      } else {
        detection = createMockVideoDetection(engine, expectedPeople, videoInfo.duration);
      }
      if (!isCurrent()) return;
      if (detection.frames.length === 0 || !detection.frames.some((frame) => frame.detections.length > 0)) {
        throw new Error("整段视频里没有检测到人，无法识别队形。请换一段视频，或手动创建队形。");
      }

      setStage("preparing");
      setProgress(null);
      await pause(30);
      if (!isCurrent()) return;
      // 主模型（位置和动作）永远优先：video 不带颜色。开关打开时另备一份带颜色的，
      // 只给主模型没编上号的检测补号（见 mergeColourFallback）。
      const identityFrames = toIdentityFrames(detection);
      const video = prepareIdentityVideo(identityFrames, detection.imageSize, {
        hz: detection.detectionFps, colourCues: false, tracking,
      });
      const colourVideo = colourCues
        ? prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps })
        : undefined;
      let plannedCount = selectAnchorTimes(video, expectedPeople).length;
      let extraOffered = false;
      let lastCoverage: number | null = null;
      if (plannedCount === 0 || pickNextAnchorTime(video, expectedPeople, [], [], null) === null) {
        throw new Error("没有找到能看清舞者的画面，无法点名。请换一段视频，或手动创建队形。");
      }
      const hints = deriveIdentityHints(expectedPeople, identityPrecheck(video, expectedPeople))
        .map((hint) => IDENTITY_HINT_TEXT[hint]);

      setStage(null);
      setLocalStatus("idle");
      if (isShortVideo(detection.durationSeconds)) {
        const proceed = await askNotice({ kind: "short-video", durationSeconds: detection.durationSeconds });
        if (!isCurrent()) return;
        if (!proceed) { cancel(); return; }
      }

      // 逐次挑时刻：第一次按画面清楚程度；之后先用已有的点击推断一遍，优先挑点过的人都还认得出的时刻。
      // 每个时刻用户都可以换掉。
      const clicks: AnchorClicks[] = [];
      const chosen: number[] = [];
      const rejected: number[] = [];
      const firstPoints: Array<NativePosePoint | null> = Array.from({ length: expectedPeople }, () => null);
      let reference: AnchorNamingState["reference"] = null;
      let interimLabels: IdentityLabel[] | null = null;
      let frameFailures = 0;
      for (;;) {
      while (chosen.length < plannedCount) {
        const time = pickNextAnchorTime(video, expectedPeople, chosen, rejected, interimLabels);
        if (time === null) break;
        const at = anchorBoxesAt(video, time);
        let imageUri: string | null = null;
        if (detectionModule && supportsVideoDetection(detectionModule)) {
          // 取画面要一小会儿：这期间留在等待页，不闪回上一页。
          setStage("preparing");
          setLocalStatus("running");
          try {
            imageUri = normalizeVideoFrameImage(await detectionModule.extractVideoFrame!({
              uri: videoInfo.uri, time: at?.pts ?? time, maxDimension: 1280,
            }), time).uri;
          } catch {
            imageUri = null;
          }
          if (!isCurrent()) return;
          setStage(null);
          setLocalStatus("idle");
          if (!imageUri) {
            // 这个时刻取不出画面：没有画面不能让人盲点，换下一个时刻；都不行再报错。
            rejected.push(time);
            frameFailures += 1;
            continue;
          }
        }
        const boxes = normalizeBoxes(at?.boxes ?? [], detection.imageSize);
        const canChangeMoment = pickNextAnchorTime(video, expectedPeople, chosen, [...rejected, time], interimLabels) !== null;
        const answer = await new Promise<Array<NativePosePoint | null> | "change" | null>((resolve) => {
          // 第一次点名：编号只是角色代号，画面里人数对得上就先按从左到右编好，用户看一眼确认即可（想换再重点）。
          // 之后的点名要认出「同一个人」，不预填，让用户对照第一次的小图自己点。
          const auto = chosen.length === 0 ? autoNumberBoxes(boxes, expectedPeople) : null;
          const points: AnchorNamingState["points"] = auto ?? Array.from({ length: expectedPeople }, () => undefined);
          const state: AnchorNamingState = {
            expectedPeople, anchorIndex: chosen.length, anchorCount: plannedCount, time,
            imageUri, imageSize: detection.imageSize, boxes,
            points, activeDancer: 1, autoNumbered: auto !== null,
            problems: describeClickProblems(boxes, points),
            hints, reference, canChangeMoment,
          };
          namingRef.current = { state, history: [], explicit: false, resolve, isCurrent };
          setAnchorNaming(state);
        });
        if (!isCurrent() || !answer) return;
        if (answer === "change") {
          rejected.push(time);
          continue;
        }
        // 第一次点名就有人"看不见"，而全片几乎没有同时出现这么多人的画面：多半是人数填多了，当场问。
        const unseen = answer.filter((point) => point === null).length;
        if (chosen.length === 0 && unseen > 0 && unseen < expectedPeople) {
          const crowded = detection.frames.filter((frame) =>
            frame.detections.filter((item) => item.score >= 0.5).length >= expectedPeople).length;
          if (crowded < detection.frames.length * 0.05) {
            const fewer = expectedPeople - unseen;
            const choice = await new Promise<"fewer" | "keep">((resolve) => Alert.alert(
              `是不是只有 ${fewer} 位舞者？`,
              `你填的是 ${expectedPeople} 人，但这一刻有 ${unseen} 个编号看不见，整段视频里也几乎没有同时出现 ${expectedPeople} 个人的画面。人数填多了会识别不出队形。`,
              [
                { text: `仍按 ${expectedPeople} 人`, onPress: () => resolve("keep") },
                { text: `改成 ${fewer} 人，重新点名`, onPress: () => resolve("fewer") },
              ],
            ));
            if (!isCurrent()) return;
            if (choice === "fewer") {
              cancel();
              void runRef.current?.(videoInfo, fewer);
              return;
            }
          }
        }
        chosen.push(time);
        clicks.push({
          pts: time,
          points: answer.flatMap((point, index) => point ? [{ dancer: index + 1, x: point.x, y: point.y }] : []),
        });
        answer.forEach((point, index) => { if (point && !firstPoints[index]) firstPoints[index] = point; });
        if (!reference && answer.some((point) => point)) {
          reference = { imageUri, imageSize: detection.imageSize, boxes, points: answer };
        }
        if (chosen.length < plannedCount) {
          setStage("preparing");
          setLocalStatus("running");
          await pause(30);
          if (!isCurrent()) return;
          try {
            // 分步跑，步骤之间把线程让给界面：转圈不停，取消随时生效。
            const interim = await runIdentityAsync(video, expectedPeople, clicks, { pause: () => pause(0), isCurrent },
              { colourFallback: colourVideo });
            if (!interim) return;
            interimLabels = interim.labels;
          } catch {
            interimLabels = null; // 推断不出来就退回只看画面的挑法
          }
          if (!isCurrent()) return;
          // 补点名阶段：每点一次告诉用户补上了多少，够了可以停。
          if (extraOffered && interimLabels) {
            const now = labelCoverage(interimLabels, video.frameCount, expectedPeople);
            const before = lastCoverage ?? now;
            lastCoverage = now;
            setStage(null);
            setLocalStatus("idle");
            const goOn = await new Promise<boolean>((resolve) => Alert.alert(
              `现在约 ${Math.round(now * 100)}% 的时间有编号`,
              `这次点名补上了约 ${Math.max(0, Math.round((now - before) * 100))}%。还可以再点 ${plannedCount - chosen.length} 次，觉得够了就开始推断。`,
              [
                { text: "开始推断", style: "cancel", onPress: () => resolve(false) },
                { text: "继续点名", onPress: () => resolve(true) },
              ],
            ));
            if (!isCurrent()) return;
            if (!goOn) plannedCount = chosen.length;
          }
        }
      }
      // 人多、没开颜色时，3 次点名之间隔得太远，只靠位置和动作大部分时段编不上号：
      // 先用已有的点名推断一遍，覆盖太低就建议再点几次（总共最多 MAX_NAMINGS 次）。
      if (!extraOffered && !colourVideo && clicks.length > 0 && clicks.length === plannedCount && plannedCount < MAX_NAMINGS) {
        extraOffered = true;
        setStage("preparing");
        setLocalStatus("running");
        await pause(30);
        if (!isCurrent()) return;
        let coverage: number | null = null;
        try {
          const interim = await runIdentityAsync(video, expectedPeople, clicks, { pause: () => pause(0), isCurrent });
          if (!interim) return;
          interimLabels = interim.labels;
          coverage = labelCoverage(interim.labels, video.frameCount, expectedPeople);
          lastCoverage = coverage;
        } catch {
          coverage = null;
        }
        if (!isCurrent()) return;
        setStage(null);
        setLocalStatus("idle");
        if (coverage !== null && coverage < EXTRA_NAMING_COVERAGE) {
          const extra = MAX_NAMINGS - plannedCount;
          const more = await new Promise<boolean>((resolve) => Alert.alert(
            `建议再点名 ${extra} 次`,
            `没开服装颜色，只按位置和动作推断时，目前大约只有 ${Math.round(coverage as number * 100)}% 的时间能确定每个人的编号。` +
            `人多、挤在一起时编号会断，多点几次名可以补上一部分（总共最多 ${MAX_NAMINGS} 次）。`,
            [
              { text: "直接推断", style: "cancel", onPress: () => resolve(false) },
              { text: `再点 ${extra} 次`, onPress: () => resolve(true) },
            ],
          ));
          if (!isCurrent()) return;
          if (more) {
            plannedCount = MAX_NAMINGS;
            continue;
          }
        }
      }
      break;
      }
      setStage(null);
      setLocalStatus("idle");
      if (clicks.length === 0) {
        throw new Error(frameFailures > 0
          ? "取不出点名用的画面。请重试；还是不行请换一段视频，或手动创建队形。"
          : "没有可用的点名时刻。请换一段视频，或手动创建队形。");
      }
      const neverNamed = firstPoints.flatMap((point, index) => point ? [] : [index + 1]);
      if (neverNamed.length > 0) {
        throw new Error(`${neverNamed.join("、")} 号在每个时刻都被标成了看不见，无法识别。请重新分析，每个人至少点到一次。`);
      }

      const precheck = identityPrecheck(colourVideo ?? video, expectedPeople, clicks);
      const verdict = deriveIdentityPrecheckTier(expectedPeople, precheck, { colourCues });
      const proceed = await askNotice({ kind: "precheck", expectedPeople, tier: verdict.tier, reason: verdict.reason });
      if (!isCurrent()) return;
      if (!proceed) { cancel(); return; }

      setStage("identifying");
      setLocalStatus("running");
      await pause(50);
      if (!isCurrent()) return;
      const result = await runIdentityAsync(video, expectedPeople, clicks, { pause: () => pause(0), isCurrent },
        { colourFallback: colourVideo });
      if (!result || !isCurrent()) return;
      const analysis = buildAnchoredAnalysisRun({
        detection, inputUri: videoInfo.uri, expectedPeople, labels: result.labels,
        anchorTimes: result.anchorFrameTimes.length === clicks.length ? result.anchorFrameTimes : clicks.map((click) => click.pts),
        usableClicks: result.usableClicks, consistencyCuts: result.cuts, precheck, tier: verdict.tier, colourCues, tracking,
        targetPoints: firstPoints.map((point) => ({ ...(point as NativePosePoint) })),
        calibration: latestState.current.calibration,
      });
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      // 作品里还没有队形时，识别结果直接就是作品：不用再点一次「使用这些队形」，也不会忘了采用就导出一个空项目。
      // 作品里已经有队形时保持预览，由用户决定要不要替换（reducer 里没有 replaceExisting 就不会替换）。
      dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis, sourceRevision: ticket.sourceRevision, expectedPreview: analysis });
      currentRequestRef.current = null;
      setStage(null);
      setLocalStatus("success");
      const coverage = analysis.targetCoverage;
      Alert.alert(
        analysis.formations.length ? "识别完成，请检查编号" : "能确定编号的画面太少，未生成队形",
        (coverage ? `${describeIdentityCoverage(coverage).headline}。` : "") +
        `生成 ${analysis.formations.length} 个队形和 ${analysis.formationTransitions.length} 段过渡。` +
        (latestState.current.choreography.formations.length > 0 ? "原队形尚未替换。" : "") +
        "Beta：推断的编号可能有错，发现了直接改。" +
        (latestState.current.calibration?.calibrated ? "" : "尚未校准舞台，位置仅为视频画面投影，不是准确的俯视队形。"),
      );
    } catch (caught) {
      fail(caught);
    }
  }, [askNotice, cancel, dispatch]);

  const run = useCallback(async (videoInfo: VideoInfo, presetPeople?: number, options?: AnalysisRunOptions) => {
    const colourCues = options?.colourCues ?? colourCuesRef.current;
    colourCuesRef.current = colourCues;
    const tracking = options?.tracking ?? trackingRef.current;
    trackingRef.current = tracking;
    namingRef.current?.resolve(null);
    namingRef.current = null;
    setAnchorNaming(null);
    noticeRef.current?.(false);
    selectionRef.current?.resolve(null);
    selectionRef.current = null;
    setTargetSelection(null);
    const runToken = ++runTokenRef.current;
    const startingState = latestState.current;
    const ticket = { sourceRevision: startingState.sourceRevision, requestId: `${Date.now()}-${runToken}` };
    currentRequestRef.current = ticket.requestId;
    dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: ticket });
    const isCurrent = () => focused.current && runToken === runTokenRef.current &&
      latestState.current.sourceRevision === ticket.sourceRevision &&
      // BEGIN may not have rendered yet; later renders must retain this request's ownership.
      (latestState.current === startingState || latestState.current.activeAnalysisRequestId === ticket.requestId);
    const expectedPeople = presetPeople ?? await requestExpectedPeople(isCurrent);
    if (!isCurrent()) return;
    if (!expectedPeople) { cancel(); return; }

    const detectionModule = loadVideoDetectionModule();
    detectionModuleRef.current = detectionModule;
    if (supportsVideoDetection(detectionModule) || (!detectionModule && isMockVideoDetectionEnabled())) {
      await runAnchored(videoInfo, expectedPeople, ticket, isCurrent, detectionModule, colourCues, tracking);
      return;
    }

    // 旧版原生模块（没有 detectVideo）：保留首帧选人 + 在线跟踪。
    setError(null);
    const targetPoints = await new Promise<NativePosePoint[] | null>((resolve) => {
      selectionRef.current = { expectedPeople, points: [], resolve, isCurrent };
      setTargetSelection({ expectedPeople, points: [] });
    });
    if (!isCurrent() || !targetPoints) return;

    setLocalStatus("running");
    setError(null);

    try {
      const analysis = await runNativeAutoFormationAnalysis(
        {
          uri: videoInfo.uri,
          engine: getConfiguredNativePoseEngine(),
          expectedPeople,
          sampleFps: 1,
          maxFormations: 16,
          minStableSeconds: 1.5,
          targetPoints,
        },
        { calibration: choreo.calibration, videoDuration: videoInfo.duration },
      );
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      currentRequestRef.current = null;
      setLocalStatus("success");
      const reviewCount = analysis.formations.filter(
        (formation) => formation.needsReview,
      ).length;
      const coverage = analysis.targetCoverage;
      const coverageText = coverage ? `可靠跟踪 ${coverage.usableFrameCount}/${coverage.totalFrameCount} 个抽样帧。` +
        (coverage.firstRejectedTime !== undefined ? `从 ${coverage.firstRejectedTime.toFixed(1)} 秒起存在未跟住的片段，这些片段未生成队形；跟丢的人不会自动接回，需重新分析。` : "") : "";
      Alert.alert(
        analysis.formations.length ? "分析完成，请核对覆盖范围" : "跟踪证据不足，未生成队形",
        `${coverageText}生成 ${analysis.formations.length} 个队形和 ${analysis.formationTransitions.length} 段过渡，其中 ${reviewCount} 个队形需要复核。原队形尚未替换。` +
        (choreo.calibration?.calibrated ? "" : "尚未校准舞台，位置仅为视频画面投影，不是准确的俯视队形。") +
        "原始分析已保留，可导出项目排查。",
      );
    } catch (caught) {
      if (!isCurrent()) return;
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      const message = caught instanceof Error ? caught.message : String(caught);
      setLocalStatus("failed");
      setError(message);
      Alert.alert("自动分析暂不可用", message);
    }
  }, [choreo.calibration, dispatch, cancel, runAnchored]);

  const apply = useCallback(() => {
    const analysis = choreo.analysisPreview;
    if (!analysis || analysis.applicationStatus !== "preview") return;
    if (analysis.formations.length === 0) {
      Alert.alert("无法应用分析", "没有可用队形，现有队形已保留。请重新分析。");
      return;
    }

    const isCurrent = () => latestState.current.sourceRevision === choreo.sourceRevision &&
      latestState.current.analysisPreview === analysis;
    const replace = () => { if (!isCurrent()) return; dispatch({
      type: "APPLY_AUTO_FORMATION_ANALYSIS",
      payload: analysis,
      replaceExisting: true,
      sourceRevision: choreo.sourceRevision,
      expectedPreview: analysis,
    }); };

    if (choreo.choreography.formations.length === 0) {
      replace();
      return;
    }

    Alert.alert(
      "替换现有队形？",
      "应用分析结果会替换当前项目中的队形。",
      [
        { text: "保留现有队形", style: "cancel", onPress: () => {
          if (isCurrent()) dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
        } },
        { text: "替换为分析结果", style: "destructive", onPress: replace },
      ],
    );
  }, [choreo.analysisPreview, choreo.sourceRevision, choreo.choreography.formations.length, dispatch]);

  const retry = useCallback(async () => {
    const videoInfo = choreo.videoInfo;
    if (!videoInfo) {
      const message = "请先选择或重新关联视频。";
      setLocalStatus("failed");
      setError(message);
      Alert.alert("无法重新分析", message);
      return;
    }
    await run(videoInfo);
  }, [choreo.videoInfo, run]);

  const status = deriveEffectiveAutoAnalysisStatus(
    localStatus,
    choreo.autoAnalysis !== null || choreo.analysisPreview != null,
  );
  const latestRun = choreo.analysisPreview ?? choreo.autoAnalysis;
  const engineLabel = useMemo(() => resolveEngineLabel(latestRun), [latestRun?.engine, latestRun?.model]);

  /** 给现在选中的编号记一个点（或"看不见"），然后跳到下一个还没标的编号。 */
  const markActive = useCallback((value: NativePosePoint | null) => {
    const naming = namingRef.current;
    if (!naming?.isCurrent()) return;
    const { activeDancer, expectedPeople } = naming.state;
    const points = [...naming.state.points];
    naming.history = [...naming.history, { dancer: activeDancer, previous: points[activeDancer - 1] }];
    points[activeDancer - 1] = value;
    naming.explicit = false;
    naming.state = {
      ...naming.state, points, problems: describeClickProblems(naming.state.boxes, points),
      activeDancer: nextUnmarkedDancer(points, expectedPeople, activeDancer),
    };
    setAnchorNaming(naming.state);
  }, []);
  const skipTarget = useCallback(() => { markActive(null); }, [markActive]);
  const selectDancer = useCallback((dancer: number) => {
    const naming = namingRef.current;
    if (!naming?.isCurrent() || !Number.isInteger(dancer) || dancer < 1 || dancer > naming.state.expectedPeople) return;
    naming.explicit = true;
    naming.state = { ...naming.state, activeDancer: dancer };
    setAnchorNaming(naming.state);
  }, []);
  /** 不用自动编好的号，清空后自己从头点。 */
  const clearNaming = useCallback(() => {
    const naming = namingRef.current;
    if (!naming?.isCurrent()) return;
    const points: AnchorNamingState["points"] = Array.from({ length: naming.state.expectedPeople }, () => undefined);
    naming.history = [];
    naming.explicit = false;
    naming.state = { ...naming.state, points, autoNumbered: false, activeDancer: 1,
      problems: describeClickProblems(naming.state.boxes, points) };
    setAnchorNaming(naming.state);
  }, []);
  const changeMoment = useCallback(() => {
    const naming = namingRef.current;
    if (!naming?.isCurrent() || !naming.state.canChangeMoment) return;
    namingRef.current = null;
    setAnchorNaming(null);
    naming.resolve("change");
  }, []);
  const answerIdentityNotice = useCallback((proceed: boolean) => { noticeRef.current?.(proceed); }, []);
  // 对调可以撤销：记下每次对调之前和之后的结果，只有眼下的结果还是那次对调产出的才允许撤。
  const swapUndoRef = useRef<Array<{ kind: "preview" | "applied" | "direct"; before: AutoFormationAnalysisRun; after: AutoFormationAnalysisRun }>>([]);
  const [swapUndoCount, setSwapUndoCount] = useState(0);
  const swapDancersFrom = useCallback((time: number, a: number, b: number) => {
    const current = latestState.current;
    const preview = current.analysisPreview;
    if (current.reviewSource === "preview" && preview && preview.applicationStatus === "preview" && preview.identity) {
      const rebuilt = rebuildWithSwap(preview, current.calibration, time, a, b);
      if (rebuilt === preview) return false;
      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: rebuilt });
      swapUndoRef.current = [...swapUndoRef.current, { kind: "preview", before: preview, after: rebuilt }];
      setSwapUndoCount(swapUndoRef.current.length);
      return true;
    }
    // 已经采用：没手动改过队形时，在采用的结果上对调并整体换掉作品里的队形（可在编辑页撤销）。
    const applied = current.autoAnalysis;
    if (!applied?.identity || applied.applicationStatus !== "applied") return false;
    if (!canSwapAppliedAnalysis(current)) {
      // 手动改过：直接在作品的队形上交换两人站位，其余手动改动都保留。
      const hit = current.choreography.formations.some((formation) => formation.videoTime >= time - 0.02 &&
        formation.dancers.some((d) => d.id === a) && formation.dancers.some((d) => d.id === b));
      if (a === b || !hit) return false;
      dispatch({ type: "SWAP_DANCERS_FROM", payload: { time, a, b } });
      swapUndoRef.current = [...swapUndoRef.current, { kind: "direct", before: applied, after: applied }];
      setSwapUndoCount(swapUndoRef.current.length);
      return true;
    }
    const rebuilt = rebuildWithSwap(applied, current.calibration, time, a, b, {
      current: { formations: current.choreography.formations, transitions: current.formationTransitions },
    });
    if (rebuilt === applied) return false;
    dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: rebuilt, replaceExisting: true, sourceRevision: current.sourceRevision });
    swapUndoRef.current = [...swapUndoRef.current, { kind: "applied", before: applied, after: rebuilt }];
    setSwapUndoCount(swapUndoRef.current.length);
    return true;
  }, [dispatch]);
  /** 只在一个队形里对调两人（复核时「只改这个队形」）。 */
  const swapDancersInFormation = useCallback((formationId: string, a: number, b: number) => {
    const current = latestState.current;
    const preview = current.analysisPreview;
    if (current.reviewSource === "preview" && preview && preview.applicationStatus === "preview" && preview.identity) {
      const swapped = swapInFormation(preview, formationId, a, b);
      if (swapped === preview) return false;
      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: swapped });
      swapUndoRef.current = [...swapUndoRef.current, { kind: "preview", before: preview, after: swapped }];
      setSwapUndoCount(swapUndoRef.current.length);
      return true;
    }
    const applied = current.autoAnalysis;
    const formation = current.choreography.formations.find((item) => item.formationId === formationId);
    if (!applied?.identity || applied.applicationStatus !== "applied" || a === b || !formation ||
      !formation.dancers.some((d) => d.id === a) || !formation.dancers.some((d) => d.id === b)) return false;
    dispatch({ type: "SWAP_DANCERS_FROM", payload: { time: formation.videoTime, a, b, formationId } });
    swapUndoRef.current = [...swapUndoRef.current, { kind: "direct", before: applied, after: applied }];
    setSwapUndoCount(swapUndoRef.current.length);
    return true;
  }, [dispatch]);
  const undoSwap = useCallback(() => {
    const last = swapUndoRef.current[swapUndoRef.current.length - 1];
    const current = latestState.current;
    if (!last) return false;
    swapUndoRef.current = swapUndoRef.current.slice(0, -1);
    setSwapUndoCount(swapUndoRef.current.length);
    if (last.kind === "direct") {
      dispatch({ type: "UNDO_FORMATION_EDIT" });
      return true;
    }
    if (last.kind === "preview") {
      if (current.analysisPreview !== last.after) return false;
      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: last.before });
      return true;
    }
    if (current.autoAnalysis?.processedAt !== last.after.processedAt ||
      current.autoAnalysis?.identity?.corrections.length !== last.after.identity?.corrections.length) return false;
    dispatch({ type: "UNDO_FORMATION_EDIT" });
    return true;
  }, [dispatch]);

  const selectTarget = useCallback((point: NativePosePoint) => {
    const naming = namingRef.current;
    if (naming) {
      if (![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
      // 全部标完以后，随手碰到画面不改任何编号；要重点某个人，先选他的编号。
      if (naming.state.points.every((item) => item !== undefined) && !naming.explicit) return;
      markActive({ x: point.x, y: point.y });
      return;
    }
    const selection = selectionRef.current;
    if (!selection?.isCurrent() || selection.points.length >= selection.expectedPeople ||
      ![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ||
      selection.points.some((selected) => selected.x === point.x && selected.y === point.y)) return;
    selection.points = [...selection.points, { ...point }];
    setTargetSelection({ expectedPeople: selection.expectedPeople, points: selection.points });
  }, []);
  const undoTarget = useCallback(() => {
    const naming = namingRef.current;
    if (naming) {
      if (!naming.isCurrent() || naming.history.length === 0) return;
      const { dancer, previous } = naming.history[naming.history.length - 1];
      naming.history = naming.history.slice(0, -1);
      const points = [...naming.state.points];
      // 撤销是回到上一步的样子：重点过的人恢复成之前那个点，不是清空。
      points[dancer - 1] = previous;
      naming.explicit = true;
      naming.state = { ...naming.state, points, problems: describeClickProblems(naming.state.boxes, points), activeDancer: dancer };
      setAnchorNaming(naming.state);
      return;
    }
    const selection = selectionRef.current;
    if (!selection?.isCurrent()) return;
    selection.points = selection.points.slice(0, -1);
    setTargetSelection({ expectedPeople: selection.expectedPeople, points: selection.points });
  }, []);
  const confirmTargets = useCallback(() => {
    const naming = namingRef.current;
    if (naming) {
      if (!naming.isCurrent() || naming.state.points.some((point) => point === undefined) ||
        naming.state.problems.some((problem) => problem !== null)) return;
      namingRef.current = null;
      setAnchorNaming(null);
      naming.resolve(naming.state.points.map((point) => point ?? null));
      return;
    }
    const selection = selectionRef.current;
    if (!selection?.isCurrent() || selection.points.length !== selection.expectedPeople) return;
    selectionRef.current = null;
    setTargetSelection(null);
    selection.resolve(selection.points);
  }, []);

  runRef.current = run;
  return { status, error, engineLabel, run, apply, retry, cancel,
    targetSelection, selectTarget, undoTarget, confirmTargets,
    anchorNaming, identityNotice, answerIdentityNotice, skipTarget, selectDancer, clearNaming, changeMoment, progress, stage, swapDancersFrom,
    swapDancersInFormation,
    undoSwap, canUndoSwap: swapUndoCount > 0 };
}
