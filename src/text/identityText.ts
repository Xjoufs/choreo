/**
 * 点名、预检和识别结果给用户看的话。判断都在 src/cv（anchorChoice.ts、precheckVerdict.ts、groundPlane.ts），
 * 这里只把结构化结果写成句子。
 */
import { clickProblems, type ClickProblem } from "../cv/anchorChoice";
import { estimateGroundPlane } from "../cv/groundPlane";
import { countIdentityCoverage, type IdentityPrecheckReason } from "../cv/precheckVerdict";
import { tx, txMark } from "../i18n/tx";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection } from "../types/nativePose";

function clickProblemText(problem: ClickProblem): string {
  switch (problem.kind) {
    case "no-person": return tx("没有点在人身上（要点在蓝框里）；这个人没有蓝框的话请标“看不见”");
    case "overlap": return tx("点在了两个人重叠的地方，请点只属于这个人的部位");
    case "same-person": return tx("和 {0} 号点在了同一个人身上", problem.dancer);
  }
}

/** 点名时每个点有什么问题（按编号排列，没问题为 null）。 */
export function describeClickProblems(
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number }>,
  points: Array<{ x: number; y: number } | null | undefined>,
): Array<string | null> {
  return clickProblems(boxes, points).map((problem) => problem && clickProblemText(problem));
}

const PRECHECK_REASON_TEXT: Record<IdentityPrecheckReason, string> = {
  occlusion: txMark("舞者经常互相遮挡"),
  extraPeople: txMark("画面里有不参与的人，点名时只点要排队形的人"),
  largeGroup: txMark("人数较多"),
  mostlyOccluded: txMark("舞者大部分时间互相遮挡"),
  colourOff: txMark("未使用服装颜色，只按位置和动作推断编号；人被挡住或走散后接不回来，那些时段不会有编号"),
  tooFewSamples: txMark("可比较的样本太少，无法预估"),
  similarClothes: txMark("服装相近"),
  largeGroupSimilarClothes: txMark("人数较多且服装相近"),
};

/** 预检提示（IdentityHint）和分档原因共用一张表。 */
export function describePrecheckReason(reason: IdentityPrecheckReason): string {
  return tx(PRECHECK_REASON_TEXT[reason]);
}

/**
 * 队形图上的站位是怎么来的，给用户的一句说明（手动校准过就不用说）。
 * 没校准时站位由 groundPlane.ts 从舞者的远近大小估算；估算不出来才是按画面比例的投影。
 */
export function describeStagePositions(calibrated: boolean, frames: NativePoseFrameDetection[]): string {
  if (calibrated) return "";
  const ground = estimateGroundPlane(frames);
  if (!ground) return tx("还没有标地面，位置仅为视频画面投影，不是准确的俯视队形。");
  return tx("没有标地面：站位是按舞者在画面里的远近大小自动估算的俯视位置，前后间距可能整体偏大或偏小。") +
    (ground.source === "assumed" ? tx("这段视频里舞者前后移动很少，估算时假设镜头是水平的。") : "");
}

/** 编号覆盖怎么跟用户说：认出来的写在 headline，补上的和留空的写在 detail（没有就为空）。 */
export function describeIdentityCoverage(coverage: NonNullable<AutoFormationAnalysisRun["targetCoverage"]>): {
  headline: string; detail: string;
} {
  const { complete, patched, blank } = countIdentityCoverage(coverage);
  const parts = [
    patched > 0 ? tx("另有 {0} 个画面里有人没认出来，是按排除法补的编号或沿用了上一次的位置，这些队形标成了待确认", patched) : "",
    blank > 0 ? tx("{0} 个画面没有把握，留空了，没有生成队形", blank) : "",
  ].filter(Boolean);
  return {
    headline: tx("{0}/{1} 个抽样画面里每个人都认出来了", complete, coverage.totalFrameCount),
    detail: parts.length ? `${parts.join(tx("；"))}${tx("。")}` : "",
  };
}
