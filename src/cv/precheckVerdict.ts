/**
 * 点名前后的预检：把预检量（服装可分度、遮挡、缺人、多人）变成「好 / 一般 / 差」三档和原因代码。
 * 只有判断，不碰逐帧数据；写成句子在 src/text/identityText.ts。
 */
import { PRECHECK_MIN_PAIRS, type IdentityPrecheck } from "./identity";
import type { AutoFormationAnalysisRun } from "../types/nativePose";

/** 不到 20 秒只放得下 1 个点名时刻，一致性检查无法运行。 */
export const SHORT_VIDEO_SECONDS = 20;

/** 服装可分度阈值（2026-11-11 用 OSNet 标定；颜色描述子下未重新标定）。 */
export const SEPARABILITY_THRESHOLD = 0.2;

const OCCLUSION_HINT = 0.15;

const EXTRA_PEOPLE_HINT = 0.5;

/** 这么多人起提示「人数较多」、预检最好只给「一般」。人数上限 8 时用不到，2026-11-19 放到 15 后生效。 */
const LARGE_GROUP = 9;

export type IdentityPrecheckTier = "good" | "fair" | "poor";

/** 导入后就能提示的问题：经常互相遮挡、画面里有不参与的人、人数较多。 */
export type IdentityHint = "occlusion" | "extraPeople" | "largeGroup";

/** 分档的原因；colourOff = 没开颜色、也没有别的问题。 */
export type IdentityPrecheckReason =
  | IdentityHint
  | "mostlyOccluded"
  | "colourOff"
  | "tooFewSamples"
  | "similarClothes"
  | "largeGroupSimilarClothes";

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
  reason: IdentityPrecheckReason | null;
}

/** 每轮点名后能确定每人编号的时间低于这个比例就建议再补点（主人 2026-11-30 起不论是否开颜色）。 */
export const EXTRA_NAMING_COVERAGE = 0.85;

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
    if (occluded) return { tier: "poor", reason: "mostlyOccluded" };
    if (hints.length > 0) return { tier: "fair", reason: hints[0] };
    return { tier: "fair", reason: "colourOff" };
  }
  // 可比的（时刻, 舞者）对少于 4 时 S 视为算不出来（预检规则 3.5）。
  if (precheck.S === null || precheck.comparablePairs < PRECHECK_MIN_PAIRS) {
    return occluded
      ? { tier: "poor", reason: "mostlyOccluded" }
      : hints.length === 0
        ? { tier: "fair", reason: "tooFewSamples" }
        : { tier: "fair", reason: hints[0] };
  }
  if (precheck.S < SEPARABILITY_THRESHOLD) {
    return { tier: "poor", reason: large ? "largeGroupSimilarClothes" : "similarClothes" };
  }
  if (large) return { tier: "fair", reason: "largeGroup" };
  return { tier: "good", reason: null };
}

/**
 * 编号覆盖的三类画面数：只把「识别本身给每个人都编了号」的画面算作认出来了（complete）；
 * 靠排除法补号或沿用上一次位置的另算（patched），留空的再另算（blank）。旧结果没有 completeFrameCount 时按 usable − held 估。
 */
export function countIdentityCoverage(coverage: NonNullable<AutoFormationAnalysisRun["targetCoverage"]>): {
  complete: number; patched: number; blank: number;
} {
  const complete = coverage.completeFrameCount ?? Math.max(0, coverage.usableFrameCount - (coverage.heldFrameCount ?? 0));
  return {
    complete,
    patched: Math.max(0, coverage.usableFrameCount - complete),
    blank: Math.max(0, coverage.totalFrameCount - coverage.usableFrameCount),
  };
}
