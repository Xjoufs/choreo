/**
 * 点名前后的预检：把预检量（服装可分度、遮挡、缺人、多人）变成「好 / 一般 / 差」三档和给用户看的原因。
 * 只有判断和文案，不碰逐帧数据。
 */
import { estimateGroundPlane } from "./groundPlane";
import { PRECHECK_MIN_PAIRS, type IdentityPrecheck } from "./identity";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../types/nativePose";
import { tx, txMark } from "../i18n/tx";

/** 不到 20 秒只放得下 1 个点名时刻，一致性检查无法运行。 */
export const SHORT_VIDEO_SECONDS = 20;

/** 服装可分度阈值（2026-11-11 用 OSNet 标定；颜色描述子下未重新标定）。 */
export const SEPARABILITY_THRESHOLD = 0.2;

const OCCLUSION_HINT = 0.15;

const EXTRA_PEOPLE_HINT = 0.5;

/** 这么多人起提示「人数较多」、预检最好只给「一般」。人数上限 8 时用不到，2026-11-19 放到 15 后生效。 */
const LARGE_GROUP = 9;

export type IdentityPrecheckTier = "good" | "fair" | "poor";

export const IDENTITY_HINT_TEXT = {
  occlusion: txMark("舞者经常互相遮挡"),
  extraPeople: txMark("画面里有不参与的人，点名时只点主舞"),
  largeGroup: txMark("人数较多"),
} as const;

export type IdentityHint = keyof typeof IDENTITY_HINT_TEXT;

export function isShortVideo(durationSeconds: number): boolean {
  return Number.isFinite(durationSeconds) && durationSeconds < SHORT_VIDEO_SECONDS;
}

/** 导入后只做提示、不拦（预检规则 3.3）。 */
export function deriveIdentityHints(
  expectedPeople: number,
  proxies: Pick<IdentityPrecheck, "C" | "U" | "X">,
): IdentityHint[] {
  const hints: IdentityHint[] = [];
  if (proxies.C >= OCCLUSION_HINT || proxies.U >= OCCLUSION_HINT) hints.push("occlusion");
  if (proxies.X >= EXTRA_PEOPLE_HINT) hints.push("extraPeople");
  if (expectedPeople >= LARGE_GROUP) hints.push("largeGroup");
  return hints;
}

export interface IdentityPrecheckVerdict {
  tier: IdentityPrecheckTier;
  /** 「一般」「差」两档要写的原因；「好」为空。 */
  reason: string | null;
}

/** 没开颜色、也没有别的问题时「一般」档写的原因。 */
export const COLOUR_OFF_REASON = txMark("未使用服装颜色，只按位置和动作推断编号；人被挡住或走散后接不回来，那些时段不会有编号");

/**
 * 队形图上的站位是怎么来的，给用户的一句说明（手动校准过就不用说）。
 * 没校准时站位由 groundPlane.ts 从舞者的远近大小估算；估算不出来才是按画面比例的投影。
 */
export function describeStagePositions(calibrated: boolean, frames: NativePoseFrameDetection[]): string {
  if (calibrated) return "";
  const ground = estimateGroundPlane(frames);
  if (!ground) return tx("尚未校准舞台，位置仅为视频画面投影，不是准确的俯视队形。");
  return tx("没有校准舞台：站位是按舞者在画面里的远近大小自动估算的俯视位置，前后间距可能整体偏大或偏小。") +
    (ground.source === "assumed" ? tx("这段视频里舞者前后移动很少，估算时假设镜头是水平的。") : "");
}

/** 3 次点名后有编号的时间低于这个比例（且没开颜色）就不够，要么再点名，要么让颜色补空。 */
export const EXTRA_NAMING_COVERAGE = 0.7;

/** 颜色补空至少要多补上这么多（占全部时间的比例）才值得提。 */
export const COLOUR_FILL_MIN_GAIN = 0.1;

export type ExtraNamingChoice = "enough" | "more-namings" | "colour-or-namings";

/**
 * 没开颜色、点完计划内的名之后该问用户什么。
 * coverage 是只按位置和动作推断时有编号的时间比例；colour 是「如果让服装颜色补空」的实测：
 * 这几次点名之间的服装可分度 S、可比的样本对数、补空后的比例（没测就传 null）。
 * 颜色只在服装确实分得开（与预检「好」档同一条线）而且真能补上一截时才作为另一条路提出来；
 * 服装相近时颜色会认错人（研究里 studio-06 认错 31 次），那时只建议再点名。
 */
export function extraNamingChoice(
  coverage: number,
  colour: { S: number | null; comparablePairs: number; coverage: number } | null,
): ExtraNamingChoice {
  if (!(coverage < EXTRA_NAMING_COVERAGE)) return "enough";
  if (!colour || colour.S === null || colour.comparablePairs < PRECHECK_MIN_PAIRS ||
    colour.S < SEPARABILITY_THRESHOLD || !(colour.coverage >= coverage + COLOUR_FILL_MIN_GAIN)) return "more-namings";
  return "colour-or-namings";
}

/** 点完名之后的三档（预检规则 3.3）。 */
export function deriveIdentityPrecheckTier(
  expectedPeople: number,
  precheck: IdentityPrecheck,
  options?: { colourCues?: boolean },
): IdentityPrecheckVerdict {
  const hints = deriveIdentityHints(expectedPeople, precheck);
  const occluded = hints.includes("occlusion");
  const large = expectedPeople >= LARGE_GROUP;
  // 没开颜色时服装可分度 S 与这次推断无关（也算不出来），只按遮挡 / 多人 / 人数分档。
  if (options?.colourCues === false) {
    if (occluded) return { tier: "poor", reason: tx("舞者大部分时间互相遮挡") };
    if (hints.length > 0) return { tier: "fair", reason: tx(IDENTITY_HINT_TEXT[hints[0]]) };
    return { tier: "fair", reason: tx(COLOUR_OFF_REASON) };
  }
  // 可比的（时刻, 舞者）对少于 4 时 S 视为算不出来（预检规则 3.5）。
  if (precheck.S === null || precheck.comparablePairs < PRECHECK_MIN_PAIRS) {
    return occluded
      ? { tier: "poor", reason: tx("舞者大部分时间互相遮挡") }
      : hints.length === 0
        ? { tier: "fair", reason: tx("可比较的样本太少，无法预估") }
        : { tier: "fair", reason: tx(IDENTITY_HINT_TEXT[hints[0]]) };
  }
  if (precheck.S < SEPARABILITY_THRESHOLD) {
    return { tier: "poor", reason: large ? tx("人数较多且服装相近") : tx("服装相近") };
  }
  if (large) return { tier: "fair", reason: tx(IDENTITY_HINT_TEXT.largeGroup) };
  return { tier: "good", reason: null };
}

/**
 * 编号覆盖怎么跟用户说：只把「识别本身给每个人都编了号」的画面算作认出来了；
 * 靠排除法补号或沿用上一次位置的另算，留空的再另算。旧结果没有 completeFrameCount 时按 usable − held 估。
 */
export function describeIdentityCoverage(coverage: NonNullable<AutoFormationAnalysisRun["targetCoverage"]>): {
  complete: number; patched: number; blank: number; headline: string; detail: string;
} {
  const total = coverage.totalFrameCount;
  const complete = coverage.completeFrameCount ?? Math.max(0, coverage.usableFrameCount - (coverage.heldFrameCount ?? 0));
  const patched = Math.max(0, coverage.usableFrameCount - complete);
  const blank = Math.max(0, total - coverage.usableFrameCount);
  const parts = [
    patched > 0 ? tx("另有 {0} 个画面里有人没认出来，是按排除法补的编号或沿用了上一次的位置，这些队形标成了待确认", patched) : "",
    blank > 0 ? tx("{0} 个画面没有把握，留空了，没有生成队形", blank) : "",
  ].filter(Boolean);
  return {
    complete, patched, blank,
    headline: tx("{0}/{1} 个抽样画面里每个人都认出来了", complete, total),
    detail: parts.length ? `${parts.join("；")}。` : "",
  };
}
