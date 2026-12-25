// 主人 2026-12-25（盲审第五轮 3.4）：换队员时，新来的人直接站到走的人的位置，其他人不动。
// 走一个、来一个是两步（先去掉，再加人）。去掉时剩下的人默认不动（同一天第七轮盲审后定的），也可以选「重新排匀」；
// 队形记下去掉之前谁站在哪，之后加人时新来的人顶上空位、其他人回到去掉之前的站位。中间有人被手动挪过，就不再顶上（免得盖掉手改）。
import assert from "node:assert/strict";
import test from "node:test";

import { refitAfterAdd, refitAfterRemove } from "../src/cv/formationRefit";
import { generateTemplate } from "../src/cv/formationTemplates";
import { addOptions, FILL_GAP_KEY, refitWithVacancies, removeOptions } from "../src/cv/vacatedSpots";
import { importProjectJSON } from "../src/services/projectStorage";
import type { Formation, FormationDancer } from "../src/types/formation";

const dancersOf = (templateId: string, n: number): FormationDancer[] => generateTemplate(templateId, n)!.map((slot, index) => ({
  id: index + 1, name: `${index + 1} 号`, color: "#336699", x: slot.x, y: slot.y, trackId: `dancer-${index + 1}`,
}));
const formation = (formationId: string, videoTime: number, dancers: FormationDancer[]): Formation => ({
  formationId, name: formationId, videoTime, dancers, isAIGenerated: true, isManuallyEdited: false,
});
const spots = (dancers: ReadonlyArray<FormationDancer>) => [...dancers].sort((a, b) => a.id - b.id)
  .map((d) => `${d.id}:${d.x.toFixed(1)},${d.y.toFixed(1)}`).join(" ");
/** 把一次批量增减人的结果写回去（和 REFIT_FORMATIONS 做的一样）。 */
const applied = (formations: Formation[], patches: ReturnType<typeof refitWithVacancies>["patches"]): Formation[] =>
  formations.map((item) => {
    const patch = patches.find((entry) => entry.formationId === item.formationId);
    if (!patch) return item;
    const { vacated: _old, ...rest } = item;
    return { ...rest, dancers: patch.dancers, ...(patch.vacated ? { vacated: patch.vacated } : {}) };
  });
const newcomer = { id: 3, name: "小雨", color: "#aa3344" };

function dance(): Formation[] {
  return [formation("a", 4, dancersOf("grid-3x2", 6)), formation("b", 14, dancersOf("v-6", 6)), formation("c", 24, dancersOf("row-6", 6))];
}

/** 去掉以后点了「重新排匀」（候选里的第二个）。 */
const evened = (start: Formation[], formationId: string, ids: number[]) => refitWithVacancies(start, formationId, "all", { kind: "remove", ids },
  removeOptions(start.find((item) => item.formationId === formationId)!.dancers, ids)[1].key);

test("去掉一个人，其他人默认都不动：手摆过的队形、别的队形都一样；「重新排匀」是第二个候选", () => {
  // 2 号被用户拖到了最右边。
  const mine = dancersOf("grid-3x2", 6).map((d) => d.id === 2 ? { ...d, x: 95, y: 70 } : d);
  const start = [formation("mine", 4, mine), ...dance().slice(1)];
  for (const dancers of [mine, start[1].dancers, start[2].dancers]) {
    const options = removeOptions(dancers, [4]);
    assert.equal(options[0].key, "keep-gap");
    assert.equal(spots(options[0].dancers), spots(dancers.filter((d) => d.id !== 4)));
    assert.equal(options[1].key, refitAfterRemove(dancers, [4])[0].key, "原来默认的那种摆法还在，排第二");
    assert.equal(options.length, refitAfterRemove(dancers, [4]).length);
  }
  const without = applied(start, refitWithVacancies(start, "mine", "all", { kind: "remove", ids: [4] }).patches);
  without.forEach((item, index) => assert.equal(spots(item.dancers), spots(start[index].dancers.filter((d) => d.id !== 4)), item.formationId));
  assert.notEqual(spots(applied(start, evened(start, "c", [4]).patches)[2].dancers), spots(without[2].dancers), "点了重新排匀才收拢");
});

test("整支舞去掉 3 号再整支舞加一人：新来的人站到 3 号原来的位置，其他人回到去掉之前的站位", () => {
  const start = dance();
  const removed = evened(start, "a", [3]);
  assert.equal(removed.patches.length, 3);
  const without = applied(start, removed.patches);
  assert.ok(without.every((item) => item.dancers.length === 5 && item.vacated), "每个队形都记下了去掉之前的站位");
  assert.ok(without.some((item, index) => spots(item.dancers) !== spots(start[index].dancers.filter((d) => d.id !== 3))), "fixture: 去掉时剩下的人被收拢过");

  const options = addOptions(without[0], newcomer);
  assert.equal(options[0].key, FILL_GAP_KEY, "顶上空位排第一个，是默认");
  assert.ok(options.length > 1, "别的摆法还在，可以改选");
  const added = refitWithVacancies(without, "a", "all", { kind: "add", dancer: newcomer }, FILL_GAP_KEY);
  const after = applied(without, added.patches);
  after.forEach((item, index) => {
    assert.equal(spots(item.dancers), spots(start[index].dancers), `${item.formationId}: 站位和去掉之前一样`);
    const three = item.dancers.find((d) => d.id === 3)!;
    assert.equal(three.name, "小雨");
    assert.equal(three.color, "#aa3344");
    assert.equal(three.trackId, "dancer-3", "编号没变：视频里 3 号位的人还是这个编号");
    assert.equal(item.vacated, undefined, "空位顶上了，不再记");
    assert.equal(added.patches[index].option.key, FILL_GAP_KEY);
  });
  // 原来的人排在前面、顺序不变，新来的人排在最后（和别的摆法一样）。
  assert.deepEqual(after[0].dancers.map((d) => d.id), [1, 2, 4, 5, 6, 3]);
});

test("去掉时留着空位：新来的人站到空位上，一个人都不用动", () => {
  const start = dance();
  const without = applied(start, refitWithVacancies(start, "b", "all", { kind: "remove", ids: [3] }, "keep-gap").patches);
  const added = refitWithVacancies(without, "b", "all", { kind: "add", dancer: newcomer });
  const after = applied(without, added.patches);
  after.forEach((item, index) => assert.equal(spots(item.dancers), spots(start[index].dancers)));
  assert.ok(added.patches.every((patch) => patch.option.key === FILL_GAP_KEY), "没指定摆法时默认就是顶上空位");
});

test("去掉之后有人被手动挪过：这个队形不再顶上空位，照常按摆法加人；没动过的队形照样顶上", () => {
  const start = dance();
  const without = applied(start, refitWithVacancies(start, "a", "all", { kind: "remove", ids: [3] }).patches);
  const moved = without.map((item) => item.formationId === "b"
    ? { ...item, dancers: item.dancers.map((d) => d.id === 1 ? { ...d, x: d.x + 9 } : d) } : item);
  assert.equal(addOptions(moved[1], newcomer).some((option) => option.key === FILL_GAP_KEY), false);
  assert.deepEqual(addOptions(moved[1], newcomer).map((option) => option.key), refitAfterAdd(moved[1].dancers, newcomer).map((option) => option.key));
  const after = applied(moved, refitWithVacancies(moved, "a", "all", { kind: "add", dancer: newcomer }, FILL_GAP_KEY).patches);
  assert.equal(spots(after[0].dancers), spots(start[0].dancers));
  assert.equal(spots(after[2].dancers), spots(start[2].dancers));
  assert.equal(after[1].dancers.length, 6);
  assert.equal(after[1].dancers.find((d) => d.id === 3)!.trackId, undefined, "照常加的人没有视频里的对应");
  assert.equal(after[1].vacated, undefined);
});

test("当前队形能顶上空位、用户却改选了别的摆法：别的队形也不顶上，各用各的默认摆法", () => {
  const start = dance();
  const without = applied(start, evened(start, "a", [3]).patches);
  const other = addOptions(without[0], newcomer).find((option) => option.key !== FILL_GAP_KEY)!;
  const added = refitWithVacancies(without, "a", "all", { kind: "add", dancer: newcomer }, other.key);
  assert.ok(added.patches.every((patch) => patch.option.key !== FILL_GAP_KEY));
  assert.equal(added.patches.find((patch) => patch.formationId === "a")!.option.key, other.key);
  assert.ok(applied(without, added.patches).every((item) => item.vacated === undefined && item.dancers.length === 6));
});

test("先后去掉两个人，再一个个加回来：各回各的位置；编号对不上的新人站第一个空位，不带视频里的对应", () => {
  const start = dance();
  const first = applied(start, refitWithVacancies(start, "c", "all", { kind: "remove", ids: [3] }).patches);
  const second = applied(first, refitWithVacancies(first, "c", "all", { kind: "remove", ids: [5] }).patches);
  assert.ok(second.every((item) => item.dancers.length === 4 && item.vacated!.before.length === 6), "记的还是最早那份站位");
  // 先加 5 号：站 5 号的位置，3 号的位置还空着、还记着。
  const five = applied(second, refitWithVacancies(second, "c", "all", { kind: "add", dancer: { id: 5, name: "5 号" } }).patches);
  five.forEach((item, index) => {
    assert.equal(spots(item.dancers), spots(start[index].dancers.filter((d) => d.id !== 3)));
    assert.ok(item.vacated);
  });
  const both = applied(five, refitWithVacancies(five, "c", "all", { kind: "add", dancer: newcomer }).patches);
  both.forEach((item, index) => {
    assert.equal(spots(item.dancers), spots(start[index].dancers));
    assert.equal(item.vacated, undefined);
  });
  // 新人用了一个没人用过的编号（7 号）：站到第一个空位（3 号的），视频里的 3 号不归他。
  const seven = applied(second, refitWithVacancies(second, "c", "this", { kind: "add", dancer: { id: 7, name: "7 号" } }).patches)[2];
  const placed = seven.dancers.find((d) => d.id === 7)!;
  const three = start[2].dancers.find((d) => d.id === 3)!;
  assert.deepEqual([placed.x, placed.y], [three.x, three.y]);
  assert.equal(placed.trackId, undefined);
});

test("没去掉过人的队形、去掉后又换过摆法的队形：加人和以前一样", () => {
  const start = dance();
  assert.deepEqual(addOptions(start[0], { id: 7, name: "7 号" }).map((option) => option.key), refitAfterAdd(start[0].dancers, { id: 7, name: "7 号" }).map((option) => option.key));
  const plain = refitWithVacancies(start, "a", "all", { kind: "add", dancer: { id: 7, name: "7 号" } });
  assert.ok(plain.patches.every((patch) => patch.vacated === undefined && patch.option.key !== FILL_GAP_KEY));
  // 记录读坏了（缺字段、坐标不是数）：当没有。
  const broken = { ...start[0], dancers: start[0].dancers.filter((d) => d.id !== 3), vacated: { before: "x", after: [{ id: 1 }] } } as unknown as Formation;
  assert.equal(addOptions(broken, newcomer).some((option) => option.key === FILL_GAP_KEY), false);
});

test("存下来再打开，空位的记录还在，还能顶上；形状读坏的去掉；旧作品没有这个字段，原样打开", () => {
  const file = (formations: unknown[]) => JSON.stringify({
    version: "2.0", project: { title: "t", bpm: 120, timeSignature: "4/4", dancerCount: 6 }, formations, formationMarkers: [],
  });
  const start = dance();
  const without = applied(start, refitWithVacancies(start, "a", "all", { kind: "remove", ids: [3] }).patches);
  const read = importProjectJSON(file(without))!;
  assert.deepEqual(read.formations[0].vacated, JSON.parse(JSON.stringify(without[0].vacated)));
  const back = addOptions(read.formations[0], newcomer)[0];
  assert.equal(back.key, FILL_GAP_KEY);
  assert.equal(spots(back.dancers), spots(start[0].dancers));
  const broken = importProjectJSON(file([{ ...without[0], vacated: { before: [{ id: 1, x: "a", y: 2 }], after: [] } }]))!;
  assert.equal("vacated" in broken.formations[0], false);
  assert.equal("vacated" in importProjectJSON(file([start[0]]))!.formations[0], false);
});
