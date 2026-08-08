export type GuidedProjectPhase = "video" | "analysis" | "review";

export type AutoAnalysisStatus = "idle" | "running" | "success" | "failed";

export interface GuidedProjectPhaseInput {
  hasVideo: boolean;
  analysisStatus: AutoAnalysisStatus;
  hasAnalysis: boolean;
}

export function deriveGuidedProjectPhase(
  input: GuidedProjectPhaseInput,
): GuidedProjectPhase {
  if (!input.hasVideo) return "video";
  if (input.analysisStatus === "running") return "analysis";
  if (input.hasAnalysis || input.analysisStatus === "success") return "review";
  return "video";
}
