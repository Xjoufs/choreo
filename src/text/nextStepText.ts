/** 「只看一个人」站定时，舞台上写的那句「接下来」（nextStep.ts 的 NextStep 写成字）。写在圆圈旁边，越短越好。 */
import type { NextStep } from "../cv/nextStep";
import { tx } from "../i18n/tx";
import { formatTime } from "../utils/formatTime";

export function nextStepText(step: NextStep, dancerName: string): string {
  switch (step.kind) {
    case "move": return tx("{0} 走", formatTime(step.at));
    case "stay": return step.until === null ? tx("后面都不动了") : tx("先不动，{0} 走", formatTime(step.until));
    case "exit": return tx("{0} 下场", formatTime(step.at));
    // 他这时不在台上，舞台上没有「只看 X 号」那块牌子：把是谁写出来。
    case "enter": return tx("{0} 号 {1} 上场", dancerName, formatTime(step.at));
    case "last": return tx("最后一个队形");
  }
}
