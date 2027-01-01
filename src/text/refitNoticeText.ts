import { MAX_TEMPLATE_PEOPLE } from "../cv/formationTemplates";
import type { RefitScope } from "../cv/formationRefit";
import type { OthersMoved } from "../cv/refitMoves";
import { tx } from "../i18n/tx";

/** 一次增减人 / 换摆法做完后的事实；句子只照这些说，不替算法猜。 */
export interface RefitOutcome {
  kind: "add" | "remove" | "rearrange";
  scope: RefitScope;
  /** 选中的摆法：编号，和已经换成当前语言的名字。 */
  optionKey: string;
  optionLabel: string;
  /** 这次改了几个队形。 */
  changedCount: number;
  /** 加人时因为已满没加的队形数。 */
  skippedFull: number;
  /** 改到的队形里，有几个把原来就在场的人也挪了位置。 */
  rearrangedCount: number;
  /** 加人时，有几个队形里新来的人顶上了刚才去掉的人的位置（其他人回到去掉之前的站位）。没有这回事时不给或给 0。 */
  filledCount?: number;
  /** 当前队形里原来就在场、之后还在的人：挪了几个、没动几个。 */
  othersHere: OthersMoved;
}

/**
 * 增减人 / 换摆法后那一句提示。who：加的是谁 / 去掉的是谁（多人时给人数）。
 * 盲测 3.1：别的队形里原有的人被重排了要说出来（有几个队形）；当前队形没人动，就不说「已重新排匀」。
 */
export function describeRefit(outcome: RefitOutcome, who: string): string {
  const added = outcome.kind === "add";
  if (outcome.kind === "rearrange") return tx("已换成「{0}」，可撤销。", outcome.optionLabel);
  // 换队员（主人 2026-12-25）：新来的人顶上刚才去掉的人的位置。其他人要是被去掉那一步收拢过，这一步回到原来的站位，
  // 这不是「被挪了位置」，要照实说是回去了。只有一部分队形顶上时，仍用下面那句（数得出几个队形里的人动了）。
  const filled = added && (outcome.filledCount ?? 0) > 0 && outcome.filledCount === outcome.changedCount;
  if (filled) {
    const back = outcome.scope === "this" ? outcome.othersHere.moved > 0 : outcome.rearrangedCount > 0;
    const others = back ? tx("其他人回到去掉之前的站位") : tx("其他人没动");
    const base = outcome.scope === "this"
      ? tx("已加 {0}，站在刚才去掉的人的位置，{1}。", who, others)
      : tx("已给 {0} 个队形加上 {1}，站在刚才去掉的人的位置，{2}，可撤销。", outcome.changedCount, who, others);
    return outcome.skippedFull > 0 ? base + tx("有 {0} 个队形已满 {1} 人，没加。", outcome.skippedFull, MAX_TEMPLATE_PEOPLE) : base;
  }
  if (outcome.scope !== "this") {
    const { changedCount, rearrangedCount } = outcome;
    const base = rearrangedCount > 0
      ? added
        ? tx("已给 {0} 个队形加上 {1}，其中 {2} 个队形里原来的人也被挪了位置，可撤销。", changedCount, who, rearrangedCount)
        : tx("已从 {0} 个队形去掉 {1}，其中 {2} 个队形里剩下的人也被挪了位置，可撤销。", changedCount, who, rearrangedCount)
      : added ? tx("已给 {0} 个队形加上 {1}，可撤销。", changedCount, who) : tx("已从 {0} 个队形去掉 {1}，可撤销。", changedCount, who);
    return outcome.skippedFull > 0 ? base + tx("有 {0} 个队形已满 {1} 人，没加。", outcome.skippedFull, MAX_TEMPLATE_PEOPLE) : base;
  }
  if (outcome.optionKey === "keep-gap") return tx("已去掉 {0}，留着空位。", who);
  if (outcome.optionKey === "free-even" || outcome.optionKey === "keep-others") {
    if (outcome.othersHere.moved > 0) return added ? tx("已加 {0}，已重新排匀。", who) : tx("已去掉 {0}，已重新排匀。", who);
    // 空队形里放第一个人：没有「其他人」可说。
    if (added && outcome.othersHere.stayed === 0) return tx("已加 {0}。", who);
    return added ? tx("已加 {0}，其他人没动。", who) : tx("已去掉 {0}，其他人没动。", who);
  }
  return added ? tx("已加 {0}，队形变成「{1}」。", who, outcome.optionLabel) : tx("已去掉 {0}，队形变成「{1}」。", who, outcome.optionLabel);
}
