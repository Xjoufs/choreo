import type { FormationDancer } from "../../types/formation";
import type { NativePoseFrameDetection } from "../../types/nativePose";
import type { VideoRect } from "../../types/video";

export interface ReviewVideoLabel {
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
  if (!Number.isFinite(input.currentTime)) return [];
  if (!Number.isFinite(input.sampleFps) || input.sampleFps <= 0) return [];

  const frame = nearestFrame(input.frames, input.currentTime);
  if (!frame || Math.abs(frame.timestamp - input.currentTime) > 0.55 / input.sampleFps) {
    return [];
  }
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
  const labels = frame.persons.flatMap((person): ReviewVideoLabel[] => {
    if (person.trackingState === "lost" ||
        !Number.isFinite(person.confidence) || person.confidence <= 0 ||
        !Number.isFinite(person.identityConfidence) || person.identityConfidence <= 0) return [];
    const dancerId = dancerByTrack.get(person.trackId);
    if (dancerId === undefined) return [];

    const { x1, y1, x2, y2 } = person.bbox;
    if (![x1, y1, x2, y2].every(Number.isFinite)) return [];
    if (x1 < 0 || y1 < 0 || x2 > frame.imageSize.width || y2 > frame.imageSize.height) {
      return [];
    }
    if (x2 <= x1 || y2 <= y1) return [];

    return [{
      dancerId,
      trackId: person.trackId,
      normalizedX: ((x1 + x2) / 2) / frame.imageSize.width,
      normalizedY: y1 / frame.imageSize.height,
      normalizedFootY: y2 / frame.imageSize.height,
      normalizedHalfWidth: ((x2 - x1) / 2) / frame.imageSize.width,
    }];
  });

  return labels.sort((left, right) =>
    left.dancerId - right.dancerId || left.trackId.localeCompare(right.trackId),
  );
}

function nearestFrame(
  frames: NativePoseFrameDetection[],
  currentTime: number,
): NativePoseFrameDetection | null {
  let nearest: NativePoseFrameDetection | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    if (!Number.isFinite(frame.timestamp)) continue;
    const candidateDistance = Math.abs(frame.timestamp - currentTime);
    if (candidateDistance < distance) {
      nearest = frame;
      distance = candidateDistance;
    }
  }
  return nearest;
}

/** 编号牌的边长。小一点：手机上一个人只有几十像素高。 */
export const REVIEW_TAG_SIZE = 20;
const TAG_GAP = 2;
/** 两块牌子之间至少留的缝。 */
const TAG_CLEARANCE = 1;

type TagLabel = Pick<ReviewVideoLabel, "normalizedX" | "normalizedFootY"> & Partial<Pick<ReviewVideoLabel, "normalizedY" | "normalizedHalfWidth" | "trackId">>;

/** 播放时每个人的牌子上一刻贴在哪一侧（按 trackId 记）。 */
export type TagSides = Map<string, "feet" | "head">;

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
 * 一帧里所有编号牌的位置，顺序和 labels 一致。规则只有一条：牌子不能看起来贴在别人身上。
 * - 平时在自己脚下。前排的人脚下总是空的，牌子永远在脚下；不往头顶挪（前排的头顶正好是后排的人）。
 * - 后排的人脚被前排挡住时，脚下那个位置正好是前排的人的胸口或脸：这时改贴在自己头顶上方（后排的头顶露在外面）。
 *   头顶那里又是更后面一排的人时（三排），两边都不干净，留在脚下。
 * - 两块牌子叠在一起时，靠前的人（脚更低）不动，靠后的那块在同一排横着让开，这一排放不下才往上让一排。
 * （2026-12-23 走查和盲审：脚下的牌子压在前排胸口、头顶的牌子压在后排身上，两种都被看成「编号认错了」。）
 */
export function reviewTagPositions(
  labels: ReadonlyArray<TagLabel>,
  videoRect: VideoRect,
  sides?: TagSides,
): Array<{ left: number; top: number }> {
  const minLeft = videoRect.offsetX;
  const maxLeft = videoRect.offsetX + videoRect.renderedW - REVIEW_TAG_SIZE;
  const step = REVIEW_TAG_SIZE + TAG_CLEARANCE;
  const placed: Array<{ left: number; top: number }> = [];
  const result: Array<{ left: number; top: number }> = labels.map(() => ({ left: 0, top: 0 }));
  const overlaps = (a: { left: number; top: number }, b: { left: number; top: number }) =>
    Math.abs(a.left - b.left) < step && Math.abs(a.top - b.top) < step;
  // 每个人在画面上占的那一块（整个人框，手臂也算：牌子的中心落在里面，看起来就像贴在这个人身上）。不知道框多宽的旧数据没有。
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
  /** 牌子放在 spot 时，中心是不是落在别人身上；onlyInFront 时只看站得比自己靠前的人。margin：横向离人框多近就算压到。 */
  const onSomeoneElse = (spot: { left: number; top: number }, self: number, onlyInFront: boolean, margin: number) => {
    const x = spot.left + REVIEW_TAG_SIZE / 2;
    const y = spot.top + REVIEW_TAG_SIZE / 2;
    return bodies.some((body, other) => body !== null && other !== self &&
      (!onlyInFront || labels[other].normalizedFootY > labels[self].normalizedFootY) &&
      x > body.left - margin && x < body.right + margin && y > body.top && y < body.bottom);
  };
  // 靠前的人先放：脚更低的在前；一样低时按横向位置，结果不随输入顺序变。
  const order = labels.map((label, index) => ({ label, index }))
    .sort((a, b) => b.label.normalizedFootY - a.label.normalizedFootY || a.label.normalizedX - b.label.normalizedX || a.index - b.index);
  for (const { label, index } of order) {
    let base = reviewTagPosition(label, videoRect);
    const own = bodies[index];
    if (own) {
      const feet = base;
      const head = { left: base.left, top: Math.max(videoRect.offsetY, own.top - TAG_GAP - REVIEW_TAG_SIZE) };
      const clear = (side: "feet" | "head", margin: number) => !onSomeoneElse(side === "feet" ? feet : head, index, side === "feet", margin);
      const before = label.trackId === undefined ? undefined : sides?.get(label.trackId);
      // 挑新的一侧：牌子横向有一点压到人框就不算干净（半块牌子的余量）。已经贴着的那一侧：牌子中心真的落到别人身上才离开，
      // 两个条件不一样宽，人在边界上晃时不会来回跳。
      const side = before && clear(before, 0) ? before
        : clear("feet", REVIEW_TAG_SIZE / 2) ? "feet" : clear("head", REVIEW_TAG_SIZE / 2) ? "head" : before ?? "feet";
      if (side === "head") base = head;
      if (label.trackId !== undefined) sides?.set(label.trackId, side);
    }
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
    result[index] = spot;
  }
  return result;
}
