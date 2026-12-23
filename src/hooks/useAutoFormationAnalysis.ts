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
  type IdentityResult,
  type TrackingMode,
} from "../cv/identity";
import type { MirrorExclusion } from "../types";
import { normalizeBoxes, cleanClicks, mirrorBoxes, onlyMirrorHit, filterMirrorDetections, suggestMirrorSide, ownAnchorBoxes } from "../cv/mirrorExclusion";
import { maxNamingsFor, ANCHOR_CHOICE_MIN_GAP_S, autoNumberBoxes, tooCrowdedToPrefill, initialAnchorCount, labelCoverage, MAX_ANCHORS, nearestClickableTime, pickAnchorBatch, pickNextAnchorChoice, pickNextAnchorTime, shouldSuggestExtraNaming, swapPartnerFor, type AnchorChoice, type AnchorReason } from "../cv/anchorChoice";
import { describeAnalysisError } from "../text/analysisErrorText";
import { buildAnchoredAnalysisRun } from "../cv/identityAnalysis";
import { toIdentityFrames } from "../cv/identityFrames";
import { detectionCacheKey, loadDetectionCache, saveDetectionCache } from "../services/detectionCache";
import { deriveIdentityHints, deriveIdentityPrecheckTier, isShortVideo, type IdentityPrecheckTier, EXTRA_NAMING_COVERAGE } from "../cv/precheckVerdict";
import { describeClickProblems, describeIdentityCoverage, describePrecheckReason, describeStagePositions } from "../text/identityText";
import { rebuildWithSwap, swapInFormation, canSwapAppliedAnalysis, correctAppliedKeepingEdits, mergeRebuiltKeepingEdits, withDancerLooks, withoutRemovedSpans, correctionsAsClicks, withMergeEvents, nextConfirmationTime } from "../cv/runCorrections";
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
  type VideoDetectionNativeModule,
} from "../native/videoDetection";
import { useChoreography } from "../state/useChoreography";
import type { VideoInfo } from "../types";
import type {
  AutoFormationAnalysisRun,
  IdentityRunMeta,
  NativePoseBBox,
  NativePoseEngine,
  NativePosePoint,
} from "../types/nativePose";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";
import { tx, txMark } from "../i18n/tx";

export type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

/** 3 次点名中的一次：在这个时刻的画面上按编号顺序点每个人；null = 这个人看不见。 */
/** 补点名的结果：done 时 time 是实际点名的时刻（原时刻有人挡住会挪到附近），keptManual 同对调。 */
export type AddNamingOutcome =
  | { kind: "done"; time: number; moved: boolean; keptManual: number; removedMarks?: number }
  | { kind: "cancelled" | "unavailable" | "limit" | "no-cache" | "no-moment" | "stale" };

export interface AnchorNamingState {
  expectedPeople: number;
  anchorIndex: number;
  anchorCount: number;
  time: number;
  imageUri: string | null;
  imageSize: { width: number; height: number };
  /** 这一帧的检测框（归一化），只作提示。 */
  boxes: Array<NativePoseBBox & { inMirror?: boolean }>;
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
  repairMirror?: MirrorExclusion | null;
  reference: { imageUri: string | null; imageSize: { width: number; height: number };
    boxes: NativePoseBBox[]; points: Array<NativePosePoint | null | undefined> } | null;
  /** 为什么挑这一刻（第 2 次起，设计稿 R-5）。 */
  reason?: AnchorReason;
  /** 用已有点名推断时，大约多少比例的画面能确定每个人是谁（还没推断过为 null）。 */
  coverage?: number | null;
  /** 这一页点完后可以「就用这几次开始推断」。 */
  canFinishEarly?: boolean;
  /** 复核页「此处补点名」：只点这一个时刻；不能改人数、换时刻、提前结束，取消回复核页。 */
  repair?: boolean;
}

/** 下一个还没标的编号（从 from 起往后找，找不到再从头找）；都标完了返回 from。 */
export function nextUnmarkedDancer(points: Array<unknown>, expectedPeople: number, from: number): number {
  for (let step = 0; step < expectedPeople; step += 1) {
    const dancer = ((from - 1 + step) % expectedPeople) + 1;
    if (points[dancer - 1] === undefined) return dancer;
  }
  return from;
}

/**
 * 需要用户决定是否继续的卡片：视频太短。
 * 点完名后的预检不再拦（点了 3–5 轮再劝「建议自己摆」很挫败）：三档都直接出结果，
 * 「一般 / 差」时由编排谱顶部提示去检查编号（.workflow/dec-delivery/20-design.md 1.3）。
 */
export type IdentityNotice = { kind: "short-video"; durationSeconds: number };

/** 一次识别做完：作品里原本没有队形时结果已直接写进作品（applied），页面据此打开编排谱。 */
export interface AnalysisCompletion { processedAt: string | number; applied: boolean; formations: number }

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

/** 模拟检测没给人数时造几个人（正常流程里模拟检测总是先问人数，用不到）。 */
const DEFAULT_MOCK_PEOPLE = 5;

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
/** 服装颜色默认参与认人并能纠错（主人 2026-11-30 拍板后；高级选项里仍可关掉）。 */
export const DEFAULT_COLOUR_CUES = true;

/** 点名总次数上限（Winter 2026-11-18：最多不要超过 6 次）。 */
/** 点名总次数上限（含补点；主人 2026-11-30 定 8 次）。 */
export const MAX_NAMINGS = MAX_ANCHORS;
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
  mirrorExclusion: MirrorExclusion | null;
  mirrorSuggestion: "left" | "right" | null;
  maxNamings: number;
  mirrorTypicalCount: number | null;
  setMirrorExclusion: (mirror: MirrorExclusion | null) => Promise<{ removedMarks: number } | null>;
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
  /** 最近一次做完的识别；换项目 / 重新开始识别时清空。 */
  completion: AnalysisCompletion | null;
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
  /** 上一次对调里，因为手动改过而没有重算、标了「编号改过」的队形数。 */
  lastSwapKeptManual: () => number;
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
  /** 这一页点完后就用已点的几次开始推断。 */
  finishNamingsEarly: () => void;
  /** 复核页「此处补点名」：在 time 附近补点一次，带上原来的点名重跑认人。 */
  addNamingAt: (time: number) => Promise<AddNamingOutcome>;
  /** 眼下的结果能不能补点名（有原来的点名记录、没到上限）。 */
  canAddNaming: boolean;
  /** 补点名后正在重新认人。 */
  repairing: boolean;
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

function decorated(boxes: NativePoseBBox[], gray: NativePoseBBox[]) {
  return [...boxes.map(b => ({...b,inMirror:false})), ...gray.map(b => ({...b,inMirror:true}))];
}


/** 这一步对调 / 补点名还能不能撤：之后作品又被改过（存此刻、确认、编辑），或结果已经换掉，就不能了。 */
function swapUndoStillApplies(
  last: { kind: "preview" | "applied" | "direct"; after: AutoFormationAnalysisRun; past?: number } | undefined,
  current: { formationEditHistoryPast: unknown[]; autoAnalysis: AutoFormationAnalysisRun | null; analysisPreview: AutoFormationAnalysisRun | null },
): boolean {
  if (!last) return false;
  if (last.kind === "preview") return current.analysisPreview === last.after;
  if (last.past !== undefined && current.formationEditHistoryPast.length !== last.past) return false;
  if (current.autoAnalysis?.identity !== last.after.identity) return false;
  // 和 undoSwap 的 applied 分支同口径（审查 2026-12-01 建议 7）。
  return last.kind !== "applied" || (current.autoAnalysis?.processedAt === last.after.processedAt &&
    current.autoAnalysis?.identity?.corrections.length === last.after.identity?.corrections.length);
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
  const [completion, setCompletion] = useState<AnalysisCompletion | null>(null);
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
  /** 「点好了，就用这几次开始推断」按下了（见 finishNamingsEarly）。 */
  const finishEarlyRef = useRef(false);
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
  const savedRun = choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis;
  const [draftMirror, setDraftMirror] = useState<{revision:number; uri:string; value:MirrorExclusion | null} | null>(null);
  const mirrorExclusion = anchorNaming?.repair ? anchorNaming.repairMirror ?? null : draftMirror?.revision === choreo.sourceRevision && draftMirror.uri === choreo.videoInfo?.uri
    ? draftMirror.value : savedRun?.identity?.mirrorExclusion ?? null;
  const mirrorRef = useRef(mirrorExclusion);
  mirrorRef.current = mirrorExclusion;
  const updatePrompt = useRef<((line: MirrorExclusion | null) => number) | null>(null);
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
    setDraftMirror(null);
    finishEarlyRef.current = false;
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
    // 换了视频 / 重新打开：上一份结果上的撤销不再适用（审查 41-4）。
    swapUndoRef.current = [];
    setSwapUndoCount(0);
    setCachedMeta(null);
    setExpectedPeople(null);
    lastRunRef.current = null;
    setLocalStatus("idle");
    setError(null);
    // 上一个项目做完的那次识别不算这个项目的（审查 41-1a 建议 8）。
    setCompletion(null);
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
    /** null：先逐帧找人，找完再问人数（默认填画面里最常见的人数）。 */
    requestedPeople: number | null,
    ticket: { sourceRevision: number; requestId: string },
    isCurrent: () => boolean,
    detectionModule: VideoDetectionNativeModule | null,
    colourCues: boolean,
    tracking: TrackingMode,
    internal?: { skipShortVideoNotice?: boolean },
    askPeople?: (typical: number | null) => Promise<number | null>,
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
      Alert.alert(tx("识别没有完成"), message);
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
        // 也存一份到缓存目录：重开项目后「此处补点名」还能用（设计稿 R-2）。
        void saveDetectionCache(detectionCacheKey(videoInfo.uri), detection);
        setCachedMeta({
          uri: videoInfo.uri,
          sourceRevision: ticket.sourceRevision,
          typicalDetectedCount: computeTypicalDetectedCount(detection),
        });
      } else {
        detection = createMockVideoDetection(engine, requestedPeople ?? DEFAULT_MOCK_PEOPLE, videoInfo.duration);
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
        throw new Error(tx("整段视频里没有检测到人，无法识别队形。请换一段视频，或自己摆队形。"));
      }

      // 人数放在找完人以后问：这时已经知道画面里大多是几个人，直接帮用户填好。
      let expectedPeopleCount: number;
      if (requestedPeople !== null) {
        expectedPeopleCount = requestedPeople;
      } else {
        enterStage(null);
        setProgress(null);
        setLocalStatus("idle");
        const answer = askPeople ? await askPeople(computeTypicalDetectedCount(filterMirrorDetections(detection, mirrorRef.current))) : null;
        if (!isCurrent()) return;
        if (!answer) { cancel(); return; }
        expectedPeopleCount = answer;
        setLocalStatus("running");
      }

      enterStage("preparing");
      setProgress(null);
      await pause(30);
      if (!isCurrent()) return;
      // 主模型（位置和动作）永远优先：video 不带颜色。开关打开时另备一份带颜色的，
      // 只给主模型没编上号的检测补号（见 mergeColourFallback）。
      const rawDetection = detection;
      detection = filterMirrorDetections(rawDetection, mirrorRef.current);
      let identityFrames = toIdentityFrames(detection);
      let video = prepareIdentityVideo(identityFrames, detection.imageSize, {
        hz: detection.detectionFps, colourCues: false, tracking,
      });
      let colourVideo = colourCues
        ? prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps })
        : undefined;
      // 这一次分析实际用没用颜色：开关开着，或者点名不够时用户选了「用服装颜色补空」。
      let usedColour = colourCues;
      // 初始次数按时长：每 45 秒一次，3–5 次；之后按覆盖率建议再补，最多 MAX_NAMINGS（主人 2026-11-30 定 8 次）。
      // 短视频点不了这么多次：20 秒以下只点 1 次（和以前一样）；再长按相邻点名至少隔 10 秒算。
      const maxNamings = maxNamingsFor(expectedPeopleCount);
      let plannedCount = selectAnchorTimes(video, expectedPeopleCount).length === 0 ? 0
        : detection.durationSeconds < 20 ? 1
        : Math.min(initialAnchorCount(detection.durationSeconds), Math.floor(detection.durationSeconds / ANCHOR_CHOICE_MIN_GAP_S) + 1, maxNamings);
      // 用户选了「直接推断」或提前结束：不再建议补点。
      let stopAsking = false;
      let lastCoverage: number | null = null;
      if (plannedCount === 0 || pickNextAnchorTime(video, expectedPeopleCount, [], [], null) === null) {
        throw new Error(tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或自己摆队形。"));
      }
      const hints = deriveIdentityHints(expectedPeopleCount, identityPrecheck(video, expectedPeopleCount))
        .map((hint) => describePrecheckReason(hint));

      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("idle");
      if (!internal?.skipShortVideoNotice && isShortVideo(detection.durationSeconds)) {
        const proceed = await askNotice({ kind: "short-video", durationSeconds: detection.durationSeconds });
        if (!isCurrent()) return;
        if (!proceed) { cancel(); return; }
      }

      // 一轮的点名时刻先一次挑好、画面一次取好，连续点完再统一推断；不够再补一轮（主人 2026-11-30 拍板）。
      // 第一轮还没有认人结果：按画面里人挤在一起 / 互相挡住的地方挑（pickAnchorBatch）；
      // 补的那轮有了推断结果：按交叉 / 缺号 / 猜号的可疑段挑。每个时刻用户都可以换掉。
      const clicks: AnchorClicks[] = [];
      const chosen: number[] = [];
      const rejected: number[] = [];
      const firstPoints: Array<NativePosePoint | null> = Array.from({ length: expectedPeopleCount }, () => null);
      let referenceTime: number | undefined;
      let reference: AnchorNamingState["reference"] = null;
      let interimLabels: IdentityLabel[] | null = null;
      // 上一次认人里出过同号矛盾的并框事件：补点名优先点在它们之后（修串号第 4 步）。
      let interimConflicts: NonNullable<IdentityResult["conflictEvents"]> = [];
      let frameFailures = 0;
      type QueuedNaming = { choice: AnchorChoice; imageUri: string | null };
      let queue: QueuedNaming[] = [];
      /** 挑 need 个时刻并取好画面（取不出画面的时刻换掉，都不行再报错）。 */
      const planPicks = async (need: number): Promise<QueuedNaming[]> => {
        const out: QueuedNaming[] = [];
        let guard = 0;
        while (out.length < need && guard < 40) {
          guard += 1;
          const taken = [...chosen, ...queue.map((item) => item.choice.time), ...out.map((item) => item.choice.time)];
          const picks: AnchorChoice[] = [];
          if (interimLabels) {
            for (let k = out.length; k < need; k += 1) {
              const pick = pickNextAnchorChoice(video, expectedPeopleCount, [...taken, ...picks.map((item) => item.time)], rejected, interimLabels, { conflictEvents: interimConflicts });
              if (!pick) break;
              picks.push(pick);
            }
          } else {
            picks.push(...pickAnchorBatch(video, expectedPeopleCount, need - out.length, taken, rejected));
          }
          if (picks.length === 0) break;
          const native = detectionModule && supportsVideoDetection(detectionModule);
          if (native) {
            // 取画面要一小会儿：这一轮的几帧一次取完，期间留在等待页。
            wentBackgroundRef.current = false;
            enterStage("preparing");
            setLocalStatus("running");
          }
          for (const pick of picks) {
            let imageUri: string | null = null;
            if (native) {
              const at = anchorBoxesAt(video, pick.time);
              try {
                imageUri = normalizeVideoFrameImage(await detectionModule.extractVideoFrame!({
                  uri: videoInfo.uri, time: at?.pts ?? pick.time, maxDimension: 1280,
                }), pick.time).uri;
              } catch (caught) {
                if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
                  throw caught;
                }
                imageUri = null;
              }
              if (!isCurrent()) return out;
              if (!imageUri) {
                // 这个时刻取不出画面：没有画面不能让人盲点，换一个。
                rejected.push(pick.time);
                frameFailures += 1;
                continue;
              }
            }
            out.push({ choice: pick, imageUri });
          }
        }
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        return out;
      };
      for (;;) {
      while (chosen.length < plannedCount) {
        if (queue.length === 0) {
          queue = await planPicks(plannedCount - chosen.length);
          if (!isCurrent()) return;
          if (queue.length === 0) break;
        }
        const item = queue.shift()!;
        const time = item.choice.time;
        const imageUri = item.imageUri;
        const at = anchorBoxesAt(video, time);
        // 点名页出来前收回等待状态（网页 / mock 没有取帧那一步）。
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        let boxes = normalizeBoxes(at?.boxes ?? [], detection.imageSize);
        // 「换一个」能不能点，和真正换的时候用同一个挑法（第一轮没有认人结果时是 pickAnchorBatch，审查建议 13）。
        const canChangeAnchor = interimLabels
          ? pickNextAnchorTime(video, expectedPeopleCount, chosen, [...rejected, time], interimLabels) !== null
          : pickAnchorBatch(video, expectedPeopleCount, 1, [...chosen, ...queue.map((queued) => queued.choice.time)], [...rejected, time]).length > 0;
        const answer = await new Promise<Array<NativePosePoint | null> | "change" | null>((resolve) => {
          // 第一次点名：编号只是角色代号，画面里人数对得上就先按从左到右编好，用户看一眼确认即可（想换再重点）。
          // 之后的点名要认出「同一个人」，不预填，让用户对照第一次的小图自己点。
          const auto = chosen.length === 0 ? autoNumberBoxes(boxes, expectedPeopleCount, detection.frames) : null;
          const points: AnchorNamingState["points"] = auto ?? Array.from({ length: expectedPeopleCount }, () => undefined);
          const state: AnchorNamingState = {
            expectedPeople: expectedPeopleCount, anchorIndex: chosen.length, anchorCount: plannedCount, time,
            imageUri, imageSize: detection.imageSize, boxes: decorated(boxes, mirrorBoxes(rawDetection,at?.pts ?? time,mirrorRef.current)),
            points, activeDancer: 1, autoNumbered: auto !== null,
            problems: describeClickProblems(boxes, points),
            hints, reference, canChangeAnchor, explicit: false, canUndo: false,
            reason: item.choice.reason, coverage: lastCoverage,
            // 第 3 次起，这一页点完可以「就用这几次开始推断」。
            canFinishEarly: chosen.length >= 2,
          };
          namingRef.current = { state, history: [], explicit: false, resolve, isCurrent };
          updatePrompt.current = (line) => {
            detection = filterMirrorDetections(rawDetection,line);
            identityFrames = toIdentityFrames(detection);
            video = prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps,colourCues:false,tracking});
            colourVideo = usedColour ? prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps}) : undefined;
            const kept = cleanClicks(clicks,rawDetection,line,video);
            let removed = clicks.reduce((n,c,i)=>n+c.points.length-kept[i].points.length,0);
            clicks.splice(0,clicks.length,...kept);
            firstPoints.fill(null);
            for (const click of clicks) for (const p of click.points) firstPoints[p.dancer-1] ??= p;
            const referenceClick = clicks.find(c=>c.pts===referenceTime);
            if (reference && referenceClick) {
              reference = referenceClick.points.length ? {...reference,
                boxes:normalizeBoxes(anchorBoxesAt(video,referenceClick.pts)?.boxes ?? [], detection.imageSize),
                points:Array.from({length:expectedPeopleCount}, (_,i)=>referenceClick.points.find(p=>p.dancer===i+1) ?? null)} : null;
            }
            queue = []; interimLabels = null; interimConflicts = []; lastCoverage = null;
            const nextFrame = anchorBoxesAt(video,time);
            boxes = normalizeBoxes(nextFrame?.boxes ?? [],detection.imageSize);
            removed += refreshPrompt(boxes,mirrorBoxes(rawDetection,nextFrame?.pts ?? time,line),detection,reference);
            return removed;
          };
          setAnchorNaming(state);
        });
        updatePrompt.current = null;
        if (!isCurrent() || !answer) return;
        const finishEarly = finishEarlyRef.current;
        finishEarlyRef.current = false;
        if (answer === "change") {
          // 换一个时刻：只为这一页再挑一个、取一帧（只有这里要等一下）。
          rejected.push(time);
          const replacement = await planPicks(1);
          if (!isCurrent()) return;
          queue.unshift(...replacement);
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
          referenceTime = time;
          reference = { imageUri, imageSize: detection.imageSize, boxes, points: answer };
        }
        if (finishEarly) {
          plannedCount = chosen.length;
          stopAsking = true;
        }
      }
      // 每轮点完先推断一遍：能确定每人编号的时间不够、还没到上限，就建议再补 2 次（设计稿 R-1；
      // 以前开了服装颜色就不提示，主人 2026-11-30 的视频因此只点了 3 次）。用户选「直接推断」或提前结束就不再问。
      if (!stopAsking && clicks.length > 0 && clicks.length === plannedCount && plannedCount < maxNamings) {
        wentBackgroundRef.current = false;
        enterStage("preparing");
        setLocalStatus("running");
        await pause(30);
        if (!isCurrent()) return;
        let coverage: number | null = null;
        try {
          const interim = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
            { colourFallback: colourVideo });
          if (!interim) return;
          interimLabels = interim.labels;
          interimConflicts = interim.conflictEvents ?? [];
          coverage = labelCoverage(interim.labels, video.frameCount, expectedPeopleCount);
          lastCoverage = coverage;
        } catch (caught) {
          if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) {
            throw caught;
          }
          coverage = null;
        }
        if (!isCurrent()) return;
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        const extraDecision = coverage !== null
          ? shouldSuggestExtraNaming(video, expectedPeopleCount, chosen, coverage, {
            minCoverage: EXTRA_NAMING_COVERAGE,
            conflictEvents: interimConflicts,
            rejected,
          })
          : null;
        if (extraDecision?.suggest && coverage !== null) {
          const extra = Math.min(2, maxNamings - plannedCount);
          const answer = await new Promise<"infer" | "more">((resolve) => Alert.alert(
            tx("建议再补点 {0} 次", extra),
            tx("目前约 {0}% 的画面能确定每个人是谁，剩下的时段容易认串或漏号。再点几个容易出错的时刻，可以多认出一些（最多共 {1} 次，点名时随时可以开始推断）。", Math.round(coverage * 100), maxNamings),
            [
              { text: tx("直接推断"), style: "cancel", onPress: () => resolve("infer") },
              { text: tx("再点 {0} 次", extra), onPress: () => resolve("more") },
            ],
          ));
          if (!isCurrent()) return;
          if (answer === "more") {
            plannedCount += extra;
            continue;
          }
          stopAsking = true;
        }
      }
      break;
      }
      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("idle");
      if (clicks.length === 0) {
        throw new Error(frameFailures > 0
          ? tx("取不出点名用的画面。请重试；还是不行请换一段视频，或自己摆队形。")
          : tx("没有可用的点名时刻。请换一段视频，或自己摆队形。"));
      }
      const neverNamed = firstPoints.flatMap((point, index) => point ? [] : [index + 1]);
      if (neverNamed.length > 0) {
        throw new Error(tx("{0} 号在每个时刻都被标成了看不见，无法识别。请重新识别，每个人至少点到一次。", neverNamed.join("、")));
      }

      const precheck = identityPrecheck(colourVideo ?? video, expectedPeopleCount, clicks);
      const verdict = deriveIdentityPrecheckTier(expectedPeopleCount, precheck, { colourCues: usedColour });
      wentBackgroundRef.current = false;
      enterStage("identifying");
      setLocalStatus("running");
      await pause(50);
      if (!isCurrent()) return;
      const result = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
        { colourFallback: colourVideo });
      if (!result || !isCurrent()) return;
      // 并框事件存进结果：对调终点、待确认原因要用（修串号第 2、3 步）。
      const analysis = withMergeEvents(buildAnchoredAnalysisRun({
        mirrorExclusion: mirrorRef.current, detection, inputUri: videoInfo.uri, expectedPeople: expectedPeopleCount, labels: result.labels, excludedDetections: result.excludedDetections,
        anchorTimes: result.anchorFrameTimes.length === clicks.length ? result.anchorFrameTimes : clicks.map((click) => click.pts),
        usableClicks: result.usableClicks, consistencyCuts: result.cuts, precheck, tier: verdict.tier, colourCues: usedColour, tracking,
        referenceTime, targetPoints: reference?.points.flatMap(p=>p ? [p] : []) ?? [],
        calibration: latestState.current.calibration,
        clicks,
      }), result.mergeEvents);
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      // 作品里还没有队形时，识别结果直接就是作品：不用再点一次「使用这些队形」，也不会忘了采用就导出一个空项目。
      // 作品里已经有队形时保持预览，由用户决定要不要替换（reducer 里没有 replaceExisting 就不会替换）。
      dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis, sourceRevision: ticket.sourceRevision, expectedPreview: analysis });
      currentRequestRef.current = null;
      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("success");
      setDraftMirror(null);
      const coverage = analysis.targetCoverage;
      const applied = latestState.current.autoAnalysis?.processedAt === analysis.processedAt ||
        (latestState.current.choreography.formations.length === 0 && analysis.formations.length > 0);
      setCompletion({ processedAt: analysis.processedAt, applied, formations: analysis.formations.length });
      // 直接成了作品（第一次识别）：不弹窗，页面打开编排谱，该提醒的在那里提醒。
      if (!(applied && analysis.formations.length > 0)) Alert.alert(
        analysis.formations.length ? tx("识别完成，请检查编号") : tx("能确定编号的画面太少，未生成队形"),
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
    setCompletion(null);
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
      Alert.alert(tx("自动识别暂不可用"), tx(VIDEO_DETECTION_UNAVAILABLE));
      return;
    }
    // 真机：先逐帧找人（和人数无关），找完再问人数并填好最常见的人数。
    // 模拟检测要按人数造数据，只能先问。
    const detectFirst = presetPeople === undefined && supportsVideoDetection(detectionModule);
    const settlePeople = (people: number) => {
      setExpectedPeople(people);
      lastRunRef.current = { videoInfo, expectedPeople: people, colourCues, tracking };
    };
    if (detectFirst) {
      await runAnchored(videoInfo, null, ticket, isCurrent, detectionModule, colourCues, tracking, internal, async (typical) => {
        const initial = typical !== null && typical >= 1 ? Math.min(typical, MAX_EXPECTED_PEOPLE) : null;
        const people = await askExpectedPeople(isCurrent, initial);
        if (people && isCurrent()) settlePeople(people);
        return people;
      });
      return;
    }
    const resolvedPeople = presetPeople ?? await askExpectedPeople(isCurrent, null);
    if (!isCurrent()) return;
    if (!resolvedPeople) { cancel(); return; }
    settlePeople(resolvedPeople);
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
      return { ok: false, reason: tx("没有可用的点名时刻。请换一段视频，或自己摆队形。") };
    }
    const tracking = lastRunRef.current?.tracking ?? trackingRef.current;
    const colourCues = lastRunRef.current?.colourCues ?? colourCuesRef.current;
    try {
      const identityFrames = toIdentityFrames(filterMirrorDetections(cached.detection, mirrorRef.current));
      const video = prepareIdentityVideo(identityFrames, cached.detection.imageSize, {
        hz: cached.detection.detectionFps,
        colourCues: false,
        tracking,
      });
      const plannedCount = selectAnchorTimes(video, n).length;
      if (plannedCount === 0 || pickNextAnchorTime(video, n, [], [], null) === null) {
        return { ok: false, reason: tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或自己摆队形。") };
      }
    } catch {
      return { ok: false, reason: tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或自己摆队形。") };
    }
    setExpectedPeople(n);
    void runRef.current?.(videoInfo, n, { colourCues, tracking }, { skipShortVideoNotice: true });
    return { ok: true };
  }, []);

  const apply = useCallback(() => {
    const analysis = choreo.analysisPreview;
    if (!analysis || analysis.applicationStatus !== "preview") return;
    if (analysis.formations.length === 0) {
      Alert.alert(tx("无法换成新识别的结果"), tx("没有可用队形，现有队形已保留。请重新识别。"));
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
      tx("换成新识别的结果会替换当前项目中的队形。"),
      [
        { text: tx("保留现在的"), style: "cancel", onPress: () => {
          if (isCurrent()) dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
        } },
        { text: tx("换成新的"), style: "destructive", onPress: replace },
      ],
    );
  }, [choreo.analysisPreview, choreo.sourceRevision, choreo.choreography.formations.length, dispatch]);

  const retry = useCallback(async () => {
    const videoInfo = choreo.videoInfo;
    if (!videoInfo) {
      const message = tx("请先选一段视频。");
      setLocalStatus("failed");
      setError(message);
      Alert.alert(tx("无法重新识别"), message);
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
    const partner = value ? swapPartnerFor(naming.state.boxes.filter(b=>!b.inMirror), points, activeDancer, value) : null;
    naming.history = [...naming.history, { dancer: activeDancer, previous: points[activeDancer - 1],
      ...(partner ? { swapped: { dancer: partner, previous: points[partner - 1] } } : {}) }];
    if (partner) points[partner - 1] = points[activeDancer - 1];
    points[activeDancer - 1] = value;
    naming.explicit = false;
    naming.state = {
      ...naming.state, explicit: false, canUndo: true, points, problems: describeClickProblems(naming.state.boxes.filter(b=>!b.inMirror), points),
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
      problems: describeClickProblems(naming.state.boxes.filter(b=>!b.inMirror), points) };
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
  const lastSwapKeptManualRef = useRef(0);
  /** 补点名进行中（取帧、点名、推断）：再点一次不理（审查 41-8）。 */
  const repairBusyRef = useRef(false);
  const [repairing, setRepairing] = useState(false);
  const lastSwapKeptManual = useCallback(() => lastSwapKeptManualRef.current, []);
  /** past：改完后作品编辑历史的长度；之后又有别的修改（确认、存此刻、编辑……）就不能再用这条撤销（审查 41-4）。 */
  const swapUndoRef = useRef<Array<{ kind: "preview" | "applied" | "direct"; before: AutoFormationAnalysisRun; after: AutoFormationAnalysisRun; past?: number }>>([]);
  const pastAfterEdit = () => latestState.current.formationEditHistoryPast.length + 1;
  const [swapUndoCount, setSwapUndoCount] = useState(0);
  /** endTime：对调的终点（不含）；不给 = 换到结尾（修串号第 3 步）。 */
  const swapDancersFrom = useCallback((time: number, a: number, b: number, endTime?: number) => {
    const current = latestState.current;
    const preview = current.analysisPreview;
    if (current.reviewSource === "preview" && preview && preview.applicationStatus === "preview" && preview.identity) {
      const rebuilt = rebuildWithSwap(preview, current.calibration, time, a, b, { endTime });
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
      // 手动改过：逐帧编号照样对调（视频上马上看得到），没手动改过的队形按新编号重算，
      // 手动改过的队形原样保留并标「编号改过」（主人 2026-11-30：以前只换已有队形，视频上什么都不变）。
      const outcome = correctAppliedKeepingEdits(applied, current.calibration,
        { formations: current.choreography.formations, transitions: current.formationTransitions }, time, a, b, undefined, { endTime });
      if (!outcome) return false;
      lastSwapKeptManualRef.current = outcome.keptManual;
      dispatch({ type: "APPLY_IDENTITY_CORRECTION", payload: outcome });
      swapUndoRef.current = [...swapUndoRef.current, { kind: "direct", before: applied, after: outcome.analysis, past: pastAfterEdit() }];
      setSwapUndoCount(swapUndoRef.current.length);
      return true;
    }
    lastSwapKeptManualRef.current = 0;
    const rebuiltRaw = rebuildWithSwap(applied, current.calibration, time, a, b, {
      current: { formations: current.choreography.formations, transitions: current.formationTransitions },
      endTime,
    });
    if (rebuiltRaw === applied) return false;
    // 舞者的名字和颜色跟着人走，重建的队形要带上（审查 41-5）。
    const rebuilt = { ...rebuiltRaw, formations: withDancerLooks(rebuiltRaw.formations, current.choreography.formations) };
    dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: rebuilt, replaceExisting: true, sourceRevision: current.sourceRevision });
    swapUndoRef.current = [...swapUndoRef.current, { kind: "applied", before: applied, after: rebuilt, past: pastAfterEdit() }];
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
    // 这个队形站定时段里的逐帧编号也一起换，视频上的编号圆点跟着变。
    const outcome = correctAppliedKeepingEdits(applied, current.calibration,
      { formations: current.choreography.formations, transitions: current.formationTransitions },
      formation.videoTime, a, b, { formationId });
    if (!outcome) return false;
    dispatch({ type: "APPLY_IDENTITY_CORRECTION", payload: outcome });
    swapUndoRef.current = [...swapUndoRef.current, { kind: "direct", before: applied, after: outcome.analysis, past: pastAfterEdit() }];
    setSwapUndoCount(swapUndoRef.current.length);
    return true;
  }, [dispatch]);
  // 撤销按钮只在这一步还能撤时出现：之后又存了此刻、确认、编辑过，点了只会说"不能撤销了"（主人 2026-12-01 截图）。
  const undoSwap = useCallback(() => {
    const last = swapUndoRef.current[swapUndoRef.current.length - 1];
    const current = latestState.current;
    if (!last) return false;
    swapUndoRef.current = swapUndoRef.current.slice(0, -1);
    setSwapUndoCount(swapUndoRef.current.length);
    if (!swapUndoStillApplies(last, current)) return false;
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

  /**
   * 复核页「此处补点名」（设计稿 2.4 / R-2）：在 time 附近（±3 秒内最近的、大家分得开的时刻）点一遍每个人，
   * 加上原来的点名重跑认人；这一刻前后的编号都会跟着变。手动改过的队形保留、编号变了的标待确认；可撤销（同对调）。
   */
  const addNamingAt = useCallback(async (time: number): Promise<AddNamingOutcome> => {
    const current = latestState.current;
    const run = current.reviewSource === "preview" && current.analysisPreview?.applicationStatus === "preview"
      ? current.analysisPreview : current.autoAnalysis;
    const clicks = run?.identity?.clicks;
    const videoInfo = current.videoInfo;
    if (!run?.identity || !clicks?.length || !videoInfo?.uri || namingRef.current || repairBusyRef.current) return { kind: "unavailable" };
    if (clicks.length >= maxNamingsFor(run.expectedPeople)) return { kind: "limit" };
    repairBusyRef.current = true;
    try {
      return await addNamingInner(time, current, run, clicks, videoInfo.uri);
    } finally {
      repairBusyRef.current = false;
      setRepairing(false);
    }
  }, []);
  // 拆出来是为了让上面的锁（审查 41-8）包住整个过程，包括取帧和推断。
  const addNamingInner = async (
    time: number,
    current: typeof latestState.current,
    run: AutoFormationAnalysisRun,
    clicks: NonNullable<IdentityRunMeta["clicks"]>,
    uri: string,
    line = run.identity?.mirrorExclusion ?? null,
    mirrorOnly = false,
  ): Promise<AddNamingOutcome> => {
    const usePreview = current.reviewSource === "preview" && current.analysisPreview?.applicationStatus === "preview";
    const videoInfo = { uri };
    if (!run.identity) return { kind: "unavailable" };
    const identityMeta = run.identity;
    const revision = current.sourceRevision;
    const cachedNow = detectionCacheRef.current;
    const rawDetection = cachedNow && cachedNow.uri === videoInfo.uri && cachedNow.sourceRevision === revision
      ? cachedNow.detection
      : await loadDetectionCache(detectionCacheKey(videoInfo.uri));
    if (!rawDetection) return { kind: "no-cache" };
    let detection = filterMirrorDetections(rawDetection, line);
    detectionCacheRef.current = { uri: videoInfo.uri, sourceRevision: revision, detection: rawDetection };
    if (cachedNow?.detection !== rawDetection) setCachedMeta({uri,sourceRevision:revision,typicalDetectedCount:computeTypicalDetectedCount(rawDetection)});
    const initialMarks = clicks.reduce((n,c)=>n+c.points.length,0);
    const K = run.expectedPeople;
    let identityFrames = toIdentityFrames(detection);
    const tracking = identityMeta.tracking ?? "auto";
    let video = prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps, colourCues: false, tracking });
    let colourVideo = identityMeta.colourCues !== false
      ? prepareIdentityVideo(identityFrames, detection.imageSize, { hz: detection.detectionFps }) : undefined;
    if (mirrorOnly) clicks = cleanClicks(clicks,rawDetection,line,video);
    const removedMarks = initialMarks-clicks.reduce((n,c)=>n+c.points.length,0);
    const at = mirrorOnly ? time : nearestClickableTime(video, K, time, 3);
    if (at === null) return { kind: "no-moment" };
    const token = runTokenRef.current;
    const stillHere = () => focused.current && runTokenRef.current === token && latestState.current.sourceRevision === revision;
    const module = detectionModuleRef.current ?? loadVideoDetectionModule();
    const frameOf = async (pts: number) => {
      if (!module || !supportsVideoDetection(module)) return null;
      try {
        return normalizeVideoFrameImage(await module.extractVideoFrame!({ uri: videoInfo.uri, time: pts, maxDimension: 1280 }), pts).uri;
      } catch { return null; }
    };
    const boxesAt = anchorBoxesAt(video, at);
    let boxes = normalizeBoxes(boxesAt?.boxes ?? [], detection.imageSize);
    // 对照小图用第一次点名（存的是按时间排的，第一次点名不一定最早；按 targetPoints 认出来）（审查 41-9）。
    const target = run.targetPoints ?? [];
    const first = clicks.find(c=>c.pts===identityMeta.referenceTime && c.points.length) ?? clicks.find((click) => click.points.length > 0 && click.points.every((point) =>
      target[point.dancer - 1] && Math.abs(target[point.dancer - 1].x - point.x) < 1e-6 && Math.abs(target[point.dancer - 1].y - point.y) < 1e-6)) ?? clicks.find(c=>c.points.length) ?? clicks[0];
    const firstBoxes = normalizeBoxes(anchorBoxesAt(video, first.pts)?.boxes ?? [], detection.imageSize);
    const firstPoints = Array.from({ length: K }, (_, index) => {
      const point = first.points.find((item) => item.dancer === index + 1);
      return point ? { x: point.x, y: point.y } : null;
    });
    const imageUri = mirrorOnly ? null : await frameOf(boxesAt?.pts ?? at);
    const firstImage = mirrorOnly ? null : await frameOf(first.pts);
    if (!stillHere()) return { kind: "cancelled" };
    const answer = mirrorOnly ? [] : await new Promise<Array<NativePosePoint | null> | "change" | null>((resolve) => {
      const points: AnchorNamingState["points"] = Array.from({ length: K }, () => undefined);
      const state: AnchorNamingState = {
        expectedPeople: K, anchorIndex: clicks.length, anchorCount: clicks.length + 1, time: at,
        imageUri, imageSize: detection.imageSize, boxes: decorated(boxes,mirrorBoxes(rawDetection,boxesAt?.pts ?? at,line)), points, activeDancer: 1,
        problems: describeClickProblems(boxes, points), hints: [],
        reference: { imageUri: firstImage, imageSize: detection.imageSize, boxes: firstBoxes, points: firstPoints },
        canChangeAnchor: false, explicit: false, canUndo: false, repair: true, repairMirror: line,
      };
      updatePrompt.current = (nextLine) => {
        line = nextLine;
        detection = filterMirrorDetections(rawDetection,line);
        identityFrames = toIdentityFrames(detection);
        video = prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps,colourCues:false,tracking});
        colourVideo = identityMeta.colourCues !== false ? prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps}) : undefined;
        const kept = cleanClicks(clicks,rawDetection,line,video);
        const removed = clicks.reduce((n,c,i)=>n+c.points.length-kept[i].points.length,0);
        clicks = kept;
        // 当前截图那一帧的框全被划掉时不借邻帧的框（截图不会跟着换，坐标会对不上人）。
        const nextFrame = ownAnchorBoxes(video,rawDetection,at);
        boxes = normalizeBoxes(nextFrame?.boxes ?? [],detection.imageSize);
        const marks = kept.find(c => c.pts === first.pts)?.points ?? [];
        const reference = marks.length ? {imageUri:firstImage,imageSize:detection.imageSize,
          boxes:normalizeBoxes(ownAnchorBoxes(video,rawDetection,first.pts)?.boxes ?? [],detection.imageSize),
          points:Array.from({length:K},(_,i)=>marks.find(p=>p.dancer===i+1) ?? null)} : null;
        namingRef.current!.state = {...namingRef.current!.state, repairMirror:line};
        return removed + refreshPrompt(boxes,mirrorBoxes(rawDetection,nextFrame?.pts ?? at,line),detection,reference);
      };
      namingRef.current = { state, history: [], explicit: false, resolve, isCurrent: stillHere };
      setAnchorNaming(state);
    });
    updatePrompt.current = null;
    if (!answer || answer === "change" || !stillHere()) return { kind: "cancelled" };
    const added = { pts: at, points: answer.flatMap((point, index) => point ? [{ dancer: index + 1, x: point.x, y: point.y }] : []) };
    // 补在已有点名的同一帧上：用新的替换旧的，不重复占一次（审查 41-9）。
    const step = 1 / Math.max(1, detection.detectionFps);
    const nextClicks = mirrorOnly ? clicks : [...clicks.filter((click) => Math.abs(click.pts - at) > step / 2), added].sort((p, q) => p.pts - q.pts);
    // 之前做过的「对调」是用户认定的：在对调那一刻把这两人当成只点了两个人的点名一起带上，
    // 重新认人后不会把对调冲掉（审查 42-2）。不占点名次数，也不存进 clicks。
    const fromCorrections = correctionsAsClicks(run, identityMeta.corrections ?? [], detection.imageSize, step, nextClicks.map((click) => click.pts))
      .filter((click) => nextClicks.every((other) => Math.abs(other.pts - click.pts) > step / 2));
    const allClicks = [...nextClicks, ...cleanClicks(fromCorrections,rawDetection,line,video)].sort((p, q) => p.pts - q.pts);
    // 推断要几秒：这期间复核页上又改了东西（删、对调、确认、存此刻），结果就不再套上去（审查 42-1）。
    const before = latestState.current;
    const startedFrom = { formations: before.choreography.formations, auto: before.autoAnalysis, preview: before.analysisPreview };
    // 不改分析状态：复核页一直挂着，只在改错条上显示「正在重新认人」（审查 41-7 / 41-8）。
    setRepairing(true);
    let result: Awaited<ReturnType<typeof runIdentityAsync>>;
    try {
      result = await runIdentityAsync(video, K, allClicks, { pause: () => pause(0), isCurrent: stillHere }, { colourFallback: colourVideo });
    } catch {
      return { kind: "cancelled" };
    }
    if (!result || !stillHere()) return { kind: "cancelled" };
    const latest = latestState.current;
    if (latest.choreography.formations !== startedFrom.formations || latest.autoAnalysis !== startedFrom.auto ||
      latest.analysisPreview !== startedFrom.preview) return { kind: "stale" };
    const nextReference = nextClicks.find(c=>c.pts===first.pts && c.points.length) ?? nextClicks.find(c=>c.points.length);
    const rebuilt = withMergeEvents(buildAnchoredAnalysisRun({
      mirrorExclusion: line, detection, inputUri: videoInfo.uri, expectedPeople: K, labels: result.labels, excludedDetections: result.excludedDetections,
      anchorTimes: result.anchorFrameTimes.length === allClicks.length ? result.anchorFrameTimes : allClicks.map((click) => click.pts),
      usableClicks: result.usableClicks, consistencyCuts: result.cuts,
      precheck: identityMeta.precheck, tier: identityMeta.precheck.tier, colourCues: identityMeta.colourCues, tracking,
      referenceTime: nextReference?.pts, targetPoints: nextReference?.points.map(({x,y})=>({x,y})) ?? [], calibration: latest.calibration, clicks: nextClicks,
    }), result.mergeEvents);
    // 用户删掉的队形不能因为补点名又回来；舞者名字和颜色带上（审查 41-3 / 41-5）。
    const kept = rebuilt.identity ? { ...rebuilt, identity: { ...rebuilt.identity, corrections: [...(identityMeta.corrections ?? [])] } } : rebuilt;
    const spans = withoutRemovedSpans({ ...kept, processedAt: run.processedAt }, identityMeta.removedSpans ?? []);
    const withSpans: AutoFormationAnalysisRun = { ...spans, formations: withDancerLooks(spans.formations, latest.choreography.formations) };
    if (usePreview) {
      const preview = latest.analysisPreview;
      if (!preview) return { kind: "cancelled" };
      // 预览也按同一套合并：编号没变的已确认队形照旧算确认，变了的才退回（审查 42-3）。
      const merged = mergeRebuiltKeepingEdits(preview, withSpans,
        { formations: preview.formations, transitions: preview.formationTransitions }, 0, true, mirrorOnly || line !== (identityMeta.mirrorExclusion ?? null));
      const next: AutoFormationAnalysisRun = { ...merged.analysis, formations: merged.formations,
        formationTransitions: merged.transitions, applicationStatus: "preview" };
      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: next });
      swapUndoRef.current = [...swapUndoRef.current, { kind: "preview", before: preview, after: next }];
      setSwapUndoCount(swapUndoRef.current.length);
      return { kind: "done", ...(mirrorOnly ? {removedMarks} : {}), time: at, moved: Math.abs(at - time) > 0.05, keptManual: merged.keptManual };
    }
    const applied = latest.autoAnalysis;
    if (!applied) return { kind: "cancelled" };
    const outcome = mergeRebuiltKeepingEdits(applied, withSpans,
      { formations: latest.choreography.formations, transitions: latest.formationTransitions }, 0, true, mirrorOnly || line !== identityMeta.mirrorExclusion && !!(line || identityMeta.mirrorExclusion));
    dispatch({ type: "APPLY_IDENTITY_CORRECTION", payload: outcome });
    swapUndoRef.current = [...swapUndoRef.current, { kind: "direct", before: applied, after: outcome.analysis, past: pastAfterEdit() }];
    setSwapUndoCount(swapUndoRef.current.length);
    lastSwapKeptManualRef.current = outcome.keptManual;
    return { kind: "done", ...(mirrorOnly ? {removedMarks} : {}), time: at, moved: Math.abs(at - time) > 0.05, keptManual: outcome.keptManual };
  };

  function refreshPrompt(boxes: NativePoseBBox[], gray: NativePoseBBox[], data: VideoDetectionResult, reference?: AnchorNamingState["reference"]) {
    const current = namingRef.current!;
    const state = current.state;
    const candidates = decorated(boxes,gray);
    const removed = state.points.filter(p => p && onlyMirrorHit(p,candidates)).length;
    const crowded = tooCrowdedToPrefill(data.frames,state.expectedPeople);
    const auto = !crowded && state.autoNumbered && current.history.length === 0 && boxes.length > 0 && boxes.length <= state.expectedPeople
      ? autoNumberBoxes(boxes,boxes.length) : null;
    const points = auto ? Array.from({length:state.expectedPeople}, (_,i)=>auto[i]) : crowded && state.autoNumbered && !current.history.length ? Array(state.expectedPeople).fill(undefined) : state.points.map(p => p && onlyMirrorHit(p,candidates) ? undefined : p);
    current.history = [];
    current.state = {...state, points, boxes:decorated(boxes,gray), autoNumbered:!!auto, canUndo:false,
      ...(reference !== undefined ? {reference} : {}), problems:describeClickProblems(boxes,points)};
    setAnchorNaming(current.state);
    return removed;
  }

  const setMirrorExclusion = async (line: MirrorExclusion | null) => {
    const current = latestState.current;
    const uri = current.videoInfo?.uri;
    if (!uri) return null;
    let removedMarks = 0;
    if (namingRef.current?.isCurrent() && updatePrompt.current) {
      removedMarks = updatePrompt.current(line);
    } else {
      const run = current.reviewSource === "preview" ? current.analysisPreview : current.autoAnalysis;
      const clicks = run?.identity?.clicks;
      if (!run || !clicks?.length || repairBusyRef.current) return null;
      repairBusyRef.current = true;
      try {
        const outcome = await addNamingInner(clicks[0].pts,current,run,clicks,uri,line,true);
        if (outcome.kind !== "done") return null;
        removedMarks = outcome.removedMarks ?? 0;
      } finally { repairBusyRef.current = false; setRepairing(false); }
    }
    mirrorRef.current = line;
    if (!namingRef.current?.state.repair) setDraftMirror(namingRef.current ? {revision:current.sourceRevision,uri,value:line} : null);
    return {removedMarks};
  };

  const placeNaming = useCallback((point: NativePosePoint) => {
    const naming = namingRef.current;
    if (naming) {
      if (![point.x, point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
      // 全部标完以后，随手碰到画面不改任何编号；要重点某个人，先选他的编号。
      if (naming.state.points.every((item) => item !== undefined) && !naming.explicit) return;
      if (onlyMirrorHit(point,naming.state.boxes)) return;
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
      naming.state = { ...naming.state, explicit: true, canUndo: naming.history.length > 0, points, problems: describeClickProblems(naming.state.boxes.filter(b=>!b.inMirror), points), activeDancer: dancer };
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
  /** 这一页点完，就用已点的这几次开始推断（设计稿 R-1：第 3 次起；这一页没点完不算）。 */
  const finishNamingsEarly = useCallback(() => {
    const naming = namingRef.current;
    if (!naming || !naming.state.canFinishEarly || !naming.isCurrent()) return;
    if (naming.state.points.some((point) => point === undefined) || naming.state.problems.some((problem) => problem !== null)) return;
    finishEarlyRef.current = true;
    confirmNamings();
  }, [confirmNamings]);

  const cacheMatchesCurrent = Boolean(
    cachedMeta &&
    cachedMeta.sourceRevision === choreo.sourceRevision &&
    (!choreo.videoInfo?.uri || cachedMeta.uri === choreo.videoInfo.uri),
  );
  const hasDetectionCache = cacheMatchesCurrent;
  const typicalDetectedCount = cacheMatchesCurrent ? cachedMeta!.typicalDetectedCount : null;
  const namingHistoryLength = anchorNaming ? (namingRef.current?.history.length ?? 0) : 0;
  const namingIndex = anchorNaming ? anchorNaming.anchorIndex + 1 : 0;

  const rawMirrorData = cacheMatchesCurrent ? detectionCacheRef.current?.detection : null;
  const roster = anchorNaming?.expectedPeople ?? expectedPeople ?? savedRun?.expectedPeople ?? 0;
  const mirrorSuggestion = useMemo(()=> rawMirrorData && roster ? suggestMirrorSide(rawMirrorData,roster) : null,[rawMirrorData,roster]);
  const mirrorTypicalCount = useMemo(()=> rawMirrorData && mirrorExclusion ? computeTypicalDetectedCount(filterMirrorDetections(rawMirrorData,mirrorExclusion)) : null,[rawMirrorData,mirrorExclusion]);
  runRef.current = runInternal;
  return { mirrorSuggestion, mirrorTypicalCount, mirrorExclusion, setMirrorExclusion, maxNamings:maxNamingsFor(roster), status, error, engineLabel, run, apply, retry, cancel,
    placeNaming, undoNaming, confirmNamings, finishNamingsEarly, addNamingAt, repairing,
    canAddNaming: (() => {
      const source = choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis;
      const count = source?.identity?.clicks?.length ?? 0;
      return count > 0 && count < maxNamingsFor(source?.expectedPeople ?? 0);
    })(),
    anchorNaming, identityNotice, answerIdentityNotice, skipNaming, selectDancer, clearNaming, changeAnchor, progress, stage,
    peopleRequest, completion, interrupted, restart, hasDetectionCache, namingHistoryLength, namingIndex,
    expectedPeople, typicalDetectedCount: mirrorTypicalCount ?? typicalDetectedCount, changeExpectedPeople,
    swapDancersFrom,
    lastSwapKeptManual,
    swapDancersInFormation,
    undoSwap, canUndoSwap: swapUndoCount > 0 && swapUndoStillApplies(swapUndoRef.current[swapUndoRef.current.length - 1], choreo) };
}
