import {
  ANCHOR_MIN_GAP_S,
  anchorBoxesAt,
  anchorCandidateTimes,
  type IdentityLabel,
  type IdentityVideo,
} from "./identity";

/**
 * 逐次挑点名时刻。
 *
 * 冻结设计的规则只数框：按（|框数 − 人数|、框间最大重叠、时间）升序，相邻时刻间隔 ≥ 20 秒。
 * 画面里有伴舞时这条规则会失手：主舞排成纵队只露出一个人，伴舞把框数凑够，被挡住的人没有框，
 * 重叠反而最小（2026-11-11 真机，132 秒那段视频的 85 秒）。
 *
 * 所以从第二次点名起，先看「已点到的舞者此刻有几位没有编号」（用到目前为止的点击跑一遍身份阶段得到），
 * 缺得少的排前面；并列时才按冻结规则排。第一次点名还不知道谁是主舞，仍按冻结规则。
 * 没有伴舞、每个候选时刻都认得全的视频上，顺序与冻结规则相同。
 * 用户可以把不合适的时刻换掉（rejected）。
 */
export function pickNextAnchorTime(
  video: IdentityVideo,
  expectedPeople: number,
  chosen: number[],
  rejected: number[],
  labels: IdentityLabel[] | null,
): number | null {
  const labelled = new Map<number, Set<number>>();
  for (const label of labels ?? []) {
    let dancers = labelled.get(label.pos);
    if (!dancers) {
      dancers = new Set();
      labelled.set(label.pos, dancers);
    }
    dancers.add(label.dancer);
  }
  let best: { time: number; key: [number, number, number, number] } | null = null;
  for (const time of anchorCandidateTimes(video)) {
    if (rejected.some((other) => Math.abs(other - time) < 1e-6)) continue;
    if (chosen.some((other) => Math.abs(other - time) < ANCHOR_MIN_GAP_S - 1e-9)) continue;
    const at = anchorBoxesAt(video, time);
    if (!at || at.boxes.length === 0) continue;
    const missing = labels ? Math.max(0, expectedPeople - (labelled.get(at.pos)?.size ?? 0)) : 0;
    const key: [number, number, number, number] = [
      missing, Math.abs(at.boxes.length - expectedPeople), maxOverlap(at.boxes.map((box) => box.bbox)), time,
    ];
    if (!best || compare(key, best.key) < 0) best = { time, key };
  }
  return best ? best.time : null;
}

function compare(a: number[], b: number[]): number {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function maxOverlap(boxes: Array<[number, number, number, number]>): number {
  let best = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const inter = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
        Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
      const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
      if (union > 0) best = Math.max(best, inter / union);
    }
  }
  return best;
}

/**
 * 点名时每个点有没有问题（按编号排列，没问题为 null）。规则和识别用的 labelAnchor 一致：
 * 一个点必须正好落在一个人框里，而且这个框不能同时被另一个编号点中；否则这次点击在识别时会被丢掉。
 * 坐标都是归一化的。
 */
export function describeClickProblems(
  boxes: Array<{ x1: number; y1: number; x2: number; y2: number }>,
  points: Array<{ x: number; y: number } | null | undefined>,
): Array<string | null> {
  const hits = points.map((point) => point
    ? boxes.flatMap((box, index) => box.x1 <= point.x && point.x <= box.x2 && box.y1 <= point.y && point.y <= box.y2 ? [index] : [])
    : null);
  return hits.map((hit, index) => {
    if (!hit) return null;
    if (hit.length === 0) return "没有点在人身上（要点在蓝框里）；这个人没有蓝框的话请标\u201c看不见\u201d";
    if (hit.length > 1) return "点在了两个人重叠的地方，请点只属于这个人的部位";
    const other = hits.findIndex((item, at) => at !== index && item?.length === 1 && item[0] === hit[0]);
    return other >= 0 ? `和 ${other + 1} 号点在了同一个人身上` : null;
  });
}

/** 逐帧编号的覆盖：每帧有编号的人数（最多 K）之和 ÷（K × 帧数）。 */
export function labelCoverage(labels: Array<{ pos: number; dancer: number }>, frameCount: number, expectedPeople: number): number {
  if (frameCount <= 0 || expectedPeople <= 0) return 0;
  const perFrame = new Map<number, Set<number>>();
  for (const label of labels) {
    let set = perFrame.get(label.pos);
    if (!set) perFrame.set(label.pos, (set = new Set()));
    set.add(label.dancer);
  }
  let total = 0;
  for (const set of perFrame.values()) total += Math.min(set.size, expectedPeople);
  return total / (expectedPeople * frameCount);
}
