/** 时间线走到某一刻时给用户看的话：把 formationTimeline.ts 的 StageMoment 写成一行字。 */
import type { StageMoment } from "../cv/formationTimeline";
import { tx } from "../i18n/tx";
import { formatTime, formatTimeRange } from "../utils/formatTime";
import { displayFormationName, formationShortName, spokenFormationName } from "./displayNames";

/** 队形改过名字就写名字：一览的卡片上写的是「开场」，这里写「队形 1」就对不上了（盲审第七轮 2.7 / 4.20）。 */
const called = (block: { name: string; index: number }) => formationShortName(block.name, block.index);

/** 换位的两头各怎么写。两个队形同名，或者名字开头一样、截短以后分不开：写第几个。 */
function walkEnds(from: { name: string; index: number }, to: { name: string; index: number }): [string, string] {
  return called(from) === called(to) ? [formationShortName("", from.index), formationShortName("", to.index)] : [called(from), called(to)];
}

/** 舞台上方那一行字：站定时是队形名和起止时间；换位、空档、开场前、结束后各有各的说法。 */
export function describeMoment(moment: StageMoment): string {
  if (moment.ending) return tx("片尾未检测到舞者");
  if (moment.opening === "estimate") return tx("开场位置根据下一帧估计");
  if (moment.opening === "unknown") return tx("开场暂时看不清站位");
  if (moment.opening === "observed") return moment.dancers.some(d => d.unidentified)
    ? tx("开场问号表示未认出的舞者") : tx("开场只显示看清编号的人");
  if (moment.phase === "before" && moment.next) return tx("还没到第一个队形（{0} 开始）", formatTime(moment.next.start));
  if (moment.phase === "empty" || !moment.block) return tx("还没有队形");
  if (moment.phase === "move" && moment.next) {
    return tx("换位中：{0} → {1}", ...walkEnds(moment.block, moment.next));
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
 * 舞台旁边那个去改队形的按钮：站定时「改这个队形」。换位途中台上有两个队形，写明改的是走到的那一个，和上面「换位中」那行叫法一样
 *（盲审第十轮 3.9：以前不说改哪个，打开的是走出来的那个，视频还退回去 5 秒）。text 写在按钮上，label 给读屏念全名。
 */
export function describeEditHere(moment: StageMoment): { text: string; label: string } {
  const edge = moment.opening ? moment.next : moment.ending ? moment.block : null;
  if (edge) {
    const text = tx("改{0}", formationShortName("", edge.index));
    return { text, label: text };
  }
  if (moment.phase !== "move" || !moment.block || !moment.next) return { text: tx("改这个队形"), label: tx("改这个队形") };
  const { name, index } = moment.next;
  const [, to] = walkEnds(moment.block, moment.next);
  return { text: to === formationShortName("", index) ? tx("改{0}", to) : tx("改「{0}」", to), label: tx("改{0}", spokenFormationName(name, index)) };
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
