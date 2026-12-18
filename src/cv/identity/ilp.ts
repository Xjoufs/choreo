// Exact solver for the assignment integer program of t1_identity.solve /
// t1_anchor_combo.masked_solve (scipy milp / HiGHS in the reference):
//
//   maximise  sum w[v] x[v]         x binary, one variable per (chain, number)
//   s.t.      at most one number per chain
//             at most one chain per number among chains co-active in a frame
//             x[v] = 1 for forced variables (lower bound 1)
//
// The frame constraints are cliques, so for binary x they are equivalent to
// pairwise conflicts between co-active chains on the same number. The problem
// splits into connected components; each component is solved exactly by
// dynamic programming over its chains in time order: the state is the set of
// already-made choices that can still conflict with a later chain (chains only
// conflict while they overlap in time, so this frontier stays small).
// A budget on the number of generated states guards the worst case; when it is
// hit the unfinished components are filled greedily and `fallback` is set.

export interface AssignmentProblem {
  chainCount: number;
  varChain: ArrayLike<number>;
  varNumber: ArrayLike<number>;
  weight: ArrayLike<number>;
  /** variables with lower bound 1 (seeded chains); absent on the frozen path */
  forced?: ArrayLike<boolean | number>;
  /** coactive[c] = chains that share at least one frame with chain c */
  coactive: ArrayLike<ArrayLike<number>>;
  /** optional processing key per chain (e.g. first frame); defaults to the chain index */
  order?: ArrayLike<number>;
}

export interface AssignmentOptions {
  /** total dynamic-programming states over all components (default 2,000,000) */
  nodeBudget?: number;
}

export interface AssignmentSolution {
  /** 1 for selected variables */
  selected: Uint8Array;
  objective: number;
  feasible: boolean;
  nodes: number;
  fallback: boolean;
  components: number;
  largestComponent: number;
  variables: number;
}

export const DEFAULT_NODE_BUDGET = 2000000;

/** conflicts[v] = variables on the same number whose chain is co-active with v's chain. */
export function buildConflicts(problem: AssignmentProblem): Int32Array[] {
  const n = problem.weight.length;
  const byChain: number[][] = Array.from({ length: problem.chainCount }, () => []);
  for (let v = 0; v < n; v += 1) byChain[problem.varChain[v]].push(v);
  const out: Int32Array[] = [];
  for (let v = 0; v < n; v += 1) {
    const c = problem.varChain[v];
    const k = problem.varNumber[v];
    const list: number[] = [];
    const near = problem.coactive[c];
    for (let i = 0; i < near.length; i += 1) {
      if (near[i] === c) continue;
      for (const o of byChain[near[i]]) if (problem.varNumber[o] === k) list.push(o);
    }
    out.push(Int32Array.from(list));
  }
  return out;
}

export function assignmentObjective(problem: AssignmentProblem, selected: ArrayLike<number>): number {
  let total = 0;
  for (let v = 0; v < problem.weight.length; v += 1) if (selected[v]) total += problem.weight[v];
  return total;
}

/** True when `selected` satisfies every constraint (forced variables included). */
export function assignmentFeasible(problem: AssignmentProblem, selected: ArrayLike<number>): boolean {
  const conflicts = buildConflicts(problem);
  const perChain = new Int32Array(problem.chainCount);
  for (let v = 0; v < problem.weight.length; v += 1) {
    if (!selected[v]) {
      if (problem.forced && problem.forced[v]) return false;
      continue;
    }
    perChain[problem.varChain[v]] += 1;
    if (perChain[problem.varChain[v]] > 1) return false;
    const list = conflicts[v];
    for (let i = 0; i < list.length; i += 1) if (selected[list[i]]) return false;
  }
  return true;
}

export function solveAssignment(problem: AssignmentProblem, options: AssignmentOptions = {}): AssignmentSolution {
  const n = problem.weight.length;
  const chainCount = problem.chainCount;
  const budget = options.nodeBudget ?? DEFAULT_NODE_BUDGET;
  const weight = problem.weight;
  const varChain = problem.varChain;
  const conflicts = buildConflicts(problem);
  const selected = new Uint8Array(n);
  const result: AssignmentSolution = {
    selected,
    objective: 0,
    feasible: true,
    nodes: 0,
    fallback: false,
    components: 0,
    largestComponent: 0,
    variables: n,
  };
  if (n === 0) return result;

  // blocked[v] > 0: v cannot be chosen (conflicting or same-chain variable already chosen)
  const blocked = new Int32Array(n);
  const chainDone = new Uint8Array(chainCount);
  const optionsOf: number[][] = Array.from({ length: chainCount }, () => []);
  for (let v = 0; v < n; v += 1) optionsOf[varChain[v]].push(v);

  if (problem.forced) {
    for (let v = 0; v < n; v += 1) {
      if (!problem.forced[v]) continue;
      if (blocked[v] || chainDone[varChain[v]]) {
        // two forced variables collide: the program is infeasible (HiGHS returns no solution)
        selected.fill(0);
        result.feasible = false;
        return result;
      }
      selected[v] = 1;
      chainDone[varChain[v]] = 1;
      const list = conflicts[v];
      for (let i = 0; i < list.length; i += 1) blocked[list[i]] += 1;
    }
    for (let v = 0; v < n; v += 1) {
      if (problem.forced[v] && blocked[v]) {
        selected.fill(0);
        result.feasible = false;
        return result;
      }
    }
  }

  // free options per chain, best weight first; zero / negative weights never help
  const free: number[][] = optionsOf.map((list, c) =>
    chainDone[c]
      ? []
      : list.filter((v) => !blocked[v] && weight[v] > 0).sort((a, b) => weight[b] - weight[a] || a - b),
  );

  // connected components over chains linked by a live conflict
  const component = new Int32Array(chainCount).fill(-1);
  const isFree = new Uint8Array(n);
  for (let c = 0; c < chainCount; c += 1) for (const v of free[c]) isFree[v] = 1;
  const orderKey = (c: number): number => (problem.order ? problem.order[c] : c);
  let nodes = 0;
  let exhausted = false;
  const depthOf = new Int32Array(chainCount).fill(-1);
  const varLast = new Int32Array(n);
  const stamp = new Int32Array(n);
  let stampId = 0;

  /** Exact optimum of one component (chains in processing order); null when the budget is hit. */
  const solveComponent = (members: number[]): number[] | null => {
    const m = members.length;
    for (let t = 0; t < m; t += 1) depthOf[members[t]] = t;
    // varLast[v]: last depth at which a free variable still conflicts with v
    const chainLast = new Int32Array(m).fill(-1);
    for (let t = 0; t < m; t += 1) {
      for (const v of free[members[t]]) {
        let last = -1;
        const list = conflicts[v];
        for (let i = 0; i < list.length; i += 1) {
          const o = list[i];
          if (isFree[o] && depthOf[varChain[o]] > last) last = depthOf[varChain[o]];
        }
        varLast[v] = last;
        if (last > chainLast[t]) chainLast[t] = last;
      }
    }
    // a layer = the states after deciding chains 0..t; slots follow `live` (depths still relevant)
    let live: number[] = [];
    let keys: string[] = [""];
    let values: number[] = [0];
    let slots: Int32Array[] = [new Int32Array(0)];
    const backPrev: Int32Array[] = [];
    const backChoice: Int32Array[] = [];
    for (let t = 0; t < m; t += 1) {
      const opts = free[members[t]];
      // positions (in the current slots, or -1 for the chain decided now) kept in the next layer
      const nextLive: number[] = [];
      const from: number[] = [];
      for (let i = 0; i < live.length; i += 1) {
        if (chainLast[live[i]] > t) {
          nextLive.push(live[i]);
          from.push(i);
        }
      }
      if (chainLast[t] > t) {
        nextLive.push(t);
        from.push(-1);
      }
      const index = new Map<string, number>();
      const nextKeys: string[] = [];
      const nextValues: number[] = [];
      const nextSlots: Int32Array[] = [];
      const prev: number[] = [];
      const choice: number[] = [];
      for (let s = 0; s < keys.length; s += 1) {
        const cur = slots[s];
        stampId += 1;
        for (let i = 0; i < cur.length; i += 1) {
          if (cur[i] < 0) continue;
          const list = conflicts[cur[i]];
          for (let j = 0; j < list.length; j += 1) stamp[list[j]] = stampId;
        }
        for (let c = -1; c < opts.length; c += 1) {
          const v = c < 0 ? -1 : opts[c];
          if (v >= 0 && stamp[v] === stampId) continue;
          nodes += 1;
          if (nodes > budget) return null;
          const out = new Int32Array(nextLive.length);
          for (let i = 0; i < nextLive.length; i += 1) {
            const u = from[i] < 0 ? v : cur[from[i]];
            // a choice that cannot conflict with any later chain no longer distinguishes states
            out[i] = u >= 0 && varLast[u] > t ? u : -1;
          }
          const key = out.join(",");
          const value = v >= 0 ? values[s] + weight[v] : values[s];
          const at = index.get(key);
          if (at === undefined) {
            index.set(key, nextKeys.length);
            nextKeys.push(key);
            nextValues.push(value);
            nextSlots.push(out);
            prev.push(s);
            choice.push(v);
          } else if (value > nextValues[at]) {
            nextValues[at] = value;
            prev[at] = s;
            choice[at] = v;
          }
        }
      }
      backPrev.push(Int32Array.from(prev));
      backChoice.push(Int32Array.from(choice));
      live = nextLive;
      keys = nextKeys;
      values = nextValues;
      slots = nextSlots;
    }
    let best = 0;
    for (let s = 1; s < values.length; s += 1) if (values[s] > values[best]) best = s;
    const picked: number[] = [];
    for (let t = m - 1, s = best; t >= 0; t -= 1) {
      if (backChoice[t][s] >= 0) picked.push(backChoice[t][s]);
      s = backPrev[t][s];
    }
    return picked;
  };

  for (let seed = 0; seed < chainCount; seed += 1) {
    if (component[seed] >= 0 || !free[seed].length) continue;
    const id = result.components;
    result.components += 1;
    const members: number[] = [seed];
    component[seed] = id;
    for (let head = 0; head < members.length; head += 1) {
      for (const v of free[members[head]]) {
        const list = conflicts[v];
        for (let i = 0; i < list.length; i += 1) {
          const o = list[i];
          if (!isFree[o]) continue;
          const oc = varChain[o];
          if (component[oc] < 0) {
            component[oc] = id;
            members.push(oc);
          }
        }
      }
    }
    if (members.length > result.largestComponent) result.largestComponent = members.length;
    if (members.length === 1) {
      selected[free[seed][0]] = 1;
      continue;
    }
    members.sort((a, b) => orderKey(a) - orderKey(b) || a - b);
    const picked = solveComponent(members);
    if (!picked) {
      exhausted = true;
      break;
    }
    for (const v of picked) selected[v] = 1;
  }

  if (exhausted) {
    // budget hit: keep finished components, fill the rest greedily
    result.fallback = true;
    const final = new Uint8Array(n);
    const taken = new Uint8Array(chainCount);
    const stop = new Uint8Array(n);
    const take = (v: number): void => {
      final[v] = 1;
      taken[varChain[v]] = 1;
      const list = conflicts[v];
      for (let i = 0; i < list.length; i += 1) stop[list[i]] = 1;
    };
    for (let v = 0; v < n; v += 1) if (selected[v]) take(v);
    const order: number[] = [];
    for (let v = 0; v < n; v += 1) order.push(v);
    order.sort((a, b) => weight[b] - weight[a] || a - b);
    for (const v of order) {
      if (final[v] || stop[v] || taken[varChain[v]] || !(weight[v] > 0)) continue;
      take(v);
    }
    selected.set(final);
  }
  result.nodes = nodes;
  result.objective = assignmentObjective(problem, selected);
  return result;
}
