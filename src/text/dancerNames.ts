/**
 * 一句话里、一张小图下面怎么称呼一个人。排练时大家只叫名字，编号是 App 自己的：起了名字的人两样都写，
 * 名字在前，编号跟着，好和圆点、视频上的牌子对上（盲审第十轮 3.16 / 4.12）。没起名字的照旧只写编号。
 */
import type { Formation } from "../types/formation";
import { dancerMarkerLabel, dancerNames } from "../utils/dancerAppearance";
import type { AutoFormationAnalysisRun } from "../types/nativePose";
import type { VideoInfo } from "../types/video";
import { replacementRoster } from "../cv/rosterTransfer";
import { tx, txList } from "../i18n/tx";

/** 编号 → 自己起的名字。没起名字的（名字就是编号）不在里面。 */
export type DancerNames = ReadonlyMap<number, string>;
export const NO_DANCER_NAMES: DancerNames = new Map();

export { dancerNames };

/** 「换成新的」和预览点「编辑」都会替换整份作品。 */
export function replacementRosterNote(current: Formation[], applied: AutoFormationAnalysisRun | null, preview: AutoFormationAnalysisRun, video: VideoInfo | null) {
  const roster = replacementRoster(current, applied, preview, video);
  const note = roster.offerNumbers
    ? tx("默认不沿用原名单。如果同号都是同一个人，可选「按同号沿用」，保留姓名、颜色和整支舞的删人记录。")
    : roster.changed
    ? tx("只为能对应上的舞者保留姓名和颜色，整支舞去掉的人也按对应关系去掉。")
    : applied?.applicationStatus === "applied" ? tx("之前去掉的人可能会重新出现。") : "";
  return { note, offerNumbers: roster.offerNumbers };
}

/** 句子里：「大伟（4 号）」；几个人都没起名字时并着写「1、6 号」。join：几个人之间怎么连。 */
export function callDancers(ids: readonly number[], names: DancerNames, join: (items: Array<string | number>) => string = txList): string {
  if (!ids.some((id) => names.has(id))) return tx("{0} 号", join([...ids]));
  return join(ids.map((id) => names.has(id) ? tx("{0}（{1} 号）", names.get(id)!, id) : tx("{0} 号", id)));
}

/** 按钮、小图这类窄的地方写的名字：长了截到和舞台圆点下面一样长。没起名字是 null。 */
export function shortDancerName(id: number, names: DancerNames): string | null {
  const name = names.get(id);
  return name ? dancerMarkerLabel({ id, name }).below ?? name : null;
}

/** 截到 room 个汉字宽（两个字母算一个汉字），「…」算一个。 */
function cutName(name: string, room: number): string {
  const width = (text: string) => Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 1 : 0.5), 0);
  if (width(name) <= room) return name;
  const letters = Array.from(name);
  while (letters.length > 1 && width(letters.join("")) > room - 1) letters.pop();
  return `${letters.join("").trimEnd()}…`;
}

/** 「1 小雨」：编号在前，放不下时截掉的是名字。room：名字最多占几个汉字宽，不给就只照 shortDancerName 截。 */
export function numberAndName(id: number, names: DancerNames, room = Infinity): string {
  const name = shortDancerName(id, names);
  return name ? `${id} ${cutName(name, room)}` : String(id);
}
