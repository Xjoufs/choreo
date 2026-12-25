/**
 * 「加一个队形」放在哪、叫什么、带谁的站位：只在这里定一次。
 * 编辑器的「添加队形」和检查页的「加队形」都走它；以前各写一份，检查页那份不认识没有视频的项目，
 * 手工项目加第二个队形时被拦在「请先把视频拖到别的时刻」（2026-12-23 盲审）。
 */
import type { Formation } from "../types/formation";
import { formatTime, roundToHundredths } from "./formatTime";

/** 两个队形在时间上至少隔这么久；更近就算同一个时刻（reducer 也按它拒收）。 */
export const FORMATION_MIN_GAP = 0.5;
/** 接在一个队形后面时，新队形默认比它晚这么多秒开始：常见速度下约一个八拍，时间轴上看得出先后。 */
const APPEND_AFTER_SECONDS = 4;
/** 前一个队形的结束时间是定好的：新队形在它结束之后留这么多秒走位再开始（和上面隔 4 秒时拿一半走位是同一个数）。 */
const MOVE_AFTER_HOLD_SECONDS = 2;
/** 挤在两个队形中间时，走过来、站定、走开各自至少这么长（秒）；连这都放不下就不往中间塞。 */
const SQUEEZED_PART_SECONDS = 1;
/**
 * 前一个队形的起止是定好的、中间又放不下时，从它的结尾借时间：最少留给它原来的一半，也不少于 1 秒。
 * 以前这时直接拒绝，要人自己把视频拖进两个队形之间那条很窄的空档（盲审第九轮 3.3）。
 */
const KEPT_WHEN_SHORTENED = 0.5;
/** 视频停在离末尾这么近以内就算放完了（播放器停下的时刻常比标称长度早一点；一起播放页判「播到头」用的也是这个数）。 */
const VIDEO_END_SLACK_SECONDS = 0.2;

/**
 * 一个队形占着哪一段时间：就是 buildFormationTimeline 的结果（这里只写出用到的几项，本层不引用算法层）。
 * estimated：这一段只是按前后队形推算的（手工队形没定过起止），别的队形挤过来它会让。
 */
interface FormationSpan { formationId: string; start: number; end: number; estimated: boolean }

/** 一个新队形排在哪一刻；shorten：前一个队形要跟着改成从几秒到几秒，让出走过来的时间。 */
interface Placement { at: number; shorten?: { formationId: string; start: number; end: number } }

type AddFormationPlan =
  /**
   * insert：按时间排进去（INSERT_FORMATION）；append：接在末尾（ADD_FORMATION）。
   * shorten：前一个队形的结束要提前，给走过来的人让出时间，和加队形是同一步（INSERT_FORMATION 的 shorten）。
   */
  | { kind: "add"; placement: "insert" | "append"; formation: Formation; shorten?: Placement["shorten"] }
  /**
   * 加不了，这一刻是 clash 的。两种：
   * - within（那一段的起止）：视频是人特意拖到它站着的那段时间里的，要在这里另加一个，得先把它的起止改开；
   * - noRoom：想接在它后面，可它和 next 之间放不下（走过来、站住、走开至少要 3 秒，连它的结尾能让出来的一起算也不够）。
   */
  | { kind: "clash"; time: number; clash: Formation; within: { start: number; end: number } }
  | { kind: "clash"; time: number; clash: Formation; noRoom: { next: Formation } }
  /** 视频此刻不是一个能用的时刻（不是数，或比 0 小）。 */
  | { kind: "out-of-range" };

/**
 * 对着视频加的队形叫什么：「新队形 0:47」，带形状时接在后面（「新队形 0:47 · 一排」）。
 * 时刻按整秒写，和各页写时间的办法一样（盲审第六轮 3.14：原来写到百分之一秒，「新队形 0:47.87」）；精确的时刻在时间框里。
 * 编辑页的「添加」和检查页的「存此刻」都用它。
 */
export function addedFormationName(time: number, shape?: string): string {
  return `新队形 ${formatTime(time)}${shape ? ` · ${shape}` : ""}`;
}

/** 对着视频加的队形的自动名：1 = 加进来的时刻（2026-12-25 以前写到百分之一秒），2 = 形状（有的话）。人起的「新队形 副歌」不算。 */
export const ADDED_FORMATION_NAME = /^新队形 (\d+:\d{2}(?:\.\d+)?)(?: · (.+))?$/;

/** 改了一个队形的时间以后它叫什么：自动名里的时刻跟着走（盲审第七轮：排到 0:20 了还叫「新队形 0:49」）；人起的名字不动。 */
export function nameAfterRetiming(name: string, time: number): string {
  return name.replace(/^新队形 \d+:\d{2}(?= |$)/, addedFormationName(time));
}

/** 有没有能对着看的视频（mock 检测用的假地址不算）。 */
export function hasWatchableVideo(videoUri: string | null | undefined): boolean {
  return Boolean(videoUri && !videoUri.startsWith("mock://"));
}

export function planAddedFormation(input: {
  formations: readonly Formation[];
  videoUri?: string | null;
  /** 视频现在停在哪（秒）；没有视频时不用。 */
  videoTime: number;
  videoDuration?: number | null;
  /**
   * 现在每个队形各占哪一段时间（buildFormationTimeline 的结果）。一个队形是从几秒到几秒的一段（主人 2026-12-25），
   * 新队形不能落进别人已经定好的那一段里：那样会把人家的结束时间悄悄改短（盲审第六轮 2.3）。
   */
  ranges: ReadonlyArray<FormationSpan>;
  /**
   * 站位从哪个队形复制（页面上正开着的那个）；不给就用时间上离新队形最近的那个。
   * 没有视频的作品里，新队形也接在它后面：以前永远排到最后，想在两个队形之间补一个没有办法（盲审第八轮 4.1）。
   */
  copyFrom?: Formation;
  formationId: string;
}): AddFormationPlan {
  const { formations, formationId } = input;
  const duration = Number.isFinite(input.videoDuration) && input.videoDuration! > 0 ? input.videoDuration! : null;
  const tenth = (value: number) => Math.round(value * 10) / 10;
  const build = (name: string, videoTime: number): Formation => {
    const source = input.copyFrom ?? nearestInTime(formations, videoTime);
    return {
      formationId, name, videoTime,
      dancers: (source?.dancers ?? []).map((dancer) => ({ ...dancer })),
      isAIGenerated: false, isManuallyEdited: true,
    };
  };
  // 接在最后一个队形后面的时刻。末尾队形定过结束时间的，从它结束之后留出走位的时间再开始，不落进它里面。
  // 不拿视频长度拦：队形可以排到视频结束之后，视频放完以后只播队形（主人 2026-12-25，盲审第六轮 2.1）。
  const afterLast = () => {
    const lastStart = Math.max(0, ...formations.map((formation) => formation.videoTime));
    const last = Math.max(lastStart, ...input.ranges.filter((span) => !span.estimated).map((span) => span.end));
    return Math.max(lastStart + APPEND_AFTER_SECONDS, last + MOVE_AFTER_HOLD_SECONDS);
  };
  // 接在某个队形后面、又在下一个队形开始之前的时刻：照平常的间隔放；放不下、又准许挤（squeeze）的，把中间的空分成三份
  // （走过来、站定、走开），再不够就从前一个的结尾借；还是放不下返回 null。后面没有队形了就是 afterLast。
  const spans = [...input.ranges].sort((a, b) => a.start - b.start);
  const shortenedTo = (span: FormationSpan, end: number): Placement["shorten"] | null =>
    !span.estimated && end - span.start >= Math.max(SQUEEZED_PART_SECONDS, (span.end - span.start) * KEPT_WHEN_SHORTENED) - 1e-6
      ? { formationId: span.formationId, start: span.start, end } : null;
  const startAfter = (anchor: FormationSpan, squeeze: boolean): Placement | null => {
    const next = spans[spans.indexOf(anchor) + 1];
    if (!next) return { at: afterLast() };
    const usual = anchor.estimated ? anchor.start + APPEND_AFTER_SECONDS : anchor.end + MOVE_AFTER_HOLD_SECONDS;
    if (usual + SQUEEZED_PART_SECONDS + MOVE_AFTER_HOLD_SECONDS <= next.start) return { at: usual };
    if (!squeeze) return null;
    const from = anchor.estimated ? anchor.start + SQUEEZED_PART_SECONDS : anchor.end;
    const part = (next.start - from) / 3;
    if (part >= SQUEEZED_PART_SECONDS - 1e-6) return { at: tenth(from + part) };
    const at = tenth(next.start - 2 * SQUEEZED_PART_SECONDS);
    const shorten = shortenedTo(anchor, tenth(at - SQUEEZED_PART_SECONDS));
    return shorten ? { at, shorten } : null;
  };
  const spanOf = (formation: Formation) => spans.find((span) => span.formationId === formation.formationId);
  if (hasWatchableVideo(input.videoUri)) {
    // 对着视频补队形：加在播放头现在停的时刻。视频比舞短的作品里，播放头可以停在视频结束之后（raw 比视频长），一样算数。
    const raw = input.videoTime;
    if (!Number.isFinite(raw) || raw < 0) return { kind: "out-of-range" };
    const time = roundToHundredths(raw);
    if (formations.length === 0) return { kind: "add", placement: "append", formation: build("队形 1", time) };
    const insert = ({ at, shorten }: Placement): AddFormationPlan =>
      ({ kind: "add", placement: "insert", formation: build(addedFormationName(at), at), ...(shorten ? { shorten } : {}) });
    const near = formations.find((formation) => Math.abs(formation.videoTime - time) < FORMATION_MIN_GAP);
    // 这一刻落在某个队形站着的那段时间里（识别出来的站定段，或人定的起止）：它已经有队形了。只是推算出来的那一段不算。
    const held = spans.find((span) => !span.estimated && time >= span.start - 1e-6 && time <= span.end + 1e-6);
    const holder = near ?? (held && formations.find((formation) => formation.formationId === held.formationId));
    // 视频已经放完：没有画面可对了，这一刻又有队形的话不拦，接在占着它的那个队形后面（主人 2026-12-25：可以排到视频之后）。
    const videoOver = duration !== null && raw >= duration - VIDEO_END_SLACK_SECONDS;
    // 正好停在视频末尾：视频只能拖到这儿，不是特意挑的这一刻，中间宽松才放中间，否则排到最后。
    const atVideoEnd = videoOver && raw <= duration! + VIDEO_END_SLACK_SECONDS;
    if (holder) {
      const span = spanOf(holder);
      if (videoOver) return insert((span ? startAfter(span, !atVideoEnd) : null) ?? { at: afterLast() });
      // 停在它的代表时刻，或正好在它的两头：是打开它、改完它的起止时页面自己停过去的，不是特意挑的这一刻。
      // 站在队形 3 点「添加」，想的是「3 和 4 之间加一个」（盲审第九轮 3.3、4.25）：接在它后面。
      const parked = near !== undefined || Math.abs(time - held!.start) < 0.05 || Math.abs(time - held!.end) < 0.05;
      if (!parked) return { kind: "clash", time, clash: holder, within: { start: held!.start, end: held!.end } };
      const after = span ? startAfter(span, true) : { at: afterLast() };
      if (after) return insert(after);
      const next = spans[spans.indexOf(span!) + 1];
      return { kind: "clash", time, clash: holder, noRoom: { next: formations.find((formation) => formation.formationId === next.formationId)! } };
    }
    const before = spans.filter((span) => span.start <= time).pop();
    // 视频末尾没有队形：和前一个队形之间留出走位的时间；后面紧跟着别的队形就排到最后。
    // 以前照放在末尾那一刻，离前一个只有 0.1 秒，再加一个又插到它前面（盲审第八轮 2.1、2.10）。
    if (atVideoEnd) return insert({ at: before ? Math.max(time, startAfter(before, false)?.at ?? afterLast()) : time });
    // 特意拖到两个队形之间的这一刻：就放在这一刻。离前一个的结束不到 1 秒，让它早一点结束，不然大家一下跳过来（盲审第九轮 3.4）。
    const shorten = before && time - before.end < SQUEEZED_PART_SECONDS ? shortenedTo(before, tenth(time - SQUEEZED_PART_SECONDS)) : null;
    return insert({ at: time, ...(shorten ? { shorten } : {}) });
  }
  if (formations.length === 0) return { kind: "add", placement: "append", formation: build("队形 1", 0) };
  // 没有视频：时间是凭空排的。接在正开着的队形后面；它后面放不下，或没说开着哪个，就接在最后。
  // 名字里的数字只在显示时按位置算（displayFormationName），插在中间不用改别人的名字。
  const name = `队形 ${formations.length + 1}`;
  const open = input.copyFrom && spanOf(input.copyFrom);
  const between = open && open !== spans[spans.length - 1] ? startAfter(open, true) : null;
  return between === null
    ? { kind: "add", placement: "append", formation: build(name, afterLast()) }
    : { kind: "add", placement: "insert", formation: build(name, between.at), ...(between.shorten ? { shorten: between.shorten } : {}) };
}

function nearestInTime(formations: readonly Formation[], time: number): Formation | undefined {
  return formations.reduce<Formation | undefined>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, undefined);
}
