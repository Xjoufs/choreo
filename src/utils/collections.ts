/** Small helpers that the analysis modules used to re-implement one file at a time. */

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** 中位数（偶数个取中间两个的平均）。空数组得到 NaN，调用处自己保证非空。 */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * 分位数（q 取 0–1，落在两个值中间时线性插值）。空数组得到 NaN，调用处自己保证非空。
 * q = 0.5 和 median 的取整误差可能差最后一位，不要互相替换。
 */
export function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}
