import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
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
import { autoNumberBoxes, describeClickProblems, labelCoverage, pickNextAnchorTime, swapPartnerFor } from "../cv/anchorChoice";
import { describeAnalysisError } from "../utils/analysisErrorText";
import { buildAnchoredAnalysisRun } from "../cv/identityAnalysis";
import { deriveIdentityHints, deriveIdentityPrecheckTier, IDENTITY_HINT_TEXT, isShortVideo, type IdentityPrecheckTier, describeIdentityCoverage, describeStagePositions, extraNamingChoice, EXTRA_NAMING_COVERAGE } from "../cv/precheckVerdict";
import { rebuildWithSwap, swapInFormation, canSwapAppliedAnalysis } from "../cv/runCorrections";
import { getConfiguredNativePoseEngine } from "../native/ChoreoPose";
import { setKeepScreenOn } from "../native/idleTimer";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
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
import { tx, txMark } from "../i18n/tx";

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
  canChangeAnchor: boolean;
  /** 用户主动选了某个编号要重点（全部标完时只有这时才高亮编号、允许"看不见"）。 */
  explicit?: boolean;
  /** 这次点名有可以撤销的一步。 */
  canUndo?: boolean;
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

export interface ExpectedPeopleRequest {
  initial: number | null;
  max: number;
  submit: (n: number) => void;
  cancel: () => void;
}

export interface AnalysisInterruption {
  stage: AnalysisStage;
  hasDetectionCache: boolean;
}

export type ChangeExpectedPeopleResult =
  | { ok: true }
  | { ok: false; reason: string };

/** 检测缓存里每帧人数的中位数；没有缓存或无帧时返回 null。 */
export function computeTypicalDetectedCount(detection: VideoDetectionResult | null): number | null {
  if (!detection || detection.frames.length === 0) return null;
  const counts = detection.frames.map((frame) => frame.detections.length).sort((a, b) => a - b);
  const mid = Math.floor(counts.length / 2);
  return counts.length % 2 === 1
    ? counts[mid]
    : Math.round((counts[mid - 1] + counts[mid]) / 2);
}

/** 仅当 App 在前台且处于逐帧找人、准备点名画面、点名、推断编号时保持亮屏。 */
export function shouldKeepScreenOn(input: {
  appState: string;
  stage: AnalysisStage | null;
  anchorNaming: AnchorNamingState | null;
  identityNotice: IdentityNotice | null;
  interrupted: AnalysisInterruption | null;
}): boolean {
  if (input.appState !== "active") return false;
  if (input.interrupted !== null) return false;
  if (input.identityNotice !== null) return false;
  return input.stage === "detecting" ||
    input.stage === "preparing" ||
    input.stage === "identifying" ||
    input.anchorNaming !== null;
}

/** 原生层返回的切后台/系统暂停类中断错误。 */
export function isInterruptionError(caught: unknown): boolean {
  const raw = caught instanceof Error ? caught.message
    : typeof caught === "string" ? caught
      : typeof (caught as { message?: unknown })?.message === "string" ? (caught as { message: string }).message
        : "";
  return /interrupt|background|suspend|execution.*denied|gpu.*background/i.test(raw);
}

/**
 * 测试选项「用服装颜色辅助认人」的默认值：关。
 * 研究里服装相近时颜色容易认错人（studio-06 认错 31 次，同条件下 OSNet 只有 5 次），所以由用户自己打开。
 */
export const DEFAULT_COLOUR_CUES = false;

/** 点名总次数上限（Winter 2026-11-18：最多不要超过 6 次）。 */
export const MAX_NAMINGS = 6;
export { EXTRA_NAMING_COVERAGE };

/** 网页版 / Expo Go 没有视频检测模块时的提示。 */
export const VIDEO_DETECTION_UNAVAILABLE =
  txMark("这里不能从视频识别队形：需要装了 Choreo 的 iPhone（Expo Go 和网页版没有视频检测模块）。");


export interface AnalysisRunOptions {
  /** 身份推断时用不用服装颜色；不传时沿用上一次的选择（初始为 DEFAULT_COLOUR_CUES）。 */
  colourCues?: boolean;
  /** 主模型的跟踪方式；不传时沿用上一次的选择（初始为 DEFAULT_TRACKING_MODE）。 */
  tracking?: TrackingMode;
}

export interface AutoFormationAnalysisController {
  anchorNaming: AnchorNamingState | null;
  identityNotice: IdentityNotice | null;
  answerIdentityNotice: (proceed: boolean) => void;
  skipNaming: () => void;
  /** 选择现在要标几号（已标过的编号选中后可以重标）。 */
  selectDancer: (dancer: number) => void;
  /** 这个时刻不合适（比如有人被挡住），换一个。 */
  changeAnchor: () => void;
  /** 检测进度 0..1（拿不到时为 null）与当前阶段。 */
  progress: number | null;
  stage: AnalysisStage | null;
  /** 填人数请求：非空时页面渲染页内表单（替代 Alert.prompt）。 */
  peopleRequest: ExpectedPeopleRequest | null;
  /** 切到后台导致原生分析被系统打断时的状态。 */
  interrupted: AnalysisInterruption | null;
  /** 被打断后重新开始：有检测缓存直接进第 1 次点名，没有则重跑逐帧找人。 */
  restart: () => void;
  /** 当前视频是否已有逐帧找人的检测缓存。 */
  hasDetectionCache: boolean;
  /** 当前这一次点名的手动操作步数（用于判断第 1 次点名且没手动改过）。 */
  namingHistoryLength: number;
  /** 当前第几次点名（从 1 起；不在点名状态为 0）。 */
  namingIndex: number;
  /** 本次分析使用的舞者人数。 */
  expectedPeople: number | null;
  /** 检测缓存里每帧人数的中位数。 */
  typicalDetectedCount: number | null;
  /** 点名页改人数：复用检测缓存回到第 1 次点名；找不到合适画面时留在当前点名状态并返回中文原因。 */
  changeExpectedPeople: (n: number) => Promise<ChangeExpectedPeopleResult>;
  /** 改错：从 time 起对调 a 号与 b 号（只对尚未应用的识别预览有效）。返回是否已执行。 */
  swapDancersFrom: (time: number, a: number, b: number) => boolean;
  /** 第一次点名不用自动编好的号，清空后自己点。 */
  clearNaming: () => void;
  /** 只在一个队形里对调两人（复核时「只改这个队形」）。 */
  swapDancersInFormation: (formationId: string, a: number, b: number) => boolean;
  /** 撤销上一次对调；结果在那之后又变过时返回 false。 */
  undoSwap: () => boolean;
  canUndoSwap: boolean;
  placeNaming: (point: NativePosePoint) => void;
  undoNaming: () => void;
  confirmNamings: () => void;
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

/** 人数输入：1–MAX_EXPECTED_PEOPLE 的整数，容忍空格和全角数字；其余返回 null。 */
export function parseExpectedPeople(value: string | undefined): number | null {
  const input = (value ?? "").trim().replace(/[\uff10-\uff19]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  if (!/^\d{1,2}$/.test(input)) return null;
  const people = Number(input);
  return people >= 1 && people <= MAX_EXPECTED_PEOPLE ? people : null;
}

export function nativeEngineDisplayName(engine: NativePoseEngine): string {
  return engine === "coreml" ? "Core ML" : "Apple Vision 2D";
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
    return tx("{0}（配置，待原生返回）", nativeEngineDisplayName(getConfiguredNativePoseEngine()));
  } catch {
    return tx("未配置");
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
  const [anchorNaming, setAnchorNaming] = useState<AnchorNamingState | null>(null);
  const [identityNotice, setIdentityNotice] = useState<IdentityNotice | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [stage, setStage] = useState<AnalysisStage | null>(null);
  const [peopleRequest, setPeopleRequest] = useState<ExpectedPeopleRequest | null>(null);
  const [interrupted, setInterrupted] = useState<AnalysisInterruption | null>(null);
  const [expectedPeople, setExpectedPeople] = useState<number | null>(null);
  const [cachedMeta, setCachedMeta] = useState<{
    uri: string;
    sourceRevision: number;
    typicalDetectedCount: number | null;
  } | null>(null);
  const [appState, setAppState] = useState<string>(() => AppState?.currentState ?? "active");
  const appStateRef = useRef<string>(appState);
  appStateRef.current = appState;
  const stageRef = useRef<AnalysisStage | null>(null);
  const updateStage = useCallback((next: AnalysisStage | null) => {
    stageRef.current = next;
    setStage(next);
  }, []);
  const wentBackgroundRef = useRef(false);
  const pendingInterruptionRef = useRef<AnalysisInterruption | null>(null);
  const peopleRequestRef = useRef<((value: number | null) => void) | null>(null);
  const lastRunRef = useRef<{
    videoInfo: VideoInfo;
    expectedPeople: number;
    colourCues: boolean;
    tracking: TrackingMode;
  } | null>(null);
  const namingRef = useRef<{
    state: AnchorNamingState;
    /** 每一步标的是谁、标之前是什么，撤销用。 */
    history: Array<{ dancer: number; previous: NativePosePoint | null | undefined;
      /** 这一步同时把另一个人的编号对调了过来：撤销时一起放回去。 */
      swapped?: { dancer: number; previous: NativePosePoint | null | undefined } }>;
    /** 用户刚刚自己选了要标的编号（全部标完后，只有这种情况下点画面才会改点）。 */
    explicit: boolean;
    resolve: (points: Array<NativePosePoint | null> | "change" | null) => void; isCurrent: () => boolean;
  } | null>(null);
  const noticeRef = useRef<((proceed: boolean) => void) | null>(null);
  const detectionCacheRef = useRef<{ uri: string; sourceRevision: number; detection: VideoDetectionResult } | null>(null);
  const runRef = useRef<((
    videoInfo: VideoInfo,
    presetPeople?: number,
    options?: AnalysisRunOptions,
    internal?: { skipShortVideoNotice?: boolean },
  ) => Promise<void>) | null>(null);
  // 上一次开始分析时选的「用服装颜色辅助认人」；改人数重来、重新分析时沿用。默认关。
  const colourCuesRef = useRef(DEFAULT_COLOUR_CUES);
  const trackingRef = useRef<TrackingMode>(DEFAULT_TRACKING_MODE);
  const detectionModuleRef = useRef<VideoDetectionNativeModule | null>(null);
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

  useEffect(() => {
    const sub = AppState?.addEventListener?.("change", (next: string) => {
      appStateRef.current = next;
      setAppState(next);
      if (next === "background") {
        // 只有逐帧找人 / 准备点名画面 / 推断编号进行中才标记可能被打断；点名等用户时不动。
        if (stageRef.current !== null) {
          wentBackgroundRef.current = true;
        }
      } else if (next === "active") {
        const pending = pendingInterruptionRef.current;
        if (pending) {
          pendingInterruptionRef.current = null;
          setInterrupted(pending);
        }
      }
    });
    return () => { sub?.remove?.(); };
  }, []);

  const keepScreenOn = shouldKeepScreenOn({
    appState,
    stage,
    anchorNaming,
    identityNotice,
    interrupted,
  });
  const keepScreenOnAppliedRef = useRef(false);
  useEffect(() => {
    if (keepScreenOnAppliedRef.current !== keepScreenOn) {
      keepScreenOnAppliedRef.current = keepScreenOn;
      setKeepScreenOn(keepScreenOn);
    }
    return () => {
      if (keepScreenOnAppliedRef.current) {
        keepScreenOnAppliedRef.current = false;
        setKeepScreenOn(false);
      }
    };
  }, [keepScreenOn]);

  const cancel = useCallback(() => {
    peopleRequestRef.current?.(null);
    peopleRequestRef.current = null;
    setPeopleRequest(null);
    namingRef.current?.resolve(null);
    namingRef.current = null;
    setAnchorNaming(null);
    noticeRef.current?.(false);
    noticeRef.current = null;
    setIdentityNotice(null);
    setProgress(null);
    updateStage(null);
    pendingInterruptionRef.current = null;
    wentBackgroundRef.current = false;
    setInterrupted(null);
    try { detectionModuleRef.current?.cancelDetection?.(); } catch { /* 取消只是尽力而为 */ }
    const reset = resetAutoAnalysisLifecycle(runTokenRef.current);
    runTokenRef.current = reset.runToken;
    if (currentRequestRef.current) {
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: currentRequestRef.current });
      currentRequestRef.current = null;
    }
    setLocalStatus(reset.status);
    setError(reset.error);
  }, [dispatch, updateStage]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      cancel();
    };
  }, [cancel]));

  useEffect(() => {
    detectionCacheRef.current = null;
    setCachedMeta(null);
    setExpectedPeople(null);
    lastRunRef.current = null;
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

  const askExpectedPeople = useCallback((isCurrent: () => boolean, initial: number | null = null) =>
    new Promise<number | null>((resolve) => {
      if (!isCurrent()) { resolve(null); return; }
      let settled = false;
      const finish = (value: number | null) => {
        if (settled) return;
        settled = true;
        peopleRequestRef.current = null;
        setPeopleRequest(null);
        resolve(value);
      };
      peopleRequestRef.current = finish;
      setPeopleRequest({
        initial,
        max: MAX_EXPECTED_PEOPLE,
        submit: (n: number) => {
          if (!isCurrent()) { finish(null); return; }
          if (!Number.isInteger(n) || n < 1 || n > MAX_EXPECTED_PEOPLE) return;
          finish(n);
        },
        cancel: () => {
          finish(null);
        },
      });
    }), []);

  /**
   * 新流程：全片 10 Hz 检测 → 选出最多 3 个画面清楚的时刻 → 用户逐个点名 → 预检卡 →
   * 离线身份阶段（短轨迹、交叉判定、硬锚、外观全局分配、二次认领）→ 队形预览。
   */
  const runAnchored = useCallback(async (
    videoInfo: VideoInfo,
    expectedPeopleCount: number,
    ticket: { sourceRevision: number; requestId: string },
    isCurrent: () => boolean,
    detectionModule: VideoDetectionNativeModule | null,
    colourCues: boolean,
    tracking: TrackingMode,
    internal?: { skipShortVideoNotice?: boolean },
  ) => {
    let activeStage: AnalysisStage = "detecting";
    const enterStage = (next: AnalysisStage | null) => {
      if (next !== null) activeStage = next;
      updateStage(next);
    };
    const fail = (caught: unknown) => {
      if (!isCurrent()) return;
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      const message = describeAnalysisError(caught);
      enterStage(null);
      setProgress(null);
      setLocalStatus("failed");
      setError(message);
      Alert.alert(tx("分析没有完成"), message);
    };
    try {
      const engine = getConfiguredNativePoseEngine();
      setError(null);
      setProgress(null);
      setInterrupted(null);
      pendingInterruptionRef.current = null;
      wentBackgroundRef.current = false;
      enterStage("detecting");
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
        setCachedMeta({
          uri: videoInfo.uri,
          sourceRevision: ticket.sourceRevision,
          typicalDetectedCount: computeTypicalDetectedCount(detection),
        });
      } else {
        detection = createMockVideoDetection(engine, expectedPeopleCount, videoInfo.duration);
        detectionCacheRef.current = { uri: videoInfo.uri, sourceRevision: ticket.sourceRevision, detection };
        setCachedMeta({
          uri: videoInfo.uri,
          sourceRevision: ticket.sourceRevision,
          typicalDetectedCount: computeTypicalDetectedCount(detection),
        });
      }
      if (!isCurrent()) return;
      wentBackgroundRef.current = false;
      if (detection.frames.length === 0 || !detection.frames.some((frame) => frame.detections.length > 0)) {
        throw new Error(tx("整段视频里没有检测到人，无法识别队形。请换一段视频，或手动创建队形。"));
      }

      enterStage("preparing");
      setProgress(null);
      await pause(30);
      if (!isCurrent()) return;
      // 主模型（位置和动作）永远优先：video 不带颜色。开关打开时另备一份带颜色的，
      // 只给主模型没编上号的检测补号（见 mergeColourFallback）。
      const identityFrames = toIdentityFrames(detection);
      const video = prepareIdentityVideo(identityFrames, detection.imageSize, {
        hz: detection.detectionFps, colourCues: false, tracking,
      });
      let colourVideo = colourCues
        ? prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps })
        : undefined;
      // 这一次分析实际用没用颜色：开关开着，或者点名不够时用户选了「用服装颜色补空」。
      let usedColour = colourCues;
      let plannedCount = selectAnchorTimes(video, expectedPeopleCount).length;
      let extraOffered = false;
      let lastCoverage: number | null = null;
      if (plannedCount === 0 || pickNextAnchorTime(video, expectedPeopleCount, [], [], null) === null) {
        throw new Error(tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或手动创建队形。"));
      }
      const hints = deriveIdentityHints(expectedPeopleCount, identityPrecheck(video, expectedPeopleCount))
        .map((hint) => tx(IDENTITY_HINT_TEXT[hint]));

      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("idle");
      if (!internal?.skipShortVideoNotice && isShortVideo(detection.durationSeconds)) {
        const proceed = await askNotice({ kind: "short-video", durationSeconds: detection.durationSeconds });
        if (!isCurrent()) return;
        if (!proceed) { cancel(); return; }
      }

      // 逐次挑时刻：第一次按画面清楚程度；之后先用已有的点击推断一遍，优先挑点过的人都还认得出的时刻。
      // 每个时刻用户都可以换掉。
      const clicks: AnchorClicks[] = [];
      const chosen: number[] = [];
      const rejected: number[] = [];
      const firstPoints: Array<NativePosePoint | null> = Array.from({ length: expectedPeopleCount }, () => null);
      let reference: AnchorNamingState["reference"] = null;
      let interimLabels: IdentityLabel[] | null = null;
      let frameFailures = 0;
      for (;;) {
      while (chosen.length < plannedCount) {
        const time = pickNextAnchorTime(video, expectedPeopleCount, chosen, rejected, interimLabels);
        if (time === null) break;
        const at = anchorBoxesAt(video, time);
        let imageUri: string | null = null;
        if (detectionModule && supportsVideoDetection(detectionModule)) {
          // 取画面要一小会儿：这期间留在等待页，不闪回上一页。
          wentBackgroundRef.current = false;
          enterStage("preparing");
          setLocalStatus("running");
          try {
            imageUri = normalizeVideoFrameImage(await detectionModule.extractVideoFrame!({
              uri: videoInfo.uri, time: at?.pts ?? time, maxDimension: 1280,
            }), time).uri;
          } catch (caught) {
            if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
              throw caught;
            }
            imageUri = null;
          }
          if (!isCurrent()) return;
          enterStage(null);
          wentBackgroundRef.current = false;
          setLocalStatus("idle");
          if (!imageUri) {
            // 这个时刻取不出画面：没有画面不能让人盲点，换下一个时刻；都不行再报错。
            rejected.push(time);
            frameFailures += 1;
            continue;
          }
        }
        // 没有原生模块（网页 / mock）时上面那段不会执行：上一次点名后的中间推断把状态留在了「正在准备」，
        // 这里不收回的话点名页出不来，界面一直停在等待页。
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        const boxes = normalizeBoxes(at?.boxes ?? [], detection.imageSize);
        const canChangeAnchor = pickNextAnchorTime(video, expectedPeopleCount, chosen, [...rejected, time], interimLabels) !== null;
        const answer = await new Promise<Array<NativePosePoint | null> | "change" | null>((resolve) => {
          // 第一次点名：编号只是角色代号，画面里人数对得上就先按从左到右编好，用户看一眼确认即可（想换再重点）。
          // 之后的点名要认出「同一个人」，不预填，让用户对照第一次的小图自己点。
          const auto = chosen.length === 0 ? autoNumberBoxes(boxes, expectedPeopleCount) : null;
          const points: AnchorNamingState["points"] = auto ?? Array.from({ length: expectedPeopleCount }, () => undefined);
          const state: AnchorNamingState = {
            expectedPeople: expectedPeopleCount, anchorIndex: chosen.length, anchorCount: plannedCount, time,
            imageUri, imageSize: detection.imageSize, boxes,
            points, activeDancer: 1, autoNumbered: auto !== null,
            problems: describeClickProblems(boxes, points),
            hints, reference, canChangeAnchor, explicit: false, canUndo: false,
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
        if (chosen.length === 0 && unseen > 0 && unseen < expectedPeopleCount) {
          const crowded = detection.frames.filter((frame) =>
            frame.detections.filter((item) => item.score >= 0.5).length >= expectedPeopleCount).length;
          if (crowded < detection.frames.length * 0.05) {
            const fewer = expectedPeopleCount - unseen;
            const choice = await new Promise<"fewer" | "keep">((resolve) => Alert.alert(
              tx("是不是只有 {0} 位舞者？", fewer),
              tx("你填的是 {0} 人，但这一刻有 {1} 个编号看不见，整段视频里也几乎没有同时出现 {2} 个人的画面。人数填多了会识别不出队形。", expectedPeopleCount, unseen, expectedPeopleCount),
              [
                { text: tx("仍按 {0} 人", expectedPeopleCount), onPress: () => resolve("keep") },
                { text: tx("改成 {0} 人，重新点名", fewer), onPress: () => resolve("fewer") },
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
          wentBackgroundRef.current = false;
          enterStage("preparing");
          setLocalStatus("running");
          await pause(30);
          if (!isCurrent()) return;
          try {
            // 分步跑，步骤之间把线程让给界面：转圈不停，取消随时生效。
            const interim = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
              { colourFallback: colourVideo });
            if (!interim) return;
            interimLabels = interim.labels;
          } catch (caught) {
            if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
              throw caught;
            }
            interimLabels = null; // 推断不出来就退回只看画面的挑法
          }
          if (!isCurrent()) return;
          // 补点名阶段：每点一次告诉用户补上了多少，够了可以停。
          if (extraOffered && interimLabels) {
            const now = labelCoverage(interimLabels, video.frameCount, expectedPeopleCount);
            const before = lastCoverage ?? now;
            lastCoverage = now;
            enterStage(null);
            wentBackgroundRef.current = false;
            setLocalStatus("idle");
            const goOn = await new Promise<boolean>((resolve) => Alert.alert(
              tx("现在约 {0}% 的时间有编号", Math.round(now * 100)),
              tx("这次点名补上了约 {0}%。还可以再点 {1} 次，觉得够了就开始推断。", Math.max(0, Math.round((now - before) * 100)), plannedCount - chosen.length),
              [
                { text: tx("开始推断"), style: "cancel", onPress: () => resolve(false) },
                { text: tx("继续点名"), onPress: () => resolve(true) },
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
        wentBackgroundRef.current = false;
        enterStage("preparing");
        setLocalStatus("running");
        await pause(30);
        if (!isCurrent()) return;
        let coverage: number | null = null;
        try {
          const interim = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent });
          if (!interim) return;
          interimLabels = interim.labels;
          coverage = labelCoverage(interim.labels, video.frameCount, expectedPeopleCount);
          lastCoverage = coverage;
        } catch (caught) {
          if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
            throw caught;
          }
          coverage = null;
        }
        if (!isCurrent()) return;
        // 不够时先实测一下「让服装颜色补空」能补多少：衣服分得开的视频不用再点 3 次名。
        // 颜色仍然只给位置和动作没编上号的检测补号，已经认出来的不改。
        let colourOption: { video: typeof video; S: number | null; comparablePairs: number; coverage: number } | null = null;
        if (coverage !== null && coverage < EXTRA_NAMING_COVERAGE) {
          try {
            const candidate = prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps });
            await pause(0);
            if (!isCurrent()) return;
            const check = identityPrecheck(candidate, expectedPeopleCount, clicks);
            if (extraNamingChoice(coverage, { ...check, coverage: 1 }) === "colour-or-namings") {
              const filled = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
                { colourFallback: candidate });
              if (!filled) return;
              colourOption = { video: candidate, S: check.S, comparablePairs: check.comparablePairs,
                coverage: labelCoverage(filled.labels, video.frameCount, expectedPeopleCount) };
            }
          } catch (caught) {
            if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
              throw caught;
            }
            colourOption = null; // 测不出来就只提再点名
          }
          if (!isCurrent()) return;
        }
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        const choice = coverage === null ? "enough" : extraNamingChoice(coverage, colourOption);
        if (coverage !== null && choice !== "enough") {
          const extra = MAX_NAMINGS - plannedCount;
          const percent = Math.round(coverage * 100);
          const answer = await new Promise<"infer" | "colour" | "more">((resolve) => Alert.alert(
            choice === "colour-or-namings" ? tx("编号还有空缺：用服装颜色补，或再点名") : tx("建议再点名 {0} 次", extra),
            tx("没开服装颜色，只按位置和动作推断时，目前大约只有 {0}% 的时间能确定每个人的编号。", percent) +
            (choice === "colour-or-namings"
              ? tx("这段视频里每个人的服装分得开：让服装颜色只给没编上号的时段补号（位置和动作已经认出来的不改），") +
                tx("预计能到约 {0}%，不用再点名。也可以再点 {1} 次名。", Math.round((colourOption?.coverage ?? coverage) * 100), extra)
              : tx("人多、挤在一起时编号会断，多点几次名可以补上一部分（总共最多 {0} 次）。", MAX_NAMINGS)),
            [
              { text: tx("直接推断"), style: "cancel", onPress: () => resolve("infer") },
              ...(choice === "colour-or-namings" ? [{ text: tx("用服装颜色补空"), onPress: () => resolve("colour") }] : []),
              { text: tx("再点 {0} 次", extra), onPress: () => resolve("more") },
            ],
          ));
          if (!isCurrent()) return;
          if (answer === "colour" && colourOption) {
            colourVideo = colourOption.video;
            usedColour = true;
          }
          if (answer === "more") {
            plannedCount = MAX_NAMINGS;
            continue;
          }
        }
      }
      break;
      }
      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("idle");
      if (clicks.length === 0) {
        throw new Error(frameFailures > 0
          ? tx("取不出点名用的画面。请重试；还是不行请换一段视频，或手动创建队形。")
          : tx("没有可用的点名时刻。请换一段视频，或手动创建队形。"));
      }
      const neverNamed = firstPoints.flatMap((point, index) => point ? [] : [index + 1]);
      if (neverNamed.length > 0) {
        throw new Error(tx("{0} 号在每个时刻都被标成了看不见，无法识别。请重新分析，每个人至少点到一次。", neverNamed.join("、")));
      }

      const precheck = identityPrecheck(colourVideo ?? video, expectedPeopleCount, clicks);
      const verdict = deriveIdentityPrecheckTier(expectedPeopleCount, precheck, { colourCues: usedColour });
      const proceed = await askNotice({ kind: "precheck", expectedPeople: expectedPeopleCount, tier: verdict.tier, reason: verdict.reason });
      if (!isCurrent()) return;
      if (!proceed) { cancel(); return; }

      wentBackgroundRef.current = false;
      enterStage("identifying");
      setLocalStatus("running");
      await pause(50);
      if (!isCurrent()) return;
      const result = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
        { colourFallback: colourVideo });
      if (!result || !isCurrent()) return;
      const analysis = buildAnchoredAnalysisRun({
        detection, inputUri: videoInfo.uri, expectedPeople: expectedPeopleCount, labels: result.labels,
        anchorTimes: result.anchorFrameTimes.length === clicks.length ? result.anchorFrameTimes : clicks.map((click) => click.pts),
        usableClicks: result.usableClicks, consistencyCuts: result.cuts, precheck, tier: verdict.tier, colourCues: usedColour, tracking,
        targetPoints: firstPoints.map((point) => ({ ...(point as NativePosePoint) })),
        calibration: latestState.current.calibration,
      });
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      // 作品里还没有队形时，识别结果直接就是作品：不用再点一次「使用这些队形」，也不会忘了采用就导出一个空项目。
      // 作品里已经有队形时保持预览，由用户决定要不要替换（reducer 里没有 replaceExisting 就不会替换）。
      dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis, sourceRevision: ticket.sourceRevision, expectedPreview: analysis });
      currentRequestRef.current = null;
      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("success");
      const coverage = analysis.targetCoverage;
      Alert.alert(
        analysis.formations.length ? tx("分析完成，请检查编号") : tx("能确定编号的画面太少，未生成队形"),
        (coverage ? `${describeIdentityCoverage(coverage).headline}。` : "") +
        tx("生成 {0} 个队形和 {1} 段过渡。", analysis.formations.length, analysis.formationTransitions.length) +
        (latestState.current.choreography.formations.length > 0 ? tx("原队形尚未替换。") : "") +
        tx("Beta：推断的编号可能有错，发现了直接改。") +
        describeStagePositions(latestState.current.calibration?.calibrated === true, analysis.frames),
      );
    } catch (caught) {
      if (!isCurrent()) return;
      if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
        dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
        currentRequestRef.current = null;
        wentBackgroundRef.current = false;
        enterStage(null);
        setProgress(null);
        setError(null);
        const cacheNow = detectionCacheRef.current;
        const hasCache = Boolean(
          cacheNow && cacheNow.uri === videoInfo.uri && cacheNow.sourceRevision === ticket.sourceRevision,
        );
        const interruption: AnalysisInterruption = { stage: activeStage, hasDetectionCache: hasCache };
        if (appStateRef.current === "active") {
          pendingInterruptionRef.current = null;
          setInterrupted(interruption);
        } else {
          pendingInterruptionRef.current = interruption;
        }
        return;
      }
      fail(caught);
    }
  }, [askNotice, cancel, dispatch, updateStage]);

  const runInternal = useCallback(async (
    videoInfo: VideoInfo,
    presetPeople?: number,
    options?: AnalysisRunOptions,
    internal?: { skipShortVideoNotice?: boolean },
  ) => {
    const colourCues = options?.colourCues ?? colourCuesRef.current;
    colourCuesRef.current = colourCues;
    const tracking = options?.tracking ?? trackingRef.current;
    trackingRef.current = tracking;
    peopleRequestRef.current?.(null);
    peopleRequestRef.current = null;
    setPeopleRequest(null);
    namingRef.current?.resolve(null);
    namingRef.current = null;
    setAnchorNaming(null);
    noticeRef.current?.(false);
    pendingInterruptionRef.current = null;
    wentBackgroundRef.current = false;
    setInterrupted(null);
    const runToken = ++runTokenRef.current;
    const startingState = latestState.current;
    const ticket = { sourceRevision: startingState.sourceRevision, requestId: `${Date.now()}-${runToken}` };
    currentRequestRef.current = ticket.requestId;
    dispatch({ type: "BEGIN_AUTO_FORMATION_ANALYSIS", payload: ticket });
    const isCurrent = () => focused.current && runToken === runTokenRef.current &&
      latestState.current.sourceRevision === ticket.sourceRevision &&
      // BEGIN may not have rendered yet; later renders must retain this request's ownership.
      (latestState.current === startingState || latestState.current.activeAnalysisRequestId === ticket.requestId);
    const detectionModule = loadVideoDetectionModule();
    detectionModuleRef.current = detectionModule;
    if (!supportsVideoDetection(detectionModule) && !(!detectionModule && isMockVideoDetectionEnabled())) {
      // 没有 detectVideo 的只有网页版 / Expo Go（没开 mock）：当前 JS 只随带 detectVideo 的原生包发布。
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      setLocalStatus("failed");
      setError(tx(VIDEO_DETECTION_UNAVAILABLE));
      Alert.alert(tx("自动分析暂不可用"), tx(VIDEO_DETECTION_UNAVAILABLE));
      return;
    }
    const resolvedPeople = presetPeople ?? await askExpectedPeople(isCurrent, null);
    if (!isCurrent()) return;
    if (!resolvedPeople) { cancel(); return; }
    setExpectedPeople(resolvedPeople);
    lastRunRef.current = { videoInfo, expectedPeople: resolvedPeople, colourCues, tracking };
    await runAnchored(videoInfo, resolvedPeople, ticket, isCurrent, detectionModule, colourCues, tracking, internal);
  }, [askExpectedPeople, dispatch, cancel, runAnchored]);

  const run = useCallback(
    (videoInfo: VideoInfo, presetPeople?: number, options?: AnalysisRunOptions) =>
      runInternal(videoInfo, presetPeople, options),
    [runInternal],
  );

  const restart = useCallback(() => {
    const last = lastRunRef.current;
    const videoInfo = last?.videoInfo ?? latestState.current.videoInfo;
    pendingInterruptionRef.current = null;
    wentBackgroundRef.current = false;
    setInterrupted(null);
    if (!videoInfo) {
      cancel();
      return;
    }
    const cached = detectionCacheRef.current;
    const hasCache = Boolean(
      cached && cached.uri === videoInfo.uri && cached.sourceRevision === latestState.current.sourceRevision,
    );
    void runRef.current?.(
      videoInfo,
      last?.expectedPeople,
      { colourCues: last?.colourCues ?? colourCuesRef.current, tracking: last?.tracking ?? trackingRef.current },
      { skipShortVideoNotice: hasCache },
    );
  }, [cancel]);

  const changeExpectedPeople = useCallback(async (n: number): Promise<ChangeExpectedPeopleResult> => {
    if (!Number.isInteger(n) || n < 1 || n > MAX_EXPECTED_PEOPLE) {
      return { ok: false, reason: tx("刚才填的不是 1 到 {0} 的整数，请重新输入。", MAX_EXPECTED_PEOPLE) };
    }
    const cached = detectionCacheRef.current;
    const videoInfo = lastRunRef.current?.videoInfo ?? latestState.current.videoInfo;
    if (!cached || !videoInfo || cached.uri !== videoInfo.uri || cached.sourceRevision !== latestState.current.sourceRevision) {
      return { ok: false, reason: tx("没有可用的点名时刻。请换一段视频，或手动创建队形。") };
    }
    const tracking = lastRunRef.current?.tracking ?? trackingRef.current;
    const colourCues = lastRunRef.current?.colourCues ?? colourCuesRef.current;
    try {
      const identityFrames = toIdentityFrames(cached.detection);
      const video = prepareIdentityVideo(identityFrames, cached.detection.imageSize, {
        hz: cached.detection.detectionFps,
        colourCues: false,
        tracking,
      });
      const plannedCount = selectAnchorTimes(video, n).length;
      if (plannedCount === 0 || pickNextAnchorTime(video, n, [], [], null) === null) {
        return { ok: false, reason: tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或手动创建队形。") };
      }
    } catch {
      return { ok: false, reason: tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或手动创建队形。") };
    }
    setExpectedPeople(n);
    void runRef.current?.(videoInfo, n, { colourCues, tracking }, { skipShortVideoNotice: true });
    return { ok: true };
  }, []);

  const apply = useCallback(() => {
    const analysis = choreo.analysisPreview;
    if (!analysis || analysis.applicationStatus !== "preview") return;
    if (analysis.formations.length === 0) {
      Alert.alert(tx("无法应用分析"), tx("没有可用队形，现有队形已保留。请重新分析。"));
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
      tx("替换现有队形？"),
      tx("应用分析结果会替换当前项目中的队形。"),
      [
        { text: tx("保留现有队形"), style: "cancel", onPress: () => {
          if (isCurrent()) dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
        } },
        { text: tx("替换为分析结果"), style: "destructive", onPress: replace },
      ],
    );
  }, [choreo.analysisPreview, choreo.sourceRevision, choreo.choreography.formations.length, dispatch]);

  const retry = useCallback(async () => {
    const videoInfo = choreo.videoInfo;
    if (!videoInfo) {
      const message = tx("请先选择或重新关联视频。");
      setLocalStatus("failed");
      setError(message);
      Alert.alert(tx("无法重新分析"), message);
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
    // 选了编号再点一个已经有别的编号的人：两个人对调，不留下「两个编号点在同一个人身上」让用户再点两次。
    const partner = value ? swapPartnerFor(naming.state.boxes, points, activeDancer, value) : null;
    naming.history = [...naming.history, { dancer: activeDancer, previous: points[activeDancer - 1],
      ...(partner ? { swapped: { dancer: partner, previous: points[partner - 1] } } : {}) }];
    if (partner) points[partner - 1] = points[activeDancer - 1];
    points[activeDancer - 1] = value;
    naming.explicit = false;
    naming.state = {
      ...naming.state, explicit: false, canUndo: true, points, problems: describeClickProblems(naming.state.boxes, points),
      activeDancer: nextUnmarkedDancer(points, expectedPeople, activeDancer),
    };
    setAnchorNaming(naming.state);
  }, []);
  const skipNaming = useCallback(() => { markActive(null); }, [markActive]);
  const selectDancer = useCallback((dancer: number) => {
    const naming = namingRef.current;
    if (!naming?.isCurrent() || !Number.isInteger(dancer) || dancer < 1 || dancer > naming.state.expectedPeople) return;
    naming.explicit = true;
    naming.state = { ...naming.state, explicit: true, canUndo: naming.history.length > 0, activeDancer: dancer };
    setAnchorNaming(naming.state);
  }, []);
  /** 不用自动编好的号，清空后自己从头点。 */
  const clearNaming = useCallback(() => {
    const naming = namingRef.current;
    if (!naming?.isCurrent()) return;
    const points: AnchorNamingState["points"] = Array.from({ length: naming.state.expectedPeople }, () => undefined);
    naming.history = [];
    naming.explicit = false;
    naming.state = { ...naming.state, explicit: false, canUndo: naming.history.length > 0, points, autoNumbered: false, activeDancer: 1,
      problems: describeClickProblems(naming.state.boxes, points) };
    setAnchorNaming(naming.state);
  }, []);
  const changeAnchor = useCallback(() => {
    const naming = namingRef.current;
    if (!naming?.isCurrent() || !naming.state.canChangeAnchor) return;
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

  const placeNaming = useCallback((point: NativePosePoint) => {
    const naming = namingRef.current;
    if (naming) {
      if (![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
      // 全部标完以后，随手碰到画面不改任何编号；要重点某个人，先选他的编号。
      if (naming.state.points.every((item) => item !== undefined) && !naming.explicit) return;
      markActive({ x: point.x, y: point.y });
    }
  }, [markActive]);
  const undoNaming = useCallback(() => {
    const naming = namingRef.current;
    if (naming) {
      if (!naming.isCurrent() || naming.history.length === 0) return;
      const { dancer, previous, swapped } = naming.history[naming.history.length - 1];
      naming.history = naming.history.slice(0, -1);
      const points = [...naming.state.points];
      // 撤销是回到上一步的样子：重点过的人恢复成之前那个点，不是清空。
      points[dancer - 1] = previous;
      if (swapped) points[swapped.dancer - 1] = swapped.previous;
      naming.explicit = true;
      naming.state = { ...naming.state, explicit: true, canUndo: naming.history.length > 0, points, problems: describeClickProblems(naming.state.boxes, points), activeDancer: dancer };
      setAnchorNaming(naming.state);
    }
  }, []);
  const confirmNamings = useCallback(() => {
    const naming = namingRef.current;
    if (naming) {
      if (!naming.isCurrent() || naming.state.points.some((point) => point === undefined) ||
        naming.state.problems.some((problem) => problem !== null)) return;
      namingRef.current = null;
      setAnchorNaming(null);
      naming.resolve(naming.state.points.map((point) => point ?? null));
    }
  }, []);

  const cacheMatchesCurrent = Boolean(
    cachedMeta &&
    cachedMeta.sourceRevision === choreo.sourceRevision &&
    (!choreo.videoInfo?.uri || cachedMeta.uri === choreo.videoInfo.uri),
  );
  const hasDetectionCache = cacheMatchesCurrent;
  const typicalDetectedCount = cacheMatchesCurrent ? cachedMeta!.typicalDetectedCount : null;
  const namingHistoryLength = anchorNaming ? (namingRef.current?.history.length ?? 0) : 0;
  const namingIndex = anchorNaming ? anchorNaming.anchorIndex + 1 : 0;

  runRef.current = runInternal;
  return { status, error, engineLabel, run, apply, retry, cancel,
    placeNaming, undoNaming, confirmNamings,
    anchorNaming, identityNotice, answerIdentityNotice, skipNaming, selectDancer, clearNaming, changeAnchor, progress, stage,
    peopleRequest, interrupted, restart, hasDetectionCache, namingHistoryLength, namingIndex,
    expectedPeople, typicalDetectedCount, changeExpectedPeople,
    swapDancersFrom,
    swapDancersInFormation,
    undoSwap, canUndoSwap: swapUndoCount > 0 };
}
