/** 填人数卡片的纯逻辑（H-03、H-09），和界面分开以便测试。 */
import { tx } from "../../i18n/tx";

/** 几个人以内认得最准（docs/video-identity-import.md 2.1）。多了也能识别，只提醒，不拦。 */
const BEST_PEOPLE_MAX = 5;

/** 什么样的视频效果最好。视频页和等识别的那一页说同一句：以前只写在视频页最下面，第一次导入直接开始识别，根本看不到（盲审第十轮 1.9）。 */
export function bestVideoText(): string {
  return tx("效果最好的视频：舞者 {0} 人以内、服装容易区分、手机固定、画面明亮、20 秒以上。", BEST_PEOPLE_MAX);
}

/** 填人数时一直在的那一句：没超过时说几个人以内最准，超过了说照样能识别、但要多看。 */
export function peopleAdvice(people: number | null): string {
  return people !== null && people > BEST_PEOPLE_MAX
    ? tx("{0} 人也能识别，只是人越多越容易认错（{1} 人以内最准）。出来的队形请多看几眼。", people, BEST_PEOPLE_MAX)
    : tx("{0} 人以内认得最准。", BEST_PEOPLE_MAX);
}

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
