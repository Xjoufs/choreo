import { tx } from "../i18n/tx";
import type { pendingReviewWork } from "../utils/reviewPending";

/** 还有几个要点「正确」。一览标题下面和首页的卡片写同一句，数的也是同一份；都确认过就是 null。 */
export function pendingReviewText({ formations, transitionsAlone }: Pick<ReturnType<typeof pendingReviewWork>, "formations" | "transitionsAlone">): string | null {
  if (formations > 0 && transitionsAlone > 0) return tx("{0} 个队形、{1} 段过渡待确认", formations, transitionsAlone);
  if (formations > 0) return tx("{0} 个队形待确认", formations);
  return transitionsAlone > 0 ? tx("{0} 段过渡待确认", transitionsAlone) : null;
}
