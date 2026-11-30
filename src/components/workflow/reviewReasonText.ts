/**
 * 队形为什么待确认（设计稿 R-01、R-02）：复核页在队形标题下方显示一行。
 * 多条原因时编号改过最优先（人号错了比站位略偏更要紧），其次被挡、蹲下，最后是形状待确认；只显示一条；确认后原因清空，不再显示。
 */
import type { FormationReviewReason } from "../../types/formation";
import { tx } from "../../i18n/tx";

function whoText(ids: number[]): string | null {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.length > 2) return null;
  return sorted.length === 2 ? tx("{0}、{1}", sorted[0], sorted[1]) : String(sorted[0]);
}

/** 原因里的 `wholeDancerIds` 是整段找不到没被挡时刻、站位只能用原始检测估计的人（审查 C-12，后端标记）。 */
export function describeReviewReason(reasons: FormationReviewReason[] | undefined): string | null {
  if (!reasons || reasons.length === 0) return null;
  const renumbered = reasons.find((reason) => reason.kind === "renumbered");
  if (renumbered) {
    const who = whoText(renumbered.dancerIds);
    return who
      ? tx("编号改过，这个手动改的队形没有自动更新，请核对 {0} 号。", who)
      : tx("编号重新认过，这个手动改的队形没有自动更新，请核对各人编号。");
  }
  const occluded = reasons.find((reason) => reason.kind === "occluded" && reason.dancerIds.length > 0);
  if (occluded) {
    // 有人整段都被挡（whole）时绝不说"按相邻时刻补的"（审查 D-02）：只说整段被挡的那几位。
    const wholeIds = occluded.wholeDancerIds ?? (occluded.whole ? occluded.dancerIds : []);
    const whole = occluded.whole === true || wholeIds.length > 0;
    const who = whoText(whole && wholeIds.length > 0 ? wholeIds : occluded.dancerIds);
    if (!who) return tx("多名舞者当时被挡住了，站位可能不准，请核对一下。");
    return whole
      ? tx("{0} 号一直被挡住，站位可能不准，请核对一下。", who)
      : tx("{0} 号当时被挡住了，位置是按相邻时刻补的，请核对一下。", who);
  }
  const posture = reasons.find((reason) => reason.kind === "posture" && reason.dancerIds.length > 0);
  if (posture) {
    const who = whoText(posture.dancerIds);
    return who
      ? tx("{0} 号当时在蹲下或弯腰，站位可能偏，请核对一下。", who)
      : tx("多名舞者当时在蹲下或弯腰，站位可能偏，请核对一下。");
  }
  // 最像的标准队形也不够像：没有整理，按识别到的原样显示（设计稿第四节）。
  if (reasons.some((reason) => reason.kind === "shape")) return tx("站位不太像常见队形，按原样显示，请核对一下。");
  return null;
}
