/** 与项目读档一致：老档有预览时默认打开预览。 */
export function replayReviewRun<T>(source: {reviewSource?: string; analysisPreview?: T; autoAnalysis?: T}) {
  return source.reviewSource === "current" || !source.analysisPreview ? source.autoAnalysis : source.analysisPreview;
}
