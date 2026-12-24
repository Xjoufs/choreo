import assert from "node:assert/strict";

import { parsePeopleInput, peopleStepperState, stepPeopleInput } from "../src/components/workflow/expectedPeople";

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
