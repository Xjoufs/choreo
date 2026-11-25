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

export function uniqueNumbers(values: readonly number[]): number[] {
  return unique(values).sort((a, b) => a - b);
}

export function uniqueStrings(values: readonly string[]): string[] {
  return unique(values).sort(compareStrings);
}

export function compareStrings(first: string, second: string): number {
  if (first < second) return -1;
  if (first > second) return 1;
  return 0;
}

/** 中位数（偶数个取中间两个的平均）。空数组得到 NaN，调用处自己保证非空。 */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
