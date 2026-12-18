// 并框事件 → 编号（2026-11-30 修串号第 2、4、5 步的共同数据）。
//
// 跟踪器记下「谁和谁挤成了一个框」（tracker.ts 的 TrackMergeEvent，按轨迹）；认人结束后在这里对上编号，
// 并判断每个号是不是「经过并框事件后靠推断得来」的（把握度 0.8 的来源）。

import type { FrozenResult } from "./pipeline";
import type { IdentityVideo } from "./prepare";
import type { TrackMergeEvent } from "./tracker";

/** 给事件对编号时，沿轨迹往前最多找这么久（秒）有号的检测。 */
const EVENT_LABEL_LOOKBACK_S = 1.0;

export interface DancerMergeEvent {
  time: number;
  /** 有号的人（升序、去重） */
  dancers: number[];
  tracks: string[];
  source: TrackMergeEvent;
}

/**
 * 每个事件涉及的人：事件前一帧各轨迹的框的编号；那一帧没号时沿同一条轨迹往前找（最多 1 秒）。
 * dancerOfDet：全局检测编号 → 编号（0 = 没号）。
 */
export function eventsWithDancers(
  video: IdentityVideo,
  events: TrackMergeEvent[],
  dancerOfDet: Int32Array,
  tracklets: Int32Array[],
  trackletOf: Int32Array,
): DancerMergeEvent[] {
  return events
    .map((e) => {
      const dancers = new Set<number>();
      for (const det of e.dets) {
        if (det < 0) continue;
        let d = dancerOfDet[det];
        if (!d) {
          const t = trackletOf[det];
          const refs = t >= 0 ? tracklets[t] : null;
          if (refs) {
            const t0 = video.pts[video.detPos[det]];
            let i = refs.indexOf(det);
            for (i -= 1; i >= 0 && !d; i -= 1) {
              if (t0 - video.pts[video.detPos[refs[i]]] > EVENT_LABEL_LOOKBACK_S + 1e-9) break;
              d = dancerOfDet[refs[i]];
            }
          }
        }
        if (d) dancers.add(d);
      }
      return {
        time: e.time,
        dancers: Array.from(dancers).sort((a, b) => a - b),
        tracks: e.tracks.map((t) => `tl${t}`),
        source: e,
      };
    })
    .sort((a, b) => a.time - b.time);
}


/**
 * 链经过的并框事件里，哪些算「经过并框事件后推断」（把握度 0.8）。第一遍出过同号矛盾、被切开重跑的事件总是算。
 * 取值只在 test2-b 与开发集 studio-08 / studio-10 上看过（31-backend-result.md「待确认打扰量」）：
 * - 链经过的事件全算：test2-b 23 个队形里 15 个、studio-08 11 个里 10 个被标没把握（改前 4 / 3），打扰太多；
 * - 只算「刚丢的那条轨迹之后又被找回来」（遮挡后找回，最可能接错人；test2-b 72–84 秒那段 2 号认成 4 号就是这样来的）：
 *   旧跟踪器下 test2-b 20 格错认里 12 格落在 0.8 上，待确认队形 5 / 6 / 5（test2-b / studio-08 / studio-10，改前 4 / 3 / 1）；
 * - 「链在事件之后换过轨迹（被拼接接上）」在 test2-b 上一格错都没抓到，默认不算。
 */
export interface InferenceRule {
  /** 刚丢、之后同一条轨迹又被找回来的事件算 */
  recovered: boolean;
  /** 这条链在事件之后换过跟踪轨迹（被拼接接上）也算 */
  stitched: boolean;
  /** 链经过的事件一律算（覆盖上面两项） */
  all: boolean;
  /** 规则 1、2 推断的号：事件按编号对上（这条链没经过事件）也算 */
  byDancer: boolean;
}

export const INFERENCE_RULE: Readonly<InferenceRule> = Object.freeze({ recovered: true, stitched: false, all: false, byDancer: false });

interface WindowEvent {
  time: number;
  /** 第一遍出过矛盾、被切开重跑的事件 */
  split: boolean;
  /** 链 → 这条链在事件前一帧的跟踪轨迹 */
  chainTracklet: Map<number, number>;
  /** 事件里刚丢、之后又被找回来的轨迹 */
  recovered: Set<number>;
  dancers: number[];
}

/**
 * 每个有号检测「经过的并框事件」时刻（没有为 NaN）。规则（设计稿 1.3）：
 * - 片段（链 × 两次点名之间的窗口）两头的点名都给了这个号：已被两侧证实，不算；
 * - 只有前一次点名给了这个号（向后传播）：窗口里在它之前、这条链经过的并框事件；
 * - 只有后一次点名给了这个号（向前传播）：窗口里在它之后的这类事件；
 * - 规则 1、2（以及颜色补号）推断的号：窗口里这条链经过的事件（取它之前最近的，没有就取之后最早的）。
 * 「经过」的细则见 InferenceRule（默认只算遮挡后找回的轨迹和出过矛盾的事件）。
 */
export function inferredMergeTimes(
  video: IdentityVideo,
  result: FrozenResult,
  events: DancerMergeEvent[],
  dancerOfDet: Int32Array,
  rule: InferenceRule = INFERENCE_RULE,
  independentlyAssigned = false,
): Float64Array {
  const out = new Float64Array(video.detectionCount).fill(Number.NaN);
  if (!events.length) return out;
  const { final, finalSet } = result;
  const tracklets = result.tracklets ?? video.tracklets;
  const trackletOf = result.trackletOf ?? video.trackletOf;
  const split = new Set(result.splitEvents ?? []);
  const { pieces } = final;
  const { windows } = pieces;
  const byWindow: WindowEvent[][] = windows.map(() => []);
  for (const e of events) {
    const chainTracklet = new Map<number, number>();
    const recovered = new Set<number>();
    e.source.dets.forEach((det, i) => {
      if (det < 0) return;
      const t = trackletOf[det];
      if (finalSet.trackOf[det] >= 0) chainTracklet.set(finalSet.trackOf[det], t);
      if (i < e.source.lost.length && t >= 0) {
        const refs = tracklets[t];
        if (refs.length && video.detPos[refs[refs.length - 1]] >= e.source.pos) recovered.add(t);
      }
    });
    for (let w = 0; w < windows.length; w += 1) {
      if (!(e.time > windows[w].lo && e.time < windows[w].hi)) continue;
      byWindow[w].push({ time: e.time, split: split.has(e.source), chainTracklet, recovered, dancers: e.dancers });
    }
  }
  for (let g = 0; g < video.detectionCount; g += 1) {
    const d = dancerOfDet[g];
    if (!d) continue;
    const pid = final.pieces.pidOfDet[g];
    if (pid < 0) continue;
    const wi = pieces.pidWindow[pid];
    const list = byWindow[wi];
    if (!list.length) continue;
    const w = windows[wi];
    const c = pieces.pidTrack[pid];
    const source = final.source.get(pid);
    const tau = video.pts[video.detPos[g]];
    const fwd = w.kf >= 0 && pieces.anchorLabels[w.kf].get(c) === d;
    const bwd = w.kb >= 0 && pieces.anchorLabels[w.kb].get(c) === d;
    const hard = source === "hard" || source === "propagation";
    if (hard && fwd && bwd) continue;
    const tg = trackletOf[g];
    const relevant = (e: WindowEvent): boolean => {
      const at = e.chainTracklet.get(c);
      if (at === undefined) return !hard && rule.byDancer && e.dancers.includes(d);
      return rule.all || e.split || (rule.recovered && e.recovered.has(at)) || (rule.stitched && at !== tg);
    };
    let before = Number.NaN;
    let after = Number.NaN;
    for (const e of list) {
      if (!relevant(e)) continue;
      if (e.time <= tau + 1e-9) before = e.time;
      else if (Number.isNaN(after)) after = e.time;
    }
    if (hard && fwd) out[g] = before;
    else if (hard && bwd) out[g] = after;
    // A feature assignment is not propagated backwards from a post-merge anchor.
    // A recovery event can cast doubt on its aftermath, not on observations before it.
    else if (independentlyAssigned && source === "appearance") out[g] = before;
    else out[g] = Number.isNaN(before) ? after : before;
  }
  return out;
}
