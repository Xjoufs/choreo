import { Alert } from "react-native";

import type { ChoreographyState } from "../state/ChoreographyContext";
import { tx } from "../i18n/tx";

/**
 * 和「换成新的」时换下来的那一份互换：什么都不丢，刚才的那一份换到一边，再点一次又换回去。
 * 两处弹窗都说「点右上角『···』能换回来」，所以有这个菜单的每一页（检查编号、一览、跟视频看）做的都是这一件事。
 * 以前只有检查编号页有，打开作品先到的却是一览（盲审第十轮 4.16）。
 */
export function bringBackReplacedWork({ replacedWork, choreography }: Pick<ChoreographyState, "replacedWork" | "choreography">,
  dispatch: (action: { type: "SWAP_REPLACED_WORK" }) => void): void {
  if (!replacedWork?.formations.length) return;
  dispatch({ type: "SWAP_REPLACED_WORK" });
  Alert.alert(tx("已换回之前的 {0} 个队形", replacedWork.formations.length),
    choreography.formations.length ? tx("刚才的 {0} 个队形也留着，点右上角「···」能再换回去。", choreography.formations.length) : undefined);
}
