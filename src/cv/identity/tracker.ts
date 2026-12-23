// 主模型（不用颜色）的逐帧多人跟踪器，2026-11-18 Winter 决定替换冻结设计里过于保守的逐帧连框
// （buildTracklets：互相重叠时要求 IoU ≥ 0.7，12 人视频里一段轨迹中位只有 0.4 秒）。
//
// 思路同 ByteTrack（也同 2026-11 删掉的原生 SelectedTargetTracker.swift）：只预测中心的匀速运动（框的大小保持），
// 先配高分框再配低分框，人丢了以后保留 bufferSeconds 再找回来。和 ByteTrack 不同的是
// 「有歧义就不接」：某个框与某条轨迹最匹配，但另一条轨迹（或另一个框）几乎一样近时，
// 这条轨迹就此结束、框另起一条新轨迹，交给后面的规则或颜色补号。这样宁可断开也不互换。
//
// 不属于冻结设计；参数只在开发集上看过，没有留出数据验证。

import { BODY_LENGTH_TO_HEIGHT_RATIO } from "../bodyPoints";
import type { PreparedFrames } from "./preparedFrames";

/**
 * 并框事件（跟踪层，2026-11-30 修串号）：当帧刚丢的轨迹（lost）上一帧的框，与一条继续存在的轨迹（kept）
 * 上一帧的框挨得很近（中心距离 < MERGE_NEAR_HEIGHTS 个人高），多半是两人挤成了一个框。
 * 同一帧里相连的几对合成一个事件（三人及以上挤在一起算一个）。只记录，不改变跟踪结果。
 * tracks / lost / kept 是 trackDetections 返回的轨迹编号（tracklets 的下标）。
 */
export interface TrackMergeEvent {
  /** 刚丢的那一帧的时刻（秒） */
  time: number;
  /** 那一帧的位置（帧下标） */
  pos: number;
  /** 涉及的轨迹：刚丢的在前、继续存在的在后，各自升序 */
  tracks: number[];
  lost: number[];
  kept: number[];
  /** 事件前一帧各轨迹的框（全局检测编号，与 tracks 一一对应；找不到为 -1） */
  dets: number[];
  /** 挤在一起的位置（前一帧继续存在的轨迹的框中心，像素）和框高 */
  cx: number;
  cy: number;
  h: number;
}

/** 并框判定：两框中心距离小于这么多个人高（人高优先用髋到踝 × 2.1，否则框高）。 */
export const MERGE_NEAR_HEIGHTS = 0.5;

interface RawMergeEvent {
  time: number;
  pos: number;
  lost: number[];
  kept: number[];
}

/** 一帧里的并框对（刚丢的轨迹, 继续存在的轨迹）按相连关系合成事件。 */
function groupMergePairs(pairs: Array<[number, number]>, pos: number, time: number): RawMergeEvent[] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) as number;
    return r;
  };
  const add = (x: number) => { if (!parent.has(x)) parent.set(x, x); };
  for (const [a, b] of pairs) {
    add(a);
    add(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const lostSet = new Set(pairs.map(([a]) => a));
  const groups = new Map<number, RawMergeEvent>();
  for (const x of Array.from(parent.keys()).sort((p, q) => p - q)) {
    const r = find(x);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = { time, pos, lost: [], kept: [] }));
    (lostSet.has(x) ? g.lost : g.kept).push(x);
  }
  return Array.from(groups.values());
}

export interface TrackerParams {
  /** 丢失后保留多久还能接回（秒） */
  bufferSeconds: number;
  /** 先配的高分框门槛；低于它的框第二轮再配 */
  highScore: number;
  /**
   * 代价 = 预测中心到框中心的距离（人框高度）+ (1 − IoU) + OCM 方向代价 + 身高弱线索代价。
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
  /** OCM（观测中心动量）方向一致性惩罚权重：ocmWeight × (夹角 / π)。0 或不设 = 关闭。 */
  ocmWeight?: number;
  /** 触发 OCM 的最小观测速度（人框高度 / 秒），低于此值视为静止不计方向角。 */
  ocmMinSpeed?: number;
  /** 触发 OCM 的最小候选位移（人框高度），避免静止抖动产生随机夹角。 */
  ocmMinDisp?: number;
  /** OCM 计算观测速度的回看窗口（秒，对应 OC-SORT 的 Δt）。 */
  ocmWindow?: number;
  /** 身高弱线索权重（优先用髋到踝长度，无关键点时用低分位框高）。 */
  heightWeight?: number;
  /** 无关键点时用于表征身高的框高分位数（默认 0.25，抗举手/甩发撑大）。 */
  heightQuantile?: number;
  /** ORU（遮挡后恢复）：用遮挡前干净观测与速度外推接回重新出现的舞者，并在接回后重估速度。 */
  oruRecovery?: boolean;
}

/**
 * 主模型逐帧跟踪器默认参数（在开发集 6 段与 test2/test2-b 上标定）：
 * - bufferSeconds = 0.4：覆盖 10 Hz 下 2–4 帧的典型交叉遮挡（0.3s 漏接 4 帧遮挡，0.5s 在密集中易误接）；
 * - margin = 0.35：加入 OCM（0.35）与身高弱线索（0.20）后总代价值域略扩，同步从 0.30 调到 0.35 保持歧义安全垫；
 * - ocmWeight = 0.35 / ocmMinSpeed = 0.25 / ocmMinDisp = 0.06 / ocmWindow = 0.3：OC-SORT 观测中心动量（Δt=3 帧），
 *   静止抖动不罚、交叉反向给足方向代价；
 * - heightWeight = 0.20 / heightQuantile = 0.25：小权重身高弱线索（有关键点用髋到踝，否则 25% 低分位框高），只在位置相近时消歧；
 * - oruRecovery = true：活跃轨迹优先于丢失轨迹级联匹配，遮挡后用遮挡前干净观测和速度外推接回并重估速度。
 */
export const TRACKER_DEFAULTS: Readonly<TrackerParams> = Object.freeze({
  bufferSeconds: 0.4,
  highScore: 0.5,
  gateBase: 0.7,
  gatePerSecond: 0.6,
  margin: 0.35,
  velocityBlend: 0.5,
  maxSpeed: 1.5,
  ocmWeight: 0.35,
  ocmMinSpeed: 0.25,
  ocmMinDisp: 0.06,
  ocmWindow: 0.3,
  heightWeight: 0.2,
  heightQuantile: 0.25,
  oruRecovery: true,
});

interface TrackObs {
  t: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  bodyLen: number;
  overlapped: boolean;
}

interface Track {
  refs: number[];
  obs: TrackObs[];
  cx: number;
  cy: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  last: number;
  closed: boolean;
}

const MAX_OBS_HISTORY = 20;

function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

function clampSpeed(vx: number, vy: number, h: number, maxSpeed: number): [number, number] {
  const speed = Math.hypot(vx, vy) / Math.max(h, 1e-6);
  if (speed > maxSpeed) {
    const k = maxSpeed / speed;
    return [vx * k, vy * k];
  }
  return [vx, vy];
}

function speedWeight(speed: number, minSpeed: number): number {
  const lo = minSpeed * 0.35;
  if (speed <= lo) return 0;
  if (speed >= minSpeed) return 1;
  return (speed - lo) / (minSpeed - lo);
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
): { tracklets: Int32Array[]; trackletOf: Int32Array; mergeEvents: TrackMergeEvent[] } {
  const { frameCount, frameStart, bbox, pts, score, overlapped, bodyLength } = frames;
  const step = frameCount > 1 ? (pts[frameCount - 1] - pts[0]) / (frameCount - 1) : 0.1;
  const ocmWeight = T.ocmWeight ?? 0;
  const ocmMinSpeed = T.ocmMinSpeed ?? 0.25;
  const ocmMinDisp = T.ocmMinDisp ?? 0.06;
  const ocmWindow = T.ocmWindow ?? 0.3;
  const heightWeight = T.heightWeight ?? 0;
  const heightQuantile = T.heightQuantile ?? 0.25;
  const oruRecovery = T.oruRecovery ?? false;
  const tracks: Track[] = [];
  const open: number[] = [];
  const rawEvents: RawMergeEvent[] = [];
  /** 人高：有可信髋到踝长度时按它估计站高，否则用框高（现有口径）。 */
  const personHeight = (o: TrackObs): number =>
    Number.isFinite(o.bodyLen) && o.bodyLen > 0 ? o.bodyLen * BODY_LENGTH_TO_HEIGHT_RATIO : o.h;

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

  /** ORU：取遮挡前最近一帧干净（未重叠）观测；近期全重叠时退回末尾观测。 */
  const preOcclusionAnchor = (track: Track): TrackObs => {
    const obs = track.obs;
    const latest = obs[obs.length - 1];
    if (!latest.overlapped) return latest;
    for (let i = obs.length - 2; i >= 0; i -= 1) {
      if (latest.t - obs[i].t > 0.35 + 1e-9) break;
      if (!obs[i].overlapped) return obs[i];
    }
    return latest;
  };

  /** OCM：基于历史观测计算速度（跨约 ocmWindow 秒，避免单帧重叠框拉偏速度）。 */
  const observationVelocity = (track: Track, anchor: TrackObs): { vx: number; vy: number; ref: TrackObs } => {
    const obs = track.obs;
    let anchorIdx = obs.length - 1;
    while (anchorIdx > 0 && obs[anchorIdx] !== anchor) anchorIdx -= 1;
    let best: TrackObs | null = null;
    let bestErr = Infinity;
    for (let i = anchorIdx - 1; i >= 0; i -= 1) {
      const dt = anchor.t - obs[i].t;
      if (dt < 0.05) continue;
      if (dt > Math.max(ocmWindow * 2.5, 0.8)) break;
      // 优先使用干净观测算速度；只有在没有干净观测时才用重叠观测
      const penalty = obs[i].overlapped ? 0.5 : 0;
      const err = Math.abs(dt - ocmWindow) + penalty;
      if (err < bestErr) {
        bestErr = err;
        best = obs[i];
      }
    }
    if (!best) return { vx: track.vx, vy: track.vy, ref: anchor };
    const dt = anchor.t - best.t;
    const [vx, vy] = clampSpeed((anchor.cx - best.cx) / dt, (anchor.cy - best.cy) / dt, anchor.h, T.maxSpeed);
    return { vx, vy, ref: best };
  };

  /** 轨迹特征身高：优先用髋到踝长度中位数，无关键点时用干净帧的低分位框高。 */
  const trackHeightCue = (track: Track): { bodyLen: number; refH: number } => {
    const cleanBody: number[] = [];
    const allBody: number[] = [];
    const cleanH: number[] = [];
    const allH: number[] = [];
    for (let i = 0; i < track.obs.length; i += 1) {
      const o = track.obs[i];
      allH.push(o.h);
      if (!o.overlapped) cleanH.push(o.h);
      if (Number.isFinite(o.bodyLen) && o.bodyLen > 0) {
        allBody.push(o.bodyLen);
        if (!o.overlapped) cleanBody.push(o.bodyLen);
      }
    }
    const bodyPool = cleanBody.length > 0 ? cleanBody : allBody;
    const hPool = cleanH.length > 0 ? cleanH : allH;
    return {
      bodyLen: bodyPool.length > 0 ? quantile(bodyPool, 0.5) : NaN,
      refH: hPool.length > 0 ? quantile(hPool, heightQuantile) : track.h,
    };
  };

  const cost = (track: Track, g: number, t: number): number => {
    const dt = Math.max(0, t - track.last);
    const isRecovery = oruRecovery && dt > step * 1.5;
    const anchor = isRecovery || overlapped[track.refs[track.refs.length - 1]]
      ? preOcclusionAnchor(track)
      : track.obs[track.obs.length - 1];
    const obsVel = (ocmWeight > 0 || oruRecovery) ? observationVelocity(track, anchor) : null;
    const vx = isRecovery && obsVel ? obsVel.vx : track.vx;
    const vy = isRecovery && obsVel ? obsVel.vy : track.vy;
    const dtPred = isRecovery ? Math.max(0, t - anchor.t) : dt;
    const baseX = isRecovery ? anchor.cx : track.cx;
    const baseY = isRecovery ? anchor.cy : track.cy;
    const baseW = isRecovery ? anchor.w : track.w;
    const baseH = isRecovery ? anchor.h : track.h;
    const px = baseX + vx * dtPred;
    const py = baseY + vy * dtPred;
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    const detCx = (x1 + x2) / 2;
    const detCy = (y1 + y2) / 2;
    const detH = y2 - y1;
    const h = Math.max(baseH, detH, 1e-6);
    const d = Math.hypot(detCx - px, detCy - py) / h;
    const overlap = iouBox(px - baseW / 2, py - baseH / 2, px + baseW / 2, py + baseH / 2, x1, y1, x2, y2);

    if (T.crowdMinIou !== undefined) {
      if (isRecovery) {
        // ORU：遮挡后重新出现的框若本身不再重叠，允许用遮挡前速度外推接回（仍受距离、OCM 与 margin 约束）；
        // 若新框仍在重叠中，则不允许跨帧盲接。
        if (overlapped[g]) return Infinity;
      } else if (overlapped[g] || overlapped[track.refs[track.refs.length - 1]] ||
        (T.crowdRadius !== undefined && othersNear(g, px, py, baseH * T.crowdRadius))) {
        if (dt > step * 1.5 || overlap < T.crowdMinIou) return Infinity;
      }
    }

    let c = d + (1 - overlap);

    // OCM：观测中心动量——候选位移方向与历史观测速度方向的夹角越小代价越低（按速度平滑加权，避免硬门槛断崖）
    if (ocmWeight > 0 && obsVel) {
      const vMag = Math.hypot(obsVel.vx, obsVel.vy);
      const sw = speedWeight(vMag / h, ocmMinSpeed);
      if (sw > 0) {
        const ref = isRecovery ? anchor : obsVel.ref;
        const dx = detCx - ref.cx;
        const dy = detCy - ref.cy;
        const dMag = Math.hypot(dx, dy);
        if (dMag / h >= ocmMinDisp) {
          const cos = Math.max(-1, Math.min(1, (obsVel.vx * dx + obsVel.vy * dy) / (vMag * dMag)));
          c += ocmWeight * sw * (Math.acos(cos) / Math.PI);
        }
      }
    }

    // 身高弱线索：优先髋到踝长度，无关键点时用低分位框高
    if (heightWeight > 0) {
      const cue = trackHeightCue(track);
      const detBl = bodyLength[g];
      if (Number.isFinite(cue.bodyLen) && Number.isFinite(detBl) && detBl > 0) {
        c += heightWeight * Math.abs(cue.bodyLen - detBl) / Math.max(cue.bodyLen, detBl, 1e-6);
      } else {
        c += heightWeight * Math.abs(cue.refH - detH) / Math.max(cue.refH, detH, 1e-6);
      }
    }

    return c <= T.gateBase + T.gatePerSecond * dt + 1e-9 ? c : Infinity;
  };

  const start = (g: number, t: number) => {
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const w = x2 - x1;
    const h = y2 - y1;
    const obs: TrackObs = { t, cx, cy, w, h, bodyLen: bodyLength[g], overlapped: overlapped[g] === 1 };
    tracks.push({ refs: [g], obs: [obs], cx, cy, w, h, vx: 0, vy: 0, last: t, closed: false });
    open.push(tracks.length - 1);
  };

  const extend = (track: Track, g: number, t: number) => {
    const x1 = bbox[g * 4], y1 = bbox[g * 4 + 1], x2 = bbox[g * 4 + 2], y2 = bbox[g * 4 + 3];
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const w = x2 - x1;
    const h = y2 - y1;
    const dt = t - track.last;
    const isOv = overlapped[g] === 1;
    const isRecovery = oruRecovery && dt > step * 1.5;
    if (isRecovery) {
      // ORU：遮挡后接回时，按遮挡前干净观测到新观测的虚拟直线重估速度，避免滞留旧误差
      const anchor = preOcclusionAnchor(track);
      const dtRec = t - anchor.t;
      if (dtRec > 1e-6 && dtRec <= 1.5) {
        const [vx, vy] = clampSpeed((cx - anchor.cx) / dtRec, (cy - anchor.cy) / dtRec, h, T.maxSpeed);
        track.vx = vx;
        track.vy = vy;
      }
    } else if (dt > 1e-6 && dt <= 1.0 && (!oruRecovery || !isOv)) {
      const [vx, vy] = clampSpeed((cx - track.cx) / dt, (cy - track.cy) / dt, h, T.maxSpeed);
      track.vx = track.vx * (1 - T.velocityBlend) + vx * T.velocityBlend;
      track.vy = track.vy * (1 - T.velocityBlend) + vy * T.velocityBlend;
    }
    track.cx = cx; track.cy = cy; track.w = w; track.h = h; track.last = t;
    track.refs.push(g);
    track.obs.push({ t, cx, cy, w, h, bodyLen: bodyLength[g], overlapped: isOv });
    if (track.obs.length > MAX_OBS_HISTORY) track.obs.shift();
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
    // 本帧被封锁的框（2026-11-30 修串号第 1 步）：有歧义的轨迹当时代价在「最好值 + margin」以内的框，
    // 以及它争的那个框。之后各轮（低分框轮、丢失找回轮）都不许再拿，当帧末尾各自另起新轨迹。
    // 以前歧义只在同一轮里算数：一条轨迹因为分不清被关掉，它争的框在找回轮里被另一个人的丢失轨迹捡走
    // （test2-b 85.1 秒，2 号的轨迹接走了 4 号的框，之后 12 秒 2 号被认成 4 号）。
    const blocked = new Set<number>();

    const matchRound = (
      rows: number[],
      pool: number[],
      extraRivalRows: number[] = [],
      extraRivalCols: number[] = [],
    ) => {
      if (!pool.length || !rows.length) return;
      const C = new Float64Array(rows.length * pool.length);
      const pairs: number[] = [];
      for (let r = 0; r < rows.length; r += 1) {
        for (let c = 0; c < pool.length; c += 1) {
          const v = cost(tracks[rows[r]], pool[c], t);
          C[r * pool.length + c] = v;
          if (Number.isFinite(v)) pairs.push(r * pool.length + c);
        }
      }
      // 跨轮歧义对手代价（不参与本轮直接配对，仅用于触发歧义封锁）：
      // - extraRivalRows（近期丢失的轨迹）对本轮框的恢复代价：仅当丢失轨迹本身至少与当前活跃轨迹一样近（lostCost <= C[p]）
      //   时才判活跃轨迹有歧义，避免前景清晰活跃轨迹被身后久丢轨迹误打断；
      // - extraRivalCols（低分有效框）对本轮轨迹的代价：仅当“另一条未匹配活跃轨迹也对该低分框有有限代价”
      //   （确实是两条轨迹交叉且一方掉进低分框，而非单人旁边的低分重影框）时纳入竞争，拦住 aespa 104.44s 这类交叉降分互换。
      const extraRowBest = new Float64Array(pool.length).fill(Infinity);
      const extraRowWho = new Int32Array(pool.length).fill(-1);
      if (extraRivalRows.length > 0) {
        for (let c = 0; c < pool.length; c += 1) {
          let best = Infinity;
          let who = -1;
          for (let er = 0; er < extraRivalRows.length; er += 1) {
            const v = cost(tracks[extraRivalRows[er]], pool[c], t);
            if (v < best) {
              best = v;
              who = extraRivalRows[er];
            }
          }
          extraRowBest[c] = best;
          extraRowWho[c] = who;
        }
      }
      const extraColCosts = extraRivalCols.length > 0 && rows.length >= 2
        ? new Float64Array(rows.length * extraRivalCols.length)
        : null;
      if (extraColCosts) {
        for (let r = 0; r < rows.length; r += 1) {
          for (let ec = 0; ec < extraRivalCols.length; ec += 1) {
            extraColCosts[r * extraRivalCols.length + ec] = cost(tracks[rows[r]], extraRivalCols[ec], t);
          }
        }
      }

      pairs.sort((a, b) => C[a] - C[b] || a - b);
      const rowDone = new Uint8Array(rows.length);
      const colDone = new Uint8Array(pool.length);
      for (const p of pairs) {
        const r = Math.floor(p / pool.length);
        const c = p - r * pool.length;
        if (rowDone[r] || colDone[c]) continue;
        // 歧义：同一个框的其他未匹配候选轨迹（含本轮刚因歧义被拦下的轨迹）、
        // 同一条轨迹的其他候选框（含已被别人拿走的，以及与另一条未匹配轨迹共争的低分框）
        let rival = Infinity;
        for (let o = 0; o < rows.length; o += 1) {
          if (o === r || usedTrack.has(rows[o])) continue;
          rival = Math.min(rival, C[o * pool.length + c]);
        }
        for (let o = 0; o < pool.length; o += 1) if (o !== c) rival = Math.min(rival, C[r * pool.length + o]);
        const sharedLowCols: number[] = [];
        if (extraColCosts) {
          const pc = pool[c];
          const pcx1 = bbox[pc * 4], pcy1 = bbox[pc * 4 + 1], pcx2 = bbox[pc * 4 + 2], pcy2 = bbox[pc * 4 + 3];
          for (let ec = 0; ec < extraRivalCols.length; ec += 1) {
            const v = extraColCosts[r * extraRivalCols.length + ec];
            if (!Number.isFinite(v)) continue;
            const eg = extraRivalCols[ec];
            const egx1 = bbox[eg * 4], egy1 = bbox[eg * 4 + 1], egx2 = bbox[eg * 4 + 2], egy2 = bbox[eg * 4 + 3];
            // 仅当另一条尚未匹配的轨迹也在当前交叉区域内（对低分框有有限代价，或上一帧框与高/低分框明显重叠）时，
            // 才把该低分框当作真交叉竞争对手，避免单人旁边的低分重影框误打断正常轨迹。
            let sharedWithOther = false;
            for (let o = 0; o < rows.length; o += 1) {
              if (o === r || usedTrack.has(rows[o])) continue;
              if (Number.isFinite(extraColCosts[o * extraRivalCols.length + ec])) {
                sharedWithOther = true;
                break;
              }
              const tr = tracks[rows[o]];
              const ox1 = tr.cx - tr.w / 2, oy1 = tr.cy - tr.h / 2, ox2 = tr.cx + tr.w / 2, oy2 = tr.cy + tr.h / 2;
              if (iouBox(ox1, oy1, ox2, oy2, egx1, egy1, egx2, egy2) > 0.2 ||
                  iouBox(ox1, oy1, ox2, oy2, pcx1, pcy1, pcx2, pcy2) > 0.2) {
                sharedWithOther = true;
                break;
              }
            }
            if (sharedWithOther) {
              rival = Math.min(rival, v);
              sharedLowCols.push(ec);
            }
          }
        }
        const lostBeats = extraRowBest[c] <= C[p] + 1e-9;
        if (rival - C[p] < T.margin || lostBeats) {
          rowDone[r] = 1;
          ambiguous.add(rows[r]);
          if (lostBeats && extraRowWho[c] >= 0) ambiguous.add(extraRowWho[c]);
          for (let o = 0; o < pool.length; o += 1) if (C[r * pool.length + o] - C[p] < T.margin) blocked.add(pool[o]);
          if (extraColCosts) {
            for (const ec of sharedLowCols) {
              if (extraColCosts[r * extraRivalCols.length + ec] - C[p] < T.margin) blocked.add(extraRivalCols[ec]);
            }
          }
          blocked.add(pool[c]);
          continue;
        }
        rowDone[r] = 1;
        colDone[c] = 1;
        usedTrack.add(rows[r]);
        usedDet.add(pool[c]);
        extend(tracks[rows[r]], pool[c], t);
      }
    };

    // 级联匹配（ByteTrack / OC-SORT）：
    // 1. 活跃轨迹（上一帧刚匹配）先配高分框（并把近期丢失轨迹与低分框纳入歧义对手），再配低分框；
    // 2. ORU 恢复阶段：遮挡丢失（dt > 1.5 step）轨迹只在剩余未匹配框里按遮挡前速度外推接回。
    const isActive = (k: number) => t - tracks[k].last <= step * 1.5 + 1e-9;
    const activeRows = () => open.filter((k) => !usedTrack.has(k) && !ambiguous.has(k) && isActive(k));
    const lostRows = () => open.filter((k) => !usedTrack.has(k) && !ambiguous.has(k) && !isActive(k));

    const free = (high: boolean) => dets.filter((g) => !usedDet.has(g) && !blocked.has(g) && (score[g] >= T.highScore) === high);
    if (oruRecovery) {
      matchRound(activeRows(), free(true), lostRows(), free(false));
      matchRound(activeRows(), free(false), lostRows());
      matchRound(lostRows(), free(true), [], free(false));
      matchRound(lostRows(), free(false));
    } else {
      matchRound(open.filter((k) => !usedTrack.has(k) && !ambiguous.has(k)), free(true), [], free(false));
      matchRound(open.filter((k) => !usedTrack.has(k) && !ambiguous.has(k)), free(false));
    }

    // 并框事件：当帧刚丢（上一帧还在、这一帧没配上、不是因为歧义关掉）的轨迹，上一帧的框挨着一条继续存在的轨迹上一帧的框
    if (pos > 0) {
      const prevT = pts[pos - 1];
      const pairs: Array<[number, number]> = [];
      for (const k of open) {
        if (usedTrack.has(k) || ambiguous.has(k)) continue;
        const tk = tracks[k];
        if (Math.abs(tk.last - prevT) > 1e-9) continue;
        const lk = tk.obs[tk.obs.length - 1];
        for (const j of usedTrack) {
          const tj = tracks[j];
          if (tj.obs.length < 2) continue;
          const pj = tj.obs[tj.obs.length - 2];
          if (Math.abs(pj.t - lk.t) > 1e-9) continue;
          const h = Math.max(personHeight(lk), personHeight(pj), 1e-6);
          if (Math.hypot(lk.cx - pj.cx, lk.cy - pj.cy) < MERGE_NEAR_HEIGHTS * h) pairs.push([k, j]);
        }
      }
      if (pairs.length) rawEvents.push(...groupMergePairs(pairs, pos, t));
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
  const idOf = new Int32Array(tracks.length);
  const tracklets = order.map((k, id) => {
    idOf[k] = id;
    const refs = Int32Array.from(tracks[k].refs);
    for (let i = 0; i < refs.length; i += 1) trackletOf[refs[i]] = id;
    return refs;
  });
  const mergeEvents = rawEvents.map((e): TrackMergeEvent => {
    const lost = e.lost.map((k) => idOf[k]).sort((a, b) => a - b);
    const kept = e.kept.map((k) => idOf[k]).sort((a, b) => a - b);
    const all = [...lost, ...kept];
    const dets = all.map((id) => {
      const refs = tracklets[id];
      for (let i = refs.length - 1; i >= 0; i -= 1) if (frames.detPos[refs[i]] === e.pos - 1) return refs[i];
      return -1;
    });
    const at = dets[lost.length] >= 0 ? dets[lost.length] : dets[0];
    const x1 = bbox[at * 4], y1 = bbox[at * 4 + 1], x2 = bbox[at * 4 + 2], y2 = bbox[at * 4 + 3];
    return { time: e.time, pos: e.pos, tracks: all, lost, kept, dets, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, h: y2 - y1 };
  });
  return { tracklets, trackletOf, mergeEvents };
}
