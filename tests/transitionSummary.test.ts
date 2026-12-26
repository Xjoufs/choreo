import assert from "node:assert/strict";
import test from "node:test";

import { summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { FormationDancer } from "../src/types/formation";

function mk(list: ReadonlyArray<[number, number, number]>): FormationDancer[] {
  return list.map(([id, x, y]) => ({
    id,
    name: `${id}号`,
    x,
    y,
  }));
}

/** 「谁往哪边走」：写在前面的先说。 */
const going = (groups: Partial<Record<"front" | "back" | "left" | "right" | "sides", number[]>>) =>
  ({ kind: "directions", groups: Object.entries(groups).map(([toward, ids]) => ({ toward, ids })) });

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
  }
  return obj;
}

test("opening：prev 为 null 返回 opening；非 null 不返回 opening", () => {
  const next = mk([
    [1, 30, 50],
    [2, 70, 50],
  ]);
  assert.deepEqual(summarizeTransition(null, next), { kind: "opening" });
  assert.notEqual(summarizeTransition(next, next).kind, "opening");
});

test("none：没人动（位移 < 5）或仅有人增减、其余人没动返回 none；位移达到 5 算动", () => {
  const prev = mk([
    [1, 20, 50],
    [2, 50, 50],
    [3, 80, 50],
  ]);
  // 差一点不算动：移动 4.9
  const barely = mk([
    [1, 24.9, 50],
    [2, 50, 53],
    [3, 80, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, barely), { kind: "none" });

  // 中途加人 / 减人，其余人不动 -> none（不能落到 big）
  const addedAndRemoved = mk([
    [1, 20, 50],
    [2, 50, 50],
    [4, 80, 70],
  ]);
  assert.deepEqual(summarizeTransition(prev, addedAndRemoved), { kind: "none" });

  // 反例：1 号刚好动了 5 -> 不是 none
  const moved5 = mk([
    [1, 25, 50],
    [2, 50, 50],
    [3, 80, 50],
  ]);
  // 往右挪了 5，人还在舞台左边：说他往右，不说「换到右边」（盲审第八轮 4.3）。
  assert.deepEqual(summarizeTransition(prev, moved5), going({ right: [1] }));
});

test("rows-swapped：两排整体对调；反例：三排或只有部分人对调", () => {
  const prev = mk([
    [1, 30, 65],
    [2, 70, 65],
    [3, 30, 35],
    [4, 70, 35],
  ]);
  const swapped = mk([
    [1, 30, 35],
    [2, 70, 35],
    [3, 30, 65],
    [4, 70, 65],
  ]);
  assert.deepEqual(summarizeTransition(prev, swapped), { kind: "rows-swapped" });

  // 反例 1：1 号没去后排（差一人没换）-> 不算 rows-swapped
  const partial = mk([
    [1, 30, 65],
    [2, 70, 35],
    [3, 50, 65],
    [4, 70, 65],
  ]);
  assert.notEqual(summarizeTransition(prev, partial).kind, "rows-swapped");

  // 反例 2：三排前后对调 -> 不是正好两排，不算 rows-swapped
  const threePrev = mk([
    [1, 50, 75],
    [2, 50, 50],
    [3, 50, 25],
  ]);
  const threeSwapped = mk([
    [1, 50, 25],
    [2, 50, 50],
    [3, 50, 75],
  ]);
  assert.notEqual(summarizeTransition(threePrev, threeSwapped).kind, "rows-swapped");
});

test("to-row：只有一个方向有人换到前排 / 后排；反例：双向都有人换排", () => {
  const prev = mk([
    [5, 25, 65],
    [1, 50, 65],
    [3, 75, 65],
    [2, 35, 35],
    [4, 65, 35],
  ]);
  // 2 号、4 号换到前排（ids 升序）
  const toFront = mk([
    [5, 20, 65],
    [1, 35, 65],
    [3, 50, 65],
    [4, 65, 65],
    [2, 80, 65],
  ]);
  // 全部成一排 middle -> nextRow 不是 front/back，先测确实仍是两排的情况
  const twoRowToFront = mk([
    [5, 20, 65],
    [1, 40, 65],
    [3, 60, 65],
    [4, 80, 65],
    [2, 50, 35],
  ]);
  assert.deepEqual(summarizeTransition(prev, twoRowToFront), {
    kind: "to-row",
    row: "front",
    ids: [4],
  });

  // 1 号、5 号换到后排（ids 升序为 [1, 5]）
  const twoRowToBack = mk([
    [3, 50, 65],
    [2, 20, 35],
    [4, 40, 35],
    [5, 60, 35],
    [1, 80, 35],
  ]);
  assert.deepEqual(summarizeTransition(prev, twoRowToBack), {
    kind: "to-row",
    row: "back",
    ids: [1, 5],
  });

  // 反例 1：全聚成一排（nextRow 都是 middle，不是 front/back）-> 不触发 to-row
  assert.notEqual(summarizeTransition(prev, toFront).kind, "to-row");

  // 反例 2：5 号去后排同时 2 号去前排（双向都有人换）-> 不触发 to-row
  const bothWays = mk([
    [5, 35, 35],
    [1, 50, 65],
    [3, 75, 65],
    [2, 25, 65],
    [4, 65, 35],
  ]);
  assert.deepEqual(summarizeTransition(prev, bothWays), { kind: "swap", a: 2, b: 5 });
});

test("swap：正好两人互换位置、其余人不动；反例：差一点没落到对方位置或第三人也动了", () => {
  const prev = mk([
    [1, 20, 50],
    [2, 50, 50],
    [3, 80, 50],
  ]);
  const swapped = mk([
    [1, 78, 51], // 距 3 号原位 ~2.2 < 5
    [2, 50, 50],
    [3, 21, 49], // 距 1 号原位 ~1.4 < 5
  ]);
  assert.deepEqual(summarizeTransition(prev, swapped), { kind: "swap", a: 1, b: 3 });

  // 反例 1：1 号离 3 号原位 6（≥ 5）-> 不算 swap，说左右换位
  const almostSwap = mk([
    [1, 74, 50],
    [2, 50, 50],
    [3, 20, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, almostSwap), going({ sides: [1, 3] }));

  // 反例 2：2 号也动了 6 -> 3 人动，不算 swap
  const thirdMoved = mk([
    [1, 80, 50],
    [2, 56, 50],
    [3, 20, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, thirdMoved), going({ sides: [1, 2, 3] }));
});

test("side：只有一人动且只左右动；反例：斜着动或前后动", () => {
  const prev = mk([
    [1, 20, 50],
    [2, 50, 50],
    [3, 80, 50],
  ]);
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 20, 50],
        [2, 38, 51],
        [3, 80, 50],
      ]),
    ),
    { kind: "side", id: 2, side: "left" },
  );
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 20, 50],
        [2, 62, 50],
        [3, 80, 50],
      ]),
    ),
    { kind: "side", id: 2, side: "right" },
  );

  // 反例：1 人斜向移动（dx=5, dy=4）不算只左右动；说他往右
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 20, 50],
        [2, 55, 54],
        [3, 80, 50],
      ]),
    ),
    going({ right: [2] }),
  );
});

test("sides：多人只在左右方向换位；反例：全员等距平移应判 shift，有人纵向动的另说", () => {
  const prev = mk([
    [1, 20, 50],
    [2, 40, 50],
    [3, 60, 50],
    [4, 80, 50],
  ]);
  // 1、2、3 横向重排，4 不动 -> sides
  const lateral = mk([
    [1, 30, 50],
    [2, 50, 50],
    [3, 20, 50],
    [4, 80, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, lateral), going({ sides: [1, 2, 3] }));

  // 反例 1：全员一起右移 10（相对位置不变）-> shift right，不是 sides
  const uniformRight = mk([
    [1, 30, 50],
    [2, 50, 50],
    [3, 70, 50],
    [4, 90, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, uniformRight), { kind: "shift", direction: "right" });

  // 反例 2：其中一人纵向动了 6（仍同一排内）-> 不是 sides
  const withVertical = mk([
    [1, 30, 50],
    [2, 40, 56],
    [3, 70, 50],
    [4, 80, 50],
  ]);
  assert.deepEqual(summarizeTransition(prev, withVertical), going({ front: [2], right: [1, 3] }));
});

test("shift：全员整体平移四方向；反例：有人偏离平均位移 > 3 或平均位移 < 5", () => {
  const prev = mk([
    [1, 30, 60],
    [2, 70, 60],
    [3, 50, 40],
  ]);
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 20, 60],
        [2, 61, 61],
        [3, 39, 39],
      ]),
    ),
    { kind: "shift", direction: "left" },
  );
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 40, 60],
        [2, 80, 60],
        [3, 60, 40],
      ]),
    ),
    { kind: "shift", direction: "right" },
  );
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 30, 72],
        [2, 70, 72],
        [3, 50, 52],
      ]),
    ),
    { kind: "shift", direction: "front" },
  );
  assert.deepEqual(
    summarizeTransition(
      prev,
      mk([
        [1, 30, 48],
        [2, 70, 48],
        [3, 50, 28],
      ]),
    ),
    { kind: "shift", direction: "back" },
  );

  // 反例 1：其中一人偏离平均位移 4（> 3）-> 不算 shift
  const unevenShift = mk([
    [1, 30, 70],
    [2, 70, 70],
    [3, 50, 56], // dy=16, meanDy=12, 偏差 4 > 3
  ]);
  assert.deepEqual(summarizeTransition(prev, unevenShift), going({ front: [1, 2, 3] }));

  // 反例 2：平均位移 4.9（< 5），但无人 ≥ 5 -> none
  const tinyShift = mk([
    [1, 30, 64.9],
    [2, 70, 64.9],
    [3, 50, 44.9],
  ]);
  assert.deepEqual(summarizeTransition(prev, tinyShift), { kind: "none" });
});

test("directions：多人大范围交叉换位，说谁往前谁往后；反例：能被前面规则命中的不落到这里", () => {
  const prev = mk([
    [1, 20, 70],
    [2, 50, 70],
    [3, 80, 70],
    [4, 30, 30],
    [5, 70, 30],
  ]);
  // 1、2、4、5 跨排且双向交错，非互换非整体对调
  const bigMove = mk([
    [1, 75, 30],
    [2, 25, 30],
    [3, 80, 70],
    [4, 55, 70],
    [5, 20, 70],
  ]);
  assert.deepEqual(summarizeTransition(prev, bigMove), going({ front: [4], sides: [1, 5] }));

  // 反例：同样全员动了，但是整体前移 -> shift
  const shifted = prev.map((d) => ({ ...d, y: d.y + 10 }));
  assert.deepEqual(summarizeTransition(prev, shifted), { kind: "shift", direction: "front" });
});

test("判断顺序：同时满足多种规则时取排在前面的", () => {
  // 1. 两人两排互换：同时满足 rows-swapped 与 swap -> 取 rows-swapped
  const twoRowPairPrev = mk([
    [1, 50, 70],
    [2, 50, 30],
  ]);
  const twoRowPairNext = mk([
    [1, 50, 30],
    [2, 50, 70],
  ]);
  assert.deepEqual(summarizeTransition(twoRowPairPrev, twoRowPairNext), { kind: "rows-swapped" });

  // 2. 同排两人横向互换：同时满足 swap 与 sides -> 取 swap
  const rowPrev = mk([
    [1, 20, 50],
    [2, 50, 50],
    [3, 80, 50],
  ]);
  const rowSwap = mk([
    [1, 80, 50],
    [2, 50, 50],
    [3, 20, 50],
  ]);
  assert.deepEqual(summarizeTransition(rowPrev, rowSwap), { kind: "swap", a: 1, b: 3 });

  // 3. 1 人单独横向移动到右边（只有 1 人在场）：同时满足 side 与 shift -> 取 side
  const soloPrev = mk([[1, 30, 50]]);
  const soloNext = mk([[1, 60, 50]]);
  assert.deepEqual(summarizeTransition(soloPrev, soloNext), { kind: "side", id: 1, side: "right" });
});

test("summarizeDancerMove：四种 kind 与排/左右分档及不可变性", () => {
  const prev = deepFreeze(
    mk([
      [1, 20, 75], // front left
      [2, 50, 75], // front center
      [3, 80, 75], // front right
      [4, 50, 50], // middle center（单人排 40..60）
      [5, 30, 25], // back left
      [6, 70, 25], // back right
    ]),
  );
  const next = deepFreeze(
    mk([
      [1, 22, 75], // 位移 2 < 5 -> still
      [2, 25, 25], // 前排中 -> 后排左 -> move
      [3, 80, 75], // 没动
      [4, 30, 50], // 单人排 x < 40 -> middle left -> move
      [6, 75, 25], // 5 号缺席 -> absent
      [7, 70, 50], // 新入场 -> enter
    ]),
  );

  // absent
  // 上一个队形里有、这个队形里没有：是下场，不是未上场（审查 41-1a 建议 13）
  assert.deepEqual(summarizeDancerMove(prev, next, 5), { kind: "exit" });
  assert.deepEqual(summarizeDancerMove(prev, next, 99), { kind: "absent" });
  assert.deepEqual(summarizeDancerMove(null, next, 5), { kind: "absent" });

  // enter（prev 为 null 或 prev 中没有）
  assert.deepEqual(summarizeDancerMove(prev, next, 7), {
    kind: "enter",
    to: { row: "middle", side: "right" },
  });
  assert.deepEqual(summarizeDancerMove(null, next, 1), {
    kind: "enter",
    to: { row: "front", side: "left" },
  });

  // still
  assert.deepEqual(summarizeDancerMove(prev, next, 1), {
    kind: "still",
    at: { row: "front", side: "left" },
  });

  // move
  assert.deepEqual(summarizeDancerMove(prev, next, 2), {
    kind: "move",
    from: { row: "front", side: "center" },
    to: { row: "back", side: "left" },
  });

  // 只有一排时全算 middle，单人排 <40 left / >60 right / 其余 center
  const oneRow = mk([
    [1, 10, 50],
    [2, 50, 50],
    [3, 90, 50],
  ]);
  assert.deepEqual(summarizeDancerMove(null, oneRow, 2), {
    kind: "enter",
    to: { row: "middle", side: "center" },
  });
  const soloLeft = mk([[1, 35, 50]]);
  const soloRight = mk([[1, 65, 50]]);
  assert.deepEqual(summarizeDancerMove(soloLeft, soloRight, 1), {
    kind: "move",
    from: { row: "middle", side: "left" },
    to: { row: "middle", side: "right" },
  });

  // summarizeTransition 对深冻结入参不抛错
  assert.doesNotThrow(() => summarizeTransition(prev, next));
});

// 审查 41-1b 必须改 3、盲审第十轮 3.8：以上规则都不适用时说谁往哪边走，动的人再多也不写「大换位」。
test("directions：说动的人各往哪边走", () => {
  // 前 2 后 3：后排 1、2、3 号在 y=35，前排 4、5 号在 y=65。
  const prev = mk([
    [1, 30, 35],
    [2, 50, 35],
    [3, 70, 35],
    [4, 40, 65],
    [5, 60, 65],
  ]);
  const move = (changes: Record<number, [number, number]>) =>
    mk(([1, 2, 3, 4, 5] as const).map((id) => {
      const base = { 1: [30, 35], 2: [50, 35], 3: [70, 35], 4: [40, 65], 5: [60, 65] }[id] as [number, number];
      const [dx, dy] = changes[id] ?? [0, 0];
      return [id, base[0] + dx, base[1] + dy] as [number, number, number];
    }));

  // 只有 4 号往前走 8，其余人不动
  assert.deepEqual(summarizeTransition(prev, move({ 4: [0, 8] })), going({ front: [4] }));
  // 4 号斜着走 (6, 6)
  assert.deepEqual(summarizeTransition(prev, move({ 4: [6, 6] })), going({ right: [4] }));
  // 后排 2 号往后退 7
  assert.deepEqual(summarizeTransition(prev, move({ 2: [0, -7] })), going({ back: [2] }));
  // 两个人各自斜着挪（5 人里动 2 人，不超过一半）
  assert.deepEqual(summarizeTransition(prev, move({ 1: [6, -6], 5: [6, 6] })), going({ right: [1, 5] }));
  // 三个人各自乱挪
  assert.deepEqual(summarizeTransition(prev, move({ 1: [6, -6], 2: [-7, 7], 5: [6, 6] })), going({ sides: [1, 2, 5] }));
});

// 审查 41-1b 建议 3：中排的人和前排的人互换，两个人都要提到，不能只说其中一个换到前排。
test("swap 先于 to-row：不同排的两人互换报互换", () => {
  // 2-1-2：前排 1、2 号，中间 3 号，后排 4、5 号。
  const prev = mk([
    [1, 30, 75],
    [2, 70, 75],
    [3, 50, 50],
    [4, 30, 25],
    [5, 70, 25],
  ]);
  const next = mk([
    [1, 50, 50],
    [2, 70, 75],
    [3, 30, 75],
    [4, 30, 25],
    [5, 70, 25],
  ]);
  assert.deepEqual(summarizeTransition(prev, next), { kind: "swap", a: 1, b: 3 });
});

// 盲审第十轮 1.6：5 号一个人从最前面退到最后，原来后排的 3、4 号没动，叫法却从「后排」变成「前排」。
test("一个人退到最后：说他换到后排，不说前后排互换；没动的人不说换了位置", () => {
  const prev = mk([[5, 50, 80], [3, 30, 50], [4, 70, 50]]);
  const next = mk([[5, 50, 20], [3, 30, 50], [4, 70, 50]]);
  assert.deepEqual(summarizeTransition(prev, next), { kind: "to-row", row: "back", ids: [5] });
  assert.deepEqual(summarizeDancerMove(prev, next, 3), { kind: "still", at: null });
  assert.deepEqual(summarizeDancerMove(prev, next, 5), { kind: "move", from: { row: "front", side: "center" }, to: { row: "back", side: "center" } });
});

// 盲审第十轮 2.12：台上只剩一个原来的人，他往后退写成「整体后移」。
test("只剩一个原来的人时不说「整体」", () => {
  const prev = mk([[1, 50, 60], [2, 30, 40], [3, 70, 40]]);
  assert.deepEqual(summarizeTransition(prev, mk([[1, 50, 50]])), going({ back: [1] }));
  assert.deepEqual(summarizeTransition(prev, mk([[1, 50, 50], [2, 30, 30]])), { kind: "shift", direction: "back" });
});

// 盲审第十轮 3.8：六个人都动、各走各的，以前七张卡里五张写「大换位」。
test("directions：前后、左右都有人走时留人最多的两组；有人往反方向走就不只说换排的人", () => {
  const vee = mk([[1, 20, 36], [2, 32, 50], [3, 44, 64], [4, 56, 64], [5, 68, 50], [6, 80, 36]]);
  const block = mk([[1, 31, 61], [2, 29, 39], [3, 51, 61], [4, 49, 39], [5, 71, 61], [6, 69, 39]]);
  assert.deepEqual(summarizeTransition(vee, block), going({ front: [1, 5], back: [2, 4] }), "3 号往右、6 号往左的那一组人数不比前两组多，不说");
  // 5 号到了前排，同时 2 号往后退（还没到后排）：两个都说。
  const rows = mk([[1, 25, 35], [5, 75, 35], [2, 25, 75], [6, 75, 75]]);
  const crossing = mk([[1, 25, 35], [5, 75, 75], [2, 25, 60], [6, 75, 85]]);
  assert.deepEqual(summarizeTransition(rows, crossing), going({ front: [5, 6], back: [2] }));
});
