/** 复核页「此处补点名」之后给用户看的话（设计稿 R-2）。纯函数，测试直接用。 */
import type { AddNamingOutcome } from "../../hooks/useAutoFormationAnalysis";
import { tx } from "../../i18n/tx";
import { formatTime } from "../../utils/formatTime";

/** 补点名之后给用户看的一句话（设计稿 R-2）。取消、上一次还在做（busyText 已经写着）时不说话。 */
/** maxNamings：这支舞的点名上限（9 人以上 12 次，否则 8 次，见 maxNamingsFor）。 */
export function describeAddNaming(requested: number, outcome: AddNamingOutcome, maxNamings = 8): string | null {
  switch (outcome.kind) {
    case "done": {
      const moved = outcome.moved ? tx("{0} 有人挡住，已挪到 {1}。", formatTime(requested), formatTime(outcome.time)) : "";
      const kept = outcome.keptManual > 0 ? tx("手动改过或已确认的 {0} 个队形编号有变，已标待确认。", outcome.keptManual) : "";
      const undone = (outcome.withdrawnSwaps ?? []).map(({ a, b, from }) => from === undefined
        ? tx("之前的对调（{0} ↔ {1}）和这次点的不一样，已撤回。", a, b)
        : tx("之前的对调（{0} ↔ {1}）和这次点的不一样，{2} 以后的已撤回，前面的没动。", a, b, formatTime(from))).join("");
      return moved + tx("已按补点重新认人，前后的编号和队形都更新了。") + undone + kept;
    }
    case "no-moment": return tx("这一刻前后 3 秒都有人挡住，往前或往后挪一点再补。");
    case "video-over": return tx("视频已放完，这一刻没有画面可以点名。先把视频拖回去再补。");
    case "stale": return tx("重新认人期间你改了队形，这次补点没有生效，请再点一次「此处补点名」。");
    case "limit": return tx("点名已满 {0} 次，不能再补；编号串了还能用对调。", maxNamings);
    case "no-cache": return tx("这段视频的逐帧检测已被系统清掉，补点名要先重新识别视频。");
    case "unavailable": return tx("这个结果没有记下点名位置（旧版本识别的），不能补点名；可以用对调，或重新识别。");
    case "busy":
    case "cancelled": return null;
  }
}

