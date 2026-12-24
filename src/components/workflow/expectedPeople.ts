/** 填人数卡片的纯逻辑（H-03、H-09），和界面分开以便测试。 */

/** 输入框里的文字 → 人数；不是 1..max 的整数时为 null。 */
export function parsePeopleInput(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= 1 && value <= max ? value : null;
}

/** 输入框里写的是个整数、但不在 1..max 里（比如上限 15 时填了 30）：离它最近的能用的数；不是这种情况为 null。 */
function nearestAllowedPeople(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed) || parsePeopleInput(text, max) !== null) return null;
  return Number(trimmed) > max ? max : 1;
}

/**
 * 点 −/+ 之后输入框的文字。空值点 + 得 1；空值点 − 不变；到边界不再变。
 * 填的数超出范围时，−/+ 都回到最近的能用的数：以前填 30 报错后点 +，人数直接变成 1（2026-12-24 盲审第二轮），
 * 6 个人的舞就这样被当成 1 个人去识别。
 */
export function stepPeopleInput(text: string, delta: 1 | -1, max: number): string {
  const current = parsePeopleInput(text, max);
  if (current === null) {
    const nearest = nearestAllowedPeople(text, max);
    if (nearest !== null) return String(nearest);
    return delta > 0 ? "1" : text;
  }
  return String(Math.max(1, Math.min(max, current + delta)));
}

/** −/+ 是否可点。 */
export function peopleStepperState(text: string, max: number): { canDecrement: boolean; canIncrement: boolean } {
  const current = parsePeopleInput(text, max);
  const outOfRange = nearestAllowedPeople(text, max) !== null;
  return {
    canDecrement: outOfRange || (current !== null && current > 1),
    canIncrement: current === null || current < max,
  };
}

/** 新人数比画面里通常找到的人多时，给一句提醒；否则 null。 */
export function peopleWarning(people: number | null, typicalDetectedCount: number | null | undefined): { found: number; people: number } | null {
  if (people === null || typicalDetectedCount === null || typicalDetectedCount === undefined) return null;
  return typicalDetectedCount < people ? { found: typicalDetectedCount, people } : null;
}
