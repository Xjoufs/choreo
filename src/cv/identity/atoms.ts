// 原子段、原子段否决和外观余量（2026-12-17 派活单 E · A 线，见 featurePath.ts）。
//
// 原子段 = 跟踪段在并框事件处切开后的每一小段。跟踪器只在「两个人挤到一起、其中一条轨迹刚丢」时才可能把轨迹接到
// 另一个人身上，所以原子段内部可以当成同一个人；一段跟踪的号对不对，按原子段整段的外观来验。

import { makeSamples, zScore } from "./appearance";
import type { AppearanceContext } from "./appearance";
import type { AnchorInfo } from "./anchors";
import { applyCuts, mergeSamples } from "./combo";
import type { ComboResult } from "./combo";
import type { IdentityVideo } from "./prepare";
import type { TrackSet } from "./stitch";
import type { TrackMergeEvent } from "./tracker";

/** 把事件里继续存在的轨迹在事件那一帧切开（那一帧起是新轨迹），返回新的轨迹划分（按第一条检测排序）。 */
export function splitTrackletsAt(
  video: IdentityVideo,
  tracklets: Int32Array[],
  events: TrackMergeEvent[],
): { tracklets: Int32Array[]; trackletOf: Int32Array } {
  const cutsOf = new Map<number, number[]>();
  for (const e of events) {
    for (let i = 0; i < e.kept.length; i += 1) {
      const det = e.dets[e.lost.length + i];
      if (det < 0) continue;
      const t = video.trackletOf[det];
      if (t < 0) continue;
      const list = cutsOf.get(t);
      if (list) list.push(e.pos);
      else cutsOf.set(t, [e.pos]);
    }
  }
  const parts: Int32Array[] = [];
  tracklets.forEach((refs, t) => {
    const cuts = cutsOf.get(t);
    if (!cuts) {
      parts.push(refs);
      return;
    }
    const sorted = Array.from(new Set(cuts)).sort((a, b) => a - b);
    let current: number[] = [];
    let k = 0;
    for (let i = 0; i < refs.length; i += 1) {
      const pos = video.detPos[refs[i]];
      while (k < sorted.length && pos >= sorted[k]) {
        if (current.length) parts.push(Int32Array.from(current));
        current = [];
        k += 1;
      }
      current.push(refs[i]);
    }
    if (current.length) parts.push(Int32Array.from(current));
  });
  parts.sort((a, b) => a[0] - b[0]);
  const trackletOf = new Int32Array(video.detectionCount).fill(-1);
  parts.forEach((refs, id) => {
    for (let i = 0; i < refs.length; i += 1) trackletOf[refs[i]] = id;
  });
  return { tracklets: parts, trackletOf };
}

export interface AtomSet {
  /** 原子段（升序的全局检测号），按第一条检测排序 */
  atoms: Int32Array[];
  atomOf: Int32Array;
  /** 原子段 → 点名点中的号 */
  anchorOf: Map<number, number>;
  /** 被点成两个号的原子段：不进库、不验 */
  clash: Set<number>;
}

/** 跟踪段在全部并框事件处切开；记下每个原子段被点名点成了几号。 */
export function buildAtoms(video: IdentityVideo, anchors: AnchorInfo[]): AtomSet {
  const split = splitTrackletsAt(video, video.tracklets, video.mergeEvents ?? []);
  const anchorOf = new Map<number, number>();
  const clash = new Set<number>();
  for (const anchor of anchors) {
    for (const [det, dancer] of anchor.labels) {
      const i = split.trackletOf[det];
      if (i < 0) continue;
      if (anchorOf.has(i) && anchorOf.get(i) !== dancer) clash.add(i);
      anchorOf.set(i, dancer);
    }
  }
  return { atoms: split.tracklets, atomOf: split.trackletOf, anchorOf, clash };
}

/** 原子段否决的门槛（默认值见 FEATURE_PATH_DEFAULTS）。 */
export interface VetoParams {
  /** 否决门槛：max z(别的号) − z(传来的号) ≥ vetoBeta（z 分余量，按视频、按模型各自标定过）。 */
  vetoBeta: number;
  /** 存疑下限：vetoWeak ≤ 余量 < vetoBeta 时号保留，但标成没把握（IdentityLabel.mergeTime）。 */
  vetoWeak: number;
  /** 原子段至少这么长（秒）才验：框数 ≥ round(vetoMinSeconds × hz)。 */
  vetoMinSeconds: number;
  /** 原子段至少有这么多张外观样本才验。 */
  vetoMinSamples: number;
}

export type VetoVerdict = "veto" | "doubt" | "ok" | "untested" | "confirmed";

export interface VetoCheck {
  /** AtomSet.atoms 的下标 */
  atom: number;
  /** 原子段起止（秒） */
  start: number;
  end: number;
  /** 传来的号 */
  label: number;
  /** 外观最像的别的号（没法比时为 0） */
  other: number;
  /** z(传来的号) / z(other) / 领先余量；传播复核与原号比，排除法改号与其余最高分比。 */
  z: number;
  zOther: number;
  m: number;
  samples: number;
  verdict: VetoVerdict;
  /** 只有被否决的段有：重解之后这段多数框的号（null = 没人接手） */
  after?: number | null;
}

export interface VetoOutcome {
  checks: VetoCheck[];
  /** checks[].atom 指向的原子段 */
  atoms: Int32Array[];
  /** 被否决、从链上切下来的原子段数 */
  cut: number;
  /** 存疑（号保留、标没把握）的原子段数 */
  doubt: number;
  /** 被否决的原子段重解后多数框又拿回被否决的号的个数（禁号生效时应为 0） */
  reverted: number;
  /** 被否决后没人接手（多数框没号）的个数 */
  unresolved: number;
}

/** 一段检测里占多数的片段编号（−1 = 多数框不属于任何片段）；并列取先出现的。 */
export function majorityPiece(refs: Int32Array, pidOfDet: Int32Array): number {
  const count = new Map<number, number>();
  for (let i = 0; i < refs.length; i += 1) count.set(pidOfDet[refs[i]], (count.get(pidOfDet[refs[i]]) ?? 0) + 1);
  let best = -1;
  let bestN = 0;
  for (const [pid, n] of count) {
    if (n > bestN) {
      bestN = n;
      best = pid;
    }
  }
  return best;
}

/** 一段检测里多数框的号（null = 多数框没号）；并列取先出现的。 */
export function majorityLabel(refs: Int32Array, final: ComboResult): number | null {
  const count = new Map<number, number>();
  for (let i = 0; i < refs.length; i += 1) {
    const pid = final.pieces.pidOfDet[refs[i]];
    const d = pid >= 0 ? final.labels.get(pid) : undefined;
    const key = d === undefined ? 0 : d;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  let best = 0;
  let bestN = 0;
  for (const [d, n] of count) {
    if (n > bestN) {
      bestN = n;
      best = d;
    }
  }
  return best === 0 ? null : best;
}

/**
 * 哪些原子段的号要被否决 / 存疑。只检查自身没被点中的段。默认检查点名传播，排除法由调用方单独请求。
 * 1. 纯净库 = 每个号被点名点中的原子段（被点成两个号的不算）的样本；被验的段都没被点中，库里天然没有它自己；
 * 2. 这个片段两头的点名都把这条链点成这个号（两侧证实）→ confirmed，不验；
 * 3. 样本不足 minSamples、没有自己的库、没有别人的库 → untested；
 * 4. 传播复核取其他最高分减当前号，排除法还须胜过其他所有备选。框数 ≥ round(vetoMinSeconds × hz) 且样本 ≥ vetoMinSamples 才下结论：
 *    m ≥ vetoBeta → veto；vetoWeak ≤ m < vetoBeta → doubt；其余 ok。不够长 → untested。
 */
export function vetoChecks(
  video: IdentityVideo,
  atoms: AtomSet,
  pass: { final: ComboResult; numbers: number[] },
  fp: VetoParams,
  review: "propagated" | "rule2" = "propagated",
): VetoCheck[] {
  const ctx = video as AppearanceContext;
  const { final, numbers } = pass;
  const { pieces } = final;
  const P = video.params;
  const lists = new Map<number, Int32Array[]>();
  for (const [i, d] of atoms.anchorOf) {
    if (atoms.clash.has(i)) continue;
    const list = lists.get(d);
    if (list) list.push(atoms.atoms[i]);
    else lists.set(d, [atoms.atoms[i]]);
  }
  const gallery = numbers.map((d) => {
    const list = lists.get(d);
    return list && list.length ? mergeSamples(ctx, list) : null;
  });
  const minFrames = Math.round(fp.vetoMinSeconds * video.hz);
  const timeOf = (g: number): number => video.pts[video.detPos[g]];
  const out: VetoCheck[] = [];
  atoms.atoms.forEach((refs, i) => {
    if (atoms.anchorOf.has(i)) return;
    const pid = majorityPiece(refs, pieces.pidOfDet);
    if (pid < 0) return;
    const d = final.labels.get(pid);
    const source = final.source.get(pid);
    const eligible = review === "rule2" ? source === "rule2" : source === "hard" || source === "propagation";
    if (d === undefined || !eligible) return;
    const check: VetoCheck = {
      atom: i,
      start: timeOf(refs[0]),
      end: timeOf(refs[refs.length - 1]),
      label: d,
      other: 0,
      z: Number.NaN,
      zOther: Number.NaN,
      m: Number.NaN,
      samples: 0,
      verdict: "untested",
    };
    out.push(check);
    const w = pieces.windows[pieces.pidWindow[pid]];
    const chain = pieces.pidTrack[pid];
    const fwd = w.kf >= 0 && pieces.anchorLabels[w.kf].get(chain) === d;
    const bwd = w.kb >= 0 && pieces.anchorLabels[w.kb].get(chain) === d;
    if (fwd && bwd) {
      check.verdict = "confirmed";
      return;
    }
    const samples = makeSamples(ctx, refs, P.sampleMax);
    check.samples = samples.length;
    const k = numbers.indexOf(d);
    const own = k >= 0 ? gallery[k] : null;
    if (samples.length < P.minSamples || !own) return;
    const zSelf = zScore(ctx, samples, own);
    if (zSelf === null) return;
    let zOther = -Infinity, runnerUp = zSelf;
    let other = 0;
    numbers.forEach((e, j) => {
      if (j === k || !gallery[j]) return;
      const z = zScore(ctx, samples, gallery[j]);
      if (z !== null && z > zOther) {
        runnerUp = Math.max(runnerUp, zOther);
        zOther = z;
        other = e;
      } else if (z !== null) runnerUp = Math.max(runnerUp, z);
    });
    if (!other) return;
    check.other = other;
    check.z = zSelf;
    check.zOther = zOther;
    check.m = zOther - (review === "rule2" ? runnerUp : zSelf);
    if (refs.length < minFrames || samples.length < fp.vetoMinSamples) return;
    check.verdict = check.m >= fp.vetoBeta ? "veto" : check.m >= fp.vetoWeak ? "doubt" : "ok";
  });
  return out;
}

/**
 * 把被否决的原子段从链上切下来（一个原子段的框落在几条链上就各切一次），返回新的 TrackSet 和
 * 「哪条新链不许拿哪个号」。切点 = 原子段在这条链上第一框的时刻、链上原子段之后第一框的时刻（切点那一框归后一段）。
 */
export function cutVetoed(
  video: IdentityVideo,
  set: TrackSet,
  atoms: AtomSet,
  checks: VetoCheck[],
): { trackSet: TrackSet; banned: Map<number, number[]> } {
  const timeOf = (g: number): number => video.pts[video.detPos[g]];
  const vetoed = checks.filter((c) => c.verdict === "veto");
  const cutsOf = new Map<number, number[]>();
  for (const c of vetoed) {
    const span = new Map<number, { first: number; last: number }>();
    for (const g of atoms.atoms[c.atom]) {
      const chain = set.trackOf[g];
      if (chain < 0) continue;
      const e = span.get(chain);
      if (e) e.last = g;
      else span.set(chain, { first: g, last: g });
    }
    for (const [chain, { first, last }] of span) {
      const rows = set.tracks[chain];
      let list = cutsOf.get(chain);
      if (!list) cutsOf.set(chain, (list = []));
      if (first !== rows[0]) list.push(timeOf(first));
      const lastPos = video.detPos[last];
      for (let i = 0; i < rows.length; i += 1) {
        if (video.detPos[rows[i]] > lastPos) {
          list.push(timeOf(rows[i]));
          break;
        }
      }
    }
  }
  let current = set;
  for (const [chain, cuts] of cutsOf) {
    const unique = Array.from(new Set(cuts)).sort((a, b) => a - b);
    if (unique.length) current = applyCuts(video, current, chain, unique, null).trackSet;
  }
  const banned = new Map<number, number[]>();
  for (const c of vetoed) {
    for (const g of atoms.atoms[c.atom]) {
      const chain = current.trackOf[g];
      if (chain < 0) continue;
      let list = banned.get(chain);
      if (!list) banned.set(chain, (list = []));
      if (!list.includes(c.label)) list.push(c.label);
    }
  }
  return { trackSet: current, banned };
}

/**
 * 外观给的号的余量：来源是 appearance / rule3 的片段，z(给的号) − max z(别的号)。
 * 库 = 点名种子（final.seeds）合并，样本 = 片段自己的样本。算不出的（样本不够、没有自己的库、没有别人的库）不在表里。
 */
export function appearanceMargins(video: IdentityVideo, final: ComboResult, numbers: number[]): Map<number, number> {
  const ctx = video as AppearanceContext;
  const gallery = numbers.map((d) => {
    const lists = final.seeds.get(d);
    return lists && lists.length ? mergeSamples(ctx, lists) : null;
  });
  const out = new Map<number, number>();
  for (const [pid, d] of final.labels) {
    const source = final.source.get(pid);
    if (source !== "appearance" && source !== "rule3") continue;
    const refs = final.pidRefs.get(pid);
    const k = numbers.indexOf(d);
    const own = k >= 0 ? gallery[k] : null;
    if (!refs || !own) continue;
    const samples = makeSamples(ctx, refs, video.params.sampleMax);
    const zSelf = zScore(ctx, samples, own);
    if (zSelf === null) continue;
    let best = -Infinity;
    for (let j = 0; j < numbers.length; j += 1) {
      if (j === k || !gallery[j]) continue;
      const z = zScore(ctx, samples, gallery[j]);
      if (z !== null && z > best) best = z;
    }
    if (best === -Infinity) continue;
    out.set(pid, zSelf - best);
  }
  return out;
}
