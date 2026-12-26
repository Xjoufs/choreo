/** 舞台上「0:19.3 走」那块小牌子放哪：挨着要去的位置（或他自己），不出舞台，不盖住他本人，尽量不盖别人和角上的字。单位都是点。 */
interface LabelObstacle { left: number; top: number; right: number; bottom: number; weight: number }

const GAP = 4;
const EDGE = 2;

export function aroundDot(x: number, y: number, radius: number, weight: number): LabelObstacle {
  return { left: x - radius, top: y - radius, right: x + radius, bottom: y + radius, weight };
}

export function stepLabelSpot({ anchor, radius, width, height, side, obstacles }: {
  anchor: { x: number; y: number };
  /** 牌子离 anchor 的圆心至少这么远（圈的半径）。 */
  radius: number;
  width: number;
  height: number;
  side: number;
  obstacles: LabelObstacle[];
}): { left: number; top: number } {
  const clamp = (value: number, size: number) => Math.max(EDGE, Math.min(side - size - EDGE, value));
  const reach = radius + GAP;
  const [below, above] = [anchor.y + reach, anchor.y - reach - height];
  // 先下后上，再右再左：两处一样好时位置不来回换。正中间都会盖住人时，上下两处再往右、往左挪一截（还搭着圈的半边）：
  // 时刻写到零点几秒以后牌子宽了，「约 0:12 走」正好盖住旁边 5 号的编号（盲审第十轮 3.4）。
  const spots = [
    { left: anchor.x - width / 2, top: below },
    { left: anchor.x - width / 2, top: above },
    { left: anchor.x + reach, top: anchor.y - height / 2 },
    { left: anchor.x - reach - width, top: anchor.y - height / 2 },
    ...[below, above].flatMap((top) => [{ left: anchor.x - radius / 2, top }, { left: anchor.x + radius / 2 - width, top }]),
  ].map((spot) => ({ left: clamp(spot.left, width), top: clamp(spot.top, height) }));
  // 贴边被推回来以后可能压到圈本身：算重重的一笔。
  const all = [...obstacles, aroundDot(anchor.x, anchor.y, radius, 100)];
  const cost = (spot: { left: number; top: number }) => all.reduce((sum, item) =>
    spot.left < item.right && spot.left + width > item.left && spot.top < item.bottom && spot.top + height > item.top ? sum + item.weight : sum, 0);
  return spots.reduce((best, spot) => (cost(spot) < cost(best) ? spot : best));
}
