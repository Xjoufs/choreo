import { summarizeCastChange, summarizeTransition } from "../cv/transitionSummary";
import type { CastChange, DancerMove, DirectionGroup, StagePosition, TransitionSummary } from "../cv/transitionSummary";
import type { FormationDancer } from "../types/formation";
import { tx, txList } from "../i18n/tx";

/**
 * 编排谱卡片上的换位摘要（.workflow/dec-delivery/20-design.md 2.2、2.3）：把 transitionSummary.ts 的结构化结果写成一行字。
 * 左右按传进来的站位算：打开「镜像」时调用方传的是翻过来的站位，文字就和小图一致。
 */

/** 「2、4 号」；超过 5 人写成「2、4 号等 6 人」（五个以内全写出来也不比这长，盲审第十轮 2.12：下场的 4 个人只写了两个）。 */
function who(ids: ReadonlyArray<number>): string {
  const sorted = [...ids].sort((a, b) => a - b);
  return sorted.length > 5
    ? tx("{0} 号等 {1} 人", txList(sorted.slice(0, 2)), sorted.length)
    : tx("{0} 号", txList(sorted));
}

/** 这个队形相对上一个队形怎么换的；没人动返回空字符串。 */
export function transitionSummaryText(summary: TransitionSummary): string {
  switch (summary.kind) {
    case "opening": return tx("开场");
    case "none": return "";
    case "rows-swapped": return tx("前后排互换");
    case "to-row": return summary.row === "front" ? tx("{0}换到前排", who(summary.ids)) : tx("{0}换到后排", who(summary.ids));
    case "swap": return tx("{0} 号和 {1} 号互换", Math.min(summary.a, summary.b), Math.max(summary.a, summary.b));
    case "side": return summary.side === "left" ? tx("{0}换到左边", who([summary.id])) : tx("{0}换到右边", who([summary.id]));
    case "shift": return summary.direction === "left" ? tx("整体左移") : summary.direction === "right" ? tx("整体右移")
      : summary.direction === "front" ? tx("整体前移") : tx("整体后移");
    case "directions": return summary.groups.map(directionText).join(tx("，"));
  }
}

function directionText({ toward, ids }: DirectionGroup): string {
  switch (toward) {
    case "front": return tx("{0}往前", who(ids));
    case "back": return tx("{0}往后", who(ids));
    case "left": return tx("{0}往左", who(ids));
    case "right": return tx("{0}往右", who(ids));
    case "sides": return tx("{0}左右换位", who(ids));
  }
}

function castChanges(change: CastChange): string[] {
  return [
    ...(change.entered.length ? [tx("{0}上场", who(change.entered))] : []),
    ...(change.exited.length ? [tx("{0}下场", who(change.exited))] : []),
  ];
}

/** 谁上场、谁下场：「6 号上场」「2 号下场」「6 号上场，2 号下场」；没有返回空字符串。 */
export function castChangeText(change: CastChange): string {
  return castChanges(change).join(tx("，"));
}

/**
 * 编排谱卡片上的那一行：这个队形相对上一个怎么换的，再加上谁上场、谁下场。
 * 只有人上下场、其余人没动时不能是空行（审查 42 建议 4）。
 */
export function transitionLine(prev: ReadonlyArray<FormationDancer> | null, next: ReadonlyArray<FormationDancer>): string {
  return [transitionSummaryText(summarizeTransition(prev, next)), castChangeText(summarizeCastChange(prev, next))]
    .filter((part) => part !== "").join(" · ");
}

/**
 * 同一行话拆开，一句一行写在卡片上：谁往前、谁往后、谁上场。手机上一行只放得下七八个字，
 * 接在一起写要么截断、要么从编号中间折开（「1、」一行、「2、5、6 号」下一行）。
 */
export function transitionLines(prev: ReadonlyArray<FormationDancer> | null, next: ReadonlyArray<FormationDancer>): string[] {
  const summary = summarizeTransition(prev, next);
  const moves = summary.kind === "directions" ? summary.groups.map(directionText) : [transitionSummaryText(summary)];
  return [...moves, ...castChanges(summarizeCastChange(prev, next))].filter((line) => line !== "");
}

/** 站在哪：前排左 / 后排中 / 右侧…… 只有一排（或在中间一排）时不写前后。 */
export function stagePositionText(position: StagePosition): string {
  if (position.row === "front") return position.side === "left" ? tx("前排左") : position.side === "right" ? tx("前排右") : tx("前排中");
  if (position.row === "back") return position.side === "left" ? tx("后排左") : position.side === "right" ? tx("后排右") : tx("后排中");
  return position.side === "left" ? tx("左侧") : position.side === "right" ? tx("右侧") : tx("中间");
}

/** 只看一个人时，这个队形里他怎么走。 */
export function dancerMoveText(move: DancerMove): string {
  switch (move.kind) {
    case "unconfirmed": return tx("这时没认出来");
    case "absent": return tx("未上场");
    case "exit": return tx("下场");
    // 不写「未上场」：读起来像还没出来、等会儿要上（盲审第八轮 2.8）。
    case "gone": return tx("已下场");
    case "enter": return tx("上场：{0}", stagePositionText(move.to));
    case "still": return move.at ? tx("不动 · {0}", stagePositionText(move.at)) : tx("不动");
    case "move": {
      const from = stagePositionText(move.from);
      const to = stagePositionText(move.to);
      // 走了但还在同一块：不写成「前排左 → 前排左」。走得远的说往哪边走，不叫小幅调整（盲审第八轮 4.5）。
      if (move.toward) return move.toward === "left" ? tx("往左走 · {0}", to) : move.toward === "right" ? tx("往右走 · {0}", to)
        : move.toward === "front" ? tx("往前走 · {0}", to) : tx("往后退 · {0}", to);
      return from === to ? tx("小幅调整 · {0}", to) : tx("{0} → {1}", from, to);
    }
  }
}
