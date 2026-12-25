import type { TimelineBlock } from "../cv/formationTimeline";
import type { TimeEffect } from "../cv/planFormationRange";
import { tx } from "../i18n/tx";
import { clockLabel } from "../utils/formatTime";

/** 新加的队形站不到这么久，要说一声：一闪就过，跳不了什么（盲审第九轮 3.4：只站 0.6 秒，提示只说「已添加」）。 */
const SHORT_STAND_SECONDS = 1.5;

/**
 * 改了一个队形的时间、或加了一个队形以后，除了用户说的那件事还动了什么，接在「时间已改为 …」「已在 … 添加队形」后面；没有就是空的。
 * nameOf：别的队形怎么称呼（名字、现在排第几）。
 */
export function timeEffectText({ own, next, neighbours }: TimeEffect, nameOf: (name: string, position: number) => string): string {
  const seconds = (value: number) => String(Math.round(value * 10) / 10);
  const parts: string[] = [];
  if (own.endBeforeWalk !== undefined && next) parts.push(tx("，最后 {0} 秒留给大家走到下一个队形", seconds(next.start - own.end)));
  for (const change of neighbours) {
    const name = nameOf(change.name, change.index);
    parts.push(change.startChanged && change.endChanged ? tx("，{0} 跟着改到 {1}", name, `${clockLabel(change.start)}–${clockLabel(change.end)}`)
      : change.endChanged ? tx("，{0} 跟着改到 {1} 结束", name, clockLabel(change.end))
      : tx("，{0} 跟着改到 {1} 开始", name, clockLabel(change.start)));
  }
  // 推算的那一段是照前后的空档算出来的：后面没有队形时想站多久都行，不用提醒。
  if (own.estimated && next && own.end - own.start < SHORT_STAND_SECONDS) {
    parts.push(tx("。这里只够站 {0} 秒，想久一点就把旁边的队形让开些", seconds(own.end - own.start)));
  }
  return parts.join("");
}
