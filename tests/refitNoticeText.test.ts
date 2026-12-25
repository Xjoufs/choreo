// 盲测第 2 轮 3.1：增减人后的那句提示要照实说——别的队形里原有的人被挪了要说出来，
// 当前队形没人动就不能说「已重新排匀」。
import assert from "node:assert/strict";
import test from "node:test";

import { setTxLocale } from "../src/i18n/tx";
import { describeRefit, type RefitOutcome } from "../src/text/refitNoticeText";

const outcome = (over: Partial<RefitOutcome>): RefitOutcome => ({
  kind: "add", scope: "this", optionKey: "free-even", optionLabel: "重新排匀",
  changedCount: 1, skippedFull: 0, rearrangedCount: 0, othersHere: { moved: 0, stayed: 0 }, ...over,
});

test("整支舞 / 从此往后：有几个队形里原来的人被挪了，说出来；一个都没有时不提", () => {
  assert.equal(describeRefit(outcome({ scope: "all", changedCount: 7, rearrangedCount: 5 }), "7 号"),
    "已给 7 个队形加上 7 号，其中 5 个队形里原来的人也被挪了位置，可撤销。");
  assert.equal(describeRefit(outcome({ scope: "from-here", changedCount: 3, rearrangedCount: 0 }), "7 号"),
    "已给 3 个队形加上 7 号，可撤销。");
  assert.equal(describeRefit(outcome({ scope: "all", changedCount: 7, rearrangedCount: 2, skippedFull: 1 }), "7 号"),
    "已给 7 个队形加上 7 号，其中 2 个队形里原来的人也被挪了位置，可撤销。有 1 个队形已满 15 人，没加。");
  assert.equal(describeRefit(outcome({ kind: "remove", scope: "all", changedCount: 4, rearrangedCount: 3 }), "2 号"),
    "已从 4 个队形去掉 2 号，其中 3 个队形里剩下的人也被挪了位置，可撤销。");
  assert.equal(describeRefit(outcome({ kind: "remove", scope: "all", changedCount: 4, optionKey: "keep-gap" }), "2 号"),
    "已从 4 个队形去掉 2 号，可撤销。");
});

test("仅此队形：有人被挪才说「已重新排匀」；没人动说没动；空队形里放第一个人只说加了", () => {
  assert.equal(describeRefit(outcome({ othersHere: { moved: 2, stayed: 3 } }), "7 号"), "已加 7 号，已重新排匀。");
  assert.equal(describeRefit(outcome({ othersHere: { moved: 0, stayed: 6 } }), "7 号"), "已加 7 号，其他人没动。");
  assert.equal(describeRefit(outcome({ othersHere: { moved: 0, stayed: 0 } }), "1 号"), "已加 1 号。");
  assert.equal(describeRefit(outcome({ kind: "remove", othersHere: { moved: 1, stayed: 3 } }), "2 号"), "已去掉 2 号，已重新排匀。");
  assert.equal(describeRefit(outcome({ kind: "remove", othersHere: { moved: 0, stayed: 4 } }), "2 号"), "已去掉 2 号，其他人没动。");
  assert.equal(describeRefit(outcome({ kind: "remove", optionKey: "keep-gap", othersHere: { moved: 0, stayed: 4 } }), "2 号"), "已去掉 2 号，留着空位。");
  // 换成标准队形时说的是变成了什么队形，本来就不谈排匀。
  assert.equal(describeRefit(outcome({ optionKey: "rows-3-3", optionLabel: "方阵", othersHere: { moved: 4, stayed: 1 } }), "6 号"), "已加 6 号，队形变成「方阵」。");
  assert.equal(describeRefit(outcome({ kind: "rearrange", optionKey: "v-5", optionLabel: "V 字形" }), ""), "已换成「V 字形」，可撤销。");
});

// 主人 2026-12-25：换队员时新来的人顶上走的人的位置。其他人回到原位不叫「被挪了位置」。
test("顶上空位：说站在刚才去掉的人的位置；其他人回去了还是没动，照实说", () => {
  const fill = (over: Partial<RefitOutcome>) => outcome({ optionKey: "fill-gap", optionLabel: "顶上空位", filledCount: 1, ...over });
  assert.equal(describeRefit(fill({ othersHere: { moved: 4, stayed: 1 } }), "3 号"), "已加 3 号，站在刚才去掉的人的位置，其他人回到去掉之前的站位。");
  assert.equal(describeRefit(fill({ othersHere: { moved: 0, stayed: 5 } }), "3 号"), "已加 3 号，站在刚才去掉的人的位置，其他人没动。");
  assert.equal(describeRefit(fill({ scope: "all", changedCount: 7, filledCount: 7, rearrangedCount: 6 }), "3 号"),
    "已给 7 个队形加上 3 号，站在刚才去掉的人的位置，其他人回到去掉之前的站位，可撤销。");
  assert.equal(describeRefit(fill({ scope: "all", changedCount: 7, filledCount: 7, rearrangedCount: 0, skippedFull: 1 }), "3 号"),
    "已给 7 个队形加上 3 号，站在刚才去掉的人的位置，其他人没动，可撤销。有 1 个队形已满 15 人，没加。");
  // 只有一部分队形顶上（别的队形没去掉过人，照常重排）：用原来那句，数得出几个队形里的人动了。
  assert.equal(describeRefit(fill({ scope: "all", changedCount: 7, filledCount: 5, rearrangedCount: 6 }), "3 号"),
    "已给 7 个队形加上 3 号，其中 6 个队形里原来的人也被挪了位置，可撤销。");
});

test("英文界面也说同样的事", () => {
  setTxLocale("en");
  try {
    assert.equal(describeRefit(outcome({ scope: "all", changedCount: 7, rearrangedCount: 5 }), "No. 7"),
      "Added No. 7 to 7 formations. In 5 of them the dancers already there were moved too. You can undo this.");
    assert.equal(describeRefit(outcome({ othersHere: { moved: 0, stayed: 6 } }), "No. 7"), "Added No. 7; nobody else was moved.");
    assert.equal(describeRefit(outcome({ othersHere: { moved: 0, stayed: 0 } }), "No. 1"), "Added No. 1.");
  } finally {
    setTxLocale("zh");
  }
});
