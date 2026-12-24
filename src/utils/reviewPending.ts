import type { Formation } from "../types/formation";
import type { FormationTransition } from "../types/nativePose";

/**
 * 检查编号页里还要用户点一下「正确」的东西。
 * - formations：识别出来、还没点「正确」的队形。
 * - transitionsAlone：队形本身已经确认、只剩「走到它的那段过渡」待确认的卡。
 *   走向待确认队形的过渡跟着那个队形一起确认，不另算。
 * 两样要一开始就一起报给用户：以前标题只数队形，确认完 5 个又冒出「1 段过渡需要你确认」，像目标被挪了（2026-12-24 盲审第二轮）。
 */
export function pendingReviewWork(
  formations: readonly Pick<Formation, "formationId" | "needsReview">[],
  transitions: readonly Pick<FormationTransition, "toFormationId" | "needsReview">[],
): { formations: number; transitionsAlone: number; cards: number } {
  const pendingInbound = new Set(transitions.filter((transition) => transition.needsReview).map((transition) => transition.toFormationId));
  let pending = 0;
  let transitionsAlone = 0;
  for (const formation of formations) {
    if (formation.needsReview === true) pending += 1;
    else if (pendingInbound.has(formation.formationId)) transitionsAlone += 1;
  }
  return { formations: pending, transitionsAlone, cards: pending + transitionsAlone };
}
