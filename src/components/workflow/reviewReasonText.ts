/**
 * 队形为什么待确认（设计稿 R-01、R-02）：复核页在队形标题下方显示一行。
 * 多条原因时编号改过最优先（人号错了比站位略偏更要紧），其次被挡、蹲下，再其次形状待确认（自由队形「按原样显示」的说明），
 * 再其次认人没把握（identity，审查第 2 轮 S7、S8：原来这类待确认没有原因行），最后是合并进来的相邻几段里被挡 / 蹲下过（nearby，
 * 收尾 F4）。只显示一条；确认后原因清空，不再显示。
 * 收尾 F4：identity 原来排在形状前面，自由队形同时带 shape 和 identity 时「按原样显示」那一行被换掉了（phone-1 146.5–153.8、
 * phone-5 144.6–155.53、phone-6 144.02–157.03）；改成形状在前，原来有原因行的队形，显示的那一行和第 2 轮以前一样。
 */
import type { FormationReviewReason } from "../../types/formation";
import { NO_DANCER_NAMES, callDancers, type DancerNames } from "../../text/dancerNames";
import { tx, txList } from "../../i18n/tx";

/** 句子说的是谁：「4 号」「1、6 号」，起了名字的「大伟（4 号）」。超过两个人不点名（null）。 */
function whoText(ids: number[], names: DancerNames): string | null {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.length > 2) return null;
  return callDancers(sorted, names, (items) => items.length === 2 ? tx("{0}、{1}", items[0], items[1]) : txList(items));
}

/**
 * describeReviewReason 那句话说的是「站位没把握」时，句子指的是哪几位（被挡住、明显变矮）。
 * 检查页在队形图上给这些人画上和「前后位置没把握」同一个橙色虚线圈：以前句子点了「1、6 号」，图上只有 1 号有圈
 *（圈只看舞者自己的 depthUncertain），用户对不上（2026-12-24 盲审第三轮 1.20）。
 * 选哪一条原因和 describeReviewReason 一致：编号改过排最前，那时句子说的是编号，不画圈。
 */
export function positionDoubtDancerIds(reasons: FormationReviewReason[] | undefined): number[] {
  if (!reasons || reasons.length === 0) return [];
  if (reasons.some((reason) => reason.kind === "renumbered")) return [];
  const occluded = reasons.find((reason) => reason.kind === "occluded" && reason.dancerIds.length > 0);
  if (occluded) {
    const wholeIds = occluded.wholeDancerIds ?? (occluded.whole ? occluded.dancerIds : []);
    return [...new Set(wholeIds.length > 0 ? wholeIds : occluded.dancerIds)];
  }
  const posture = reasons.find((reason) => reason.kind === "posture" && reason.dancerIds.length > 0);
  return posture ? [...new Set(posture.dancerIds)] : [];
}

/**
 * 队形不在待确认里、图上却有橙色虚线圈时的那一行：说清圈是什么、要改怎么改。
 * 主人 2026-12-25 11:21 定：点过「正确」的队形圈全部去掉（规则在 reducer 里）。所以现在只有一种队形会走到这里：
 * 从来没有待确认过（没有「正确」可点）、识别却对某个人的前后位置没把握的。这种队形旁边原来只有一句图例，不说为什么、也不说怎么办
 *（这一行最早是为「确认之后 6 号的圈没了、1 号的还在」加的，盲审第六轮 1.3 / 4.11；那种情形现在不会出现了）。
 * 旧作品里以前点过「正确」的队形也会走到这里：存档分不出「点过正确」和「本来就不用确认」，打开时不补。
 */
export function describeLastingRing(dancers: ReadonlyArray<{ id: number; depthUncertain?: boolean; unidentified?: boolean }>, names: DancerNames = NO_DANCER_NAMES): string | null {
  const ids = dancers.filter((dancer) => dancer.depthUncertain && !dancer.unidentified).map((dancer) => dancer.id);
  if (ids.length === 0) return null;
  const who = whoText(ids, names);
  return who
    ? tx("{0}离镜头的远近没认准，站位可能偏前或偏后。要改就点「编辑」把人拖到位，圈会去掉。", who)
    : tx("带圈的几位离镜头的远近没认准，站位可能偏前或偏后。要改就点「编辑」把人拖到位，圈会去掉。");
}

/** 原因里的 `wholeDancerIds` 是整段找不到没被挡时刻、站位只能用原始检测估计的人（审查 C-12，后端标记）。 */
export function describeReviewReason(reasons: FormationReviewReason[] | undefined, names: DancerNames = NO_DANCER_NAMES): string | null {
  if (!reasons || reasons.length === 0) return null;
  const renumbered = reasons.find((reason) => reason.kind === "renumbered");
  if (renumbered) {
    const who = whoText(renumbered.dancerIds, names);
    if (renumbered.updated) {
      return who
        ? tx("{0}的编号改过，队形已经跟着换了，请核对一下。", who)
        : tx("编号重新认过，队形已经跟着换了，请核对各人编号。");
    }
    return who
      ? tx("编号改过，这个手动改的队形没有自动更新，请核对 {0}。", who)
      : tx("编号重新认过，这个手动改的队形没有自动更新，请核对各人编号。");
  }
  const occluded = reasons.find((reason) => reason.kind === "occluded" && reason.dancerIds.length > 0);
  if (occluded) {
    // 有人整段都被挡（whole）时绝不说"按相邻时刻补的"（审查 D-02）：只说整段被挡的那几位。
    const wholeIds = occluded.wholeDancerIds ?? (occluded.whole ? occluded.dancerIds : []);
    const whole = occluded.whole === true || wholeIds.length > 0;
    const who = whoText(whole && wholeIds.length > 0 ? wholeIds : occluded.dancerIds, names);
    if (!who) return tx("多名舞者当时被挡住了，站位可能不准，请核对一下。");
    return whole
      ? tx("{0}一直被挡住，站位可能不准，请核对一下。", who)
      : tx("{0}当时被挡住了，位置是按相邻时刻补的，请核对一下。", who);
  }
  // posture 量到的只是「这个人这一刻的身高估计不到他自己前后 5 秒里最高那一档的 0.75」（groupLayout.crouchedDancers），
  // 蹲下、刚退到后排（离镜头远了）、被挡住一部分都会这样，原因里也没记是哪一种。原来写「当时在蹲下或弯腰」，
  // 人只是站到后排时用户对着视频找不到蹲下的人（盲测第 2 轮 2.2）：只说量到的事，可能的原因放在括号里。
  const posture = reasons.find((reason) => reason.kind === "posture" && reason.dancerIds.length > 0);
  if (posture) {
    const who = whoText(posture.dancerIds, names);
    return who
      ? tx("{0}当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。", who)
      : tx("多名舞者当时在画面里明显变矮（可能是蹲下、退到后面或被挡住一部分），站位可能偏，请核对一下。");
  }
  // 最像的标准队形也不够像：没有整理，按识别到的原样显示（设计稿第四节）。排在认人没把握前面（收尾 F4）。
  if (reasons.some((reason) => reason.kind === "shape")) return tx("站位不太像常见队形，按原样显示，请核对一下。");
  // 认人没把握：没认出来、靠旧位置顶上，或者编号是排除法补的、挤成一团后推断的。
  const identity = reasons.find((reason) => reason.kind === "identity" && reason.dancerIds.length > 0);
  if (identity) {
    const who = whoText(identity.dancerIds, names);
    return who
      ? tx("{0}当时没认准，编号或站位是推断的，请核对一下。", who)
      : tx("多名舞者当时没认准，编号或站位是推断的，请核对一下。");
  }
  // 合并进来的相邻几段里被挡 / 蹲下过，显示的这一刻没问题（收尾 F4）：不说「当时」，免得和显示的站位对不上。
  // 「蹲下过」和上面 posture 是同一个量法，同样只说量到的事（盲测第 2 轮 2.2）。
  const nearby = reasons.find((reason) => reason.kind === "nearby" && reason.dancerIds.length > 0);
  if (nearby) {
    const who = whoText(nearby.dancerIds, names);
    return who
      ? tx("{0}在前后几秒里被挡住或在画面里明显变矮过，这里显示的是看得清的那一刻，请核对一下。", who)
      : tx("多名舞者在前后几秒里被挡住或在画面里明显变矮过，这里显示的是看得清的那一刻，请核对一下。");
  }
  return null;
}
