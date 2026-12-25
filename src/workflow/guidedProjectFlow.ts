export type GuidedProjectPhase = "video" | "analysis" | "review";

export type AutoAnalysisStatus = "idle" | "running" | "success" | "failed";

export interface GuidedProjectPhaseInput {
  hasVideo: boolean;
  analysisStatus: AutoAnalysisStatus;
  /**
   * 这一次识别已经开始，还没出结果，也没有取消或失败。
   * 识别停下来等用户（填人数、点名、回答中途的提示）时 analysisStatus 是 idle，但识别并没有结束：
   * 只看 analysisStatus，页面每到这种时候就退回视频页或检查页（2026-12 盲审 2.10 / 3.7 / 4.1）。
   */
  recognitionInFlight?: boolean;
  hasAnalysis: boolean;
  hasFormations?: boolean;
  /** 借视频页来显示：用户自己回「视频与识别」页，或识别途中要在视频画面上做的事（点名、视频太短的提示、标地面）。 */
  isPreparingVideo?: boolean;
}

/** 页面主体显示哪一页。 */
export function deriveGuidedProjectPhase(
  input: GuidedProjectPhaseInput,
): GuidedProjectPhase {
  if (input.analysisStatus === "running") return "analysis";
  if (input.isPreparingVideo) return "video";
  if (input.recognitionInFlight) return "analysis";
  if (
    input.hasAnalysis || input.hasFormations ||
    (input.hasVideo && input.analysisStatus === "success")
  ) return "review";
  return "video";
}

/**
 * 步骤条亮哪一步：项目真正走到了哪里，不是眼下借了哪一页来显示。
 * 和页面是同一条规则，只是不看「借视频页」：识别从开始到出结果都是第 2 步，点名、填人数不会退回第 1 步；
 * 识别过的项目回「视频与识别」页看一眼，仍是第 3 步，不像新项目那样从第 1 步算起（页面这时不显示步骤条）。
 */
export function deriveGuidedProjectStep(
  input: Omit<GuidedProjectPhaseInput, "isPreparingVideo">,
): GuidedProjectPhase {
  return deriveGuidedProjectPhase({ ...input, isPreparingVideo: false });
}
