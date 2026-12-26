import test from "node:test";
import assert from "node:assert/strict";
import { clickFromMarks, followFirstNaming, marksFromClick, type NamingMarks } from "../src/cv/namingPages";

// 盲审第十轮 1.10：点了下一步才想起第一次编号点错了，回去改完，后面点好的要跟着同一个人换号。
const boxes = [0, 1, 2, 3].map((lane) => ({ x1: lane * .25 + .02, y1: .2, x2: lane * .25 + .2, y2: .8 }));
/** 第几个人框的中间；null = 看不见，undefined = 还没标。 */
const at = (...lanes: Array<number | null | undefined>): NamingMarks =>
  lanes.map((lane) => typeof lane === "number" ? { x: lane * .25 + .1, y: .5 } : lane);
/** 后面那一次的画面里，大家站的地方不一样：用 y 记住点的是谁。 */
const later = (...people: Array<string | null | undefined>): NamingMarks =>
  people.map((who) => who ? { x: "ABCD".indexOf(who) / 10, y: .9 } : who as null | undefined);

test("第一次换了号：后面点过的跟着同一个人换，点到一半的也一样", () => {
  const follow = followFirstNaming(at(0, 1, 2, 3), at(1, 0, 2, 3), boxes)!;
  assert.deepEqual(follow(later("A", "B", "C", "D")), later("B", "A", "C", "D"));
  assert.deepEqual(follow(later("A", undefined, null, undefined)), later(undefined, "A", null, undefined));
  const round = followFirstNaming(at(0, 1, 2, 3), at(2, 0, 1, 3), boxes)!;
  assert.deepEqual(round(later("A", "B", "C", "D")), later("C", "A", "B", "D"));
});

test("第一次没有人换号（同一个人身上换了个地方点也算没换）：后面的不动", () => {
  assert.equal(followFirstNaming(at(0, 1, null, 3), at(0, 1, null, 3), boxes), null);
  const nudged = at(0, 1, null, 3);
  nudged[0] = { x: .05, y: .3 };
  assert.equal(followFirstNaming(at(0, 1, null, 3), nudged, boxes), null);
});

test("第一次把编号换到了没有号的人身上：后面那个号清掉等着点，其余的不动；一直看不见的照旧", () => {
  // 三个号、四个人框：3 号从 C 换成了旁边没有号的 D。
  assert.deepEqual(followFirstNaming(at(0, 1, 2), at(0, 1, 3), boxes)!(later("A", "B", "C")), later("A", "B", undefined));
  // 3 号改成看不见：后面照着旧的 3 号点的也对不上了。
  assert.deepEqual(followFirstNaming(at(0, 1, 2), at(0, 1, null), boxes)!(later("A", "B", "C")), later("A", "B", undefined));
  // 3 号第一次看不见、后面认出来了：换别人的号，他的留着；第一次又找到了他，也留着。
  assert.deepEqual(followFirstNaming(at(0, 1, null), at(1, 0, null), boxes)!(later("A", "B", "C")), later("B", "A", "C"));
  assert.equal(followFirstNaming(at(0, 1, null), at(0, 1, 2), boxes), null);
});

test("点完的一次和那一页的样子互相换得回来：没有点的人是看不见", () => {
  const marks = at(0, null, 2);
  const click = clickFromMarks(5, marks);
  assert.deepEqual(click, { pts: 5, points: [{ dancer: 1, x: .1, y: .5 }, { dancer: 3, x: .6, y: .5 }] });
  assert.deepEqual(marksFromClick(click, 3), marks);
  assert.deepEqual(clickFromMarks(5, [undefined, null]).points, []);
});
