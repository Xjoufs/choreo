import type { IdentityVideo } from "./prepare";

// 归一化到一个人框的高度。横向已经走开，回借旧框才容易把编号压到别人身上。
const MIN_TRAVEL = 0.25;
const MAX_GAP_SECONDS = 1;
const MAX_SPEED = 1.5;
const MAX_STEP = 0.22;
const MAX_DISTANCE = 0.15;
const MIN_MARGIN = 0.08;
const MIN_ENDPOINT_SCORE = 0.75;
const MIN_BOX_SCORE = 0.8;

type Box = { pos: number; det: number };
type GapLabel = Box & { dancer: number; source: "rule1"; mergeTime: number; frameOnly: true };
type Candidate = { label: GapLabel; g: number; fromX: number; toX: number };
type Position = { x: number; y: number; height: number };

function distance(a: Position, b: Position): number {
  return Math.hypot(a.x - b.x, a.y - b.y, 0.35 * (a.height - b.height)) / a.height;
}

/**
 * 两侧已有连续编号，中间恰好缺一小段。用两端估计应该去哪里找，只认本帧实际检测到的框。
 * 先独立找，再去掉争抢同一框和只有单帧证据的候选。新推断不再作为下一轮依据。
 */
export function labelsAcrossShortGaps(video: IdentityVideo, K: number, result: {
  labels: ReadonlyArray<Box & { dancer: number; mergeTime?: number }>;
  anchorFrameTimes: readonly number[];
  excludedDetections?: readonly Box[];
}): GapLabel[] {
  const { bbox, pts, frameStart, detRawIndex, score } = video;
  const rows = Array.from({ length: video.frameCount }, () => new Map<number, number>());
  const taken = new Set<number>();
  const anchors = new Set(result.anchorFrameTimes);
  const index = ({ pos, det }: Box) => {
    for (let g = frameStart[pos]; g < frameStart[pos + 1]; g++) if (detRawIndex[g] === det) return g;
    return -1;
  };
  for (const label of result.labels) {
    const row = rows[label.pos];
    const g = index(label);
    taken.add(g);
    // 有争议的号不能当两端证据，也不能当成空缺。
    row.set(label.dancer, row.has(label.dancer) || label.mergeTime !== undefined ? -1 : g);
  }
  for (const box of result.excludedDetections ?? []) taken.add(index(box));
  const point = (g: number): Position => ({
    x: (bbox[g * 4] + bbox[g * 4 + 2]) / 2, y: bbox[g * 4 + 3], height: bbox[g * 4 + 3] - bbox[g * 4 + 1],
  });
  const offers: Candidate[][] = rows.map(() => []);
  const last = new Map<number, number>();
  for (let end = 0; end < rows.length; end++) {
    for (const [dancer, right] of rows[end]) {
      const start = last.get(dancer);
      last.set(dancer, end);
      if (start === undefined || end - start < 3 || right < 0) continue;
      const duration = pts[end] - pts[start];
      if (!(duration > 0 && duration <= MAX_GAP_SECONDS + 1e-6)) continue;
      const left = rows[start].get(dancer)!;
      const before = rows[start - 1]?.get(dancer) ?? -1;
      const after = rows[end + 1]?.get(dancer) ?? -1;
      if (left < 0 || before < 0 || after < 0 || score[left] < MIN_ENDPOINT_SCORE || score[right] < MIN_ENDPOINT_SCORE) continue;
      const a = point(left), b = point(right);
      if (Math.abs(a.x - b.x) < MIN_TRAVEL * a.height || Math.abs(a.height - b.height) > 0.25 * a.height ||
          distance(a, point(before)) > MAX_STEP || distance(b, point(after)) > MAX_STEP || distance(a, b) > MAX_SPEED * duration) continue;
      for (let pos = start + 1; pos < end; pos++) {
        if (anchors.has(pts[pos]) || frameStart[pos + 1] - frameStart[pos] > K) continue;
        const t = (pts[pos] - pts[start]) / duration;
        const expected = {
          x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), height: a.height + t * (b.height - a.height),
        };
        let best = Infinity, second = Infinity, found = -1;
        // 已占用、已否决的框也要一起比，最近的不能用时就放弃，不能顺延拿第二近的。
        for (let g = frameStart[pos]; g < frameStart[pos + 1]; g++) {
          const d = distance(expected, point(g));
          if (d < best) { second = best; best = d; found = g; }
          else if (d < second) second = d;
        }
        if (found < 0 || best > MAX_DISTANCE || second - best < MIN_MARGIN || taken.has(found) || score[found] < MIN_BOX_SCORE) continue;
        const label: GapLabel = { pos, det: detRawIndex[found], dancer, source: "rule1", mergeTime: pts[start], frameOnly: true };
        offers[pos].push({ label, g: found, fromX: a.x, toX: b.x });
      }
    }
  }
  const unique = offers.map(row => row.filter(a => !row.some(b => a !== b && b.g === a.g)));
  const stable = unique.map((row, pos) => row.filter(a => [pos - 1, pos + 1].some(i =>
    unique[i]?.some(b => b.label.dancer === a.label.dancer && b.label.mergeTime === a.label.mergeTime &&
      distance(point(a.g), point(b.g)) < MAX_STEP))));
  // 只有两人反向移动、左右次序对调，而且同一帧各自都有独立真框，才是这里要修的交叉。
  return stable.flatMap(row => row.filter(a => row.some(b =>
    (a.fromX - b.fromX) * (a.toX - b.toX) < 0 && (a.toX - a.fromX) * (b.toX - b.fromX) < 0,
  )).map(candidate => candidate.label));
}
