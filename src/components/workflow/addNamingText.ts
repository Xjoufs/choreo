/** 复核页「此处补点名」之后给用户看的话（设计稿 R-2）。纯函数，测试直接用。 */
import type { AddNamingOutcome } from "../../hooks/useAutoFormationAnalysis";
import { tx } from "../../i18n/tx";
import { formatTime } from "../../utils/formatTime";

/** 重新认人时顺带动了什么：挪了时刻、撤回了和这次点的对不上的对调、编号变了的队形又要确认。没有就是空的。 */
function sideEffects(requested: number, outcome: Extract<AddNamingOutcome, { kind: "done" }>): { moved: string; undone: string; kept: string } {
  return {
    moved: outcome.moved ? tx("{0} 有人挡住，已挪到 {1}。", formatTime(requested), formatTime(outcome.time)) : "",
    undone: (outcome.withdrawnSwaps ?? []).map(({ a, b, from }) => from === undefined
      ? tx("之前的对调（{0} ↔ {1}）和这次点的不一样，已撤回。", a, b)
      : tx("之前的对调（{0} ↔ {1}）和这次点的不一样，{2} 以后的已撤回，前面的没动。", a, b, formatTime(from))).join(""),
    kept: outcome.keptManual > 0 ? tx("{0} 个队形的编号有变，已标待确认。", outcome.keptManual) : "",
  };
}

/** 补点名之后给用户看的一句话（设计稿 R-2）。取消、上一次还在做（busyText 已经写着）时不说话。 */
/** maxNamings：这支舞的点名上限（9 人以上 12 次，否则 8 次，见 maxNamingsFor）。 */
export function describeAddNaming(requested: number, outcome: AddNamingOutcome, maxNamings = 8): string | null {
  switch (outcome.kind) {
    case "done": {
      const { moved, undone, kept } = sideEffects(requested, outcome);
      return moved + tx("已按补点重新认人，前后的编号和队形都更新了。") + undone + kept;
    }
    case "no-moment": return tx("这一刻前后 3 秒都有人挡住，往前或往后挪一点再补。");
    case "video-over": return tx("视频已放完，这一刻没有画面可以点名。先把视频拖回去再补。");
    case "stale": return tx("重新认人期间你改了队形，这次补点没有生效，请再点一次「此处补点名」。");
    case "limit": return tx("点名已满 {0} 次，不能再补；编号串了还能用对调。", maxNamings);
    case "no-cache": return tx("这段视频的逐帧检测读不到了：新版的缓存格式和旧缓存不兼容（也可能已被系统清理），补点名要先重新识别视频。");
    case "unavailable": return tx("这个结果没有记下点名位置（旧版本识别的），不能补点名；可以用对调，或重新识别。");
    case "busy":
    case "cancelled": return null;
  }
}

/**
 * 同一件事的短句：手机上写在队形图上面，那里只有一行，整句会变成「…」（盲审第九轮 3.29）。
 * extra：短句里没说、又该知道的事，另写在队形图下面，不重复短句。
 */
export function briefAddNaming(requested: number, outcome: AddNamingOutcome, maxNamings = 8): { brief?: string; extra?: string } {
  switch (outcome.kind) {
    case "done": {
      const { moved, undone, kept } = sideEffects(requested, outcome);
      const withdrawn = outcome.withdrawnSwaps ?? [];
      const [only] = withdrawn;
      // 撤回了他自己做的对调，要在他正看着的这一行说：可能是别的队形里的，他不会去看；为什么撤回写在下面（手机上在底栏后面）。
      const brief = withdrawn.length > 1 ? tx("已重新认人，撤回了 {0} 次对调", withdrawn.length)
        : !only ? tx("已按补点重新认人")
        : only.from === undefined ? tx("已重新认人，撤回了 {0} ↔ {1} 的对调", only.a, only.b)
        : tx("已重新认人，{2} 后撤回 {0} ↔ {1} 的对调", only.a, only.b, formatTime(only.from));
      return { brief, extra: (moved + undone + kept).trim() };
    }
    case "no-moment": return { brief: tx("前后 3 秒都有人挡住，挪一点再补") };
    case "video-over": return { brief: tx("视频已放完，先拖回去再补") };
    case "stale": return { brief: tx("队形中途改过，补点没生效，请再补一次") };
    case "limit": return { brief: tx("点名已满 {0} 次，还能用对调", maxNamings) };
    case "no-cache": return { brief: tx("要先重新识别视频，才能补点名") };
    case "unavailable": return { brief: tx("这个结果不能补点名，可以用对调") };
    case "busy":
    case "cancelled": return {};
  }
}
