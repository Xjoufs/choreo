import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";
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
import { normalizeBoxes, cleanClicks, mirrorBoxes, onlyMirrorHit, filterMirrorDetections, suggestMirrorSide, ownAnchorBoxes, type NormalizedBox } from "../cv/mirrorExclusion";
import { maxNamingsFor, ANCHOR_CHOICE_MIN_GAP_S, autoNumberBoxes, tooCrowdedToPrefill, initialAnchorCount, labelCoverage, MAX_ANCHORS, nearestClickableTime, pickAnchorBatch, pickNextAnchorChoice, pickNextAnchorTime, shouldSuggestExtraNaming, swapPartnerFor, type AnchorChoice, type AnchorReason } from "../cv/anchorChoice";
import { describeAnalysisError } from "../text/analysisErrorText";
import { replacementRosterNote } from "../text/dancerNames";
import { buildAnchoredAnalysisRun } from "../cv/identityAnalysis";
import { toIdentityFrames } from "../cv/identityFrames";
import { detectionCacheKey, loadDetectionCache, saveDetectionCache } from "../services/detectionCache";
import { deriveIdentityHints, deriveIdentityPrecheckTier, isShortVideo, type IdentityPrecheckTier, EXTRA_NAMING_COVERAGE } from "../cv/precheckVerdict";
import { describeClickProblems, describeIdentityCoverage, describePrecheckReason, describeStagePositions } from "../text/identityText";
import { clickFromMarks, followFirstNaming, marksFromClick } from "../cv/namingPages";
import { canSwapDancers, swapKeepingEdits, mergeRebuiltKeepingEdits, previewFromOutcome, type IdentityCorrectionOutcome, withDancerLooks, withLegacyScopedPlacements, withRenumberedReason, withoutRemovedSpans } from "../cv/runCorrections";
import { resolveRemovedSpans } from "../cv/slotOccupancy";
import { namingsAsShown, recogniseAgain, type WithdrawnSwap } from "../cv/namingAfterSwaps";
import { keepPendingSwap, type RepeatedNaming } from "../cv/repeatedNaming";
import { getConfiguredNativePoseEngine } from "../native/ChoreoPose";
import { setKeepScreenOn } from "../native/idleTimer";
import { MAX_EXPECTED_PEOPLE } from "../cv/stableDancerSlots";
import {
  createMockVideoDetection,
  isMockVideoDetectionEnabled,
  loadVideoDetectionModule,
  normalizeVideoDetectionResponse,
  normalizeVideoFrameImage,
  preferCpuForScan,
  readDetectionProgress,
  supportsVideoDetection,
  type VideoDetectionNativeModule,
} from "../native/videoDetection";
import { useChoreography } from "../state/useChoreography";
import { bringBackReplacedWork } from "./replacedWork";
import type { Formation, VideoInfo } from "../types";
import type {
  AutoFormationAnalysisRun,
  FormationTransition,
  IdentityRunMeta,
  NativePoseBBox,
  NativePoseEngine,
  NativePosePoint,
} from "../types/nativePose";
import type { UnfinishedNaming } from "../types/project";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";
import { tx, txList, txMark } from "../i18n/tx";

export type { AutoAnalysisStatus } from "../workflow/guidedProjectFlow";

/** 3 次点名中的一次：在这个时刻的画面上按编号顺序点每个人；null = 这个人看不见。 */
/** 补点名的结果：done 时 time 是实际点名的时刻（原时刻有人挡住会挪到附近），keptManual 同对调；busy = 上一次还没做完，这一次没理。 */
export type AddNamingOutcome =
  | {
    kind: "done"; time: number; moved: boolean; keptManual: number; removedMarks?: number;
    /** 和这次点名对不上、已经撤回的对调。 */
    withdrawnSwaps?: WithdrawnSwap[];
  }
  | { kind: "busy" | "cancelled" | "unavailable" | "limit" | "no-cache" | "no-moment" | "stale"
    /** 这一刻在视频放完之后（队形可以排到那里），没有画面可点。 */
    | "video-over" };

export interface AnchorNamingState {
  expectedPeople: number;
  anchorIndex: number;
  anchorCount: number;
  time: number;
  imageUri: string | null;
  imageSize: { width: number; height: number };
  /** 这一帧的检测框（归一化），只作提示。 */
  boxes: Array<NormalizedBox & { inMirror?: boolean }>;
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
  /** 打开这一页时，点过的都已经存着（前后几页没有点到一半的）：还没动过就离开，什么都不丢。补点名没有这个值。 */
  allSaved?: boolean;
  /** 回到了第一次点名，后面还有点过的几次：它们是照着这一张认人的，这里换号它们跟着换，换掉这一刻它们要重点。 */
  leadsLater?: boolean;
}

/** 点名页怎么结束的：点完了这一次、换一个时刻、回上一次，null 是取消。 */
type NamingAnswer = Array<NativePosePoint | null> | "change" | "back" | null;
/** 退回上一次点名以后，这么久之内的第二下不算（连点）。 */
const WENT_BACK_SETTLE_MS = 400;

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

/** 一次对调算完：applied 换没换成；keptManual 是因为手动改过而没有重算、标了「编号改过」的队形数。 */
export interface SwapSettled { applied: boolean; keptManual: number }

/** 一次识别做完：作品里原本没有队形时结果已直接写进作品（applied），页面据此打开编排谱。 */
export interface AnalysisCompletion { processedAt: string | number; applied: boolean; formations: number }

/**
 * 识别走到哪一步。checking：一轮点名点完，正在看这几次够不够认出每个人（要等十几秒，之后可能建议再补点）。
 * 页面上的文字和进度条由 AnalysisStep 按这个值显示。
 */
export type AnalysisStage = "detecting" | "preparing" | "checking" | "identifying";

export interface ExpectedPeopleRequest {
  initial: number | null;
  max: number;
  submit: (n: number) => void;
  cancel: () => void;
}

/** 分析被系统打断（App 进过后台、原生检测停了）。 */
export interface AnalysisInterruption {
  stage: AnalysisStage;
  /** 逐帧找人的结果还在：重新开始时直接点名，不重跑逐帧找人。 */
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

/** 仅当 App 在前台、识别正处在某个阶段（逐帧找人、准备点名画面、核对、推断编号）或在点名时保持亮屏。 */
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
  // 每个阶段用户都在等，都不能让屏幕自己锁上：不逐个列阶段，以后加阶段不会漏（核对阶段就漏过一次）。
  return input.stage !== null || input.anchorNaming !== null;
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
  /**
   * 作品里有点到一半的点名（savedNamings > 0）时：接着点，还是丢掉从头点。不传就弹框问。
   * 页面上已经有写明「接着点名」「重新点名」的按钮时直接传，不用再问一遍。
   */
  naming?: "resume" | "restart";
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
  /** 回上一次点名去看、去改；这一页点到一半的留着，再往前走还在。第 1 次点名和补点名没有上一个。 */
  previousNaming: () => void;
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
  /** 作品记着「找完人了」，可是本机那份结果已经读不到（被系统清掉）：页面要说清为什么又得从头找。 */
  scanLost: boolean;
  /** 作品里存着几次已经点完、还没出识别结果的点名；大于 0 就能接着点（run 的 naming 选项）。 */
  savedNamings: number;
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
  /**
   * 改错：从 time 起对调 a 号与 b 号，到 endTime（不含；不给 = 到结尾）。
   * 当场只返回「开始算了没有」；重算要几秒，期间显示 busyText。换没换成要等 lastSwap 更新才知道。
   */
  swapDancersFrom: (time: number, a: number, b: number, endTime?: number) => boolean;
  /**
   * 上一次对调算完的结果，算完的那一刻换成新对象。界面要等它才能说「已对调」：
   * 点下去的时候还没算，说早了会在没换成时仍写着已对调（独立复查 2026-12-23）。
   */
  lastSwap: SwapSettled | null;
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
  /** 正在改号（对调、补点名、改镜子线）；期间改错条应当点不动。 */
  repairing: boolean;
  /** repairing 时给用户看的一句话（在做哪件事），否则为 null。 */
  busyText: string | null;
  /**
   * 补点名点完了（或改了镜子线），正在按它重新认人：这一页一被盖住，这一次就不算了，所以离开前要问。
   * 写回去的那一刻起是 false。对调、准备补点名的画面不算：对调一定写回去，准备画面时还什么都没点。
   */
  rerecognising: boolean;
  status: AutoAnalysisStatus;
  error: string | null;
  engineLabel: string;
  run: (videoInfo: VideoInfo, presetPeople?: number, options?: AnalysisRunOptions) => Promise<void>;
  apply: () => void;
  /** 「换成新的」时换下来、还留着的那一份有几个队形；0 = 没有。 */
  replacedCount: number;
  /** 把现在的和换下来的那一份互换。 */
  bringBackReplaced: () => void;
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

/** 检测属于这次视频和实际使用的模型，不能拿另一个模型的扫描给旧结果补点名。 */
function cachePolicy(engine: NativePoseEngine, model?: string) {
  return { engine, model, pad: Platform.OS === "ios" && Platform.isPad,
    system: Platform.OS === "ios" && Platform.Version != null ? String(Platform.Version) : undefined };
}

async function loadStoredDetection(
  video: { uri: string; mediaPath?: string; fileSize?: number },
  run?: Pick<AutoFormationAnalysisRun, "engine" | "model">,
): Promise<VideoDetectionResult | null> {
  try {
    const engine = getConfiguredNativePoseEngine();
    if (run && run.engine !== engine) return null;
    const policy = cachePolicy(engine, run?.model);
    const key = detectionCacheKey(video);
    const result = await loadDetectionCache(key, policy);
    if (result || !video.mediaPath) return result;
    // 保留完整路径兼容入口，但同样要求当前的模型、文件大小和来源标记。
    const fallback = detectionCacheKey({ uri: video.uri, fileSize: video.fileSize });
    return fallback === key ? null : loadDetectionCache(fallback, policy);
  } catch {
    return null;
  }
}

/**
 * Prefer what the native module reported for the latest run (response.engine / response.model);
 * before any native result exists, fall back to the build-time configuration and say so.
 */
export function resolveEngineLabel(
  latestRun: Pick<AutoFormationAnalysisRun, "engine" | "model"> | null | undefined,
): string {
  if (latestRun) {
    return tx("{0}（{1}）", nativeEngineDisplayName(latestRun.engine), latestRun.model);
  }
  try {
    return tx("{0}（配置，待原生返回）", nativeEngineDisplayName(getConfiguredNativePoseEngine()));
  } catch {
    return tx("未配置");
  }
}

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function decorated(boxes: NormalizedBox[], gray: NormalizedBox[]) {
  return [...boxes.map(b => ({...b,inMirror:false})), ...gray.map(b => ({...b,inMirror:true}))];
}


type ChoreographyState = ReturnType<typeof useChoreography>["state"];

/** 改号改的是眼下看的那一份：还没采用的「新识别的」，或作品里的。 */
interface CorrectionTarget {
  source: "preview" | "current";
  run: AutoFormationAnalysisRun;
  current: { formations: Formation[]; transitions: FormationTransition[] };
}

function correctionTargetOf(state: ChoreographyState): CorrectionTarget | null {
  const { analysisPreview: preview, autoAnalysis: applied } = state;
  if (state.reviewSource === "preview" && preview?.applicationStatus === "preview") {
    return { source: "preview", run: preview, current: { formations: preview.formations, transitions: preview.formationTransitions } };
  }
  return applied?.applicationStatus === "applied"
    ? { source: "current", run: applied, current: { formations: state.choreography.formations, transitions: state.formationTransitions } }
    : null;
}

/** 改号开始之后队形和识别结果都没被动过：动过就不能把算好的结果套上去（审查 42-1）。 */
function untouchedSince(started: ChoreographyState, now: ChoreographyState): boolean {
  return now.choreography.formations === started.choreography.formations && now.autoAnalysis === started.autoAnalysis &&
    now.analysisPreview === started.analysisPreview;
}

/** 眼前看的是哪一份。看着「新识别的」时不给「现在的」那份上的撤销，反过来也一样：撤掉的东西不在眼前（盲审第九轮 4.2）。 */
function viewedSource(state: { reviewSource: ChoreographyState["reviewSource"] }): "preview" | "current" {
  return state.reviewSource === "preview" ? "preview" : "current";
}

/** 这一步对调 / 补点名还能不能撤：之后作品又被改过（存此刻、确认、编辑），或结果已经换掉，就不能了。 */
function swapUndoStillApplies(
  last: { source: "preview" | "current"; after: AutoFormationAnalysisRun; past?: number } | undefined,
  current: { formationEditHistoryPast: unknown[]; autoAnalysis: AutoFormationAnalysisRun | null; analysisPreview: AutoFormationAnalysisRun | null },
): boolean {
  if (!last) return false;
  if (last.source === "preview") return current.analysisPreview === last.after;
  if (last.past !== undefined && current.formationEditHistoryPast.length !== last.past) return false;
  return current.autoAnalysis?.identity === last.after.identity;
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
    resolve: (answer: NamingAnswer) => void; isCurrent: () => boolean;
  } | null>(null);
  /** 刚退回上一次点名是什么时候。连点的第二下不再退一次；退到第 1 次时按钮原地换成了「下一个时刻」，也不能一下又走回来。 */
  const wentBackAt = useRef(0);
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
  const lockProgress = useRef<number>(-1);
  const lockActive = useRef(false);
  const report = useCallback((phase: AnalysisStage | "paused" | "waiting" | "interrupted" | "failed" | "cancelled" | "finished", percent = -1) => {
    if (phase === "cancelled" && !lockActive.current) return;
    lockActive.current = !["finished", "cancelled", "failed", "interrupted"].includes(phase);
    try { detectionModuleRef.current?.reportRecognition?.(phase, percent); }
    catch { /* 系统活动不可用时，识别和取消都照常工作。 */ }
  }, []);
  const runTokenRef = useRef(0);
  const currentRequestRef = useRef<string | null>(null);
  const latestState = useRef(choreo);
  /** 重开没识别完的作品时，从本机缓存读回逐帧结果的那一次读取（见下面换作品时的 effect）；开始识别前先等它。 */
  const resumedScanRef = useRef<Promise<void> | null>(null);
  const [scanLost, setScanLost] = useState(false);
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
          report("paused", stageRef.current === "detecting" ? lockProgress.current : -1);
        }
      } else if (next === "active") {
        if (lockActive.current && stageRef.current !== null) {
          report(stageRef.current, stageRef.current === "detecting" ? lockProgress.current : -1);
        }
        const pending = pendingInterruptionRef.current;
        if (pending) {
          pendingInterruptionRef.current = null;
          setInterrupted(pending);
        }
      }
    });
    return () => { sub?.remove?.(); };
  }, [report]);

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
    report("cancelled");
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
  }, [dispatch, report, updateStage]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      cancel();
    };
  }, [cancel]));

  useEffect(() => {
    report("cancelled");
    detectionCacheRef.current = null;
    // 换了视频 / 重新打开：上一份结果上的撤销不再适用（审查 41-4）。
    swapUndoRef.current = [];
    setSwapUndoCount(0);
    setCachedMeta(null);
    setScanLost(false);
    setExpectedPeople(null);
    lastRunRef.current = null;
    setLocalStatus("idle");
    setError(null);
    // 上一个项目做完的那次识别不算这个项目的（审查 41-1a 建议 8）。
    setCompletion(null);
    // 上次逐帧找完人、还没出结果就走了的作品（videoInfo.scanned）：把本机缓存里的那份读回来，
    // 再点识别就直接填人数或接着点名，不用再等一遍（主人 2026-12-25）。已经有识别结果的作品不读：
    // 重新识别要重新找人，「此处补点名」用到时自己会读；重新识别点到一半的除外，那是要接着点的。
    // 缓存被系统清掉时读不到，照常重新找人。
    const revision = choreo.sourceRevision;
    const { videoInfo: video, autoAnalysis, analysisPreview, unfinishedNaming } = latestState.current;
    resumedScanRef.current = video?.scanned && (unfinishedNaming || (!autoAnalysis && !analysisPreview))
      ? loadStoredDetection(video).catch(() => null).then((detection) => {
        const now = latestState.current;
        if (now.sourceRevision !== revision || now.videoInfo?.uri !== video.uri || detectionCacheRef.current) return;
        if (!detection) { setScanLost(true); return; }
        // 旧 iPad 上只找到一个人的失败扫描不能挡住新版本的同帧对照。保留已完成的点名和原始缓存。
        if (Platform.OS === "ios" && Platform.isPad && !unfinishedNaming && !detection.checkedOnPad &&
            detection.engine === "coreml" && detection.model === "pose-960-coreml" &&
            detection.frames.every(frame => frame.detections.length <= 1)) {
          return;
        }
        detectionCacheRef.current = { uri: video.uri, sourceRevision: revision, detection };
        setCachedMeta({ uri: video.uri, sourceRevision: revision, typicalDetectedCount: computeTypicalDetectedCount(detection) });
      })
      : null;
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
    /** 接着点的那一份：里面的点名当作这次已经点完的，从下一次点起。 */
    resume: UnfinishedNaming | null = null,
  ) => {
    let activeStage: AnalysisStage = "detecting";
    const enterStage = (next: AnalysisStage | null, end: "waiting" | "finished" | "interrupted" | "failed" = "waiting") => {
      if (next !== null) activeStage = next;
      if (next === "detecting") lockProgress.current = -1;
      if (isCurrent() || (next === null && end !== "waiting")) {
        report(next && appStateRef.current === "background" ? "paused" : next ?? end);
      }
      updateStage(next);
    };
    const fail = (caught: unknown) => {
      if (!isCurrent()) return;
      dispatch({ type: "CANCEL_AUTO_FORMATION_ANALYSIS", payload: ticket.requestId });
      currentRequestRef.current = null;
      const message = describeAnalysisError(caught);
      enterStage(null, "failed");
      setProgress(null);
      // 不再另弹系统框：页面上的红卡会显示这段话和下一步，弹框只是多点一次（界面那条线 2026-12-23 约定）。
      setLocalStatus("failed");
      setError(message);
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
      // 重开作品时读回逐帧结果的那一下可能还没读完：先等它，免得白白重新找一遍人。
      if (resumedScanRef.current) {
        await resumedScanRef.current;
        if (!isCurrent()) return;
      }
      const cached = detectionCacheRef.current;
      if (cached && cached.uri === videoInfo.uri && cached.sourceRevision === ticket.sourceRevision) {
        // 同一段视频已经检测过（检测与人数无关）：取消、改人数、失败后重来都不用再等一遍。
        detection = cached.detection;
      } else if (detectionModule && supportsVideoDetection(detectionModule)) {
        const compare = Platform.OS === "ios" && Platform.isPad && engine === "coreml" &&
          typeof detectionModule.comparePoseBackends === "function";
        const cpuOnly = compare && await preferCpuForScan(detectionModule, videoInfo.uri);
        if (!isCurrent()) return;
        if (appStateRef.current === "background") throw new Error("Detection interrupted in background");
        const poll = setInterval(() => {
          if (!isCurrent()) return;
          const fraction = readDetectionProgress(detectionModule);
          setProgress(fraction);
          if (fraction === null) return;
          const percent = Math.floor(fraction * 100);
          if (percent <= lockProgress.current) return;
          lockProgress.current = percent;
          if (appStateRef.current === "active") report("detecting", percent);
          else if (appStateRef.current === "background") report("paused", percent);
        }, 500);
        try {
          detection = normalizeVideoDetectionResponse(
            await detectionModule.detectVideo!({
              uri: videoInfo.uri, engine,
              ...(cpuOnly ? { cpuOnly: true } : {}),
              ...(process.env.EXPO_PUBLIC_CHOREO_DEBUG === "1" ? { debug: true } : {}),
            }), engine,
          );
        } finally {
          clearInterval(poll);
        }
        if (compare) detection = { ...detection, checkedOnPad: true };
      } else {
        detection = createMockVideoDetection(engine, requestedPeople ?? DEFAULT_MOCK_PEOPLE, videoInfo.duration);
      }
      if (!isCurrent()) return;
      wentBackgroundRef.current = false;
      if (detection.frames.length === 0 || !detection.frames.some((frame) => frame.detections.length > 0)) {
        throw new Error(tx("整段视频里没有检测到人，无法识别队形。请换一段视频，或自己摆队形。"));
      }
      // 取消后迟到的结果、失败的空扫描都不能覆盖上次可用的缓存。
      if (detection !== cached?.detection) {
        detectionCacheRef.current = { uri: videoInfo.uri, sourceRevision: ticket.sourceRevision, detection };
        if (detection.source === "native") void saveDetectionCache(detectionCacheKey(videoInfo), detection, cachePolicy(engine));
        setCachedMeta({
          uri: videoInfo.uri,
          sourceRevision: ticket.sourceRevision,
          typicalDetectedCount: computeTypicalDetectedCount(detection),
        });
      }

      // 找完人了：在作品上留个记号，这个作品从此会存下来，退出再回来接着做（主人 2026-12-25）。
      dispatch({ type: "MARK_VIDEO_SCANNED", payload: { uri: videoInfo.uri } });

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
      // 接着点：上次点完的都算数，还差几次点几次；上次已经点够的直接去推断。
      if (resume && plannedCount > 0) plannedCount = resume.finished ? resume.clicks.length : Math.max(plannedCount, resume.clicks.length);
      // 用户选了「直接推断」或提前结束：不再建议补点。
      let stopAsking = resume?.finished ?? false;
      let lastCoverage: number | null = null;
      if (plannedCount === 0 || pickNextAnchorTime(video, expectedPeopleCount, [], [], null) === null) {
        throw new Error(tx("没有找到能看清舞者的画面，无法点名。请换一段视频，或自己摆队形。"));
      }
      const hints = deriveIdentityHints(expectedPeopleCount, identityPrecheck(video, expectedPeopleCount))
        .map((hint) => describePrecheckReason(hint));

      // 一轮的点名时刻先一次挑好、画面一次取好，连续点完再统一推断；不够再补一轮（主人 2026-11-30 拍板）。
      // 第一轮还没有认人结果：按画面里人挤在一起 / 互相挡住的地方挑（pickAnchorBatch）；
      // 补的那轮有了推断结果：按交叉 / 缺号 / 猜号的可疑段挑。每个时刻用户都可以换掉。
      const clicks: AnchorClicks[] = [...resume?.clicks ?? []];
      const chosen: number[] = clicks.map((click) => click.pts);
      const rejected: number[] = [...resume?.skipped ?? []];
      const firstPoints: Array<NativePosePoint | null> = Array.from({ length: expectedPeopleCount }, () => null);
      for (const click of clicks) for (const point of click.points) firstPoints[point.dancer - 1] ??= point;
      let referenceTime: number | undefined;
      let reference: AnchorNamingState["reference"] = null;
      // 点名页的对照小图是第一次点名的那张：接着点时重新取一次画面，取不出来就只少这张图。
      const firstNaming = clicks.find((click) => click.points.length > 0);
      if (firstNaming) {
        const at = anchorBoxesAt(video, firstNaming.pts);
        let imageUri: string | null = null;
        if (detectionModule && supportsVideoDetection(detectionModule)) {
          try {
            imageUri = normalizeVideoFrameImage(await detectionModule.extractVideoFrame!({
              uri: videoInfo.uri, time: at?.pts ?? firstNaming.pts, maxDimension: 1280,
            }), firstNaming.pts).uri;
          } catch (caught) {
            if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) throw caught;
          }
          if (!isCurrent()) return;
        }
        referenceTime = firstNaming.pts;
        reference = { imageUri, imageSize: detection.imageSize, boxes: normalizeBoxes(at?.boxes ?? [], detection.imageSize),
          points: Array.from({ length: expectedPeopleCount }, (_, index) => firstNaming.points.find((point) => point.dancer === index + 1) ?? null) };
      }
      type QueuedNaming = {
        choice: { time: number; reason?: AnchorReason };
        imageUri: string | null;
        /** 这页截图对应的检测帧。退回已看过的一页时，不能按新镜子线改用邻帧。 */
        screenshotPts?: number;
        /** 退回去以前点成什么样（可能只点了一半）；还没去过的没有。 */
        points?: AnchorNamingState["points"];
        /** 自动编好的号，还没动过。 */
        autoNumbered?: boolean;
      };
      let queue: QueuedNaming[] = [];
      /** 点完的每一次当时的画面和时刻，退回去看时用；上次点完、这次接着点的不在里面，画面要重新取。 */
      const visited = new Map<number, QueuedNaming>();
      const frameOfPage = ({ choice, screenshotPts }: QueuedNaming) => screenshotPts === undefined
        ? anchorBoxesAt(video, choice.time)
        : ownAnchorBoxes(video, rawDetection, screenshotPts);
      /** 排在后面的这一页是不是已经点完、没有要重点的。 */
      const complete = (page: QueuedNaming) => page.points !== undefined && page.points.every((point) => point !== undefined) &&
        describeClickProblems(normalizeBoxes(frameOfPage(page)?.boxes ?? [], detection.imageSize), page.points).every((problem) => problem === null);
      const marked = ({ points }: QueuedNaming) => points?.some((point) => point !== undefined) === true;
      /**
       * 点完一次就写进作品（主人 2026-12-25）：这时退出、被系统关掉，再打开都从下一次接着点。
       * 退回去改时，后面已经点完的（ahead）照样算点完。
       */
      const saveNaming = (line: MirrorExclusion | null = mirrorRef.current, ahead: QueuedNaming[] = queue) => {
        const done = stopAsking ? [...clicks] : [...clicks, ...ahead.filter(complete).map(({ choice, points }) => clickFromMarks(choice.time, points!))];
        dispatch({ type: "SAVE_NAMING", payload: {
          uri: videoInfo.uri,
          naming: done.length > 0 ? { expectedPeople: expectedPeopleCount, clicks: done, skipped: [...rejected], mirrorExclusion: line, finished: stopAsking } : null,
        } });
      };
      const countFirstPoints = () => {
        firstPoints.fill(null);
        for (const click of clicks) for (const point of click.points) firstPoints[point.dancer - 1] ??= point;
      };

      enterStage(null);
      wentBackgroundRef.current = false;
      setLocalStatus("idle");
      if (!internal?.skipShortVideoNotice && !resume && isShortVideo(detection.durationSeconds)) {
        const proceed = await askNotice({ kind: "short-video", durationSeconds: detection.durationSeconds });
        if (!isCurrent()) return;
        if (!proceed) { cancel(); return; }
      }

      let interimLabels: IdentityLabel[] | null = null;
      // 核对时那一遍推断的完整结果：之后没有再点名、镜子线也没动，最后就直接用它，不再等第二遍。
      let checked: { result: IdentityResult; video: typeof video; colourVideo: typeof colourVideo; namings: number } | null = null;
      // 上一次认人里出过同号矛盾的并框事件：补点名优先点在它们之后（修串号第 4 步）。
      let interimConflicts: NonNullable<IdentityResult["conflictEvents"]> = [];
      let frameFailures = 0;
      /** 上一次因为「N 号还没有点到过」请人再点时已经点完几次：再点一个也没点成（没有时刻可挑了）就不再问。 */
      let askedForUnnamedAt = -1;
      // 检查能否换时刻、真正取帧共用候选规则，包括补点名时网格以外的同号矛盾事件。
      const nextPicks = (count: number, extraTaken: number[], skipped: number[]): AnchorChoice[] => {
        const taken = [...chosen, ...queue.map((item) => item.choice.time), ...extraTaken];
        if (!interimLabels) return pickAnchorBatch(video, expectedPeopleCount, count, taken, skipped);
        const picks: AnchorChoice[] = [];
        while (picks.length < count) {
          const pick = pickNextAnchorChoice(video, expectedPeopleCount, taken, skipped, interimLabels, { conflictEvents: interimConflicts });
          if (!pick) break;
          picks.push(pick);
          taken.push(pick.time);
        }
        return picks;
      };
      const canReplace = (time: number) => nextPicks(1, [], [...rejected, time]).length > 0;
      /** 挑 need 个时刻并取好画面（取不出画面的时刻换掉，都不行再报错）。 */
      const planPicks = async (need: number): Promise<QueuedNaming[]> => {
        const out: QueuedNaming[] = [];
        let guard = 0;
        while (out.length < need && guard < 40) {
          guard += 1;
          const picks = nextPicks(need - out.length, out.map((item) => item.choice.time), rejected);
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
      /** 退回上次（不是这回）点的那一次：画面要重新取，取不出来时是 null。 */
      const reopen = async (time: number): Promise<QueuedNaming | null> => {
        if (!detectionModule || !supportsVideoDetection(detectionModule)) return { choice: { time }, imageUri: null };
        wentBackgroundRef.current = false;
        enterStage("preparing");
        setLocalStatus("running");
        try {
          const { uri } = normalizeVideoFrameImage(await detectionModule.extractVideoFrame!({
            uri: videoInfo.uri, time: anchorBoxesAt(video, time)?.pts ?? time, maxDimension: 1280,
          }), time);
          return { choice: { time }, imageUri: uri };
        } catch (caught) {
          if (wentBackgroundRef.current || appStateRef.current === "background" || isInterruptionError(caught)) throw caught;
          return null;
        }
      };
      for (;;) {
      while (chosen.length < plannedCount) {
        if (queue.length === 0) {
          queue = await planPicks(plannedCount - chosen.length);
          if (!isCurrent()) return;
          if (queue.length === 0) break;
        }
        let item = queue.shift()!;
        const time = item.choice.time;
        const imageUri = item.imageUri;
        const at = frameOfPage(item);
        const screenshotPts = item.screenshotPts ?? at?.pts ?? time;
        // 点名页出来前收回等待状态（网页 / mock 没有取帧那一步）。
        enterStage(null);
        wentBackgroundRef.current = false;
        setLocalStatus("idle");
        let boxes = normalizeBoxes(at?.boxes ?? [], detection.imageSize);
        const canChangeAnchor = canReplace(time);
        let page!: NonNullable<typeof namingRef.current>;
        const answer = await new Promise<NamingAnswer>((resolve) => {
          // 第一次点名：编号只是角色代号，画面里人数对得上就先按从左到右编好，用户看一眼确认即可（想换再重点）。
          // 之后的点名要认出「同一个人」，不预填，让用户对照第一次的小图自己点。
          // 退回来的那一页照原来点的样子打开。
          const auto = !item.points && chosen.length === 0 ? autoNumberBoxes(boxes, expectedPeopleCount, detection.frames) : null;
          const points: AnchorNamingState["points"] = item.points ?? auto ?? Array.from({ length: expectedPeopleCount }, () => undefined);
          const state: AnchorNamingState = {
            expectedPeople: expectedPeopleCount, anchorIndex: chosen.length, anchorCount: plannedCount, time,
            imageUri, imageSize: detection.imageSize, boxes: decorated(boxes, mirrorBoxes(rawDetection, screenshotPts, mirrorRef.current)),
            points, activeDancer: nextUnmarkedDancer(points, expectedPeopleCount, 1), autoNumbered: auto !== null || item.autoNumbered === true,
            allSaved: ![item, ...queue].some((queued) => marked(queued) && !complete(queued)), leadsLater: !reference && queue.some(marked),
            problems: describeClickProblems(boxes, points),
            hints, reference, canChangeAnchor, explicit: false, canUndo: false,
            reason: item.choice.reason, coverage: lastCoverage,
            // 第 3 次起，这一页点完可以「就用这几次开始推断」。
            canFinishEarly: chosen.length >= 2,
          };
          page = namingRef.current = { state, history: [], explicit: false, resolve, isCurrent };
          updatePrompt.current = (line) => {
            detection = filterMirrorDetections(rawDetection,line);
            identityFrames = toIdentityFrames(detection);
            video = prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps,colourCues:false,tracking});
            colourVideo = usedColour ? prepareIdentityVideo(identityFrames,detection.imageSize,{hz:detection.detectionFps}) : undefined;
            const kept = cleanClicks(clicks,rawDetection,line,video);
            let removed = clicks.reduce((n,c,i)=>n+c.points.length-kept[i].points.length,0);
            clicks.splice(0,clicks.length,...kept);
            countFirstPoints();
            const referenceClick = clicks.find(c=>c.pts===referenceTime);
            if (reference && referenceClick) {
              reference = referenceClick.points.length ? {...reference,
                boxes:normalizeBoxes(anchorBoxesAt(video,referenceClick.pts)?.boxes ?? [], detection.imageSize),
                points:Array.from({length:expectedPeopleCount}, (_,i)=>referenceClick.points.find(p=>p.dancer===i+1) ?? null)} : null;
            }
            // 退回来以前点过的几次留着，和前面的一样去掉镜子里的点；还没点过的时刻按新线重挑。
            const cleaned = (queued: QueuedNaming): QueuedNaming => {
              if (!queued.points) return queued;
              const [{ points: left }] = cleanClicks([clickFromMarks(queued.choice.time, queued.points)], rawDetection, line, video);
              return { ...queued, points: queued.points.map((point, index) => point && !left.some(({ dancer }) => dancer === index + 1) ? undefined : point) };
            };
            const count = (pages: QueuedNaming[]) => pages.reduce((n, queued) => n + (queued.points ?? []).filter(Boolean).length, 0);
            const later = queue.filter(marked);
            queue = later.map(cleaned);
            removed += count(later) - count(queue);
            item = cleaned(item);
            interimLabels = null; interimConflicts = []; lastCoverage = null;
            saveNaming(line, [item, ...queue]);
            // 线和队列都变了：换时刻要重新判断，框却必须仍来自眼前的截图。
            page.state = { ...page.state, canChangeAnchor: canReplace(time) };
            const nextFrame = ownAnchorBoxes(video, rawDetection, screenshotPts);
            boxes = normalizeBoxes(nextFrame?.boxes ?? [],detection.imageSize);
            removed += refreshPrompt(boxes,mirrorBoxes(rawDetection, screenshotPts, line),detection,reference);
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
          // 换掉的是大家照着认人的那一张：后面点过的编号对不上新的，留着时刻重新点（换之前问过）。
          if (!reference) queue = queue.map((queued) => ({ ...queued, points: undefined }));
          queue.unshift(...replacement);
          if (item.points) saveNaming();
          continue;
        }
        if (answer === "back") {
          const last = clicks[clicks.length - 1];
          const before = visited.get(last.pts) ?? await reopen(last.pts);
          if (!isCurrent()) return;
          // 这一页点到一半的也留着，走回来还在。
          queue.unshift({ ...item, imageUri, screenshotPts, points: page.state.points, autoNumbered: false });
          if (before) {
            clicks.pop();
            chosen.pop();
            queue.unshift({ ...before, points: marksFromClick(last, expectedPeopleCount) });
            countFirstPoints();
            if (referenceTime === last.pts) { referenceTime = undefined; reference = null; }
            // 前面的点名可能要改了：核对时算好的那一份不再是同一份输入。
            checked = null;
          } else {
            Alert.alert(tx("上一个时刻的画面没取出来"), tx("点过的都还在，请再试一次。"));
          }
          saveNaming();
          continue;
        }
        // 第一次点名就有人"看不见"，而全片几乎没有同时出现这么多人的画面：多半是人数填多了，当场问。
        // 退回第一次、没有再多标看不见的：上次已经问过了。
        const unseen = answer.filter((point) => point === null).length;
        const unseenBefore = item.points?.filter((point) => point === null).length ?? 0;
        if (chosen.length === 0 && unseen > unseenBefore && unseen < expectedPeopleCount) {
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
              void runRef.current?.(videoInfo, fewer, { naming: "restart" });
              return;
            }
          }
        }
        const follow = !reference && item.points ? followFirstNaming(item.points, answer, boxes) : null;
        if (follow) {
          // 核对时认出来的编号也是旧的：挑时刻不再用它，选点原因里的「约几号」也不能写了。
          interimLabels = null; interimConflicts = []; lastCoverage = null;
          queue = queue.map(({ choice, points, ...queued }) => ({ ...queued, points: points && follow(points),
            choice: { time: choice.time, reason: choice.reason && "dancers" in choice.reason ? undefined : choice.reason } }));
        }
        visited.set(time, { choice: item.choice, imageUri, screenshotPts, autoNumbered: page.state.autoNumbered && page.history.length === 0 });
        chosen.push(time);
        clicks.push(clickFromMarks(time, answer));
        answer.forEach((point, index) => { if (point && !firstPoints[index]) firstPoints[index] = point; });
        if (!reference && answer.some((point) => point)) {
          referenceTime = time;
          reference = { imageUri, imageSize: detection.imageSize, boxes, points: answer };
        }
        if (finishEarly) {
          plannedCount = chosen.length;
          stopAsking = true;
        }
        saveNaming();
      }
      // 每轮点完先推断一遍：能确定每人编号的时间不够、还没到上限，就建议再补 2 次（设计稿 R-1；
      // 以前开了服装颜色就不提示，主人 2026-11-30 的视频因此只点了 3 次）。用户选「直接推断」或提前结束就不再问。
      if (!stopAsking && clicks.length > 0 && clicks.length === plannedCount && plannedCount < maxNamings) {
        wentBackgroundRef.current = false;
        enterStage("checking");
        setLocalStatus("running");
        await pause(30);
        if (!isCurrent()) return;
        let coverage: number | null = null;
        try {
          const interim = await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
            { colourFallback: colourVideo });
          if (!interim) return;
          checked = { result: interim, video, colourVideo, namings: clicks.length };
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
          saveNaming();
        }
      }
      // 有人一次都没点到就认不出他。以前到这里直接报错，前面点的全白费；还能点就再给一个时刻（任务池 analyse-1）。
      const unnamed = firstPoints.flatMap((point, index) => point ? [] : [index + 1]);
      if (unnamed.length === 0 || clicks.length === 0 || clicks.length >= maxNamings || clicks.length === askedForUnnamedAt) break;
      askedForUnnamedAt = clicks.length;
      const next = await new Promise<"more" | "people">((resolve) => Alert.alert(
        tx("{0} 号还没有点到过", txList(unnamed)),
        tx("每个人至少要点到一次才认得出来。再点一个时刻找找看；如果没有这么多人，就重新填人数。"),
        [
          { text: tx("重新填人数"), onPress: () => resolve("people") },
          { text: tx("再点一个时刻"), onPress: () => resolve("more") },
        ],
      ));
      if (!isCurrent()) return;
      if (next === "people") {
        void runRef.current?.(videoInfo, undefined, { naming: "restart" }, { skipShortVideoNotice: true });
        return;
      }
      plannedCount = clicks.length + 1;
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
        // 点名次数用完了，接着点也没有用：下次从头点。
        dispatch({ type: "SAVE_NAMING", payload: { uri: videoInfo.uri, naming: null } });
        throw new Error(tx("{0} 号在每个时刻都被标成了看不见，无法识别。请重新识别，每个人至少点到一次。", txList(neverNamed)));
      }

      const precheck = identityPrecheck(colourVideo ?? video, expectedPeopleCount, clicks);
      const verdict = deriveIdentityPrecheckTier(expectedPeopleCount, precheck, { colourCues: usedColour });
      wentBackgroundRef.current = false;
      enterStage("identifying");
      setLocalStatus("running");
      await pause(50);
      if (!isCurrent()) return;
      // 退回去改前面的点名时 checked 已经清掉；镜子线一动 video 就换成新的。所以「同一份 video、同样多次点名」就是和核对时一模一样的输入，
      // 结果也一样（推断是纯计算），直接用，不让用户把同样的十几秒再等一遍。
      const reusable = checked && checked.video === video && checked.colourVideo === colourVideo && checked.namings === clicks.length
        ? checked.result : null;
      const result = reusable ?? await runIdentityAsync(video, expectedPeopleCount, clicks, { pause: () => pause(0), isCurrent },
        { colourFallback: colourVideo });
      if (!result || !isCurrent()) return;
      // 并框事件存进结果：对调终点、待确认原因要用（修串号第 2、3 步）。
      const analysis = buildAnchoredAnalysisRun({
        mergeEvents: result.mergeEvents,
        mirrorExclusion: mirrorRef.current, detection, inputUri: videoInfo.uri, expectedPeople: expectedPeopleCount, labels: result.labels, excludedDetections: result.excludedDetections,
        routeEvidence: result.routeEvidence,
        anchorTimes: result.anchorFrameTimes.length === clicks.length ? result.anchorFrameTimes : clicks.map((click) => click.pts),
        usableClicks: result.usableClicks, consistencyCuts: result.cuts, precheck, tier: verdict.tier, colourCues: usedColour, tracking,
        referenceTime, targetPoints: reference?.points.flatMap(p=>p ? [p] : []) ?? [],
        calibration: latestState.current.calibration,
        clicks,
      });
      if (!isCurrent()) return;

      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: analysis, ticket });
      // 作品里还没有队形时，识别结果直接就是作品：不用再点一次「使用这些队形」，也不会忘了采用就导出一个空项目。
      // 作品里已经有队形时保持预览，由用户决定要不要替换（reducer 里没有 replaceExisting 就不会替换）。
      dispatch({ type: "APPLY_AUTO_FORMATION_ANALYSIS", payload: analysis, sourceRevision: ticket.sourceRevision, expectedPreview: analysis });
      currentRequestRef.current = null;
      enterStage(null, "finished");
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
        (coverage ? `${describeIdentityCoverage(coverage).headline}${tx("。")}` : "") +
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
        enterStage(null, "interrupted");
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
  }, [askNotice, cancel, dispatch, report, updateStage]);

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
    // 上次点到一半就走了（或者被打断、取消）：接着点还是从头点。人数已经定过，不再问。
    const saved = startingState.unfinishedNaming ?? null;
    let resume = saved && options?.naming !== "restart" && (presetPeople === undefined || presetPeople === saved.expectedPeople) ? saved : null;
    if (resume && options?.naming !== "resume") {
      const { expectedPeople: people, clicks } = resume;
      const goOn = await new Promise<boolean>((resolve) => Alert.alert(
        tx("接着上次的点名？"),
        tx("上次按 {0} 位舞者点完了 {1} 次，编号都留着。重新点名会丢掉它们。", people, clicks.length),
        // 接着上次是主按钮、排在前面；重新点名会丢东西，写成红的（盲审第七轮复查：以前两个一样，会丢的还排在前面）。
        [
          { text: tx("接着上次"), isPreferred: true, onPress: () => resolve(true) },
          { text: tx("重新点名"), style: "destructive", onPress: () => resolve(false) },
        ],
      ));
      if (!isCurrent()) return;
      if (!goOn) resume = null;
    }
    if (!resume) dispatch({ type: "SAVE_NAMING", payload: { uri: videoInfo.uri, naming: null } });
    else {
      settlePeople(resume.expectedPeople);
      mirrorRef.current = resume.mirrorExclusion;
      setDraftMirror({ revision: ticket.sourceRevision, uri: videoInfo.uri, value: resume.mirrorExclusion });
      await runAnchored(videoInfo, resume.expectedPeople, ticket, isCurrent, detectionModule, colourCues, tracking, internal, undefined, resume);
      return;
    }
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
      { colourCues: last?.colourCues ?? colourCuesRef.current, tracking: last?.tracking ?? trackingRef.current,
        // 被打断的就是这一次点名：按钮上已经写着接着做，不用再问。
        naming: last && last.expectedPeople === latestState.current.unfinishedNaming?.expectedPeople ? "resume" : undefined },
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
    // 改人数就是从第 1 次点名重新开始（确认框里已经说了会清空）。
    void runRef.current?.(videoInfo, n, { colourCues, tracking, naming: "restart" }, { skipShortVideoNotice: true });
    return { ok: true };
  }, []);

  const replacedCount = choreo.replacedWork?.formations.length ?? 0;
  const bringBackReplaced = useCallback(() => bringBackReplacedWork(latestState.current, dispatch), [dispatch]);

  const apply = useCallback(() => {
    const analysis = choreo.analysisPreview;
    if (!analysis || analysis.applicationStatus !== "preview") return;
    if (analysis.formations.length === 0) {
      Alert.alert(tx("无法换成新识别的结果"), tx("没有可用队形，现有队形已保留。请重新识别。"));
      return;
    }

    const isCurrent = () => latestState.current.sourceRevision === choreo.sourceRevision &&
      latestState.current.analysisPreview === analysis && latestState.current.autoAnalysis === choreo.autoAnalysis &&
      latestState.current.choreography.formations === choreo.choreography.formations;
    const replace = (carryByNumber = false) => { if (!isCurrent()) return false; dispatch({
      type: "APPLY_AUTO_FORMATION_ANALYSIS",
      payload: analysis,
      replaceExisting: true,
      sourceRevision: choreo.sourceRevision,
      expectedPreview: analysis,
      ...(carryByNumber ? { carryByNumber: true } : {}),
    }); return true; };

    const current = choreo.choreography.formations;
    if (current.length === 0) {
      replace();
      return;
    }

    // 新识别的结果不和现在的队形合并（主人 2026-12-25，盲审第六轮 2.2）：整份换掉。所以问的时候说清楚换掉几个、
    // 里面有几个是人自己排的或改过的。换下来的那一份一直留着（replacedWork），不用在看到新的之前决定要不要换回来
    //（盲审第七轮 3.3 / 4.8：以前撤销只在换完那个弹窗里有，弹窗正好盖住新队形，点了「好」就再也没有了）。
    const byHand = current.filter((formation) => !formation.isAIGenerated).length;
    const edited = current.filter(f => f.isAIGenerated &&
      (f.isManuallyEdited || f.nameEdited || (f.startTime !== undefined && f.endTime !== undefined))).length;
    const mine = byHand > 0 && edited > 0 ? tx("其中有你自己排的 {0} 个、改过的 {1} 个。", byHand, edited)
      : byHand > 0 ? tx("其中有你自己排的 {0} 个。", byHand)
      : edited > 0 ? tx("其中有你改过的 {0} 个。", edited) : "";
    const roster = replacementRosterNote(current, choreo.autoAnalysis, analysis, choreo.videoInfo);
    const confirmReplacement = (carryByNumber = false) => {
      const depth = latestState.current.formationEditHistoryPast.length;
      if (!replace(carryByNumber)) return;
      // 当场点「换回原来的」是撤销这一步：新识别的那份也回到一边等着，和换之前一模一样。之后再换回来走 bringBackReplaced。
      Alert.alert(
        tx("已换成新识别的 {0} 个队形", analysis.formations.length),
        tx("先看看新的。原来的 {0} 个队形留着，点右上角「···」随时能换回来。", current.length),
        [{ text: tx("好"), style: "cancel" }, { text: tx("换回原来的"), onPress: () => {
          if (latestState.current.formationEditHistoryPast.length !== depth + 1) { bringBackReplaced(); return; }
          dispatch({ type: "UNDO_FORMATION_EDIT" });
          // 撤销回到点「换成新的」那一刻，那时看的是「新识别的」。要的是原来的队形，就停在「现在的」，并说一声
          //（盲审第八轮 2.11：标题还是「新识别的结果」，以为没换回来）。
          dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
          Alert.alert(tx("已换回之前的 {0} 个队形", current.length),
            tx("新识别的 {0} 个还在「新识别的」里，想换随时能换。", analysis.formations.length));
        } }],
      );
    };
    Alert.alert(
      tx("替换现有队形？"),
      tx("现在的 {0} 个队形会全部换成新识别的 {1} 个。", current.length, analysis.formations.length) + mine +
        roster.note +
        tx("换下来的会留着，随时能换回来。") + (choreo.replacedWork ? tx("只留最近一份：上次换下来的 {0} 个就不留了。", choreo.replacedWork.formations.length) : ""),
      [
        { text: tx("保留现在的"), style: "cancel", onPress: () => {
          if (isCurrent()) dispatch({ type: "SET_REVIEW_SOURCE", payload: "current" });
        } },
        { text: tx("换成新的"), style: "destructive", onPress: () => confirmReplacement() },
        ...(roster.offerNumbers ? [{ text: tx("按同号沿用"), onPress: () => confirmReplacement(true) }] : []),
      ],
    );
  }, [choreo.analysisPreview, choreo.autoAnalysis, choreo.videoInfo, choreo.sourceRevision, choreo.choreography.formations, choreo.replacedWork, bringBackReplaced, dispatch]);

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
  const previousNaming = useCallback(() => {
    const naming = namingRef.current;
    if (!naming?.isCurrent() || naming.state.repair || naming.state.anchorIndex === 0 || Date.now() < wentBackAt.current + WENT_BACK_SETTLE_MS) return;
    wentBackAt.current = Date.now();
    namingRef.current = null;
    setAnchorNaming(null);
    naming.resolve("back");
  }, []);
  const answerIdentityNotice = useCallback((proceed: boolean) => { noticeRef.current?.(proceed); }, []);
  // 对调可以撤销：记下每次对调之前和之后的结果，只有眼下的结果还是那次对调产出的才允许撤。
  /** 正在改号（对调、补点名、改镜子线）：同一时间只做一件，再点一次不理（审查 41-8）。 */
  const correctingRef = useRef(false);
  /** 正在做的事，直接给用户看；空闲、或在等用户点名时为 null。 */
  const [busy, setBusy] = useState<{ text: string; rerecognising?: boolean } | null>(null);
  const busyText = busy?.text ?? null;
  const [lastSwap, setLastSwap] = useState<SwapSettled | null>(null);
  /** past：改完后作品编辑历史的长度；之后又有别的修改（确认、存此刻、编辑……）就不能再用这条撤销（审查 41-4）。 */
  const swapUndoRef = useRef<Array<{ source: "preview" | "current"; before: AutoFormationAnalysisRun; after: AutoFormationAnalysisRun; past?: number }>>([]);
  const [swapUndoCount, setSwapUndoCount] = useState(0);
  /** 拿着锁做一件改号的事。text 从点下去就显示，动手之前停一下让它画出来。 */
  async function correcting<T>(text: string, work: () => Promise<T>, rerecognising = false): Promise<T> {
    correctingRef.current = true;
    setBusy({ text, rerecognising });
    try {
      await pause(30);
      return await work();
    } finally {
      // 重算占住主线程时用户又点的几下还排着队：等它们送到、被锁挡下再放开，免得落在已经换了用途的按钮上。
      await pause(0);
      correctingRef.current = false;
      setBusy(null);
    }
  }
  /** 改号的结果写回那一份，并记一步撤销。 */
  const commitCorrection = (target: CorrectionTarget, outcome: IdentityCorrectionOutcome) => {
    // 写回去了：这时离开什么都不丢，还排着队的那几下不用再问。
    setBusy((now) => now?.rerecognising ? { text: now.text } : now);
    if (target.source === "preview") {
      const after = previewFromOutcome(outcome);
      dispatch({ type: "SET_AUTO_FORMATION_ANALYSIS", payload: after });
      swapUndoRef.current = [...swapUndoRef.current, { source: "preview", before: target.run, after }];
    } else {
      const past = latestState.current.formationEditHistoryPast.length + 1;
      dispatch({ type: "APPLY_IDENTITY_CORRECTION", payload: outcome });
      swapUndoRef.current = [...swapUndoRef.current, { source: "current", before: target.run, after: outcome.analysis, past }];
    }
    setSwapUndoCount(swapUndoRef.current.length);
  };
  /**
   * 从 time 起对调两个编号；endTime：对调的终点（不含），不给 = 换到结尾（修串号第 3 步）。
   * 逐帧编号从 time 起换掉（视频上马上看得到），没手动改过的队形按新编号重算，手动改过的原样保留并标「编号改过」（主人 2026-11-30）。
   * 重算整支舞要几秒：当场只回答能不能换，busyText 显示期间在算，算完直接写回。
   */
  const swapDancersFrom = useCallback((time: number, a: number, b: number, endTime?: number) => {
    const started = latestState.current;
    const target = correctionTargetOf(started);
    if (!target || correctingRef.current || !canSwapDancers(target.run, time, a, b)) return false;
    const token = runTokenRef.current;
    const notDone = (reason: string) => Alert.alert(tx("对调没有生效"), reason);
    const settled: SwapSettled = { applied: false, keptManual: 0 };
    void correcting(tx("正在按对调重算队形…"), async () => {
      // 换了项目或重新开始识别：这次对调的对象已经不在了。
      if (runTokenRef.current !== token) return;
      if (!untouchedSince(started, latestState.current)) { notDone(tx("重算之前你又改了队形，请再对调一次。")); return; }
      const outcome = swapKeepingEdits(target.run, started.calibration, target.current, time, a, b, undefined, { endTime });
      if (!outcome) return;
      commitCorrection(target, outcome);
      settled.applied = true;
      settled.keptManual = outcome.keptManual;
    }).catch(() => notDone(tx("这次对调没有算完，编号没有变，请再试一次。")))
      // 和 busyText 收起是同一拍：界面看到「不忙了」的时候，结果已经在这里。
      .finally(() => { if (runTokenRef.current === token) setLastSwap({ ...settled }); });
    return true;
  }, [dispatch]);
  /** 只在一个队形里对调两人（复核时「只改这个队形」）。 */
  const swapDancersInFormation = useCallback((formationId: string, a: number, b: number) => {
    const current = latestState.current;
    const target = correctionTargetOf(current);
    if (!target?.run.identity) return false;
    // 预览和现有作品都要保留手动交换的站位。只在站定时段内改逐帧编号。
    const formation = target.current.formations.find((item) => item.formationId === formationId);
    const outcome = formation && swapKeepingEdits(target.run, current.calibration, target.current, formation.videoTime, a, b, { formationId });
    if (!outcome) return false;
    commitCorrection(target, outcome);
    return true;
  }, [dispatch]);
  // 撤销按钮只在这一步还能撤时出现：之后又存了此刻、确认、编辑过，点了只会说"不能撤销了"（主人 2026-12-01 截图）。
  const undoSwap = useCallback(() => {
    const last = swapUndoRef.current[swapUndoRef.current.length - 1];
    const current = latestState.current;
    if (!last || last.source !== viewedSource(current)) return false;
    swapUndoRef.current = swapUndoRef.current.slice(0, -1);
    setSwapUndoCount(swapUndoRef.current.length);
    if (!swapUndoStillApplies(last, current)) return false;
    dispatch(last.source === "preview"
      ? { type: "SET_AUTO_FORMATION_ANALYSIS", payload: last.before } : { type: "UNDO_FORMATION_EDIT" });
    return true;
  }, [dispatch]);

  // 点下去时记住这一次，不能等忙碌提示画完或磁盘读完才取令牌。离开又回来也算取消。
  function captureRepair(uri: string) {
    const token = runTokenRef.current;
    const revision = latestState.current.sourceRevision;
    return () => focused.current && runTokenRef.current === token &&
      latestState.current.sourceRevision === revision && latestState.current.videoInfo?.uri === uri;
  }

  /**
   * 复核页「此处补点名」（设计稿 2.4 / R-2）：在 time 附近（±3 秒内最近的、大家分得开的时刻）点一遍每个人，
   * 加上原来的点名重跑认人；这一刻前后的编号都会跟着变。手动改过的队形保留、编号变了的标待确认；可撤销（同对调）。
   */
  const addNamingAt = useCallback(async (time: number): Promise<AddNamingOutcome> => {
    if (namingRef.current || correctingRef.current) return { kind: "busy" };
    const target = correctionTargetOf(latestState.current);
    const clicks = target?.run.identity?.clicks;
    const uri = latestState.current.videoInfo?.uri;
    if (!target || !clicks?.length || !uri) return { kind: "unavailable" };
    // 停在排到视频之后的队形上：没有画面。不查的话离结尾不到 3 秒会挪回最后几秒去点，再远就说「都有人挡住」（盲审第八轮 2.7）。
    const videoEnd = latestState.current.videoInfo?.duration ?? 0;
    if (videoEnd > 0 && time > videoEnd + 0.05) return { kind: "video-over" };
    if (clicks.length >= maxNamingsFor(target.run.expectedPeople)) return { kind: "limit" };
    const stillHere = captureRepair(uri);
    const outcome = await correcting(tx("正在准备补点名的画面…"), () => addNamingInner(time, target, clicks, uri, stillHere));
    return stillHere() ? outcome : { kind: "cancelled" };
  }, []);
  // 拆出来是为了让上面的锁（审查 41-8）包住整个过程，包括取帧和推断。
  const addNamingInner = async (
    time: number,
    target: CorrectionTarget,
    clicks: NonNullable<IdentityRunMeta["clicks"]>,
    uri: string,
    stillHere: () => boolean,
    line = target.run.identity?.mirrorExclusion ?? null,
    mirrorOnly = false,
  ): Promise<AddNamingOutcome> => {
    const { run } = target;
    const videoInfo = { uri };
    if (!run.identity) return { kind: "unavailable" };
    const identityMeta = run.identity;
    // 同一视频里也能「换成新的」或「换回原来的」。确认、删除和手摆会改队形，
    // 但不换这次识别的逐帧编号和点名；这些修改在写回时从最新的作品里合并。
    const sameResult = () => {
      const current = latestState.current;
      const active = target.source === "preview" ? current.analysisPreview : current.autoAnalysis;
      return active !== null && active.processedAt === run.processedAt && active.frames === run.frames &&
        active.identity?.clicks === identityMeta.clicks;
    };
    const canPrepare = () => stillHere() && viewedSource(latestState.current) === target.source && sameResult();
    if (!canPrepare()) return { kind: "cancelled" };
    const revision = latestState.current.sourceRevision;
    const cachedNow = detectionCacheRef.current;
    const rawDetection = cachedNow && cachedNow.uri === videoInfo.uri && cachedNow.sourceRevision === revision
      ? cachedNow.detection
      : await loadStoredDetection(latestState.current.videoInfo?.uri === uri ? latestState.current.videoInfo : videoInfo, run);
    if (!canPrepare()) return { kind: "cancelled" };
    if (!rawDetection || rawDetection.engine !== run.engine || rawDetection.model !== run.model) return { kind: "no-cache" };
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
    const marks = run.targetPoints ?? [];
    const first = clicks.find(c=>c.pts===identityMeta.referenceTime && c.points.length) ?? clicks.find((click) => click.points.length > 0 && click.points.every((point) =>
      marks[point.dancer - 1] && Math.abs(marks[point.dancer - 1].x - point.x) < 1e-6 && Math.abs(marks[point.dancer - 1].y - point.y) < 1e-6)) ?? clicks.find(c=>c.points.length) ?? clicks[0];
    // 换过号的旧点名按现在的编号读：对照小图写的是用户眼下看到的号，重新认人也不会和对调打架（盲审第九轮 4.1）。
    clicks = namingsAsShown(run, clicks);
    const firstNamed = clicks.find((click) => click.pts === first.pts)?.points ?? first.points;
    const firstBoxes = normalizeBoxes(anchorBoxesAt(video, first.pts)?.boxes ?? [], detection.imageSize);
    const firstPoints = Array.from({ length: K }, (_, index) => {
      const point = firstNamed.find((item) => item.dancer === index + 1);
      return point ? { x: point.x, y: point.y } : null;
    });
    const imageUri = mirrorOnly ? null : await frameOf(boxesAt?.pts ?? at);
    if (!canPrepare()) return { kind: "cancelled" };
    const firstImage = mirrorOnly ? null : await frameOf(first.pts);
    if (!canPrepare()) return { kind: "cancelled" };
    const answer = mirrorOnly ? [] : await new Promise<NamingAnswer>((resolve) => {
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
      setBusy(null);
    });
    updatePrompt.current = null;
    if (!Array.isArray(answer) || !stillHere()) return { kind: "cancelled" };
    if (!sameResult()) return { kind: "stale" };
    const added = { pts: at, points: answer.flatMap((point, index) => point ? [{ dancer: index + 1, x: point.x, y: point.y }] : []) };
    // 推断要几秒：这期间复核页上又改了东西（删、对调、确认、存此刻），结果就不再套上去（审查 42-1）。
    const started = latestState.current;
    // 不改分析状态：复核页一直挂着，只在改错条上显示「正在重新认人」（审查 41-7 / 41-8）。
    // 「正在按补点重新认人」在确认那一下就挂上了（confirmNamings）；这里停一下让它画出来。
    if (!mirrorOnly) await pause(30);
    let again: Awaited<ReturnType<typeof recogniseAgain>>;
    try {
      again = await recogniseAgain({
        run, clicks, added: mirrorOnly ? null : added, detection,
        clean: (list) => cleanClicks(list, rawDetection, line, video),
        solve: (list) => runIdentityAsync(video, K, list, { pause: () => pause(0), isCurrent: stillHere }, { colourFallback: colourVideo }),
      });
    } catch {
      return { kind: "cancelled" };
    }
    if (!again || !stillHere()) return { kind: "cancelled" };
    const { result, asked, clicks: nextClicks, corrections, withdrawn } = again;
    const latest = latestState.current;
    if (!sameResult() || !untouchedSince(started, latest)) return { kind: "stale" };
    // 写回开始时看的那一份，其间切到另一页签也一样；点名期间确认、删掉的队形以现在的为准。
    const base = correctionTargetOf({ ...latest, reviewSource: target.source });
    if (!base || base.source !== target.source) return { kind: "cancelled" };
    const nextReference = nextClicks.find(c=>c.pts===first.pts && c.points.length) ?? nextClicks.find(c=>c.points.length);
    const mirrorChanged = mirrorOnly || line !== (identityMeta.mirrorExclusion ?? null);
    const repeatedNaming: RepeatedNaming | undefined = !mirrorChanged && !withdrawn.length && corrections.length
      ? { source: base.run, shown: base.current.formations, intervals: new Map() } : undefined;
    const baseRemovedSpans = resolveRemovedSpans(base.run);
    const rebuilt = buildAnchoredAnalysisRun({
      mergeEvents: result.mergeEvents, corrections, sourceLabels:again.sourceLabels, repeatedNaming,
      previousFrames: base.run.frames,
      preserveBindings: !!(corrections.length || base.run.identity?.scopedSwaps?.length || baseRemovedSpans.length),
      mirrorExclusion: line, detection, inputUri: videoInfo.uri, expectedPeople: K, labels: result.labels, excludedDetections: result.excludedDetections,
      routeEvidence: result.routeEvidence,
      anchorTimes: result.anchorFrameTimes.length === asked.length ? result.anchorFrameTimes : asked.map((click) => click.pts),
      usableClicks: result.usableClicks, consistencyCuts: result.cuts,
      precheck: identityMeta.precheck, tier: identityMeta.precheck.tier, colourCues: identityMeta.colourCues, tracking,
      referenceTime: nextReference?.pts, targetPoints: nextReference?.points.map(({x,y})=>({x,y})) ?? [], calibration: latest.calibration, clicks: nextClicks,
    });
    // 用户删掉的队形不能因为补点名又回来；舞者名字和颜色带上（审查 41-3 / 41-5）。
    const spans = withoutRemovedSpans({ ...rebuilt, processedAt: run.processedAt }, baseRemovedSpans);
    const withSpans: AutoFormationAnalysisRun = { ...spans, formations: withDancerLooks(spans.formations, latest.choreography.formations) };
    // 预览和作品用同一套合并：编号没变的已确认队形照旧算确认，变了的才退回（审查 42-3）。
    const current = { ...base.current, formations: withLegacyScopedPlacements(base.run, base.current.formations) };
    const outcome = mergeRebuiltKeepingEdits(base.run, withSpans, current, 0, { countChangedConfirmed: true, reviewAllManual: mirrorChanged });
    const formations = keepPendingSwap(repeatedNaming, outcome.analysis, outcome.formations, withRenumberedReason);
    commitCorrection(base, { ...outcome, formations });
    return { kind: "done", ...(mirrorOnly ? {removedMarks} : {}), time: at, moved: Math.abs(at - time) > 0.05, keptManual: outcome.keptManual, ...(withdrawn.length ? { withdrawnSwaps: withdrawn } : {}) };
  };

  function refreshPrompt(boxes: NormalizedBox[], gray: NormalizedBox[], data: VideoDetectionResult, reference?: AnchorNamingState["reference"]) {
    const current = namingRef.current!;
    const state = current.state;
    const candidates = decorated(boxes,gray);
    // 下面会清掉撤销的那几步：动过没有要在这里记下来。
    const allSaved = state.allSaved && current.history.length === 0;
    const removed = state.points.filter(p => p && onlyMirrorHit(p,candidates)).length;
    const crowded = tooCrowdedToPrefill(data.frames,state.expectedPeople);
    const auto = !crowded && state.autoNumbered && current.history.length === 0 && boxes.length > 0 && boxes.length <= state.expectedPeople
      ? autoNumberBoxes(boxes,boxes.length) : null;
    const points = auto ? Array.from({length:state.expectedPeople}, (_,i)=>auto[i]) : crowded && state.autoNumbered && !current.history.length ? Array(state.expectedPeople).fill(undefined) : state.points.map(p => p && onlyMirrorHit(p,candidates) ? undefined : p);
    current.history = [];
    current.state = {...state, points, boxes:decorated(boxes,gray), autoNumbered:!!auto, canUndo:false, allSaved,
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
      const target = correctionTargetOf(current);
      const clicks = target?.run.identity?.clicks;
      if (!target || !clicks?.length || correctingRef.current) return null;
      const stillHere = captureRepair(uri);
      const outcome = await correcting(tx("正在按镜子线重新认人…"), () => addNamingInner(clicks[0].pts, target, clicks, uri, stillHere, line, true), true);
      if (outcome.kind !== "done" || !stillHere()) return null;
      removedMarks = outcome.removedMarks ?? 0;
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
      if (naming.state.anchorIndex === 0 && Date.now() < wentBackAt.current + WENT_BACK_SETTLE_MS) return;
      if (!naming.isCurrent() || naming.state.points.some((point) => point === undefined) ||
        naming.state.problems.some((problem) => problem !== null)) return;
      namingRef.current = null;
      setAnchorNaming(null);
      // 补点名：点名页一收起就接着重新认人，中间不留一帧看不出在忙的复核页。
      if (naming.state.repair) setBusy({ text: tx("正在按补点重新认人…"), rerecognising: true });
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
  const lastUndo = swapUndoRef.current[swapUndoRef.current.length - 1];
  return { mirrorSuggestion, mirrorTypicalCount, mirrorExclusion, setMirrorExclusion, maxNamings:maxNamingsFor(roster), status, error, engineLabel, run, apply, replacedCount, bringBackReplaced, retry, cancel,
    placeNaming, undoNaming, confirmNamings, finishNamingsEarly, addNamingAt, repairing: busy !== null, busyText, rerecognising: busy?.rerecognising === true,
    canAddNaming: (() => {
      const source = choreo.reviewSource === "preview" ? choreo.analysisPreview : choreo.autoAnalysis;
      const count = source?.identity?.clicks?.length ?? 0;
      return count > 0 && count < maxNamingsFor(source?.expectedPeople ?? 0);
    })(),
    anchorNaming, identityNotice, answerIdentityNotice, skipNaming, selectDancer, clearNaming, changeAnchor, previousNaming, progress, stage,
    peopleRequest, completion, interrupted, restart, hasDetectionCache, savedNamings: choreo.unfinishedNaming?.clicks.length ?? 0, scanLost: scanLost && !hasDetectionCache, namingHistoryLength, namingIndex,
    expectedPeople, typicalDetectedCount: mirrorTypicalCount ?? typicalDetectedCount, changeExpectedPeople,
    swapDancersFrom,
    lastSwap,
    swapDancersInFormation,
    undoSwap, canUndoSwap: busyText === null && swapUndoCount > 0 && lastUndo?.source === viewedSource(choreo) && swapUndoStillApplies(lastUndo, choreo) };
}
