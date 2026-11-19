// 主模型（不用颜色）的逐帧多人跟踪器，2026-11-18 Winter 决定替换冻结设计里过于保守的逐帧连框
// （buildTracklets：互相重叠时要求 IoU ≥ 0.7，12 人视频里一段轨迹中位只有 0.4 秒）。
//
// 思路同 ByteTrack（也同 2026-11 删掉的原生 SelectedTargetTracker.swift）：只预测中心的匀速运动（框的大小保持），
// 先配高分框再配低分框，人丢了以后保留 bufferSeconds 再找回来。和 ByteTrack 不同的是
// 「有歧义就不接」：某个框与某条轨迹最匹配，但另一条轨迹（或另一个框）几乎一样近时，
// 这条轨迹就此结束、框另起一条新轨迹，交给后面的规则或颜色补号。这样宁可断开也不互换。
//
// 不属于冻结设计；参数只在开发集上看过，没有留出数据验证。

import type { PreparedFrames } from "./prepare";

export interface TrackerParams {
  /** 丢失后保留多久还能接回（秒） */
  bufferSeconds: number;
  /** 先配的高分框门槛；低于它的框第二轮再配 */
  highScore: number;
  /**
   * 代价 = 预测中心到框中心的距离（人框高度）+ (1 − IoU)。
   * 允许的最大代价 = gateBase + gatePerSecond × 离上次匹配的秒数。
   */
  gateBase: number;
  gatePerSecond: number;
  /** 第二近的（另一条轨迹或另一个框）至少要比最近的远这么多，否则算有歧义 */
  margin: number;
  /** 速度平滑（新测到的速度占的比例）与上限（人框高度 / 秒） */
  velocityBlend: number;
  maxSpeed: number;
  /**
   * 拥挤保护（「自动」模式）：框或轨迹上一帧的框和别人重叠（prepare 里的 overlapped）时，
   * 退回冻结设计那样保守：只接紧挨着的下一帧，且预测框与新框的 IoU 至少 crowdMinIou。
   * 不设 = 不分拥挤与否，一律按速度预测接（「积极跟踪」模式）。
   */
  crowdMinIou?: number;
  /** 拥挤的另一种判断：预测中心周围 crowdRadius 个人框高度内还有别的框。不设 = 只看重叠。 */
  crowdRadius?: number;
}

export const TRACKER_DEFAULTS: Readonly<TrackerParams> = Object.freeze({
  bufferSeconds: 0.3,
  highScore: 0.5,
  gateBase: 0.7,
  gatePerSecond: 0.6,
  margin: 0.3,
  velocityBlend: 0.5,
  maxSpeed: 1.5,
});

interface Track {
  refs: number[];
  cx: number;
  cy: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  last: number;
  closed: boolean;
}

function iouBox(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number): number {
  const w = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const h = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = w * h;
  const union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter;
  return union > 0 ? inter / union : 0;
}

/** 跟踪结果，形状与 buildTracklets 相同：每条轨迹是按时间升序的全局检测编号。 */
export function trackDetections(
  frames: PreparedFrames,
  T: TrackerParams = TRACKER_DEFAULTS,
): { tracklets: Int32Array[]; trackletOf: Int32Array } {
  const { frameCount, frameStart, bbox, pts, score, overlapped } = frames;
  const step = frameCount > 1 ? (pts[frameCount - 1] - pts[0]) / (frameCount - 1) : 0.1;
  const tracks: Track[] = [];
  const open: number[] = [];

  // 本帧里除 g 以外，中心离 (x, y) 不到 r 的框
  const othersNear = (g: number, x: number, y: number, r: number): boolean => {
    const pos = frames.detPos[g];
    for (let o = frameStart[pos]; o < frameStart[pos + 1]; o += 1) {
      if (o === g) continue;
      const ox = (bbox[o * 4] + bbox[o * 4 + 2]) / 2;
      const oy = (bbox[o * 4 + 1] + bbox[o * 4 + 3]) / 2;
      if (Math.hypot(ox - x, oy - y) < r) return true;
    }
    return false;
  };

  const cost = (track: Track, g: number, t: number): number => {
    const dt = Math.max(0, t - track.last);
    const px = track.cx + track.vx * dt;
    const py = track.cy + track.vy * dt;
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    const h = Math.max(track.h, y2 - y1, 1e-6);
    const d = Math.hypot((x1 + x2) / 2 - px, (y1 + y2) / 2 - py) / h;
    const overlap = iouBox(px - track.w / 2, py - track.h / 2, px + track.w / 2, py + track.h / 2, x1, y1, x2, y2);
    if (T.crowdMinIou !== undefined && (overlapped[g] || overlapped[track.refs[track.refs.length - 1]] ||
      (T.crowdRadius !== undefined && othersNear(g, px, py, track.h * T.crowdRadius)))) {
      if (dt > step * 1.5 || overlap < T.crowdMinIou) return Infinity;
    }
    const c = d + (1 - overlap);
    return c <= T.gateBase + T.gatePerSecond * dt + 1e-9 ? c : Infinity;
  };

  const start = (g: number, t: number) => {
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    tracks.push({ refs: [g], cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, w: x2 - x1, h: y2 - y1, vx: 0, vy: 0, last: t, closed: false });
    open.push(tracks.length - 1);
  };

  const extend = (track: Track, g: number, t: number) => {
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const dt = t - track.last;
    if (dt > 1e-6 && dt <= 1.0) {
      let vx = (cx - track.cx) / dt;
      let vy = (cy - track.cy) / dt;
      const h = Math.max(y2 - y1, 1e-6);
      const speed = Math.hypot(vx, vy) / h;
      if (speed > T.maxSpeed) { vx *= T.maxSpeed / speed; vy *= T.maxSpeed / speed; }
      track.vx = track.vx * (1 - T.velocityBlend) + vx * T.velocityBlend;
      track.vy = track.vy * (1 - T.velocityBlend) + vy * T.velocityBlend;
    }
    track.cx = cx; track.cy = cy; track.w = x2 - x1; track.h = y2 - y1; track.last = t;
    track.refs.push(g);
  };

  for (let pos = 0; pos < frameCount; pos += 1) {
    const t = pts[pos];
    // 丢失太久的轨迹关掉
    for (let i = open.length - 1; i >= 0; i -= 1) {
      const track = tracks[open[i]];
      if (t - track.last > T.bufferSeconds + 1e-9) { track.closed = true; open.splice(i, 1); }
    }
    const dets: number[] = [];
    for (let g = frameStart[pos]; g < frameStart[pos + 1]; g += 1) dets.push(g);
    const usedDet = new Set<number>();
    const usedTrack = new Set<number>();
    // 本帧被判为有歧义的轨迹：本帧结束，不再参与后面的配对
    const ambiguous = new Set<number>();
    for (const stage of [0, 1]) {
      const pool = dets.filter((g) => !usedDet.has(g) && (stage === 0 ? score[g] >= T.highScore : score[g] < T.highScore));
      const rows = open.filter((k) => !usedTrack.has(k) && !ambiguous.has(k));
      if (!pool.length || !rows.length) continue;
      const C = new Float64Array(rows.length * pool.length);
      const pairs: number[] = [];
      for (let r = 0; r < rows.length; r += 1) {
        for (let c = 0; c < pool.length; c += 1) {
          const v = cost(tracks[rows[r]], pool[c], t);
          C[r * pool.length + c] = v;
          if (Number.isFinite(v)) pairs.push(r * pool.length + c);
        }
      }
      pairs.sort((a, b) => C[a] - C[b] || a - b);
      const rowDone = new Uint8Array(rows.length);
      const colDone = new Uint8Array(pool.length);
      for (const p of pairs) {
        const r = Math.floor(p / pool.length);
        const c = p - r * pool.length;
        if (rowDone[r] || colDone[c]) continue;
        // 歧义：同一个框的其他候选轨迹、同一条轨迹的其他候选框（含已被别人拿走的）
        let rival = Infinity;
        for (let o = 0; o < rows.length; o += 1) if (o !== r && !rowDone[o]) rival = Math.min(rival, C[o * pool.length + c]);
        for (let o = 0; o < pool.length; o += 1) if (o !== c) rival = Math.min(rival, C[r * pool.length + o]);
        if (rival - C[p] < T.margin) {
          rowDone[r] = 1;
          ambiguous.add(rows[r]);
          continue;
        }
        rowDone[r] = 1;
        colDone[c] = 1;
        usedTrack.add(rows[r]);
        usedDet.add(pool[c]);
        extend(tracks[rows[r]], pool[c], t);
      }
    }
    // 有歧义的轨迹到此为止
    for (const k of ambiguous) {
      if (usedTrack.has(k)) continue;
      tracks[k].closed = true;
      const i = open.indexOf(k);
      if (i >= 0) open.splice(i, 1);
    }
    for (const g of dets) if (!usedDet.has(g)) start(g, t);
  }

  const order = tracks.map((_, i) => i).sort((a, b) => tracks[a].refs[0] - tracks[b].refs[0]);
  const trackletOf = new Int32Array(frames.detectionCount).fill(-1);
  const tracklets = order.map((k, id) => {
    const refs = Int32Array.from(tracks[k].refs);
    for (let i = 0; i < refs.length; i += 1) trackletOf[refs[i]] = id;
    return refs;
  });
  return { tracklets, trackletOf };
}
