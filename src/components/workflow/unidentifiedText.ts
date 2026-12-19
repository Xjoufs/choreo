/**
 * "?"位（没认出来的人）的说明文案（cards-snap 设计稿第六节）。纯函数，测试直接用。
 * 有"?"的卡，这句排在其它待确认原因前面：其它原因只显示一条，会把它盖掉。
 */
import type { Formation } from "../../types/formation";
import { tx } from "../../i18n/tx";

export type UnidentifiedContext =
  /** 复核页，可以补点名。 */
  | "review"
  /** 复核页，没有原视频。 */
  | "no-video"
  /** 复核页，点名已满（9 人以上 12 次，否则 8 次）。 */
  | "limit"
  /** 编辑页（不能补点名）。 */
  | "editor";

/** 这张卡里"?"位的个数。 */
export function unidentifiedCountOf(formation: Pick<Formation, "dancers">): number {
  return formation.dancers.filter((dancer) => dancer.unidentified).length;
}

/** 有"?"位时给的一句话；没有"?"位时 null。 */
export function describeUnidentified(formation: Pick<Formation, "dancers" | "isManuallyEdited">, context: UnidentifiedContext, maxNamings = 8): string | null {
  const n = unidentifiedCountOf(formation);
  if (n === 0) return null;
  const all = n === formation.dancers.length;
  if (context === "editor") return tx("{0} 人没认出来，标成了\"?\"；要补号请回到检查编号那一步。", n);
  if (context === "no-video") return tx("{0} 人没认出来，标成了\"?\"；重新选原视频后可以补点名。", n);
  if (context === "limit") return tx("{0} 人没认出来，标成了\"?\"；点名已满 {1} 次，不能再补。", n, maxNamings);
  if (formation.isManuallyEdited) return tx("你改过这个队形，站位保留了，编号没自动更新，请核对。");
  return all ? tx("这时都没认出来，先标了\"?\"。点\"?\"补点名。") : tx("{0} 人没认出来，标成了\"?\"。点\"?\"补点名。", n);
}
