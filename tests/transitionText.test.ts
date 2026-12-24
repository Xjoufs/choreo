import assert from "node:assert/strict";
import test from "node:test";

import { summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { FormationDancer } from "../src/types/formation";
import { castChangeText, dancerMoveText, stagePositionText, transitionLine, transitionSummaryText } from "../src/text/transitionText";
import { setTxLocale, txList } from "../src/i18n/tx";

// 编排谱卡片上的那行字（.workflow/dec-delivery/20-design.md 2.2、2.3）。y 越大越靠前（观众在下方）。
const d = (id: number, x: number, y: number): FormationDancer => ({ id, name: String(id), x, y });
const threeTwo = [d(1, 30, 35), d(2, 50, 35), d(3, 70, 35), d(4, 40, 65), d(5, 60, 65)];

test("every kind of transition reads as one short line", () => {
  assert.equal(transitionSummaryText({ kind: "opening" }), "开场");
  assert.equal(transitionSummaryText({ kind: "none" }), "");
  assert.equal(transitionSummaryText({ kind: "rows-swapped" }), "前后排互换");
  assert.equal(transitionSummaryText({ kind: "to-row", row: "back", ids: [4, 2] }), "2、4 号换到后排");
  assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [5, 1, 3, 2] }), "1、2 号等 4 人换到前排");
  assert.equal(transitionSummaryText({ kind: "swap", a: 5, b: 2 }), "2 号和 5 号互换");
  assert.equal(transitionSummaryText({ kind: "side", id: 3, side: "left" }), "3 号换到左边");
  assert.equal(transitionSummaryText({ kind: "sides", ids: [1, 3] }), "1、3 号左右换位");
  assert.equal(transitionSummaryText({ kind: "shift", direction: "front" }), "整体前移");
  assert.equal(transitionSummaryText({ kind: "big" }), "大换位");
  assert.equal(transitionSummaryText({ kind: "adjust", ids: [4] }), "4 号挪了位置");
  assert.equal(transitionSummaryText({ kind: "adjust", ids: [5, 1] }), "1、5 号挪了位置");
});

test("the line agrees with the real summary of two formations", () => {
  assert.equal(transitionSummaryText(summarizeTransition(null, threeTwo)), "开场");
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, threeTwo)), "");
  const swapped = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, x: 60 } : dancer.id === 5 ? { ...dancer, x: 40 } : dancer);
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, swapped)), "4 号和 5 号互换");
  // 只有一个人往前挪了几步：说他挪了位置，不写「大换位」（审查 41-1b 必须改 3）。
  const nudged = threeTwo.map((dancer) => dancer.id === 4 ? { ...dancer, y: 73 } : dancer);
  assert.equal(transitionSummaryText(summarizeTransition(threeTwo, nudged)), "4 号挪了位置");
});

test("following one dancer: where from, where to, or why there is nothing to say", () => {
  assert.equal(stagePositionText({ row: "front", side: "left" }), "前排左");
  assert.equal(stagePositionText({ row: "back", side: "center" }), "后排中");
  assert.equal(stagePositionText({ row: "middle", side: "right" }), "右侧");
  assert.equal(dancerMoveText({ kind: "absent" }), "未上场");
  assert.equal(dancerMoveText({ kind: "exit" }), "下场");
  assert.equal(dancerMoveText({ kind: "enter", to: { row: "front", side: "center" } }), "上场：前排中");
  assert.equal(dancerMoveText({ kind: "still", at: { row: "back", side: "left" } }), "不动 · 后排左");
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
      transitionSummaryText({ kind: "to-row", row: "front", ids: [5, 1, 3, 2] }),
      transitionSummaryText({ kind: "to-row", row: "back", ids: [5, 1, 3, 2] }),
      transitionSummaryText({ kind: "sides", ids: [1, 3] }),
      transitionSummaryText({ kind: "sides", ids: [1, 3, 4, 6, 7] }),
      transitionSummaryText({ kind: "adjust", ids: [5, 1, 2] }),
      transitionSummaryText({ kind: "swap", a: 5, b: 2 }),
      transitionSummaryText({ kind: "side", id: 3, side: "left" }),
      castChangeText({ entered: [6, 7], exited: [2, 1, 3, 4] }),
      transitionLine(threeTwo, [d(1, 30, 65), d(2, 50, 65), d(3, 70, 35), d(4, 40, 35), d(6, 60, 35), d(7, 80, 35)]),
    ];
    for (const line of lines) {
      assert.ok(line.length > 0);
      assert.doesNotMatch(line, /、/, line);
    }
    assert.match(lines[0], /^dancers 1, 2 and others \(4 in all\)/);
    assert.match(lines[7], /^No\. 6, 7 enter, /);
  } finally {
    setTxLocale("zh");
  }
  assert.equal(transitionSummaryText({ kind: "to-row", row: "front", ids: [3, 2] }), "2、3 号换到前排", "中文照旧用顿号");
});
