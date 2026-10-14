export type GuidedProjectPhase = "video" | "analysis" | "review";

export type AutoAnalysisStatus = "idle" | "running" | "success" | "failed";

export interface GuidedProjectPhaseInput {
  hasVideo: boolean;
  analysisStatus: AutoAnalysisStatus;
  hasAnalysis: boolean;
  hasFormations?: boolean;
  isPreparingVideo?: boolean;
}

export function deriveGuidedProjectPhase(
  input: GuidedProjectPhaseInput,
): GuidedProjectPhase {
  if (input.analysisStatus === "running") return "analysis";
  if (input.isPreparingVideo) return "video";
  if (
    input.hasAnalysis || input.hasFormations ||
    (input.hasVideo && input.analysisStatus === "success")
  ) return "review";
  return "video";
}
