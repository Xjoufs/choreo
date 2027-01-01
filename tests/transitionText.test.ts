import assert from "node:assert/strict";
import test from "node:test";

import { summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { FormationDancer } from "../src/types/formation";
import { castChangeText, dancerMoveText, stagePositionText, transitionLine, transitionLines, transitionSummaryText } from "../src/text/transitionText";
import { setTxLocale, txList } from "../src/i18n/tx";

// 编排谱卡片上的那行字（.workflow/dec-delivery/20-design.md 2.2、2.3）。y 越大越靠前（观众在下方）。
const d = (id: number, x: number, y: number): FormationDancer => ({ id, name: String(id), x, y });
const threeTwo = [d(1, 30, 35), d(2, 50, 35), d(3, 70, 35), d(4, 40, 65), d(5, 60, 65)];

test("every kind of transition reads as one short line", () => {
  assert.equal(transitionSummaryText({ kind: "opening" }), "开场");
  assert.equal(transitionSummaryText({ kind: "none" }), "");
  assert.equal(transitionSummaryText({ kind: "rows-swapped" }), "前后排互换");
  assert.equal(transitionSummaryText({ kind: "to-row", row: "back", ids: [4, 2] }), "2、4 号换到后排");
  assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [5, 1, 3, 2] }), "1、2、3、5 号换到前排");
  assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [6, 5, 4, 3, 2, 1] }), "1、2 号等 6 人换到前排");
  assert.equal(transitionSummaryText({ kind: "swap", a: 5, b: 2 }), "2 号和 5 号互换");
  assert.equal(transitionSummaryText({ kind: "side", id: 3, side: "left" }), "3 号换到左边");
  assert.equal(transitionSummaryText({ kind: "shift", direction: "front" }), "整体前移");
  assert.equal(transitionSummaryText({ kind: "directions", groups: [{ toward: "sides", ids: [1, 3] }] }), "1、3 号左右换位");
  assert.equal(transitionSummaryText({ kind: "directions", groups: [{ toward: "front", ids: [5, 1] }, { toward: "back", ids: [2, 4] }] }), "1、5 号往前，2、4 号往后");
  assert.equal(transitionSummaryText({ kind: "directions", groups: [{ toward: "left", ids: [4] }] }), "4 号往左");
  assert.equal(transitionSummaryText({ kind: "directions", groups: [{ toward: "right", ids: [4] }] }), "4 号往右");
});

test("the line agrees with the real summary of two formations", () => {
  assert.equal(transitionSummaryText(summarizeTransition(null, threeTwo)), "开场");
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, threeTwo)), "");
  const swapped = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, x: 60 } : dancer.id === 5 ? { ...dancer, x: 40 } : dancer);
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, swapped)), "4 号和 5 号互换");
  // 只有一个人往前挪了几步：说他往前。
  const nudged = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, y: 73 } : dancer);
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, nudged)), "4 号往前");
});

test("following one dancer: where from, where to, or why there is nothing to say", () => {
  assert.equal(stagePositionText({ row: "front", side: "left" }), "前排左");
  assert.equal(stagePositionText({ row: "back", side: "center" }), "后排中");
  assert.equal(stagePositionText({ row: "middle", side: "right" }), "右侧");
  assert.equal(dancerMoveText({ kind: "absent" }), "未上场");
  assert.equal(dancerMoveText({ kind: "exit" }), "下场");
  assert.equal(dancerMoveText({ kind: "enter", to: { row: "front", side: "center" } }), "上场：前排中");
  assert.equal(dancerMoveText({ kind: "still", at: { row: "back", side: "left" } }), "不动 · 后排左");
  assert.equal(dancerMoveText({ kind: "still", at: null }), "不动", "他没动，排的叫法却变了：不说位置");
  assert.equal(dancerMoveText({ kind: "move", from: { row: "back", side: "left" }, to: { row: "front", side: "center" } }), "后排左 → 前排中");
  // 走了但还在同一块：不写成「前排左 → 前排左」。
  assert.equal(dancerMoveText({ kind: "move", from: { row: "front", side: "left" }, to: { row: "front", side: "left" } }), "小幅调整 · 前排左");
  assert.equal(dancerMoveText(summarizeDancerMove(threeTwo, threeTwo, 9)), "未上场");
  assert.match(dancerMoveText(summarizeDancerMove(null, threeTwo, 4)), /^上场：前排/);
});

// 审查 42 建议 4：只有人上场 / 下场、其余人没动时，卡片那一行不能是空的。
test("the card line also says who came on and who left", () => {
  assert.equal(castChangeText({ entered: [], exited: [] }), "");
  assert.equal(castChangeText({ entered: [6], exited: [] }), "6 号上场");
  assert.equal(castChangeText({ entered: [], exited: [2, 1] }), "1、2 号下场");
  assert.equal(castChangeText({ entered: [6], exited: [2] }), "6 号上场，2 号下场");

  assert.equal(transitionLine(null, threeTwo), "开场", "the opening is not everyone coming on");
  assert.equal(transitionLine(threeTwo, threeTwo), "");
  assert.equal(transitionLine(threeTwo, [...threeTwo, d(6, 50, 50)]), "6 号上场", "nobody else moved: the line is not empty");
  assert.equal(transitionLine(threeTwo, threeTwo.filter((dancer) => dancer.id !== 3)), "3 号下场");
  const swapped = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, x: 60 } : dancer.id === 5 ? { ...dancer, x: 40 } : dancer);
  assert.equal(transitionLine(threeTwo, [...swapped, d(6, 50, 90)]), "4 号和 5 号互换 · 6 号上场");
});

// 盲审第十轮 2.25：卡片上一句一行，窄卡片上不从编号中间折开。
test("the same line comes apart into its clauses: who went where, who came on, who left", () => {
  assert.deepEqual(transitionLines(null, threeTwo), ["开场"]);
  assert.deepEqual(transitionLines(threeTwo, threeTwo), []);
  const swapped = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, x: 60 } : dancer.id === 5 ? { ...dancer, x: 40 } : dancer);
  assert.deepEqual(transitionLines(threeTwo, [...swapped.filter((dancer) => dancer.id !== 1), d(6, 50, 90)]), ["4 号和 5 号互换", "6 号上场", "1 号下场"]);
  const line = [1, 2, 3, 4].map((id) => d(id, id * 20, 50));
  const split = line.map((dancer) => ({ ...dancer, y: dancer.id <= 2 ? 80 : 20 }));
  const parts = transitionLines(line, split);
  assert.equal(parts.length, 2, `each direction is a clause of its own, got ${parts}`);
  assert.ok(parts.every((part) => transitionLine(line, split).includes(part)), "the same words as in the single line");
});

// 审查 42 建议 3：前后排是相对叫法。一个人只是左右挪，别人上场站到他前面，不能写成他「换到后排」。
test("someone who only moved sideways is not said to have changed rows", () => {
  const line = [d(1, 30, 50), d(2, 50, 50), d(3, 70, 50)];
  const next = [d(1, 18, 50), d(2, 50, 50), d(3, 70, 50), d(4, 50, 80)];
  const text = transitionLine(line, next);
  assert.doesNotMatch(text, /后排|前排/, text);
  assert.match(text, /4 号上场/);
  assert.match(text, /1 号/);
  // 真的往前走了的人照旧写「换到前排」。
  const forward = threeTwo.map((dancer) => dancer.id === 2 ? { ...dancer, y: 65 } : dancer);
  assert.equal(transitionLine(threeTwo, forward), "2 号换到前排");
});

// 盲测第 2 轮 2.12：英文界面的编排谱卡片写「No. 2、3 to the front row」，并列的编号之间是中文顿号。
test("in English the numbers in a list are separated by a comma and a space, never by 「、」", () => {
  assert.equal(txList([2, 3]), "2、3");
  setTxLocale("en");
  try {
    assert.equal(txList([2, 3]), "2, 3");
    assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [3, 2] }), "No. 2, 3 to the front row");
    assert.equal(transitionSummaryText({ kind: "to-row", row: "back", ids: [4, 2] }), "No. 2, 4 to the back row");
    const lines = [
      transitionSummaryText({ kind: "to-row", row: "front", ids: [5, 1, 3, 2, 4, 6] }),
      transitionSummaryText({ kind: "to-row", row: "back", ids: [5, 1, 3, 2] }),
      transitionSummaryText({ kind: "directions", groups: [{ toward: "sides", ids: [1, 3] }] }),
      transitionSummaryText({ kind: "directions", groups: [{ toward: "front", ids: [1, 3, 4, 6, 7, 8] }] }),
      transitionSummaryText({ kind: "directions", groups: [{ toward: "back", ids: [5, 1, 2] }, { toward: "left", ids: [3, 4] }] }),
      transitionSummaryText({ kind: "swap", a: 5, b: 2 }),
      transitionSummaryText({ kind: "side", id: 3, side: "left" }),
      castChangeText({ entered: [6, 7], exited: [2, 1, 3, 4] }),
      transitionLine(threeTwo, [d(1, 30, 65), d(2, 50, 65), d(3, 70, 35), d(4, 40, 35), d(6, 60, 35), d(7, 80, 35)]),
    ];
    for (const line of lines) {
      assert.ok(line.length > 0);
      assert.doesNotMatch(line, /、/, line);
    }
    // 盲审第十轮 2.25：先写几个人，后半句「 and others (6 in all)」去掉，卡片上少占一行。
    assert.match(lines[0], /^6 dancers \(1, 2…\) /);
    assert.match(lines[7], /^No\. 6, 7 enter, /);
  } finally {
    setTxLocale("zh");
  }
  assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [3, 2] }), "2、3 号换到前排", "中文照旧用顿号");
});

test("English transition verbs agree with each group, including dancers labelled by their initials", () => {
  const jk = { ...d(2, 30, 50), name: "JK" };
  const four = d(4, 70, 50);
  const next = [d(1, 10, 50), d(3, 50, 50), { ...d(5, 90, 50), name: "V" }];
  const prev = [next[0], jk];
  setTxLocale("en");
  try {
    assert.equal(castChangeText({ entered: [3], exited: [2] }), "No. 3 enters, No. 2 leaves");
    assert.deepEqual(transitionLines(prev, next), ["No. 3, V enter", "JK leaves"]);
    assert.equal(transitionLine(next, prev), "JK enters, No. 3, V leave");
    assert.equal(castChangeText({ entered: [7], exited: [1, 2, 3, 4, 5, 6] }), "No. 7 enters, 6 dancers (1, 2…) leave");
    assert.equal(transitionLine([jk, four], [{ ...jk, x: 80 }, { ...four, x: 15 }]), "JK, No. 4 change sides");
    assert.equal(transitionSummaryText({ kind: "directions", groups: [{ toward: "sides", ids: [2] }] }), "No. 2 changes sides");
  } finally { setTxLocale("zh"); }
  assert.deepEqual(transitionLines(prev, next), ["3 号、V 上场", "JK 下场"]);
});

// 盲审第八轮 4.3 到 4.5、2.8：只看一个人时的那行字和小图对得上。
const saying = (prev: FormationDancer[], next: FormationDancer[], id: number, appearedBefore = false) =>
  dancerMoveText(summarizeDancerMove(prev, next, id, appearedBefore));

test("左右说的是舞台：站在中线左边就写左，不看在自己这一排里排第几", () => {
  // 1 前中、2 左、3 右、4 中间偏左 → 3 号走到中线左边、2 号旁边，1、4 号也往左挪。原来写「后排右 → 右侧」。
  const a = [d(1, 50, 70), d(2, 25, 45), d(3, 75, 45), d(4, 42, 45)];
  const b = [d(1, 20, 45), d(2, 25, 45), d(3, 38, 45), d(4, 12, 45)];
  assert.equal(saying(a, b, 3), "后排右 → 左侧");
  // 整排都在舞台右半边：没有谁是「前排左」。
  const right = [d(1, 60, 65), d(2, 70, 65), d(3, 80, 65), d(4, 50, 35), d(5, 58, 35)];
  assert.equal(saying(threeTwo, right, 1), "后排左 → 前排右");
});

test("排的叫法变了、自己没往那边走：不写成走到前排 / 后排", () => {
  // 开场大家站一排、2 号离观众最近；下一个是两排，2 号在前排，可他是往后退的。
  const intro = [d(1, 30, 78), d(2, 20, 80), d(3, 70, 78)];
  const verse = [d(1, 30, 35), d(2, 50, 65), d(3, 70, 35)];
  assert.equal(saying(intro, verse, 2), "往右走 · 前排中");
  assert.equal(saying(intro, verse, 1), "左侧 → 后排左", "真的往后退到后排的照旧说");
  assert.equal(saying(threeTwo, threeTwo.map((item) => item.id === 1 ? { ...item, y: 65 } : item), 1), "后排左 → 前排左");
});

test("走得远就说往哪边走，不叫「小幅调整」", () => {
  const at = (x: number, y: number) => [d(1, x, y), d(2, 30, 35), d(3, 70, 35)];
  assert.equal(saying(at(10, 65), at(32, 65), 1), "往右走 · 前排左");
  assert.equal(saying(at(98, 65), at(70, 65), 1), "往左走 · 前排右");
  assert.equal(saying(at(50, 60), at(50, 80), 1), "往前走 · 前排中");
  assert.equal(saying(at(50, 80), at(50, 60), 1), "往后退 · 前排中");
  assert.equal(saying(at(20, 65), at(28, 65), 1), "小幅调整 · 前排左");
  // 左右只差一点、正好跨过「左」和「中」的分界：他是往前走的，不写「左 → 中」。
  assert.equal(saying(at(44, 60), at(46, 80), 1), "往前走 · 前排中");
  // 一个人往左挪了几步、还站在右边：不写「换到左边」。
  assert.equal(transitionLine(at(90, 65), at(75, 65)), "1 号往左");
  assert.equal(transitionLine(at(70, 65), at(30, 65)), "1 号换到左边");
});

test("仅凭失跟时沿用的旧位置，不能断定上下场，仍显示其他人的正常变化", () => {
  const one = d(1, 30, 50);
  const held = { ...d(2, 50, 50), trackingState: "lost" as const, identityConfidence: 0 };
  const present = d(3, 70, 50);
  assert.equal(transitionLine([one], [one, held]), "");
  assert.deepEqual(transitionLines([one, held], [one]), []);
  assert.equal(saying([one], [one, held], 2), "这时没认出来");
  assert.equal(saying([one, held], [one], 2, true), "这时没认出来");
  // 两张卡上都有站位时仍说明编排谱里的移动，不把显示的走位当作上下场。
  assert.equal(summarizeDancerMove([one, d(2, 90, 50)], [one, held], 2).kind, "move");
  assert.equal(summarizeDancerMove([one, held], [one, held], 2).kind, "still");
  assert.deepEqual(summarizeDancerMove(null, [one, held], 2), { kind: "unconfirmed" });
  assert.equal(transitionLine([one], [one, held, present]), "3 号上场");
  assert.equal(transitionLine([one, held, present], [one]), "3 号下场");
  assert.equal(transitionLine([one, held], [one, { ...held, trackingState: "tracked" }]), "");
});

test("跳过了、已经下场的人写「已下场」，还没上过场的才写「未上场」", () => {
  const without = threeTwo.filter((item) => item.id !== 3);
  assert.equal(saying(threeTwo, without, 3, true), "下场");
  assert.equal(saying(without, without, 3, true), "已下场");
  assert.equal(saying(without, without, 3), "未上场");
  setTxLocale("en");
  try {
    assert.equal(saying(without, without, 3, true), "Off stage");
    assert.equal(saying(threeTwo, threeTwo.map((item) => item.id === 1 ? { ...item, y: 65 } : item), 1), "back row left → front row left");
  } finally { setTxLocale("zh"); }
});

// 盲审第九轮 2.2 / 1.5：4 号没动过，队形 1 的卡片写「上场：中间」，队形 2 的卡片却说他从「右侧」出发；横着走的人只写「左侧」「右侧」，
// 同排的人写「前排左」。
test("一个位置只有一个叫法：这张卡片的起点就是上一张卡片的终点", () => {
  const formations = [
    [d(1, 20, 50), d(2, 32, 50), d(3, 44, 50), d(4, 56, 50), d(5, 68, 50), d(6, 80, 50)],
    [d(1, 15, 36), d(2, 29, 50), d(3, 45, 64), d(4, 59, 64), d(5, 71, 50), d(6, 85, 36)],
    [d(1, 18, 18), d(2, 30.8, 30.8), d(3, 43.6, 43.6), d(4, 56.4, 56.4), d(5, 69.2, 69.2), d(6, 82, 82)],
    [d(2, 26, 61), d(1, 50, 61), d(3, 74, 61), d(4, 26, 39), d(5, 50, 39), d(6, 74, 39)],
    [d(1, 26, 39), d(2, 74, 61), d(3, 50, 39), d(4, 50, 61), d(5, 74, 39), d(6, 26, 61)],
  ];
  for (let id = 1; id <= 6; id += 1) {
    formations.forEach((next, index) => {
      const move = summarizeDancerMove(index ? formations[index - 1] : null, next, id);
      const here = summarizeDancerMove(null, next, id);
      assert.ok(here.kind === "enter");
      assert.deepEqual(move.kind === "still" ? move.at : move.kind === "enter" || move.kind === "move" ? move.to : null, here.to, `${id} 号到队形 ${index + 1}`);
      const before = index ? summarizeDancerMove(null, formations[index - 1], id) : null;
      if (move.kind === "move" && before?.kind === "enter") assert.deepEqual(move.from, before.to, `${id} 号从队形 ${index} 出发`);
    });
  }
  assert.equal(dancerMoveText(summarizeDancerMove(null, formations[0], 4)), "上场：中间");
  assert.equal(saying(formations[0], formations[1], 4), "往前走 · 前排右", "只往前走了，正好跨过「中」和「右」的分界");
  assert.equal(saying(formations[1], formations[2], 4), "往后退 · 中间", "圆圈还压着中线，不叫右侧");
  // 两个方阵之间横着走：和同排的人一样写清前后排。
  assert.equal(saying(formations[3], formations[4], 2), "前排左 → 前排右");
  assert.equal(saying([d(2, 74, 61), d(1, 50, 80), d(3, 26, 39)], [d(2, 26, 61), d(1, 50, 39), d(3, 74, 39)], 2), "往左走 · 前排左");
});

// 盲审第九轮 2.12：3、4 号站在最前面，1 号走到他们后面，写着「1 号换到前排」。
test("前面还站着人，就不叫前排", () => {
  const before = [d(1, 20, 38), d(2, 50, 55), d(3, 40, 90), d(4, 60, 90), d(5, 80, 38)];
  const behind = before.map((item) => item.id === 1 ? { ...item, x: 50, y: 78 } : item);
  assert.equal(transitionLine(before, behind), "1 号往前");
  assert.equal(saying(before, behind, 1), "后排左 → 中间");
  const beside = before.map((item) => item.id === 1 ? { ...item, x: 50, y: 86 } : item);
  assert.equal(transitionLine(before, beside), "1 号换到前排");
});

// 盲审第十轮 2.12：台上只剩一个原来的人时写着「整体后移 · 4、5 号等 4 人下场」，另外两个是谁看不出来。
test("五个人以内全写出来", () => {
  const six = [d(1, 50, 60), d(2, 20, 40), d(3, 35, 40), d(4, 50, 40), d(5, 65, 40)];
  assert.equal(transitionLine(six, [d(1, 50, 50)]), "1 号往后 · 2、3、4、5 号下场");
});

// 盲审第十轮 4.2、5.3：名字只有一两个字母的人（JK），圆点里写的就是 JK，说明里写「6 号」对不上是谁。
test("圆点里写的是名字的人，说明里也写那个；圆点里还是编号的照旧写编号", () => {
  const cast = (names: Record<number, string>, rows: Array<[number, number, number]>) => rows.map(([id, x, y]): FormationDancer => ({ id, name: names[id] ?? String(id), x, y }));
  const names = { 2: "JK", 3: "大伟", 6: "V" };
  const line = (rows: Array<[number, number]>, y: number) => rows.map(([id, dy]): [number, number, number] => [id, id * 14, y + dy]);
  // 1、2 往后，3、4 往前。
  const before = line([[1, 0], [2, 0], [3, 0], [4, 0]], 50);
  const crossed = line([[1, -20], [2, -20], [3, 20], [4, 20]], 50);
  assert.deepEqual(transitionLines(cast({}, before), cast({}, crossed)), ["3、4 号往前", "1、2 号往后"]);
  assert.deepEqual(transitionLines(cast(names, before), cast(names, crossed)), ["3、4 号往前", "1 号、JK 往后"], "大伟的圆点里写的是 3");
  assert.equal(transitionLine(cast(names, before), cast(names, crossed)), "3、4 号往前，1 号、JK 往后", "读屏名也一样");
  // 次序照编号排，和别人挨着时各写各的。
  assert.deepEqual(transitionLines(cast(names, before), cast(names, line([[1, 0], [2, -20], [3, -20], [4, 20]], 50))), ["4 号往前", "JK、3 号往后"]);
  // 上场、下场；人已经不在这个队形里，照上一个队形里的名字写。
  assert.deepEqual(transitionLines(cast(names, [[1, 20, 50], [2, 50, 50], [4, 80, 50]]), cast(names, [[1, 20, 50], [4, 80, 50], [6, 50, 80]])), ["V 上场", "JK 下场"]);
  // 互换、换到一侧。
  assert.equal(transitionLine(cast(names, [[2, 30, 50], [4, 70, 50], [5, 50, 80]]), cast(names, [[2, 70, 50], [4, 30, 50], [5, 50, 80]])), "JK 和 4 号互换");
  assert.equal(transitionLine(cast(names, [[1, 30, 50], [2, 70, 50], [5, 50, 80]]), cast(names, [[1, 70, 50], [2, 30, 50], [5, 50, 80]])), "1 号和 JK 互换");
  assert.equal(transitionLine(cast(names, [[2, 70, 50], [4, 50, 20], [5, 50, 80]]), cast(names, [[2, 30, 50], [4, 50, 20], [5, 50, 80]])), "JK 换到左边");
  // 六个人以上：先说到的两个里有他就写他。
  const seven = (from: number) => cast(names, [1, 2, 3, 4, 5, 6, 7].filter((id) => id >= from).map((id) => [id, id * 12, 50]));
  assert.equal(transitionLine(seven(7), seven(1)), "1 号、JK 等 6 人上场");
  assert.equal(transitionLine([], seven(2)), "JK、3 号等 6 人上场");
  // 「?」位不是一个人，不拿它的字。
  assert.doesNotMatch(transitionLine(cast(names, before), [...cast(names, crossed), { id: 9, name: "", x: 50, y: 90, unidentified: true }]), /\?/);
  // 编号起成数字名字的，也写圆点上看得到的那个；名字就是自己的编号，等于没起。
  assert.deepEqual(transitionLines(cast({ 1: "1", 2: "7" }, before), cast({ 1: "1", 2: "7" }, crossed)), ["3、4 号往前", "1 号、7 往后"]);

  setTxLocale("en");
  try {
    assert.deepEqual(transitionLines(cast(names, before), cast(names, crossed)), ["No. 3, 4 forward", "No. 1, JK back"]);
    assert.equal(transitionLine(cast(names, [[2, 30, 50], [4, 70, 50], [5, 50, 80]]), cast(names, [[2, 70, 50], [4, 30, 50], [5, 50, 80]])), "JK and No. 4 swap");
    assert.equal(transitionLine(seven(7), seven(1)), "6 dancers (1, JK…) enter");
    assert.equal(transitionLine([], seven(2)), "6 dancers (JK, 3…) enter");
  } finally { setTxLocale("zh"); }
});
