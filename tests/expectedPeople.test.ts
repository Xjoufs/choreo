import assert from "node:assert/strict";

import { bestVideoText, parsePeopleInput, peopleAdvice, peopleStepperState, stepPeopleInput } from "../src/components/workflow/expectedPeople";

// 「几位舞者？」卡片的 −/+。
assert.equal(parsePeopleInput("6", 15), 6);
assert.equal(parsePeopleInput("30", 15), null);
assert.equal(stepPeopleInput("6", 1, 15), "7");
assert.equal(stepPeopleInput("6", -1, 15), "5");
assert.equal(stepPeopleInput("15", 1, 15), "15");
assert.equal(stepPeopleInput("1", -1, 15), "1");
assert.equal(stepPeopleInput("", 1, 15), "1");
assert.equal(stepPeopleInput("", -1, 15), "");
assert.equal(stepPeopleInput("abc", 1, 15), "1");

// 2026-12-24 盲审第二轮：填 30（超出上限）报错后点「＋」，人数变成 1。6 个人的舞会被当成 1 个人去识别。
// 现在超出范围的数按 −/+ 都回到最近的能用的数。
assert.equal(stepPeopleInput("30", 1, 15), "15");
assert.equal(stepPeopleInput("30", -1, 15), "15");
assert.equal(stepPeopleInput(" 30 ", 1, 15), "15");
assert.equal(stepPeopleInput("0", 1, 15), "1");
assert.equal(stepPeopleInput("0", -1, 15), "1");
assert.deepEqual(peopleStepperState("30", 15), { canDecrement: true, canIncrement: true });
assert.deepEqual(peopleStepperState("15", 15), { canDecrement: true, canIncrement: false });
assert.deepEqual(peopleStepperState("1", 15), { canDecrement: false, canIncrement: true });
assert.deepEqual(peopleStepperState("", 15), { canDecrement: false, canIncrement: true });

// 盲审第十轮 1.9：人数超过建议时说一声，不拦着；没超过（或还没填）时也写着几个人以内最准，这一句一直占着位置，按钮不跳。
assert.equal(peopleAdvice(null), "5 人以内认得最准。");
assert.equal(peopleAdvice(5), "5 人以内认得最准。");
assert.equal(peopleAdvice(6), "6 人也能识别，只是人越多越容易认错（5 人以内最准）。出来的队形请多看几眼。");
assert.match(bestVideoText(), /舞者 5 人以内、服装容易区分、手机固定、画面明亮、20 秒以上/);
