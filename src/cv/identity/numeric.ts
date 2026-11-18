// Numeric helpers that reproduce the exact semantics of the Python / numpy
// reference (rounding mode, summation order, bisect edges). Pure TS, no deps.

const fround = Math.fround;

/** Python `round(x)` for a non-negative double: round half to even. */
export function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Python `round(x, 6)`: correctly rounded on the exact decimal value of the
 * double, ties to even. `toFixed` is exact too but breaks ties upwards, so
 * exact ties (x * 2e6 is an odd integer) are handled separately.
 */
export function round6(x: number): number {
  if (!Number.isFinite(x)) return x;
  const doubled = x * 2e6;
  if (Number.isInteger(doubled) && Math.abs(doubled) % 2 === 1) {
    // Possible exact tie; confirm on the exact decimal expansion.
    const digits = Math.abs(x).toFixed(60);
    const dot = digits.indexOf(".");
    const tail = digits.slice(dot + 7);
    if (/^50*$/.test(tail)) {
      const sixth = digits.charCodeAt(dot + 6) - 48;
      const truncated = Number(digits.slice(0, dot + 7));
      const rounded = sixth % 2 === 0 ? truncated : Number((truncated + 1e-6).toFixed(6));
      return x < 0 ? -rounded : rounded;
    }
  }
  return Number(x.toFixed(6));
}

/** `bisect.bisect_left` on an ascending array. */
export function bisectLeft(values: ArrayLike<number>, x: number, lo = 0, hi = values.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `bisect.bisect_right` on an ascending array. */
export function bisectRight(values: ArrayLike<number>, x: number, lo = 0, hi = values.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (x < values[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Indices picked by `[int(round(i)) for i in np.linspace(0, n - 1, limit)]`
 * (round half to even) or, with `truncate`, `int(i)`.
 */
export function linspaceIndices(n: number, limit: number, truncate = false): Int32Array {
  const out = new Int32Array(limit);
  if (limit === 1) {
    out[0] = 0;
    return out;
  }
  const step = (n - 1) / (limit - 1);
  for (let i = 0; i < limit; i += 1) {
    const value = i === limit - 1 ? n - 1 : i * step;
    out[i] = truncate ? Math.trunc(value) : roundHalfEven(value);
  }
  return out;
}

/** `np.median` of doubles (sorts a copy). Returns NaN for an empty list. */
export function median(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return Number.NaN;
  const sorted = Float64Array.from(values as ArrayLike<number>).sort();
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** `np.percentile(values, q)` with the default linear interpolation. */
export function percentile(values: ArrayLike<number>, q: number): number {
  const n = values.length;
  if (n === 0) return Number.NaN;
  const sorted = Float64Array.from(values as ArrayLike<number>).sort();
  const index = (q / 100) * (n - 1);
  const lo = Math.floor(index);
  const hi = Math.min(lo + 1, n - 1);
  const t = index - lo;
  const a = sorted[lo];
  const b = sorted[hi];
  const diff = b - a;
  return t >= 0.5 ? b - diff * (1 - t) : a + diff * t;
}

/**
 * numpy's float32 pairwise summation (`FLOAT_pairwise_sum`): plain loop below
 * 8 elements, 8 accumulators up to 128, recursive halving above.
 */
export function pairwiseSumF32(a: Float32Array, offset: number, n: number): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i += 1) res = fround(res + a[offset + i]);
    return res;
  }
  if (n <= 128) {
    let r0 = a[offset];
    let r1 = a[offset + 1];
    let r2 = a[offset + 2];
    let r3 = a[offset + 3];
    let r4 = a[offset + 4];
    let r5 = a[offset + 5];
    let r6 = a[offset + 6];
    let r7 = a[offset + 7];
    const blockEnd = n - (n % 8);
    let i = 8;
    for (; i < blockEnd; i += 8) {
      const p = offset + i;
      r0 = fround(r0 + a[p]);
      r1 = fround(r1 + a[p + 1]);
      r2 = fround(r2 + a[p + 2]);
      r3 = fround(r3 + a[p + 3]);
      r4 = fround(r4 + a[p + 4]);
      r5 = fround(r5 + a[p + 5]);
      r6 = fround(r6 + a[p + 6]);
      r7 = fround(r7 + a[p + 7]);
    }
    let res = fround(
      fround(fround(r0 + r1) + fround(r2 + r3)) + fround(fround(r4 + r5) + fround(r6 + r7)),
    );
    for (; i < n; i += 1) res = fround(res + a[offset + i]);
    return res;
  }
  let half = n >> 1;
  half -= half % 8;
  return fround(pairwiseSumF32(a, offset, half) + pairwiseSumF32(a, offset + half, n - half));
}
