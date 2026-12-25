/** 时间线走到某一刻时给用户看的话：把 formationTimeline.ts 的 StageMoment 写成一行字。 */
import type { StageMoment } from "../cv/formationTimeline";
import { tx } from "../i18n/tx";
import { formatTime, formatTimeRange } from "../utils/formatTime";
import { displayFormationName, formationShortName } from "./displayNames";

/** 队形改过名字就写名字：一览的卡片上写的是「开场」，这里写「队形 1」就对不上了（盲审第七轮 2.7 / 4.20）。 */
const called = (block: { name: string; index: number }) => formationShortName(block.name, block.index);

/** 舞台上方那一行字：站定时是队形名和起止时间；换位、空档、开场前、结束后各有各的说法。 */
export function describeMoment(moment: StageMoment): string {
  if (moment.phase === "before" && moment.next) return tx("还没到第一个队形（{0} 开始）", formatTime(moment.next.start));
  if (moment.phase === "empty" || !moment.block) return tx("还没有队形");
  if (moment.phase === "move" && moment.next) {
    const [from, to] = [called(moment.block), called(moment.next)];
    // 两个队形同名，或者名字开头一样、截短以后分不开：写第几个。
    if (from === to) return tx("换位中：{0} → {1}", formationShortName("", moment.block.index), formationShortName("", moment.next.index));
    return tx("换位中：{0} → {1}", from, to);
  }
  if (moment.phase === "gap") return tx("空档：{0} 之后，这段没有识别到站定的队形", called(moment.block));
  if (moment.phase === "pre") return tx("{0}（未换位）", called(moment.block));
  if (moment.phase === "arrived") return tx("{0}（已到位）", called(moment.block));
  if (moment.phase === "after") return tx("最后一个队形之后（{0} 到 {1} 结束）", called(moment.block), formatTime(moment.block.end));
  const block = moment.block;
  const name = displayFormationName(block.name, block.index);
  return block.end > block.start ? `${name}　${formatTimeRange(block.start, block.end)}` : name;
}

/**
 * 复核页队形图上方的一句提醒：视频此刻不在任何一个站定的队形上时，说明下面画的是哪个队形、为什么和画面对不上。
 * 站定在队形里（或没有队形）时返回 null。
 * shown：下面画的是队形几（页面选中的那个）。不给时按「还停在出发的那个队形」算。
 */
export function describePlayheadAway(moment: StageMoment, canSnapshot = false, shown: number | null = null): string | null {
  if (moment.phase === "hold" || moment.phase === "empty") return null;
  if (moment.phase === "before") return moment.next ? tx("视频还没到第一个队形（{0} 开始），下面先显示它", formatTime(moment.next.start)) : null;
  if (!moment.block) return null;
  const below = shown ?? moment.block.index;
  // 页面跟视频用 blockAtTime，换位的最后 0.25 秒已经画要去的那个队形：标题、队形图、「存此刻」都按它说，
  // 这里不再说「仍是上一个」（盲审第五轮 4.4）。
  if (moment.next && below === moment.next.index) return null;
  if (moment.phase === "move" && moment.next) return tx("视频此刻正在换位（队形 {0} → 队形 {1}），下面仍是队形 {2}", moment.block.index, moment.next.index, below);
  // 能「存此刻」时提示一句（审查 C-13：短到小屏一行放得下；不能存的项目不提不存在的按钮）。
  if (moment.phase === "gap") return canSnapshot ? tx("此刻没有站定的队形，可点「存此刻」记下") : tx("视频此刻没有站定的队形，下面仍是队形 {0}", below);
  // pre / arrived 只在给了真实轨迹时出现（复核页现在不给），这里也给一句，不漏分支。
  if (moment.phase === "pre") return tx("视频此刻还没开始换位，下面仍是队形 {0}", below);
  if (moment.phase === "arrived") return tx("视频此刻已经换到队形 {0}，还没站定", moment.block.index);
  return tx("视频已经在最后一个队形之后，下面仍是队形 {0}", below);
}
