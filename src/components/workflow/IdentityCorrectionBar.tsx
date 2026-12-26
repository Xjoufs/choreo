import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";

import { STUDIO_COLORS, STUDIO_RADIUS, STUDIO_SPACE, STUDIO_TOUCH, STUDIO_TYPE } from "../../constants/theme";
import type { SwapSettled } from "../../hooks/useAutoFormationAnalysis";
import type { DancerReferenceImage } from "../../hooks/useDancerReference";
import type { IdentityCorrection } from "../../types/nativePose";
import { useEditor } from "../../state/useEditor";
import { NO_DANCER_NAMES, callDancers, shortDancerName, type DancerNames } from "../../text/dancerNames";
import { formatTime } from "../../utils/formatTime";
import PressableScale from "../motion/PressableScale";
import { cropLayout } from "./AnchorNamingPanel";
import SwapButtons, { type SwapEnd } from "./SwapButtons";
import { describeStandingSwaps, describeSwapsHere, swapPairText, swapRangeText } from "./swapRecordText";
import { standingSwaps } from "../../cv/swapRecords";
import { tx } from "../../i18n/tx";

export interface IdentityCorrectionBarProps {
  expectedPeople: number;
  /** 小图列哪些编号（从小到大）；不给就是 1…expectedPeople。用户「整支舞都去掉」的人不在里面，不再出小图。 */
  roster?: number[];
  /** 这份结果里存着的整支舞的对调（谁、从哪到哪）：重开以后照样写出来，最近的一次还能换回来（盲审第十轮 4.6）。 */
  corrections?: readonly IdentityCorrection[];
  /** 眼下这个队形里「只改这个队形」存着的对调。 */
  swapsHere?: readonly IdentityCorrection[];
  canSwapBackHere?: boolean;
  /** 从 time 起对调 a 号与 b 号，到 endTime（不含；不给 = 到结尾）；返回是否已开始算（结果稍后从 lastSwap 来）。 */
  onSwap: (time: number, a: number, b: number, endTime?: number) => boolean;
  /** 上一次对调算完的结果；每算完一次换一个新对象，改错条等到它换了才说「已对调」。 */
  lastSwap?: SwapSettled | null;
  /** 选好两人时算对调的终点：下一次点名，或其中一人下一次挤到一起；null = 到结尾。不给时一律到结尾。 */
  endFor?: (time: number, a: number, b: number) => { time: number; kind: "naming" | "crowding" } | null;
  /** 选好两人时算从哪一刻换起：停在队形里就是这个队形开始之前，一个队形不会只换一半。不给时就是画面停着的这一刻。 */
  startFor?: (time: number, a: number, b: number) => number;
  /** 没把握的人在哪一刻挤到一起过（写原因用）。 */
  doubtEvents?: Array<{ time: number; dancers: number[] }>;
  /** 把视频跳到某一刻（原因里的时刻可点）。 */
  onSeek?: (time: number) => void;
  /** 撤销上一次对调；返回是否已撤销。 */
  onUndo?: () => boolean;
  canUndo?: boolean;
  /** 点名时每个编号对应的人；有画面时每个编号显示这个人的小图，免得忘了几号是谁。 */
  reference?: DancerReferenceImage | null;
  /** 不能对调时只当对照看，点了不选中；这里写原因。 */
  lockedReason?: string;
  /**
   * 这个值一变（换到别的队形、确认了一个队形），上一件事留下的那句话就收起来。
   * 以前「已撤销上一次修改。」会一直挂到全部确认完（盲审第五轮 1.10 / 4.20）。
   */
  resetKey?: string;
  /** 只在眼下这个队形里对调两人；给了才出现「只改这个队形」。 */
  onSwapInFormation?: (a: number, b: number) => boolean;
  /** 眼下这个队形里认出来的编号：「只改这个队形」缺人时，据此说缺的是几号。 */
  presentHere?: readonly number[];
  /** 眼下这个队形里编号没把握的人：小图标出来，提示用户先看这几个。 */
  doubtful?: number[];
  /** 选中的编号变了（0–2 个）：外面据此在视频和队形图里把这几个人标出来。 */
  onPick?: (ids: number[]) => void;
  /** 平板等宽屏：小图和字放大。手机上 44 点宽的小图搬到平板上太小。 */
  large?: boolean;
  /** 「此处补点名」：在 time 附近补点一次；返回要给用户看的结果（取消时为 null）和编号有没有真的改。不给时不显示按钮。 */
  onAddNaming?: (time: number) => Promise<{ text: string; brief?: string; extra?: string; done: boolean } | null>;
  /** 正在做的事（例如正在按对调重算、补点名后重新认人）；有时代替结果那一行。 */
  busyText?: string | null;
  /**
   * 手机排法：把队形图放在小图左边并排（小图改成两列竖着排），提示和按钮排在这一行下面。
   * 看画面、看人、看站位在一屏里，不用上下翻。不给时是原来的横条。
   */
  beside?: ReactNode;
  /** 并排那一行的高度（队形图的边长）。 */
  besideHeight?: number;
  /** 并排时小图那一栏的宽度，不给就是 BESIDE_PEOPLE_WIDTH。 */
  besidePeopleWidth?: number;
  /** 自己起的名字：小图下面、提示和对调按钮都带上。 */
  names?: DancerNames;
  /**
   * 手机：两个对调按钮由页面画在底部固定的那一条里（以前排在队形图下面，选好两个人时它们正好在底栏后面，
   * 盲审第八轮 1.5）。给了它，这里不画按钮，页面按下去走的还是这里的这几件事。
   */
  dock?: RefObject<SwapHandlers | null>;
  /** 这里正说着的那句话（对调、撤销、补点名的结果）换了：手机上这一行在底栏后面，由页面写在队形图上面。 */
  onSay?: (said: SaidLine | null) => void;
  /**
   * 这句话页面此刻是不是正写在队形图上面。写着时这里就不再写同一句、也不再给同样的「撤销」和「一直改到结尾」：
   * 以前一屏里上下各一份（盲审第九轮 3.29）。上面让给了别的提示（播完停下、视频在空档）时，这里照常写全。
   */
  saidAbove?: (text: string, now: { currentTime: number; isPlaying: boolean }) => boolean;
}

/**
 * canExtend：这句话说的是一次有终点的对调，还可以「一直改到结尾」。
 * canUndo：这句话说的是一次真的改了的事。没改成的话旁边不放「撤销」：那时撤掉的是更早的、改对了的一次。
 * undone：这句话说的是刚撤掉了一次；前面还有能撤的，旁边放「再撤销一次」。
 */
export interface SaidLine { text: string; canExtend: boolean; canUndo: boolean; undone: boolean }

/** 页面替这里画的按钮按下去要做的事。 */
export interface SwapHandlers {
  extend: () => void;
  swap: (from: number, end: SwapEnd) => void;
  swapHere: () => void;
  clear: () => void;
  undo: () => void;
}

/** 并排时小图那一栏至少多宽：两列 44 宽的小图；起了名字时再宽一点，小图旁边写得下两个字。 */
export const BESIDE_PEOPLE_WIDTH = 108;
export const BESIDE_NAMED_WIDTH = 132;

/** 按下去、还在等结果的那次对调。since 是按下时的 lastSwap：它换了对象才算这一次有了结果。 */
interface PendingSwap {
  a: number;
  b: number;
  time: number;
  end: SwapEnd;
  /** 按下去的时候页面停在哪（resetKey）：换了地方以后不再给「一直改到结尾」。 */
  at?: string;
  /** extend：「一直改到结尾」那一下（从上次的终点起再对调一次）。back：把存着的最近一次原样再换一遍，就是换回来。 */
  doing: "swap" | "extend" | "back";
  since: SwapSettled | null;
}

/**
 * 给用户看的一句结果。brief：手机上队形图上面那一行放得下的短句；extra：短句里没说、又该知道的事，写在下面，不重复短句。
 * 以前那一行放的是整句，后半截变成「…」，全文在下面又写一遍（盲审第九轮 3.29）。
 */
interface Outcome { text: string; brief?: string; extra?: string }

/**
 * 对调算完以后给用户看的那句话，和重开以后看到的记录同一种写法。没换成时如实说，不写「已对调」。
 * brief 里的两个人只写编号：手机那一行带上名字就放不下，截掉的正好是换到几秒（盲审第十轮 3.4 / 5.7）。名字小图上和下面的记录里都有。
 */
function describeSwap(swap: PendingSwap, result: SwapSettled, names: DancerNames): Outcome {
  if (!result.applied) return { text: tx("对调没有生效，编号没有变。") };
  const pair = swapPairText(swap.a, swap.b, names);
  const numbers = swapPairText(swap.a, swap.b, NO_DANCER_NAMES);
  const range = swapRangeText(swap.time, swap.end?.time);
  const keptText = result.keptManual > 0 ? tx("手动改过的 {0} 个队形没动，已标待确认。", result.keptManual) : "";
  if (swap.doing === "extend") {
    return {
      text: tx("{0} 的对调已延到结尾，{1} 之后的队形已重算。", pair, formatTime(swap.time)) + keptText,
      brief: tx("{0} 的对调已延到结尾", numbers), extra: keptText.trim(),
    };
  }
  if (swap.doing === "back") {
    if (result.keptManual > 0) return {
      text: tx("{0} 的视频编号已换回，{1}。", pair, range) + keptText,
      brief: tx("{0} 视频编号已换回", numbers), extra: keptText.trim(),
    };
    return { text: tx("{0} 已换回来，{1}。", pair, range) + keptText, brief: tx("{0} 已换回来", numbers), extra: keptText.trim() };
  }
  // 对调统一改逐帧编号（视频上的圆点马上变）并重算这段的队形；手动改过的队形保留并标待确认（主人 2026-11-30）。
  const crowding = swap.end?.kind === "crowding" ? tx("{0} 他俩又挤到一起，后面请另看。", formatTime(swap.end.time)) : "";
  return {
    text: tx("已对调 {0}，{1}。视频编号和这段的队形已更新。", pair, range) + crowding + keptText,
    brief: tx("已对调 {0}，{1}", numbers, range), extra: (crowding + keptText).trim(),
  };
}

const CROP_HEIGHT = 52;
/** 小图下面那行编号的高度，和小图格子上下的留白加边框。 */
const NUMBER_LINE = 16;
const CELL_EDGE = 7;
/** 再挤也不把小图缩到比这更矮：格子（小图 + 留白）仍有 44 点可点。 */
const MIN_CROP_HEIGHT = 37;
/** 起了名字时，小图矮到这样也先把名字写在下面：写在右边只剩两个字宽。 */
const NAMED_CROP_HEIGHT = 42;
/** 编号写在小图右边时：小图最窄多宽、和字之间隔多少、给编号（有名字时连名字）留多宽。 */
const ASIDE_CROP_WIDTH = 28;
const ASIDE_GAP = 3;
const ASIDE_TEXT = { number: 18, name: 40 };

/**
 * 「几号是谁」对照条，兼改错（Beta）：一排小图是点名时每个编号对应的人，放在视频下面对着看。
 * 发现编号从某一刻起串了：把视频停在那里，点两个人，从这一刻起对调。
 * 研究里的错认大多是交叉处互换，一次对调修一段；其中一个编号此刻没有人时，等于把另一个人改成这个编号。
 */
export default function IdentityCorrectionBar({
  expectedPeople, roster, corrections = [], swapsHere = [], canSwapBackHere = true, onSwap, onUndo, canUndo, reference, lockedReason, onSwapInFormation, presentHere, doubtful = [], onPick, large = false, lastSwap = null, onAddNaming, busyText = null,
  endFor, startFor, doubtEvents = [], onSeek, beside, besideHeight, besidePeopleWidth = BESIDE_PEOPLE_WIDTH, names = NO_DANCER_NAMES, resetKey, dock, onSay, saidAbove,
}: IdentityCorrectionBarProps) {
  const stacked = beside != null;
  // 小图排在舞台右边（手机）时，几排小图要正好装进舞台那么高：以前小屏上第三排被裁掉一半，5、6 号要在那一小列里
  // 往下滑才看得到（2026-12-24 盲审第二轮）。装不下标准大小时，编号挪到小图右边，小图几乎不用缩。
  /** 小图列的编号：给了名单按名单，没给就是 1…expectedPeople。 */
  const listed = roster ?? Array.from({ length: expectedPeople }, (_, index) => index + 1);
  const besideRows = Math.ceil(listed.length / 2);
  const besideCell = stacked && besideHeight ? Math.floor((besideHeight - (besideRows - 1) * STUDIO_SPACE.xxs) / besideRows) : null;
  const numberAside = besideCell !== null && besideCell < (names.size > 0 ? NAMED_CROP_HEIGHT : CROP_HEIGHT) + NUMBER_LINE + CELL_EDGE;
  const cropHeight = large ? 76 : besideCell === null ? CROP_HEIGHT
    : Math.max(MIN_CROP_HEIGHT, Math.min(CROP_HEIGHT, besideCell - CELL_EDGE - (numberAside ? 0 : NUMBER_LINE)));
  const cellWidth = Math.floor((besidePeopleWidth - STUDIO_SPACE.xxs) / 2);
  const cropWidth = large ? 64 : !numberAside ? 44 : Math.max(ASIDE_CROP_WIDTH, Math.min(44,
    cellWidth - CELL_EDGE - ASIDE_GAP - (names.size > 0 ? ASIDE_TEXT.name : ASIDE_TEXT.number)));
  const { state: editor } = useEditor();
  const [first, setFirst] = useState<number | null>(null);
  const [second, setSecond] = useState<number | null>(null);
  const [message, setMessage] = useState<(Outcome & { changed?: boolean; undone?: boolean }) | null>(null);
  // 对调是后台算的：按下去只记下这一次，等 lastSwap 换了对象再说结果（独立复查 2026-12-23：
  // 以前按下去就写「已对调」，没换成时也这么写，手动改过的队形数也总是 0）。
  const [pending, setPending] = useState<PendingSwap | null>(null);
  const settled = pending && lastSwap && lastSwap !== pending.since ? lastSwap : null;
  // 换到别的队形、确认了一个队形：上一件事的话收起来，「一直改到结尾」跟着收（盲审第八轮 1.4：它一直跟到队形 6，
  // 点下去从 0:19 改起，把刚确认的三个队形都换了）。还在算的那一次留着，它的结果还没说过。
  useEffect(() => {
    setMessage(null);
    if (settled) setPending(null);
  }, [resetKey]);
  const swapMessage = pending && settled ? describeSwap(pending, settled, names) : null;
  // 上一次有终点的对调：可以「一直改到结尾」（= 从终点起再对调一次，撤销时先撤延长）。
  const extendable = pending && settled?.applied && pending.end && pending.doing === "swap" && pending.at === resetKey
    ? { a: pending.a, b: pending.b, end: pending.end.time } : null;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  useEffect(() => {
    onPickRef.current?.([first, second].filter((id): id is number => id !== null));
  }, [first, second]);
  const outcome: Outcome | null = busyText ? null : swapMessage ?? message;
  /** 手机上由页面写在队形图上面，那里只有一行：给短句。 */
  const said = outcome ? (dock && outcome.brief) || outcome.text : null;
  /** 这句话说的那件事真的改了编号。 */
  const saidChanged = swapMessage ? settled?.applied === true : message?.changed === true;
  /** 这句话说的是刚撤掉了一次：前面还有能撤的，就在旁边接着撤。 */
  const undone = !swapMessage && message?.undone === true;
  const onSayRef = useRef(onSay);
  onSayRef.current = onSay;
  const canExtend = extendable !== null;
  useEffect(() => { onSayRef.current?.(said ? { text: said, canExtend, canUndo: saidChanged, undone } : null); }, [said, canExtend, saidChanged, undone]);
  const time = Math.max(0, editor.currentTime);
  const ready = !lockedReason && first !== null && second !== null && first !== second;
  const choose = (id: number) => {
    if (lockedReason) { setMessage({ text: lockedReason }); return; }
    setMessage(null);
    // 上一次对调还没算完就接着选人：结果照样要说，等它到了再让下一次点选清掉。
    if (settled) setPending(null);
    // 取消的是先选的那个：后选的补上来，仍然是「选了一个人」。
    if (first === id) { setFirst(second); setSecond(null); return; }
    if (second === id) { setSecond(null); return; }
    if (first === null) setFirst(id);
    else setSecond(id);
  };
  const swap = (from: number, end: SwapEnd) => {
    if (lockedReason || first === null || second === null || first === second) return;
    if (!onSwap(from, first, second, end?.time)) {
      setPending(null);
      setMessage({ text: tx("没有可对调的识别结果。") });
      return;
    }
    setMessage(null);
    setPending({ a: first, b: second, time: from, end, at: resetKey, doing: "swap", since: lastSwap });
    setFirst(null);
    setSecond(null);
  };
  const extend = () => {
    if (!extendable) return;
    if (!onSwap(extendable.end, extendable.a, extendable.b)) {
      setPending(null);
      setMessage({ text: tx("没有可对调的识别结果。") });
      return;
    }
    setMessage(null);
    setPending({ a: extendable.a, b: extendable.b, time: extendable.end, end: null, at: resetKey, doing: "extend", since: lastSwap });
  };
  /** 存着的最近一次对调换回来：同一段、同两个人再换一次。撤销只在这次打开里有，过一天才发现换错了就靠它（盲审第十轮 4.6）。 */
  const swapBack = ({ a, b, time: from, endTime }: IdentityCorrection) => {
    if (!onSwap(from, a, b, endTime)) return;
    setMessage(null);
    setPending({ a, b, time: from, end: endTime === undefined ? null : { time: endTime, kind: "naming" }, at: resetKey, doing: "back", since: lastSwap });
  };
  const swapBackHere = ({ a, b }: IdentityCorrection) => {
    if (!onSwapInFormation?.(a, b)) return;
    setPending(null);
    setMessage({ text: tx("{0} 在这个队形里已换回来。", swapPairText(a, b, names)), brief: tx("{0} 在这个队形里已换回来。", swapPairText(a, b, NO_DANCER_NAMES)), changed: true });
  };
  const swapHere = () => {
    if (lockedReason || !onSwapInFormation || first === null || second === null || first === second) return;
    setPending(null);
    // 以前没换成一律说「这个队形里没有这两个人」：多半只缺一个，看不出是几号。
    const missing = presentHere ? [first, second].filter((id) => !presentHere.includes(id)) : [];
    if (missing.length > 0) { setMessage({ text: tx("这个队形里没有 {0}，不能只在这里对调。", callDancers(missing, names)) }); return; }
    const done = onSwapInFormation(first, second);
    setMessage(done ? { text: tx("已在这个队形里对调 {0}，其余队形不变。", swapPairText(first, second, names)), changed: true } : { text: tx("没有可对调的识别结果。") });
    if (done) { setFirst(null); setSecond(null); }
  };
  const undo = () => {
    if (!onUndo) return;
    setPending(null);
    const done = onUndo();
    setMessage({ text: done ? tx("已撤销上一次修改。") : tx("这次修改之后结果又变过，不能撤销了。"), undone: done });
  };
  if (dock) dock.current = { swap, extend, swapHere, clear: () => { setFirst(null); setSecond(null); setMessage(null); }, undo };
  // 没选人时右边是「此处补点名」，提示挪到小图上方一行；选了人进入对调（两者互斥，设计稿 R-2）。
  const canAdd = Boolean(onAddNaming) && !lockedReason;
  const addNaming = async () => {
    if (!onAddNaming) return;
    setMessage(null);
    setPending(null);
    const result = await onAddNaming(time);
    if (result) setMessage({ text: result.text, brief: result.brief, extra: result.extra, changed: result.done });
  };
  // 没把握的人挤到一起过：原因写成看得见的事，时刻可点（最多写两组）。
  const crowdHint = !lockedReason && doubtful.length > 0 && doubtEvents.length > 0
    ? doubtEvents.slice(-2) : null;
  /** 一个人都没选时的提示。 */
  const idleHint = doubtful.length > 0 ? (canAdd ? tx("{0}没把握：点两人对调，或补点名", callDancers(doubtful, names)) : tx("{0}编号没把握，看一眼；不对就点两个人对调", callDancers(doubtful, names)))
    : canAdd ? tx("编号不对？停在出错处，点两人对调或补点名") : tx("编号串了？停在出错处，点两个人对调");
  const pickedHint = first === null ? null : second === null ? tx("{0}和谁对调？再点一个人", callDancers([first], names))
    : tx("已选 {0}和 {1}：点右边对调，再点一下头像取消", callDancers([first], names), callDancers([second], names));
  const hint = lockedReason ? tx("点名时的每个人") : pickedHint ?? (crowdHint ? tx("先点两个人") : idleHint);
  const idleLine = crowdHint ? (
    <Text style={styles.message}>
      {crowdHint.map((event, index) => (
        <Text key={event.time}>
          {index > 0 ? tx("、") : ""}{tx("{0}在 ", callDancers(event.dancers, names))}
          <Text accessibilityRole="link" accessibilityLabel={tx("跳到 {0}", formatTime(event.time + 0.5))}
            onPress={onSeek ? () => onSeek(event.time + 0.5) : undefined} style={styles.timeLink}>{formatTime(event.time)}</Text>
        </Text>
      ))}
      {canAdd ? tx(" 挤到一起过，之后编号可能串了：看一眼，不对就点两人对调或补点名")
        : tx(" 挤到一起过，之后编号可能串了：看一眼，不对就点两人对调")}
      {/* 没把握、但没有挤到一起记录的人补在后面（审查建议 9）。 */}
      {(() => {
        const named = new Set(crowdHint.flatMap((event) => event.dancers));
        const others = doubtful.filter((id) => !named.has(id));
        return others.length > 0 ? tx("；{0}也没把握", callDancers(others, names)) : null;
      })()}
    </Text>
  ) : canAdd ? <Text style={styles.message}>{idleHint}</Text> : null;
  // 小图上面的这一行一直占着：选了人只换字。以前选第一个人它就没了，整排小图往上跳 20 点，手指下面换了一个人
  //（盲审第九轮 4.12）。没选人时的话可能有两三行，留着它（看不见、点不到、不念）撑高度，新的话盖在上面。
  // 手机上选人时的话写在队形图上面，这里只留地方。
  const hintLine = idleLine ? (
    <View testID="identity-hint" style={stacked && styles.strip}>
      <View style={[styles.hintLine, pickedHint !== null && styles.hintHeld]} pointerEvents={pickedHint !== null ? "none" : "auto"} aria-hidden={pickedHint !== null}
        accessibilityElementsHidden={pickedHint !== null} importantForAccessibility={pickedHint !== null ? "no-hide-descendants" : "auto"}>{idleLine}</View>
      {pickedHint !== null && !stacked ? <Text testID="identity-picked-hint" accessibilityLiveRegion="polite" style={[styles.message, styles.hintOver]}>{pickedHint}</Text> : null}
    </View>
  ) : null;
  const people = (
  <View accessibilityRole="radiogroup" style={stacked ? styles.peopleGrid : styles.people}>
    {listed.map((id) => {
      const selected = first === id || second === id;
      const doubt = doubtful.includes(id);
      const uri = reference?.imageUris[id - 1] ?? null;
      const box = uri ? reference?.dancerBoxes[id - 1] ?? null : null;
      const layout = box && reference ? cropLayout(box, reference.imageSize, cropHeight) : null;
      const name = shortDancerName(id, names);
      const number = `${id}${doubt ? "?" : ""}`;
      return (
        <PressableScale key={id} accessibilityRole="button"
          accessibilityLabel={tx("选择 {0} 号{1}", id, (name ? ` ${names.get(id)}` : "") + (doubt ? tx("（编号没把握）") : ""))}
          accessibilityState={{ selected }} onPress={() => choose(id)}
          style={[styles.person, stacked ? { width: cellWidth } : styles.personInRow, numberAside && styles.personAside, doubt && styles.personDoubt, selected && styles.personSelected]}>
          {layout && uri ? (
            <View style={[styles.crop, { height: cropHeight, width: Math.min(layout.cropWidth, cropWidth) }]}>
              <Image source={{ uri }} resizeMode="stretch" style={{
                position: "absolute", width: layout.imageWidth, height: layout.imageHeight,
                left: layout.left - (layout.cropWidth - Math.min(layout.cropWidth, cropWidth)) / 2, top: layout.top,
              }} />
            </View>
          ) : null}
          {/* 放不下时截的是名字：编号要和圆点、视频上的牌子对得上。 */}
          {numberAside && name ? (
            <View style={styles.asideText}>
              <Text allowFontScaling={false} style={styles.number}>{number}</Text>
              <Text allowFontScaling={false} numberOfLines={1} style={styles.name}>{name}</Text>
            </View>
          ) : (
            <Text allowFontScaling={false} numberOfLines={1} style={[styles.number, large && styles.textLarge, !layout && styles.numberOnly]}>
              {number}{name ? <Text style={styles.name}> {name}</Text> : null}
            </Text>
          )}
        </PressableScale>
      );
    })}
  </View>
  );
  const buttons = ready ? (dock ? null : (
    <SwapButtons a={first!} b={second!} names={names} startFor={startFor} endFor={endFor} onSwap={swap} onSwapHere={onSwapInFormation ? swapHere : undefined}
      column={!stacked} large={large} />
  )) : canAdd && first === null ? (
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("此处补点名")} onPress={() => { void addNaming(); }}
      style={styles.button}>
      <Text style={[styles.buttonText, large && styles.textLarge]}>{tx("此处补点名")}</Text>
    </PressableScale>
  ) : pickedHint !== null && (hintLine || dock) ? <View style={styles.buttonPlace} /> : (
    <PressableScale accessibilityRole="button" accessibilityLabel={tx("从这里起对调两个编号")} disabled style={[styles.button, styles.buttonIdle]}>
      <Text style={[styles.hintText, large && styles.textLarge]}>{hint}</Text>
    </PressableScale>
  );
  /** 队形图上面正写着这句话。 */
  const above = said !== null && saidAbove?.(said, editor) === true;
  // 在算什么，手机上底部那一条已经写着。
  const footText = busyText ? (dock ? "" : busyText)
    : above ? outcome?.extra ?? "" : outcome?.text ?? "";
  const offerExtend = canExtend && !busyText && !above;
  // 上面那句旁边已经有「撤销 / 再撤销一次」时，这里不再给第二个。
  const offerUndo = Boolean(canUndo && onUndo) && !(above && (saidChanged || undone));
  // 没有刚做完的事要说时，写存着的对调：重开以后、换到别的队形以后也看得出换过谁、哪一段。
  const [whole, here] = busyText || outcome ? [[], []] : [standingSwaps(corrections), standingSwaps(swapsHere)];
  // 这次打开里还能撤销的走「撤销」，不能了才给「换回来」；几次里只换得回最近的一次（最后一行），更早的后面可能又换过。
  const canSwapBack = !lockedReason && !(canUndo && onUndo);
  const records = ([[describeStandingSwaps(whole, names), whole, swapBack], [describeSwapsHere(here, names), here, swapBackHere]] as const)
    .flatMap(([lines, standing, back]) => lines.map((text, index) => {
      const latest = canSwapBack && index === lines.length - 1 ? standing[standing.length - 1] : undefined;
      if (latest && back === swapBackHere && !canSwapBackHere) {
        return { text: text + tx("。对调的时段和现在的队形不一致，请对照视频核对。") };
      }
      return { text, swapAgain: latest && { label: tx("把 {0} 换回来", swapPairText(latest.a, latest.b, names)), press: () => back(latest) } };
    }));
  return (
    <View style={styles.card}>
      {stacked ? (
        <>
          <View style={[styles.besideRow, besideHeight ? { height: besideHeight } : null]}>
            <View style={styles.besideMain}>{beside}</View>
            <ScrollView showsVerticalScrollIndicator={false} style={[styles.besidePeople, { width: besidePeopleWidth }]}>{people}</ScrollView>
          </View>
          <View style={[styles.row, styles.rowHeld]}>
            {hintLine ?? <View style={styles.strip} />}
            {buttons}
          </View>
        </>
      ) : (
        <>
          {hintLine}
          <View style={styles.row}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.peopleStrip}
              contentContainerStyle={styles.people}>
              {people}
            </ScrollView>
            {buttons}
          </View>
        </>
      )}
      {ready ? (
        // 事先说清两个按钮的区别：以前只写「对调 2↔4」，点完后面的队形整批重算，用户以为出错了。
        <Text style={styles.message}>
          {tx("「只改这个队形」只动眼前这个；「对调」改这段视频编号并重算这段队形（手动改过的保留、标待确认）。都能撤销。")}
        </Text>
      ) : null}
      {records.map(({ text, swapAgain }) => (
        <View key={text} style={styles.footer}>
          <Text testID="swap-record" style={styles.message}>{text}</Text>
          {swapAgain ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={swapAgain.label} onPress={swapAgain.press}
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }} style={styles.undo}>
              <Text style={styles.undoText}>{tx("换回来")}</Text>
            </PressableScale>
          ) : null}
        </View>
      ))}
      {footText || offerExtend || offerUndo ? (
        <View style={styles.footer}>
          <Text accessibilityLiveRegion={dock ? "none" : "polite"} style={styles.message}>{footText}</Text>
          {offerExtend ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("后面也错？一直改到结尾")} onPress={extend}
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }} style={styles.undo}>
              <Text style={styles.undoText}>{tx("后面也错？一直改到结尾")}</Text>
            </PressableScale>
          ) : null}
          {offerUndo ? (
            <PressableScale accessibilityRole="button" accessibilityLabel={tx("撤销上一次对调或补点名")}
              onPress={undo}
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }} style={styles.undo}>
              {/* 旁边那句说的是没改成的事，或者旁边没有话：写明撤的是上一次改的，不留一个不知道撤什么的「撤销」（盲审第九轮 4.2）。 */}
              <Text style={styles.undoText}>{undone ? tx("再撤销一次") : said && saidChanged && !above ? tx("撤销") : tx("撤销上一次修改")}</Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: STUDIO_SPACE.xxs },
  timeLink: { color: STUDIO_COLORS.accent, textDecorationLine: "underline", fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "stretch", gap: STUDIO_SPACE.xs },
  // 手机：选了人以后右边的按钮收起来，这一行照旧这么高，下面的东西不往上缩。
  rowHeld: { minHeight: STUDIO_TOUCH.min },
  strip: { flex: 1 },
  // 靠上对齐：没有小图、只有编号时，右边两个对调按钮比它高，也不把它往下推。
  peopleStrip: { flex: 1, alignSelf: "flex-start" },
  hintLine: { flexDirection: "row" },
  hintHeld: { opacity: 0 },
  hintOver: { position: "absolute", top: 0, left: 0, right: 0 },
  buttonPlace: { width: 116 },
  people: { flexDirection: "row", alignItems: "flex-end", gap: STUDIO_SPACE.xxs },
  person: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "flex-end",
    padding: 2,
    borderWidth: 1.5,
    borderColor: "transparent",
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.raised,
  },
  /** 横着一排时：格子跟着名字变宽，太长的名字截短。 */
  personInRow: { maxWidth: 96 },
  personAside: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: ASIDE_GAP },
  asideText: { flexShrink: 1, minWidth: 0 },
  personDoubt: { borderColor: STUDIO_COLORS.warning },
  personSelected: { borderColor: STUDIO_COLORS.accent, backgroundColor: STUDIO_COLORS.accentSoft },
  crop: { height: CROP_HEIGHT, overflow: "hidden", borderRadius: 8, backgroundColor: STUDIO_COLORS.background },
  textLarge: { fontSize: 14, lineHeight: 19 },
  number: { color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 16, fontWeight: "800" },
  numberOnly: { fontSize: 15, lineHeight: 36 },
  name: { color: STUDIO_COLORS.text, fontSize: 12, lineHeight: 16, fontWeight: "600" },
  button: {
    width: 116,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: STUDIO_SPACE.xs,
    borderRadius: STUDIO_RADIUS.control,
    backgroundColor: STUDIO_COLORS.accentFill,
  },
  buttonIdle: { backgroundColor: "transparent" },
  besideRow: { flexDirection: "row", alignItems: "stretch", gap: STUDIO_SPACE.xs },
  besideMain: { flex: 1, minWidth: 0 },
  besidePeople: { flexGrow: 0 },
  peopleGrid: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: STUDIO_SPACE.xxs },
  buttonText: { color: STUDIO_COLORS.onAccent, fontSize: 13, lineHeight: 17, fontWeight: "800", textAlign: "center" },
  hintText: { color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16, textAlign: "center" },
  footer: { flexDirection: "row", alignItems: "center", gap: STUDIO_SPACE.xs },
  message: { flex: 1, color: STUDIO_COLORS.muted, fontSize: STUDIO_TYPE.caption, lineHeight: 16 },
  undo: { minHeight: STUDIO_TOUCH.min, justifyContent: "center", paddingHorizontal: STUDIO_SPACE.xs },
  undoText: { color: STUDIO_COLORS.accent, fontSize: 12, fontWeight: "700" },
});
