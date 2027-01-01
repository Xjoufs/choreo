/**
 * 换过号（对调）以后又「此处补点名」：之前的点名、对调和这次的点名怎么合到一起重新认人。
 *
 * 三样话可能互相矛盾：旧点名说的是对调以前的号；对调要是点错了，这次点名说的就是另一回事。以前三样一起交给认人，
 * 它解不开，就把那两个人的号去掉，前面的队形也跟着变成「?」（盲审第九轮 4.1）。现在：
 * 1. 以最后一次说的为准。这次点名正好把某次对调的两个人换回来，就是撤回那次对调。
 * 2. 旧点名按现在的编号读，和用户眼下看到的一致。
 * 3. 还留着的对调有两种认法，见 waysToAsk；哪一种和用户眼下看到的更一致就用哪一种，别处的编号不跟着变。
 */
import type { AutoFormationAnalysisRun, IdentityCorrection, IdentityMergeEventRecord, NativePoseFrameDetection, NativePosePerson } from "../types/nativePose";
import type { VideoDetectionResult } from "../types/videoDetection";
import type { IdentityResult } from "./identity/index";
import { sameObservation } from "./identityContinuity";
import { numberAfterSwaps, numberBeforeSwaps, swapCovers, validEndTime } from "./swapRecords";

/** 一次点名：这一刻点了哪几号、各点在画面哪里（归一化）。 */
export interface NamingClicks { pts: number; points: Array<{ dancer: number; x: number; y: number }> }

/** 对调换算的点名离用户点过的名至少这么多秒。 */
const CORRECTION_CLICK_NAMING_GAP_SECONDS = 1;
/** 不带终点的对调换算成点名时，最多往后找几秒去找两人分开的帧。 */
const CORRECTION_CLICK_SEARCH_SECONDS = 10;
/** 认出来的号有这么多和眼下看到的一样，就不用再试另一种认法（一次要十几秒）。 */
const GOOD_ENOUGH_SHARE = 0.98;

type Swaps = ReadonlyArray<IdentityCorrection>;

const renumbered = (click: NamingClicks, numberOf: (dancer: number) => number): NamingClicks =>
  ({ ...click, points: click.points.map((point) => ({ ...point, dancer: numberOf(point.dancer) })).sort((p, q) => p.dancer - q.dancer) });

/** 一次点名点到的人，眼下各是几号（整支舞的编号，「只在这个队形里对调」的不算）；那里没有人有号的是 undefined。 */
function numbersShownAt(run: AutoFormationAnalysisRun, click: NamingClicks): Array<number | undefined> {
  const frame = run.frames.reduce<NativePoseFrameDetection | null>((nearest, item) =>
    !nearest || Math.abs(item.timestamp - click.pts) < Math.abs(nearest.timestamp - click.pts) ? item : nearest, null);
  if (!frame || Math.abs(frame.timestamp - click.pts) > 0.6 / run.sampleFps) return click.points.map(() => undefined);
  return click.points.map((point) => {
    const x = point.x * frame.imageSize.width;
    const y = point.y * frame.imageSize.height;
    const [hit] = frame.persons
      .filter(({ bbox, trackingState }) => trackingState !== "lost" && bbox.x1 <= x && x <= bbox.x2 && bbox.y1 <= y && y <= bbox.y2)
      .map(({ bbox, targetDancerId }) => ({ targetDancerId, off: Math.hypot((bbox.x1 + bbox.x2) / 2 - x, (bbox.y1 + bbox.y2) / 2 - y) }))
      .sort((p, q) => p.off - q.off);
    return hit?.targetDancerId === undefined ? undefined
      : numberBeforeSwaps(run.identity?.scopedSwaps ?? [], frame.timestamp, hit.targetDancerId);
  });
}

const agreeing = (click: NamingClicks, shown: ReadonlyArray<number | undefined>): number =>
  click.points.filter((point, index) => shown[index] === point.dancer).length;

/**
 * 存着的点名按现在的编号读。点名是当时的号，之后的对调没有写回去；而对调之后补过的点名已经是换过的号。
 * 分不清是哪一种，就和眼下看到的比：从第几次对调起往上套最对得上，就是哪一种。
 */
export function namingsAsShown(run: AutoFormationAnalysisRun, clicks: ReadonlyArray<NamingClicks>): NamingClicks[] {
  const swaps = run.identity?.corrections ?? [];
  return clicks.map((click) => {
    if (!swaps.some((swap) => swapCovers(swap, click.pts))) return click;
    const shown = numbersShownAt(run, click);
    const readings = [...swaps, null].map((_, from) => {
      const numbers = click.points.map((point) => ({ ...point, dancer: numberAfterSwaps(swaps.slice(from), click.pts, point.dancer) }));
      return { click: { ...click, points: numbers }, score: agreeing({ ...click, points: numbers }, shown) };
    });
    return renumbered(readings.reduce((best, item) => item.score > best.score ? item : best).click, (dancer) => dancer);
  });
}

/**
 * 撤回一次盖住 time 的对调，连同首尾相接、同一对人的那几条（「一直改到结尾」是分开记的）。
 * 对调开始以后这两人又和别人挤到一起过，那之后才可能换错人：之前的一段留着，那里用户没有改口。
 */
function withoutSwap(swaps: Swaps, swap: IdentityCorrection, time: number, crowdings: ReadonlyArray<IdentityMergeEventRecord>): IdentityCorrection[] {
  const samePair = (other: IdentityCorrection) => Math.min(other.a, other.b) === Math.min(swap.a, swap.b) && Math.max(other.a, other.b) === Math.max(swap.a, swap.b);
  const touches = (p: IdentityCorrection, q: IdentityCorrection) => p.endTime !== undefined && Math.abs(p.endTime - q.time) < 0.02;
  const chain = new Set([swap]);
  for (let grown = true; grown;) {
    const next = swaps.find((other) => !chain.has(other) && samePair(other) && [...chain].some((item) => touches(item, other) || touches(other, item)));
    if (next) chain.add(next);
    grown = next !== undefined;
  }
  const start = Math.min(...[...chain].map((item) => item.time));
  const crowded = Math.max(...crowdings.filter((event) => event.time > start + 1e-6 && event.time < time - 1e-6 &&
    event.dancers.some((dancer) => dancer === swap.a || dancer === swap.b)).map((event) => event.time), start);
  return swaps.flatMap((item) => {
    if (!chain.has(item)) return [item];
    if (item.time >= crowded - 1e-6) return [];
    return [{ ...item, endTime: Math.min(item.endTime ?? Number.POSITIVE_INFINITY, crowded) }];
  });
}

/** 这次点名以后还作数的对调：从最近一次说的看起，去掉它以后这次点名更对得上的，就是被这次点名撤回了。 */
function swapsStillMeant(run: AutoFormationAnalysisRun, naming: NamingClicks): IdentityCorrection[] {
  const all = run.identity?.corrections ?? [];
  const before = numbersShownAt(run, naming).map((shown) => shown === undefined ? undefined : numberBeforeSwaps(all, naming.pts, shown));
  const score = (swaps: Swaps) => agreeing(naming, before.map((dancer) => dancer === undefined ? undefined : numberAfterSwaps(swaps, naming.pts, dancer)));
  let kept: IdentityCorrection[] = [...all];
  for (const swap of [...all].reverse()) {
    if (!kept.includes(swap) || !swapCovers(swap, naming.pts)) continue;
    const without = withoutSwap(kept, swap, naming.pts, run.identity?.mergeEvents ?? []);
    if (score(without) > score(kept)) kept = without;
  }
  return kept;
}

/** 逐帧编号按 swaps 这几次对调写（去掉「只在这个队形里对调」的，去掉已经撤回的对调）。 */
function framesAsMeant(run: AutoFormationAnalysisRun, swaps: Swaps): NativePoseFrameDetection[] {
  return run.frames.map((frame) => ({
    ...frame,
    persons: frame.persons.map((person) => person.targetDancerId === undefined ? person : {
      ...person,
      targetDancerId: numberAfterSwaps(swaps, frame.timestamp, numberBeforeSwaps(run.identity?.corrections ?? [], frame.timestamp,
        numberBeforeSwaps(run.identity?.scopedSwaps ?? [], frame.timestamp, person.targetDancerId))),
    }),
  }));
}

/** 认人的一种问法：交给它的点名，和它认出来的号怎么变回用户看到的号。 */
interface WayToAsk { clicks: NamingClicks[]; relabel?: true; asShown: (result: IdentityResult, timeOf: (pos: number) => number) => IdentityResult }

/**
 * 留着的对调怎么告诉认人，两种：
 * - 「当成没换过」：所有点名换回对调以前的号去认，认完再把对调套回去。用户只是想换两个号、原来并没有认错时，
 *   这样结果和眼下一样；要是直接告诉它换过的号，它会发现人没有动、号却变了。
 * - 「当成点名」：对调那一刻这两人各是几号，也当成一次只点了两个人的点名（审查 42-2）。原来真的认错了、对调是在改错时，
 *   所有的话都是对的，这样认得最准。
 */
function waysToAsk(
  frames: ReadonlyArray<NativePoseFrameDetection>, clicks: NamingClicks[], swaps: IdentityCorrection[],
  imageSize: { width: number; height: number }, step: number, clean: (clicks: NamingClicks[]) => NamingClicks[],
): WayToAsk[] {
  if (swaps.length === 0) return [{ clicks, asShown: (result) => result }];
  const fromSwaps = correctionsAsClicks(frames, swaps, imageSize, step, clicks.map((click) => click.pts))
    .filter((click) => clicks.every((other) => Math.abs(other.pts - click.pts) > step / 2));
  return [{
    relabel: true,
    clicks: clicks.map((click) => renumbered(click, (dancer) => numberBeforeSwaps(swaps, click.pts, dancer))),
    asShown: (result, timeOf) => ({
      ...result,
      labels: result.labels.map((label) => ({ ...label, dancer: numberAfterSwaps(swaps, timeOf(label.pos), label.dancer) })),
      ...(result.routeEvidence ? { routeEvidence: result.routeEvidence.map(p =>
        ({ ...p, dancer: numberAfterSwaps(swaps, timeOf(p.pos), p.dancer) })) } : {}),
      mergeEvents: result.mergeEvents?.map((event) => ({ ...event, dancers: event.dancers?.map((dancer) => numberAfterSwaps(swaps, event.time, dancer)) })),
    }),
  }, {
    clicks: [...clicks, ...clean(fromSwaps)].sort((p, q) => p.pts - q.pts),
    asShown: (result) => result,
  }];
}

/**
 * 之前的「对调」变成只点了两个人的点名：对调那一刻（逐帧编号已改好）这两人框的中心，归一化（审查 42-2）。
 * 找不到这两人的帧就跳过。
 * 有终点的对调（2026-11-30）：点名时刻取 time 之后这两人已分开的第一帧（两人的框中心都只落在自己的框里、两框不相交），
 * 只在 [time, endTime) 里找，找不到就不转成点名（挤在一起时点名会因为点中多个框作废）。
 * 同一对人首尾相接的多条（「一直改到结尾」加的那条）各自照常转换；同一帧只出一次点名。
 */
export function correctionsAsClicks(
  frames: ReadonlyArray<NativePoseFrameDetection>,
  corrections: ReadonlyArray<IdentityCorrection>,
  imageSize: { width: number; height: number },
  step: number,
  /** 已有点名的时刻：对调换算的点名不落在它们 step/2 以内（否则会被丢掉或和点名矛盾）。 */
  avoid: number[] = [],
): NamingClicks[] {
  const out: NamingClicks[] = [];
  // 离用户点过的名至少 1 秒：贴着点名换出相反的编号，认人时只会变成矛盾（审查 2026-11-30 第 2 轮）。
  const taken = (time: number) => avoid.some((other) => Math.abs(other - time) < Math.max(step / 2, CORRECTION_CLICK_NAMING_GAP_SECONDS)) ||
    out.some((click) => Math.abs(click.pts - time) < step / 2);
  for (const correction of corrections) {
    if (!correction || !Number.isFinite(correction.time)) continue;
    const end = validEndTime(correction.time, correction.endTime);
    // 取对调开始后两人已分开、又不和已有点名重叠的第一帧；不带终点的（含「一直改到结尾」从上一条终点起的那条，
    // 起点常常正好是点名或两人挤在一起）最多往后找 CORRECTION_CLICK_SEARCH_SECONDS（审查 2026-11-30 必须改 1）。
    const limit = end ?? correction.time + CORRECTION_CLICK_SEARCH_SECONDS;
    const frame = frames.find((item) => item.timestamp + 1e-6 >= correction.time && item.timestamp + 1e-6 < limit &&
      !taken(item.timestamp) && pairSeparated(item, correction.a, correction.b));
    if (!frame) continue;
    const points = [correction.a, correction.b].flatMap((dancer) => {
      const person = frame.persons.find((item) => item.targetDancerId === dancer && item.trackingState !== "lost");
      if (!person || !(imageSize.width > 0) || !(imageSize.height > 0)) return [];
      return [{ dancer, x: (person.bbox.x1 + person.bbox.x2) / 2 / imageSize.width, y: (person.bbox.y1 + person.bbox.y2) / 2 / imageSize.height }];
    });
    if (points.length === 2) out.push({ pts: frame.timestamp, points });
  }
  return out;
}


/** 这一帧 a、b 两人都在、两框不相交，且各自框中心不落在这一帧别的框里（点得准）。 */
function pairSeparated(frame: NativePoseFrameDetection, a: number, b: number): boolean {
  const pa = frame.persons.find((item) => item.targetDancerId === a && item.trackingState !== "lost");
  const pb = frame.persons.find((item) => item.targetDancerId === b && item.trackingState !== "lost");
  if (!pa?.bbox || !pb?.bbox) return false;
  const intersects = (p: NativePosePerson["bbox"], q: NativePosePerson["bbox"]) =>
    Math.min(p.x2, q.x2) > Math.max(p.x1, q.x1) && Math.min(p.y2, q.y2) > Math.max(p.y1, q.y1);
  if (intersects(pa.bbox, pb.bbox)) return false;
  const boxes = [
    ...frame.persons.map((item) => item.bbox),
    ...(frame.detectionCandidates ?? []).flatMap((item) => item.bbox ? [item.bbox] : []),
  ];
  const sameBox = (p: NativePosePerson["bbox"], q: NativePosePerson["bbox"]) =>
    Math.abs(p.x1 - q.x1) < 0.5 && Math.abs(p.y1 - q.y1) < 0.5 && Math.abs(p.x2 - q.x2) < 0.5 && Math.abs(p.y2 - q.y2) < 0.5;
  const centreOnlyIn = (own: NativePosePerson["bbox"]) => {
    const x = (own.x1 + own.x2) / 2;
    const y = (own.y1 + own.y2) / 2;
    return boxes.every((box) => sameBox(box, own) || !(box.x1 <= x && x <= box.x2 && box.y1 <= y && y <= box.y2));
  };
  return centreOnlyIn(pa.bbox) && centreOnlyIn(pb.bbox);
}

/** 和用户眼下看到的号（shown）比：share = 眼下有号的人里，认出来还是这个号的比例；score = 没有和眼下打架的号有多少个。 */
function comparedWithShown(shown: ReadonlyArray<NativePoseFrameDetection>, detection: VideoDetectionResult, result: IdentityResult): { share: number; score: number } {
  // 展示帧含从邻帧借来的位置。只有能在同一检测时刻唯一对回原框的号码才有可比性。
  // 坐标取整或只看左上角会把重叠的两个人合成一个，虚增冲突或误选新方案。
  const byTime = new Map<number, number>();
  detection.frames.forEach((f,i) => byTime.set(f.timestamp,byTime.has(f.timestamp) ? -1 : i));
  const numbers = new Map<string,number>(), seen = new Set<string>();
  for (const frame of shown) {
    const pos = byTime.get(frame.timestamp);
    if (pos === undefined || pos < 0) continue;
    const boxes = detection.frames[pos].detections.map(d => ({
      bbox:d.bbox, confidence:d.score, keypoints:d.keypoints ?? [], footPoint:d.footPoint,
    }));
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined || person.trackingState === "lost") continue;
      const det = boxes.findIndex(box => sameObservation(person,box));
      if (det < 0 || boxes.some((box,i) => i !== det && sameObservation(person,box))) continue;
      const key = pos+"/"+det;
      if (seen.has(key)) numbers.delete(key);
      else {
        seen.add(key);
        numbers.set(key,person.targetDancerId);
      }
    }
  }
  let same = 0;
  let other = 0;
  for (const label of result.labels) {
    const dancer = numbers.get(label.pos+"/"+label.det);
    if (dancer === label.dancer) same += 1;
    else if (dancer !== undefined) other += 1;
  }
  return { share: numbers.size > 0 ? same / numbers.size : 1, score: result.labels.length - other };
}

/** 被这次点名撤回的对调。from 有值 = 只撤回这一刻以后的，前面的一段还留着。 */
export interface WithdrawnSwap { a: number; b: number; from?: number }

interface RecognisedAgain {
  result: IdentityResult;
  /** 先按原号认人再还原显示号时，组帧须按原号找邻帧。仅在本轮装配中使用。 */
  sourceLabels?: IdentityResult["labels"];
  /** 真正交给认人的点名（可能带着对调换算出来的）。 */
  asked: NamingClicks[];
  /** 存进结果的点名（现在的编号）和还作数的对调。 */
  clicks: NamingClicks[];
  corrections: IdentityCorrection[];
  withdrawn: WithdrawnSwap[];
}

/**
 * 带上这次点名（added；只是换了镜子线时为 null）重新认人。clicks 是 namingsAsShown 读过的旧点名。
 * solve 返回 null（用户取消了）时整个返回 null。
 */
export async function recogniseAgain(input: {
  run: AutoFormationAnalysisRun;
  clicks: NamingClicks[];
  added: NamingClicks | null;
  detection: VideoDetectionResult;
  clean: (clicks: NamingClicks[]) => NamingClicks[];
  solve: (clicks: NamingClicks[]) => Promise<IdentityResult | null>;
}): Promise<RecognisedAgain | null> {
  const { run, added, detection } = input;
  const before = run.identity?.corrections ?? [];
  const step = 1 / Math.max(1, detection.detectionFps);
  const swaps = added ? swapsStillMeant(run, added) : [...before];
  const old = input.clicks.map((click) => renumbered(click, (dancer) => numberAfterSwaps(swaps, click.pts, numberBeforeSwaps(before, click.pts, dancer))));
  // 补在已有点名的同一帧上：用新的替换旧的，不重复占一次（审查 41-9）。
  const clicks = added ? [...old.filter((click) => Math.abs(click.pts - added.pts) > step / 2), added].sort((p, q) => p.pts - q.pts) : old;
  const shown = framesAsMeant(run, swaps);
  const ways = waysToAsk(shown, clicks, swaps, detection.imageSize, step, input.clean);
  let best: { result: IdentityResult; asked: NamingClicks[]; score: number; sourceLabels?: IdentityResult["labels"] } | null = null;
  for (const way of ways) {
    const solved = await input.solve(way.clicks);
    if (!solved) return null;
    const result = way.asShown(solved, (pos) => detection.frames[pos].timestamp);
    const { share, score } = ways.length > 1 ? comparedWithShown(shown, detection, result) : { share: 1, score: 0 };
    if (!best || score > best.score) best = { result, asked: way.clicks, score,
      ...(way.relabel ? { sourceLabels: solved.labels } : {}) };
    if (share >= GOOD_ENOUGH_SHARE) break;
  }
  const pairOf = ({ a, b }: { a: number; b: number }) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  const withdrawn = new Map<string, WithdrawnSwap>();
  for (const swap of before.filter((item) => !swaps.includes(item))) {
    const left = swaps.find((item) => !before.includes(item) && item.time === swap.time && pairOf(item) === pairOf(swap));
    const from = left?.endTime ?? withdrawn.get(pairOf(swap))?.from;
    withdrawn.set(pairOf(swap), { a: swap.a, b: swap.b, ...(from !== undefined ? { from } : {}) });
  }
  return best && { result: best.result, asked: best.asked, clicks, corrections: swaps, withdrawn: [...withdrawn.values()],
    ...(best.sourceLabels ? { sourceLabels: best.sourceLabels } : {}) };
}
