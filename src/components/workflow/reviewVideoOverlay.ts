import type { FormationDancer } from "../../types/formation";
import type { NativePoseFrameDetection } from "../../types/nativePose";
import type { VideoRect } from "../../types/video";
import { boxIou, foregroundOverlapOf, GUESSED_IDENTITY_CONFIDENCE, OCCLUDED_OVERLAP, reviewFrameAt } from "../../cv/identityFrames";

export interface ReviewVideoLabel {
  suggested?: true;
  dancerId: number;
  trackId: string;
  normalizedX: number;
  normalizedY: number;
  /** 人框底边（脚下）的纵向位置；编号贴在这里，不挡脸。 */
  normalizedFootY: number;
  /** 人框的半宽（占画面宽度的比例）：用来判断一块牌子会不会落在别人身上。旧数据没有时按「不知道」处理。 */
  normalizedHalfWidth?: number;
  /** 用户在「几号是谁」里选中了这个编号：画面上的编号牌放大、换色。 */
  highlighted?: boolean;
  /** 牌子上写的字；不给就写编号。舞台的圆点里写的是短名字（「5」「JK」）时，视频上要写同一个。 */
  text?: string;
}

export function buildReviewVideoLabels(input: {
  frames: NativePoseFrameDetection[];
  dancers: FormationDancer[];
  currentTime: number;
  sampleFps: number;
}): ReviewVideoLabel[] {
  const frame = reviewFrameAt(input.frames, input.currentTime, input.sampleFps);
  if (!frame) return [];
  if (
    !Number.isFinite(frame.imageSize.width) ||
    !Number.isFinite(frame.imageSize.height) ||
    frame.imageSize.width <= 0 ||
    frame.imageSize.height <= 0
  ) {
    return [];
  }

  const dancerByTrack = new Map(
    input.dancers.flatMap((dancer) =>
      // "?"位的 id 只是占位，不能贴到画面上（cards-snap 设计稿第六节）。
      dancer.trackId && !dancer.unidentified ? [[dancer.trackId, dancer.id] as const] : [],
    ),
  );
  const labels = labelsIn(input.frames, input.frames.indexOf(frame), dancerByTrack);

  return labels.sort((left, right) =>
    left.dancerId - right.dancerId || left.trackId.localeCompare(right.trackId),
  );
}

type Person = NativePoseFrameDetection["persons"][number];
const hasBox = (frame: NativePoseFrameDetection, person: Person) =>
  frame.detectionCandidates?.some(b => b.bbox && boxIou(b.bbox, person.bbox) === 1);

// 合框可能挂着第三个号。只在前后各有不同的实名实框被借到这里、且两侧均无本号支持时拒贴。
function contested(frames: readonly NativePoseFrameDetection[], i: number, person: Person, borrowed: Person[]) {
  const frame = frames[i];
  const rivals = borrowed.filter(p => p.trackId !== person.trackId && boxIou(p.bbox, person.bbox) > OCCLUDED_OVERLAP);
  if (rivals.length < 2) return false;
  const [before, after] = [-1, 1].map(dir => {
    const f = frames[i + dir];
    if (!f || f.imageSize.width !== frame.imageSize.width || f.imageSize.height !== frame.imageSize.height) return;
    const dt = (f.timestamp - frame.timestamp) * dir;
    if (!(dt > 0 && dt <= .25)) return; // buildIdentityPoseFrames 最远借 0.25 秒。
    if (f.persons.some(p => p.trackId === person.trackId && p.bbox &&
        boxIou(p.bbox, person.bbox) > OCCLUDED_OVERLAP && hasBox(f, p))) return;
    const matches = rivals.filter(r => hasBox(f, r) && f.persons.some(p => p.trackId === r.trackId && p.bbox &&
      p.trackingState === "tracked" && !p.needsReview && p.identityConfidence === 1 &&
      p.confidence === r.confidence && boxIou(p.bbox, r.bbox) === 1));
    if (matches.length === 1) return matches[0].trackId;
  });
  return !!before && !!after && before !== after;
}

/** 当帧实框优先。两人都实测到了就都贴号，借框只在抢占同一个位置时让开。 */
function labelsIn(frames: readonly NativePoseFrameDetection[], i: number, dancerByTrack?: ReadonlyMap<string, number>): ReviewVideoLabel[] {
  const frame = frames[i];
  const boxes = frame.detectionCandidates;
  // 旧档可能没存原框；0 秒的空帧允许沿用下一帧的开场估位。
  if (frame.timestamp > 0 && boxes?.length === 0 && frame.detectionCount === 0 && frame.rawDetectionCount === 0) return [];
  const people = frame.persons.filter(person => {
    if (person.trackingState === "lost" || !person.bbox ||
        !Number.isFinite(person.confidence) || person.confidence <= 0 ||
        !Number.isFinite(person.identityConfidence) || person.identityConfidence <= 0) return false;
    const { x1, y1, x2, y2 } = person.bbox;
    return [x1, y1, x2, y2].every(Number.isFinite) && x1 >= 0 && y1 >= 0 &&
      x2 <= frame.imageSize.width && y2 <= frame.imageSize.height && x2 > x1 && y2 > y1;
  });
  const borrowed = boxes?.length ? people.filter(p => !hasBox(frame, p)) : [];
  return people.flatMap((person): ReviewVideoLabel[] => {
    // 预排标签时还没有选中的卡，按原轨道排。卡里手动换过的号以人指定的为准。
    const dancerId = dancerByTrack ? dancerByTrack.get(person.trackId) : person.targetDancerId ?? 0;
    if (dancerId === undefined) return [];
    const remapped = person.targetDancerId !== undefined && dancerId !== person.targetDancerId;
    if (borrowed.includes(person)) {
      if (people.some(q => q !== person && (boxIou(person.bbox, q.bbox) > .5 ||
          foregroundOverlapOf(person, frame, [q.bbox]) > OCCLUDED_OVERLAP))) return [];
    } else if (!remapped && borrowed.length >= 2 && contested(frames, i, person, borrowed)) return [];
    const { x1, y1, x2, y2 } = person.bbox;
    return [{
      dancerId,
      ...(person.needsReview && person.identityConfidence === GUESSED_IDENTITY_CONFIDENCE ? { suggested: true as const } : {}),
      trackId: person.trackId,
      normalizedX: ((x1 + x2) / 2) / frame.imageSize.width,
      normalizedY: y1 / frame.imageSize.height,
      normalizedFootY: y2 / frame.imageSize.height,
      normalizedHalfWidth: ((x2 - x1) / 2) / frame.imageSize.width,
    }];
  });
}

/** 编号牌的边长。小一点：手机上一个人只有几十像素高。 */
export const REVIEW_TAG_SIZE = 20;
const TAG_GAP = 2;
/** 两块牌子之间至少留的缝。 */
const TAG_CLEARANCE = 1;

type TagLabel = Pick<ReviewVideoLabel, "normalizedX" | "normalizedFootY"> & Partial<Pick<ReviewVideoLabel, "normalizedY" | "normalizedHalfWidth" | "trackId">>;

/** 牌子贴在这个人的脚下，还是头顶。 */
export type TagSide = "feet" | "head";
const otherSide = (side: TagSide): TagSide => (side === "feet" ? "head" : "feet");

/**
 * 一块编号牌自己该在哪：这个人的脚下（人框底边之下），不挡脸和身体。
 * 脚贴着画面底边、下面放不下时，压在画面底边以内（盖住一点脚面），仍然在自己脚边。
 */
export function reviewTagPosition(
  label: Pick<ReviewVideoLabel, "normalizedX" | "normalizedFootY">,
  videoRect: VideoRect,
): { left: number; top: number } {
  const centreX = videoRect.offsetX + label.normalizedX * videoRect.renderedW;
  const foot = videoRect.offsetY + label.normalizedFootY * videoRect.renderedH;
  const bottomEdge = videoRect.offsetY + videoRect.renderedH;
  const top = Math.max(videoRect.offsetY, Math.min(foot + TAG_GAP, bottomEdge - REVIEW_TAG_SIZE));
  const left = Math.max(videoRect.offsetX,
    Math.min(videoRect.offsetX + videoRect.renderedW - REVIEW_TAG_SIZE, centreX - REVIEW_TAG_SIZE / 2));
  return { left, top };
}

/**
 * 一帧里每个人的牌子放在脚下、放在头顶各在哪（spot），会不会贴到别人身上（clear）。
 * margin：横向离别人的人框多近就算压到；0 是牌子的中心真的落在别人身上。不知道人框多宽的旧数据，两侧都不算干净也不算压到（known 是 false）。
 */
function tagPlaces(labels: ReadonlyArray<TagLabel>, videoRect: VideoRect) {
  // 每个人在画面上占的那一块（整个人框，手臂也算：牌子的中心落在里面，看起来就像贴在这个人身上）。
  const bodies = labels.map((label) => {
    if (label.normalizedHalfWidth === undefined || label.normalizedY === undefined) return null;
    const half = label.normalizedHalfWidth * videoRect.renderedW;
    const centre = videoRect.offsetX + label.normalizedX * videoRect.renderedW;
    return {
      left: centre - half, right: centre + half,
      top: videoRect.offsetY + label.normalizedY * videoRect.renderedH,
      bottom: videoRect.offsetY + label.normalizedFootY * videoRect.renderedH,
    };
  });
  const spot = (self: number, side: TagSide): { left: number; top: number } => {
    const feet = reviewTagPosition(labels[self], videoRect);
    const own = bodies[self];
    return side === "feet" || !own ? feet : { left: feet.left, top: Math.max(videoRect.offsetY, own.top - TAG_GAP - REVIEW_TAG_SIZE) };
  };
  // 脚下那个位置只看站得比自己靠前的人：后面的人的脚比自己高，挨不着。
  const clear = (self: number, side: TagSide, margin: number): boolean => {
    const at = spot(self, side);
    const x = at.left + REVIEW_TAG_SIZE / 2;
    const y = at.top + REVIEW_TAG_SIZE / 2;
    return !bodies.some((body, other) => body !== null && other !== self &&
      (side === "head" || labels[other].normalizedFootY > labels[self].normalizedFootY) &&
      x > body.left - margin && x < body.right + margin && y > body.top && y < body.bottom);
  };
  return { spot, clear, known: (self: number) => bodies[self] !== null };
}

/** 单看这一帧：脚下干净就在脚下，不然头顶干净就在头顶，两边都不干净留在脚下。要空出半块牌子的余量才算干净。 */
function clearestSide(places: ReturnType<typeof tagPlaces>, self: number): TagSide {
  return !places.clear(self, "feet", REVIEW_TAG_SIZE / 2) && places.clear(self, "head", REVIEW_TAG_SIZE / 2) ? "head" : "feet";
}

/** 自己这一侧接下来至少这么久（秒）一直贴着别人，才换到另一侧。擦身而过的一下不换：宁可和别人叠一下，也不跳过去又跳回来。 */
const TAG_BLOCKED_SECONDS = 0.5;
/** 换过去以后至少停这么久（秒）。 */
const TAG_STAY_SECONDS = 1;
/** 一个人从画面上不见了这么久（秒）再出现，牌子重新挑一侧：中间没有牌子，看不出跳。 */
const TAG_FORGET_SECONDS = 1;

/**
 * 整段视频里每块牌子什么时候贴脚下、什么时候贴头顶。返回一个函数：给一个时刻，得到每个人（trackId）的牌子在哪一侧。
 *
 * 换边只有一种情形：自己这一侧接下来 TAG_BLOCKED_SECONDS 秒一直贴着别人，而另一侧这段时间都干净；换了以后至少停 TAG_STAY_SECONDS 秒。
 * 逐帧结果是整段都在手里的，所以往后看，不是等挡满了半秒才换：等的那半秒里，牌子正贴在挡住他的那个人身上，
 * 看的人会把 1 号认成 2 号（盲审第九轮 3.15；6 人 48 秒的样例上，等半秒比往后看多出 77 帧贴在别人身上，换边一次没少）。
 * 结果只看时刻，不看是播到这里、跳到这里还是拖到这里，所以拖时间条时牌子不会来回跳。
 *
 * still：画面停住了，要看清谁是谁：这一刻贴在别人身上、另一侧又干净的，换到干净的那一侧。
 */
export function planTagSides(frames: readonly NativePoseFrameDetection[], videoRect: VideoRect): (time: number, still?: boolean) => ReadonlyMap<string, TagSide> {
  const scenes = frames.flatMap((frame, i) => {
    if (!Number.isFinite(frame.timestamp) || !(frame.imageSize.width > 0 && frame.imageSize.height > 0)) return [];
    const labels = labelsIn(frames, i);
    return [{ time: frame.timestamp, labels, places: tagPlaces(labels, videoRect), indexOf: new Map(labels.map((label, index) => [label.trackId, index])), sides: new Map<string, TagSide>() }];
  }).sort((a, b) => a.time - b.time);
  /** 从第 at 帧起，这个人的 side 这一侧是不是一直贴着别人、另一侧一直干净。 */
  const mustLeave = (at: number, trackId: string, side: TagSide): boolean => {
    for (let i = at; i < scenes.length && scenes[i].time <= scenes[at].time + TAG_BLOCKED_SECONDS + 1e-6; i += 1) {
      const self = scenes[i].indexOf.get(trackId);
      if (self === undefined) continue;
      const { clear } = scenes[i].places;
      // 牌子有四分之一压在别人身上就算贴着；要去的那一侧，刚换过去时留半块牌子的余量，之后不真的落到别人身上就行。
      if (clear(self, side, REVIEW_TAG_SIZE / 4) || !clear(self, otherSide(side), i === at ? REVIEW_TAG_SIZE / 2 : 0)) return false;
    }
    return true;
  };
  const kept = new Map<string, { side: TagSide; since: number; seen: number }>();
  scenes.forEach((scene, at) => scene.labels.forEach(({ trackId }) => {
    const last = kept.get(trackId);
    const fresh = !last || scene.time - last.seen > TAG_FORGET_SECONDS;
    const before = fresh ? "feet" : last.side;
    const leave = (fresh || scene.time - last.since >= TAG_STAY_SECONDS - 1e-6) && mustLeave(at, trackId, before);
    const side = leave ? otherSide(before) : before;
    kept.set(trackId, { side, since: fresh || leave ? scene.time : last.since, seen: scene.time });
    scene.sides.set(trackId, side);
  }));
  return (time, still = false) => {
    const scene = scenes.reduce<(typeof scenes)[number] | null>((best, item) => (!best || Math.abs(item.time - time) < Math.abs(best.time - time) ? item : best), null);
    if (!scene) return new Map();
    if (!still) return scene.sides;
    return new Map([...scene.sides].map(([trackId, side]) => {
      const self = scene.indexOf.get(trackId)!;
      const { clear } = scene.places;
      return [trackId, !clear(self, side, 0) && clear(self, otherSide(side), REVIEW_TAG_SIZE / 2) ? otherSide(side) : side];
    }));
  };
}

/** 一块牌子画在哪；side 是贴在哪一侧，travel 是脚下和头顶两处隔多高（换边时从那一处滑过来）。 */
interface TagSpot { left: number; top: number; side: TagSide; travel: number }

/**
 * 一帧里所有编号牌的位置，顺序和 labels 一致。规则只有一条：牌子不能看起来贴在别人身上。
 * - 平时在自己脚下。前排的人脚下总是空的，牌子永远在脚下；不往头顶挪（前排的头顶正好是后排的人）。
 * - 后排的人脚被前排挡住时，脚下那个位置正好是前排的人的胸口或脸：这时改贴在自己头顶上方（后排的头顶露在外面）。
 *   头顶那里又是更后面一排的人时（三排），两边都不干净，留在脚下。
 * - 两块牌子叠在一起时，靠前的人（脚更低）不动，靠后的那块在同一排横着让开，这一排放不下才往上让一排。
 * （2026-12-23 走查和盲审：脚下的牌子压在前排胸口、头顶的牌子压在后排身上，两种都被看成「编号认错了」。）
 * sides：每个人此刻贴哪一侧（planTagSides）；没给的人单看这一帧挑。
 */
export function reviewTagPositions(
  labels: ReadonlyArray<TagLabel>,
  videoRect: VideoRect,
  sides?: ReadonlyMap<string, TagSide>,
): TagSpot[] {
  const minLeft = videoRect.offsetX;
  const maxLeft = videoRect.offsetX + videoRect.renderedW - REVIEW_TAG_SIZE;
  const step = REVIEW_TAG_SIZE + TAG_CLEARANCE;
  const placed: Array<{ left: number; top: number }> = [];
  const result: TagSpot[] = labels.map(() => ({ left: 0, top: 0, side: "feet", travel: 0 }));
  const overlaps = (a: { left: number; top: number }, b: { left: number; top: number }) =>
    Math.abs(a.left - b.left) < step && Math.abs(a.top - b.top) < step;
  const places = tagPlaces(labels, videoRect);
  // 靠前的人先放：脚更低的在前；一样低时按横向位置，结果不随输入顺序变。
  const order = labels.map((label, index) => ({ label, index }))
    .sort((a, b) => b.label.normalizedFootY - a.label.normalizedFootY || a.label.normalizedX - b.label.normalizedX || a.index - b.index);
  for (const { label, index } of order) {
    const side = !places.known(index) ? "feet" : (label.trackId !== undefined ? sides?.get(label.trackId) : undefined) ?? clearestSide(places, index);
    const base = places.spot(index, side);
    let spot = base;
    // 先在这一排找空位（紧挨着挡路的牌子，离自己最近的优先）；这一排满了才往上一排。
    search: for (let row = 0; row <= placed.length; row++) {
      const top = Math.max(videoRect.offsetY, base.top - row * step);
      const beside = placed.filter((other) => Math.abs(other.top - top) < step).flatMap((other) => [other.left + step, other.left - step]);
      const lefts = [base.left, ...beside].filter((left) => left >= minLeft && left <= maxLeft)
        .sort((a, b) => Math.abs(a - base.left) - Math.abs(b - base.left));
      for (const left of lefts) {
        const candidate = { left, top };
        if (!placed.some((other) => overlaps(candidate, other))) { spot = candidate; break search; }
      }
    }
    placed.push(spot);
    result[index] = { ...spot, side, travel: places.spot(index, "feet").top - places.spot(index, "head").top };
  }
  return result;
}
