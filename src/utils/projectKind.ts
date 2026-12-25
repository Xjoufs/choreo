import type { Formation } from "../types/formation";

/** 判断要看的那几样；ChoreographyState 满足它（这里不引 state，utils 在 state 下面一层）。 */
interface ProjectKindFields {
  videoStatus?: string;
  videoInfo?: unknown;
  videoMetadata?: unknown;
  videoError?: unknown;
  autoAnalysis?: unknown;
  analysisPreview?: unknown;
  choreography: { formations: ReadonlyArray<Pick<Formation, "isAIGenerated" | "needsReview">> };
}

/** 这些队形里有没有识别出来的（人改过、确认过的也算）；全是自己摆的就没有。 */
export function hasRecognisedFormation(formations: ProjectKindFields["choreography"]["formations"]): boolean {
  return formations.some((formation) => formation.isAIGenerated || formation.needsReview);
}

/**
 * 手工 / 示例作品：从来没有视频，也没有识别过。队形和编号都是人自己摆的，
 * 所以没有「检查编号」「重新识别」「人物身份」这些事，看队形怎么换只有「播放队形」。
 */
export function isManualProject(state: ProjectKindFields): boolean {
  return state.videoStatus === "none" && !state.videoInfo && !state.videoMetadata && !state.videoError &&
    !state.autoAnalysis && !state.analysisPreview &&
    !hasRecognisedFormation(state.choreography.formations);
}
