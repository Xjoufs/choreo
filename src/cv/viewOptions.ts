/**
 * 同步播放 / 复核页"怎么看"的纯函数（设计稿第四节）：原始站位视图、橙色虚线圈、真实轨迹分段、点舞台选人。
 * 不依赖界面，单测直接测。
 */
import type { Formation, FormationDancer, FormationReviewReason } from "../types/formation";
import type { HoldSpan, StageMoment } from "./formationTimeline";
import type { TrajectoryPoint } from "./realTrajectories";

/**
 * 打开「原始站位」时每个队形显示什么：识别到的站位；站位是人定的（placed，见 handPlacedFormations）画人定的那一份。
 * 盲审第十轮 1.2：开着它点「改这个队形」，挪完人回来图上一个人没动，队形名却变了。改过的队形，识别到的站位已经不是用户要的，
 * 要看编辑页里有「显示原始站位」。第七轮（2.12 / 3.8）定过「手改过的也画识别到的」，那时没有一处说图上画的是谁的站位，
 * 拿来和视频对会以为视频里就这么站；现在舞台角上的牌子、联动条都写明，两边都说得通。
 */
export function formationsForView<D, T extends { formationId: string; dancers: D[]; rawDancers?: D[] }>(formations: T[], raw: boolean, placed: ReadonlySet<string>): T[] {
  if (!raw) return formations;
  return formations.map((formation) => formation.rawDancers && !placed.has(formation.formationId)
    ? { ...formation, dancers: formation.rawDancers } : formation);
}

/** 识别到的站位和现在存着的有人不一样：「原始站位」开和关，这个队形的图会变。 */
export function rawDiffers(formation: Formation): boolean {
  const raw = new Map((formation.rawDancers ?? []).map((dancer) => [dancer.id, dancer]));
  return formation.dancers.some((dancer) => {
    const other = raw.get(dancer.id);
    return other !== undefined && (Math.abs(other.x - dancer.x) > 0.05 || Math.abs(other.y - dancer.y) > 0.05);
  });
}

/** 站位差不到这么多就算没挪过（舞台坐标）。 */
const SAME_SPOT = 0.5;

function sameSpots(dancers: readonly FormationDancer[], found: readonly FormationDancer[], exact: boolean) {
  const person = (dancer: FormationDancer) => dancer.trackId ?? `#${dancer.id}`;
  const before = new Map(found.map((dancer) => [person(dancer), dancer]));
  return before.size === dancers.length && dancers.every((dancer) => {
    const was = before.get(person(dancer));
    return was !== undefined && (exact ? was.x === dancer.x && was.y === dancer.y
      : Math.hypot(was.x - dancer.x, was.y - dancer.y) <= SAME_SPOT);
  });
}

/** 只有编辑器确实移动了坐标才记录。回到原始或归整后的站位就取消记录。 */
export function withPositionEdit(previous: Formation, next: Formation, recognised?: Formation): Formation {
  if (!next.rawDancers || next.dancers.length !== previous.dancers.length ||
      sameSpots(next.dancers, previous.dancers, true)) return next;
  const { positionEdited: _prior, ...card } = next;
  if (sameSpots(next.dancers, next.rawDancers, true) ||
      (recognised && sameSpots(next.dancers, recognised.dancers, true))) return card;
  return { ...card, positionEdited: true };
}

/**
 * 站位是人定的队形：自己加进来的，或识别出来以后有人被挪过、换过位置、加进来、去掉的。
 * 不能只看 isManuallyEdited：改名字、改起止时间、「从此起对调编号」也会把它变成 true，人站的地方却还是视频里那样。
 * 所以拿识别结果里的同一个队形来比，按 trackId（视频里的那个人）认：对调编号以后视频上的牌子跟着换，不算挪过；
 * 「交换位置（仅此队形）」牌子不换，算。recognised 是这份作品的识别结果里存着的队形。
 * 点过「恢复原始站位」、人都站回识别到的地方的，也不算。
 */
export function handPlacedFormations(formations: readonly Formation[], recognised: readonly Formation[]): Set<string> {
  const detected = new Map(recognised.map((formation) => [formation.formationId, formation.dancers]));
  return new Set(formations.filter(({ formationId, dancers, rawDancers, isManuallyEdited, positionEdited }) => isManuallyEdited &&
    !sameSpots(dancers, detected.get(formationId) ?? [], positionEdited === true) &&
    !(rawDancers && sameSpots(dancers, rawDancers, positionEdited === true)))
    .map((formation) => formation.formationId));
}

/** 这一刻舞台上画的是不是人定的站位（placed，见上）：站定的、正在走出或走进的队形里有一个是。 */
export function handPlacedAt({ phase, block, next }: StageMoment, placed: ReadonlySet<string>): boolean {
  const drawn = phase === "move" ? [block, next] : [block ?? next];
  return drawn.some((item) => item !== null && placed.has(item.formationId));
}

/**
 * 这一刻舞台上画的是不是人改过的：站位是人定的（handPlacedAt），
 * 或者起止时间被人改过、中间删掉过一个队形，舞台这时走的和视频里不在同一处。
 */
export function editedAt(moment: StageMoment, time: number, placed: ReadonlySet<string>, holds: readonly HoldSpan[] | undefined): boolean {
  const { phase, block, next } = moment;
  // 还没到第一个队形时舞台只是先摆着它，不算在走进。
  if (!block) return false;
  if (handPlacedAt(moment, placed)) return true;
  if (phase === "hold") {
    const hold = block.startMoved || block.endMoved ? holds?.find((span) => span.linkedFormationId === block.formationId) : undefined;
    return hold !== undefined && (time < hold.startTime || time > hold.endTime);
  }
  if (phase === "arrived") return block.startMoved === true;
  return block.endMoved === true || next?.startMoved === true || next?.afterDeleted === true;
}

/**
 * 待确认的那句话（describeReviewReason）说的是「站位没把握」时，句子指的是哪几位（被挡住、明显变矮）。
 * 选哪一条原因和那句话一致：编号改过排最前，那时句子说的是编号，不画圈。
 */
function doubtedByReason(reasons: FormationReviewReason[] | undefined): number[] {
  if (!reasons || reasons.some((reason) => reason.kind === "renumbered")) return [];
  const occluded = reasons.find((reason) => reason.kind === "occluded" && reason.dancerIds.length > 0);
  if (occluded) {
    const wholeIds = occluded.wholeDancerIds ?? (occluded.whole ? occluded.dancerIds : []);
    return wholeIds.length > 0 ? wholeIds : occluded.dancerIds;
  }
  return reasons.find((reason) => reason.kind === "posture" && reason.dancerIds.length > 0)?.dancerIds ?? [];
}

/**
 * 橙色虚线圈（「位置没把握」）套谁：识别时就标了 depthUncertain 的人，加上还待确认的队形里那句话点到的人。
 * 检查页、跟视频看、改队形页都用这一份。以前只有检查页加了后一半，同一个队形那边圈着 1、6 号，别的页只圈 1 号（盲审第十轮 1.4 / 3.12）。
 * 只用来画：存着的队形不动，确认以后句子没了，圈也就都没了。
 */
export function withPositionDoubts<F extends Pick<Formation, "dancers" | "needsReview" | "reviewReasons">>(formation: F): F {
  const doubted = formation.needsReview === true ? doubtedByReason(formation.reviewReasons) : [];
  if (doubted.length === 0) return formation;
  return { ...formation, dancers: formation.dancers.map((dancer) =>
    doubted.includes(dancer.id) && !dancer.depthUncertain && !dancer.unidentified ? { ...dancer, depthUncertain: true } : dancer) };
}

/** 把一条真实轨迹拆成连续的几段：看到的段画实线，补的 / 可疑的段画虚线（设计稿第四节）。 */
const runsCache = new WeakMap<TrajectoryPoint[], Array<{ seen: boolean; points: string }>>();
export function trajectoryRuns(points: TrajectoryPoint[]): Array<{ seen: boolean; points: string }> {
  // 同一条画出来的轨迹（formationTimeline 里已缓存）只拼一次 points 字符串。
  const cached = runsCache.get(points);
  if (cached) return cached;
  const runs = buildRuns(points);
  runsCache.set(points, runs);
  return runs;
}

function buildRuns(points: TrajectoryPoint[]): Array<{ seen: boolean; points: string }> {
  const runs: Array<{ seen: boolean; points: string }> = [];
  let current: { seen: boolean; list: TrajectoryPoint[] } | null = null;
  for (const point of points) {
    const seen = point.kind === "seen";
    if (!current || current.seen !== seen) {
      // 相邻两段共用交界点，线不断开。
      const start: TrajectoryPoint[] = current ? [current.list[current.list.length - 1]] : [];
      if (current && current.list.length > 1) runs.push({ seen: current.seen, points: current.list.map((p) => `${p.x},${p.y}`).join(" ") });
      current = { seen, list: [...start, point] };
    } else {
      current.list.push(point);
    }
  }
  if (current && current.list.length > 1) runs.push({ seen: current.seen, points: current.list.map((p) => `${p.x},${p.y}`).join(" ") });
  return runs;
}

/**
 * 舞台上谁画在谁上面：靠近观众的（y 大的；走位线、空心圈看要去的位置）后画，盖住后面的人，和视频里前排挡住后排一样。
 * onTop 说的人（正在只看的、选中的、手指拖着的）画在最上面。
 * 以前按编号画，重叠时总是大号盖住小号，「谁从谁前面过」给的正好是反的（盲审第十轮 3.2）。
 * 每一处舞台、小图都按它排；点中了谁（dancerUnder）也按它算，点到的就是看到的那个。一样近的照原来的先后，不来回换。
 */
export function backToFront<T extends { y: number } | { to: { y: number } }>(items: readonly T[], onTop?: (item: T) => boolean): T[] {
  const near = (item: T) => "to" in item ? item.to.y : item.y;
  const raised = (item: T) => (onTop?.(item) ? 1 : 0);
  return [...items].sort((a, b) => raised(a) - raised(b) || near(a) - near(b));
}

/**
 * 这一下点到了谁。drawn 按画的先后排（backToFront），distance 是离这个人的圆点中心多远。
 * 点在圆点上（dot 以内）：几个人叠着时是最上面、看得见的那个；没点在谁的圆点上：reach 以内最近的那个。
 */
export function dancerUnder<T>(drawn: readonly T[], distance: (dancer: T) => number, dot: number, reach: number): T | null {
  let covering: T | null = null;
  let nearest: { dancer: T; away: number } | null = null;
  for (const dancer of drawn) {
    const away = distance(dancer);
    if (away > reach) continue;
    if (away <= dot) covering = dancer;
    if (!nearest || away <= nearest.away) nearest = { dancer, away };
  }
  return covering ?? nearest?.dancer ?? null;
}

/** 点舞台：点到的圆点，或离得最近、且在一个圆点直径（至少 44 点）以内的人；没有就是 null（点空白）。dancers 按画的先后排（backToFront）。 */
export function dancerAtPoint(
  dancers: ReadonlyArray<{ id: number; x: number; y: number }>, x: number, y: number,
  /** 舞台边长（点）。 */ side: number,
  /** 圆点半径（舞台坐标）。 */ dotRadius: number,
): number | null {
  const reach = Math.max(dotRadius * 2, side > 0 ? (44 / side) * 100 / 2 + dotRadius : 0);
  return dancerUnder(dancers, (dancer) => Math.hypot(dancer.x - x, dancer.y - y), dotRadius, reach)?.id ?? null;
}

/** 点到的地方（点）是舞台坐标的哪里。side 是舞台方框的边长；inset 是舞台 0 / 100 离方框边的画布单位，画的时候留了多少这里就扣多少。 */
export function stagePointAt(locX: number, locY: number, side: number, inset: number): { x: number; y: number } {
  const at = (loc: number) => ((loc / side) * 100 - inset) / ((100 - 2 * inset) / 100);
  return { x: at(locX), y: at(locY) };
}

/**
 * 复核舞台上点到的是不是"?"位（没认出来的人，cards-snap 设计稿第六节）。
 * locX / locY 是在舞台方框里的点（点），side 是方框边长；inset 是舞台 0 / 100 离方框边的画布单位。
 * 只拿"?"位来比，点到有编号的人不算（复核舞台只读，只有"?"可点）。
 */
export function unidentifiedHitAt(
  dancers: Array<{ id: number; x: number; y: number; unidentified?: boolean }>,
  locX: number, locY: number, side: number, inset: number, dotRadius = 4,
): boolean {
  if (side <= 0) return false;
  const { x, y } = stagePointAt(locX, locY, side, inset);
  return dancerAtPoint(dancers.filter((dancer) => dancer.unidentified), x, y, side * (100 - 2 * inset) / 100, dotRadius) !== null;
}
