/** 「只看一个人」站定时，舞台上写的那句「接下来」（nextStep.ts 的 NextStep 写成字）。写在圆圈旁边，越短越好。 */
import type { NextStep } from "../cv/nextStep";
import { tx } from "../i18n/tx";
import { formatTenths, formatTime } from "../utils/formatTime";

/**
 * 写到零点几秒：六个人前后差几百毫秒起步，按整秒写就全是「0:12 走」，照着教会一起出发（盲审第十轮 3.4）。
 * 没量到他自己几点动的写「约」、只到整秒：写成「0:12.2」会以为他比量到 0:12.4 的人先走。
 * 不写「第几个走」：真实录像里相邻两人起步常常差不到 0.1 秒，每次换位又总有人没量到，排出来的名次站不住。
 */
const clock = (at: number, guess = false) => (guess ? tx("约 {0}", formatTime(Math.round(at))) : formatTenths(at));

/** who：舞台上怎么叫他（「大伟」「4 号」）。 */
export function nextStepText(step: NextStep, who: string): string {
  switch (step.kind) {
    case "move": return tx("{0} 走", clock(step.at, step.guess));
    case "stay": return step.until === null ? tx("后面都不动了") : tx("先不动，{0} 走", clock(step.until, step.guess));
    case "exit": return tx("{0} 下场", clock(step.at, step.guess));
    // 他这时不在台上，牌子写在他要站的空位上：把是谁写出来。
    case "enter": return tx("{0} {1} 上场", who, clock(step.at, step.guess));
    case "last": return tx("最后一个队形");
  }
}
