import type { TimelineBlock } from "../cv/formationTimeline";
import type { TimeEffect } from "../cv/planFormationRange";
import { tx } from "../i18n/tx";
import type { Formation } from "../types/formation";
import { clockLabel } from "../utils/formatTime";

/** 新加的队形站不到这么久，要说一声：一闪就过，跳不了什么（盲审第九轮 3.4：只站 0.6 秒，提示只说「已添加」）。 */
const SHORT_STAND_SECONDS = 1.5;

/**
 * 改了一个队形的时间、或加了一个队形以后，除了用户说的那件事还动了什么，接在「时间已改为 …」「已在 … 添加队形」后面；没有就是空的。
 * nameOf：别的队形怎么称呼（名字、现在排第几）。
 */
export function timeEffectText({ own, next, neighbours, cramped }: TimeEffect, nameOf: (name: string, position: number) => string): string {
  const seconds = (value: number) => String(Math.round(value * 10) / 10);
  const parts: string[] = [];
  if (own.endBeforeWalk !== undefined && next) parts.push(tx("，最后 {0} 秒留给大家走到下一个队形", seconds(next.start - own.end)));
  for (const change of neighbours) {
    const name = nameOf(change.name, change.index);
    parts.push(change.startChanged && change.endChanged ? tx("，{0} 跟着改到 {1}", name, `${clockLabel(change.start)}–${clockLabel(change.end)}`)
      : change.endChanged ? tx("，{0} 跟着改到 {1} 结束", name, clockLabel(change.end))
      : tx("，{0} 跟着改到 {1} 开始", name, clockLabel(change.start)));
  }
  // 推算的、替人缩短的那一段是照前后的空档算出来的：后面没有队形时想站多久都行，不用提醒；人自己填的长短也不说。
  if ((own.estimated || cramped) && next && own.end - own.start < SHORT_STAND_SECONDS) {
    parts.push(tx("。这里只够站 {0} 秒，想久一点就把旁边的队形让开些", seconds(own.end - own.start)));
  }
  return parts.join("");
}

/**
 * 加好一个队形以后的那句话：加在哪、站位从哪来（sourceName，就是 copiedFrom 的名字）、还动了什么。
 * 站位就是从它接着的那一个（after）复制来的、又还有别的要说时，不再把它说一遍，免得太长；从别的队形复制来的一定要说，
 * 不然看着像加错了：加在队形 4 后面，摆的却是正开着的队形 3 的站位（盲审第九轮复查）。
 * after 是它接在谁后面（现在排第几由 effect 里它自己的位置往前数）：视频停在 after 站着的时候加的，不在停的那一刻，要说清加到了哪。
 */
export function addedFormationText(added: { formation: Formation; copiedFrom?: Formation; after?: Formation }, effect: TimeEffect,
  nameOf: (name: string, position: number) => string, sourceName: string): string {
  const at = clockLabel(added.formation.videoTime);
  const also = timeEffectText(effect, nameOf);
  return (added.after ? tx("已加在“{0}”后面（{1}）", nameOf(added.after.name, effect.own.index - 1), at) : tx("已在 {0} 添加队形", at)) +
    (added.formation.isAIGenerated ? tx("，用了此刻识别到的站位，请核对") :
      also && added.after && added.copiedFrom === added.after ? "" : tx("，站位复制自“{0}”", sourceName)) + also;
}
