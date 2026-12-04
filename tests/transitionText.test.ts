import assert from "node:assert/strict";
import test from "node:test";

import { summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { FormationDancer } from "../src/types/formation";
import { dancerMoveText, stagePositionText, transitionSummaryText } from "../src/utils/transitionText";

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
