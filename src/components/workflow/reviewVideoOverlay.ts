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
  /** 用户在「几号是谁」里选中了这个编号：画面上的编号牌放大、换色。 */
  highlighted?: boolean;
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

/**
 * 一块编号牌自己该在哪：这个人的脚下（人框底边之下），不挡脸和身体。
 * 脚贴着画面底边、下面放不下时，压在画面底边以内（盖住一点脚面），仍然在自己脚边。
 * 不挪到头顶：前排的人头顶正好是后排的人，牌子挪上去就像贴在了别人身上（2026-12-23 走查）。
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
 * 一帧里所有编号牌的位置，顺序和 labels 一致。
 * 先各自放在自己脚下；两块牌子叠在一起时，靠前的人（脚更低）不动，靠后的那块在同一排横着让开，
 * 这一排放不下才往上让一排。牌子始终挨着自己的脚，不会跑到别人身上。
 */
export function reviewTagPositions(
  labels: ReadonlyArray<Pick<ReviewVideoLabel, "normalizedX" | "normalizedFootY">>,
  videoRect: VideoRect,
): Array<{ left: number; top: number }> {
  const minLeft = videoRect.offsetX;
  const maxLeft = videoRect.offsetX + videoRect.renderedW - REVIEW_TAG_SIZE;
  const step = REVIEW_TAG_SIZE + TAG_CLEARANCE;
  const placed: Array<{ left: number; top: number }> = [];
  const result: Array<{ left: number; top: number }> = labels.map(() => ({ left: 0, top: 0 }));
  const overlaps = (a: { left: number; top: number }, b: { left: number; top: number }) =>
    Math.abs(a.left - b.left) < step && Math.abs(a.top - b.top) < step;
  // 靠前的人先放：脚更低的在前；一样低时按横向位置，结果不随输入顺序变。
  const order = labels.map((label, index) => ({ label, index }))
    .sort((a, b) => b.label.normalizedFootY - a.label.normalizedFootY || a.label.normalizedX - b.label.normalizedX || a.index - b.index);
  for (const { label, index } of order) {
    const base = reviewTagPosition(label, videoRect);
    let spot = base;
    // 先在自己脚下这一排找空位（紧挨着挡路的牌子，离自己最近的优先）；这一排满了才往上一排。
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
