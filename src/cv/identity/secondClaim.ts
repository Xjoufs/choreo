// Port of t1_identity.py `second_claim` (rule 2 exclusion -> rule 1 position
// continuation -> rule 3 residual appearance, iterated until nothing new).

import { bisectLeft, bisectRight } from "./numeric";

export interface ClaimChain {
  id: number;
  start: number;
  end: number;
  /** null = unclaimed */
  dancer: number | null;
  /** [x1, y1, x2, y2] */
  firstBox: ArrayLike<number>;
  lastBox: ArrayLike<number>;
  /** z per number (same order as `numbers`), null entries = no appearance; null = none at all */
  z: (number | null)[] | null;
  /**
   * 这条链不许拿的号（派活单 E：外观否决过的号，规则 1 / 2 / 3 都不许给回去）。不设 = 没有限制（原样）。
   */
  banned?: readonly number[];
}

export interface ReclaimParams {
  gapT: number;
  gapD: number;
  exclusion: boolean;
  minLen: number;
  overlapMax: number;
  ambiguityS: number;
  /** null disables rule 3 */
  residual: number | null;
}

/** T1_LOCK reclaim.params (t1-d0.75-r30). */
export const RECLAIM_DEFAULTS: Readonly<ReclaimParams> = Object.freeze({
  gapT: 1.0,
  gapD: 0.75,
  exclusion: true,
  minLen: 3.0,
  overlapMax: 0.5,
  ambiguityS: 0.5,
  residual: 0.3,
});

export interface ClaimRecord {
  chain: number;
  number: number;
  ruleNo: 1 | 2 | 3;
  iteration: number;
  order: number;
}

type Candidate = [chain: number, dancer: number, ruleNo: 1 | 2 | 3];
type Found = [u: number, d: number, a: number, forward: boolean, gap: number];

export function secondClaim(
  chains: ClaimChain[],
  numbers: number[],
  params: ReclaimParams,
  medianH: number,
): { claims: Map<number, number>; records: ClaimRecord[] } {
  const byId = new Map<number, ClaimChain>();
  const label = new Map<number, number | null>();
  const members = new Map<number, number[]>();
  for (const c of chains) {
    byId.set(c.id, c);
    label.set(c.id, c.dancer);
    if (c.dancer !== null) {
      const list = members.get(c.dancer);
      if (list) list.push(c.id);
      else members.set(c.dancer, [c.id]);
    }
  }
  const ids = chains.map((c) => c.id).sort((a, b) => a - b);
  const gapT = params.gapT;
  const limit = params.gapD * medianH;
  const slack = params.overlapMax;
  const ambiguity = params.ambiguityS;
  const minLen = params.minLen;
  const residual = params.residual;
  const indexOf = new Map<number, number>();
  numbers.forEach((k, i) => indexOf.set(k, i));
  const claims = new Map<number, number>();
  const records: ClaimRecord[] = [];
  let order = 0;
  let iteration = 0;

  const spanOverlap = (a: ClaimChain, b: ClaimChain): number =>
    Math.max(0.0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

  const overlapOf = (u: number, d: number): number => {
    const list = members.get(d);
    if (!list) return 0.0;
    const U = byId.get(u) as ClaimChain;
    let best = 0.0;
    for (const o of list) {
      if (o === u) continue;
      const v = spanOverlap(U, byId.get(o) as ClaimChain);
      if (v > best) best = v;
    }
    return best;
  };
  const isBanned = (u: number, d: number): boolean => {
    const banned = (byId.get(u) as ClaimChain).banned;
    return banned !== undefined && banned.includes(d);
  };
  const h1Ok = (u: number, d: number): boolean => !isBanned(u, d) && overlapOf(u, d) <= slack + 1e-9;
  const poolOf = (u: number): number[] => {
    const pool: number[] = [];
    for (const k of numbers) if (!isBanned(u, k) && !(overlapOf(u, k) > slack + 1e-9)) pool.push(k);
    return pool;
  };
  const longEnough = (u: number): boolean => {
    const c = byId.get(u) as ClaimChain;
    const duration = c.end - c.start;
    return duration > 0 && duration >= minLen - 1e-9;
  };
  const unclaimed = (): number[] => ids.filter((c) => label.get(c) === null);

  const apply = (cands: Candidate[]): number => {
    const bad = new Set<number>();
    for (let i = 0; i < cands.length; i += 1) {
      for (let j = i + 1; j < cands.length; j += 1) {
        if (
          cands[i][1] === cands[j][1] &&
          spanOverlap(byId.get(cands[i][0]) as ClaimChain, byId.get(cands[j][0]) as ClaimChain) > slack + 1e-9
        ) {
          bad.add(cands[i][0]);
          bad.add(cands[j][0]);
        }
      }
    }
    let done = 0;
    for (const [u, d, ruleNo] of cands) {
      if (bad.has(u)) continue;
      order += 1;
      label.set(u, d);
      const list = members.get(d);
      if (list) list.push(u);
      else members.set(d, [u]);
      claims.set(u, d);
      records.push({ chain: u, number: d, ruleNo, iteration, order });
      done += 1;
    }
    return done;
  };

  const rule2 = (): number => {
    const cands: Candidate[] = [];
    for (const u of unclaimed()) {
      if (!longEnough(u)) continue;
      const pool = poolOf(u);
      if (pool.length === 1) cands.push([u, pool[0], 2]);
    }
    return apply(cands);
  };

  const bottomDistance = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
    const dx = (a[0] + a[2]) / 2.0 - (b[0] + b[2]) / 2.0;
    const dy = a[3] - b[3];
    return Math.sqrt(dx * dx + dy * dy);
  };

  const rule1 = (): number => {
    const claimed = ids.filter((c) => label.get(c) !== null);
    const byEnd = claimed
      .map((a) => [(byId.get(a) as ClaimChain).end, a] as [number, number])
      .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const byStart = claimed
      .map((a) => [(byId.get(a) as ClaimChain).start, a] as [number, number])
      .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const ends = Float64Array.from(byEnd, (x) => x[0]);
    const starts = Float64Array.from(byStart, (x) => x[0]);
    let found: Found[] = [];
    for (const u of unclaimed()) {
      const U = byId.get(u) as ClaimChain;
      const lo = bisectLeft(ends, U.start - gapT - 1e-9);
      const hi = bisectLeft(ends, U.start);
      for (let i = lo; i < hi; i += 1) {
        const [e, a] = byEnd[i];
        const gap = U.start - e;
        if (gap > 0 && gap <= gapT + 1e-9) {
          const dist = bottomDistance((byId.get(a) as ClaimChain).lastBox, U.firstBox);
          if (dist <= limit + 1e-9) found.push([u, label.get(a) as number, a, true, gap]);
        }
      }
      const lo2 = bisectRight(starts, U.end);
      const hi2 = bisectRight(starts, U.end + gapT + 1e-9);
      for (let i = lo2; i < hi2; i += 1) {
        const [s, a] = byStart[i];
        const gap = s - U.end;
        if (gap > 0 && gap <= gapT + 1e-9) {
          const dist = bottomDistance((byId.get(a) as ClaimChain).firstBox, U.lastBox);
          if (dist <= limit + 1e-9) found.push([u, label.get(a) as number, a, false, gap]);
        }
      }
    }
    // H3: one unclaimed chain per break (anchor chain x direction), dropped when ambiguous
    const breakKey = (a: number, forward: boolean): string => `${a}|${forward ? "f" : "b"}`;
    const perBreak = new Map<string, { forward: boolean; us: Set<number> }>();
    for (const f of found) {
      const key = breakKey(f[2], f[3]);
      let entry = perBreak.get(key);
      if (!entry) {
        entry = { forward: f[3], us: new Set() };
        perBreak.set(key, entry);
      }
      entry.us.add(f[0]);
    }
    const chosen = new Map<string, number>();
    for (const [key, { forward, us }] of perBreak) {
      let best = -1;
      for (const v of us) {
        if (best < 0) {
          best = v;
          continue;
        }
        const V = byId.get(v) as ClaimChain;
        const B = byId.get(best) as ClaimChain;
        if (forward) {
          if (V.start < B.start || (V.start === B.start && v < best)) best = v;
        } else if (V.end > B.end || (V.end === B.end && v < best)) {
          best = v;
        }
      }
      const B = byId.get(best) as ClaimChain;
      let rivals = false;
      for (const v of us) {
        if (v === best) continue;
        const V = byId.get(v) as ClaimChain;
        if (forward ? V.start - B.start <= ambiguity + 1e-9 : B.end - V.end <= ambiguity + 1e-9) {
          rivals = true;
          break;
        }
      }
      if (!rivals) chosen.set(key, best);
    }
    found = found.filter((f) => chosen.get(breakKey(f[2], f[3])) === f[0] && h1Ok(f[0], f[1]));
    const numbersOf = new Map<number, Set<number>>();
    for (const f of found) {
      let set = numbersOf.get(f[0]);
      if (!set) {
        set = new Set();
        numbersOf.set(f[0], set);
      }
      set.add(f[1]);
    }
    const cands: Candidate[] = [];
    for (const u of Array.from(numbersOf.keys()).sort((a, b) => a - b)) {
      if ((numbersOf.get(u) as Set<number>).size !== 1) continue;
      const fs = found.filter((f) => f[0] === u).sort((p, q) => p[4] - q[4] || p[2] - q[2]);
      cands.push([u, fs[0][1], 1]);
    }
    return apply(cands);
  };

  const rule3 = (): number => {
    const cands: Candidate[] = [];
    for (const u of unclaimed()) {
      const z = (byId.get(u) as ClaimChain).z;
      if (!longEnough(u) || z === null) continue;
      const pool = poolOf(u);
      if (pool.length < 2) continue;
      let complete = true;
      for (const k of pool) {
        if (z[indexOf.get(k) as number] === null) {
          complete = false;
          break;
        }
      }
      if (!complete) continue;
      const zOf = (k: number): number => z[indexOf.get(k) as number] as number;
      const ranked = pool.slice().sort((a, b) => zOf(b) - zOf(a) || a - b);
      const top = zOf(ranked[0]);
      const second = zOf(ranked[1]);
      if (top > 0 && top - second >= (residual as number) - 1e-9) cands.push([u, ranked[0], 3]);
    }
    return apply(cands);
  };

  for (;;) {
    iteration += 1;
    let fresh = 0;
    if (params.exclusion) fresh += rule2();
    fresh += rule1();
    if (residual !== null) fresh += rule3();
    if (!fresh) break;
  }
  return { claims, records };
}
