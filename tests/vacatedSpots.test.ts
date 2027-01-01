// 主人 2026-12-25（盲审第五轮 3.4）：换队员时，新来的人直接站到走的人的位置，其他人不动。
// 走一个、来一个是两步（先去掉，再加人）。去掉时剩下的人默认不动（同一天第七轮盲审后定的），也可以选「重新排匀」；
// 队形记下去掉之前谁站在哪，之后加人时新来的人顶上空位、其他人回到去掉之前的站位。中间有人被手动挪过，就不再顶上（免得盖掉手改）。
import assert from "node:assert/strict";
import test from "node:test";

import { refitAfterAdd, refitAfterRemove } from "../src/cv/formationRefit";
import * as shapes from "../src/cv/formationShape";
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

test("新增保留方阵、手摆和贴边纵队，满排可另起一排，保存重开后原有位置和轨迹完整", () => {
  const row = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 8 + i * 6, y: 50 }));
  const cards = [
    formation("square", 1, dancersOf("grid-2x2", 4)),
    formation("manual", 3, dancersOf("grid-3x2", 6).map((d, i) => i === 0 ? { ...d, x: d.x + 1.45 } : d)),
    formation("edge", 5, row.map(d => ({ ...d, x: 99, y: d.x }))),
    formation("row", 7, row),
  ];
  const before = JSON.stringify(cards);
  const added = { id: 15, name: "新人", color: "#ff9966" };
  const batch = refitWithVacancies(cards, "square", "all", { kind: "add", dancer: added });
  assert.equal(batch.patches.length, cards.length);
  const reopened = importProjectJSON(JSON.stringify({ version: "2.0", project: { title: "加人" }, formations: applied(cards, batch.patches) }))!.formations;
  for (const [index, patch] of batch.patches.entries()) {
    const card = cards[index];
    const joined = patch.dancers[patch.dancers.length - 1];
    assert.deepEqual(patch.option, addOptions(card, added)[0]);
    assert.equal(patch.option.totalMove, 0);
    assert.deepEqual(patch.dancers.slice(0, -1), card.dancers);
    assert.notEqual(patch.dancers[0], card.dancers[0], "重排结果不能反向改写原卡和撤销历史");
    assert.equal(joined.id, 15);
    assert.equal(joined.color, added.color);
    assert.ok(joined.x >= 8 && joined.x <= 92 && joined.y >= 8 && joined.y <= 92);
    assert.ok(card.dancers.every(d => Math.hypot(joined.x - d.x, joined.y - d.y) >= 10));
    assert.equal(spots(reopened[index].dancers), spots(patch.dancers));
    assert.deepEqual(reopened[index].dancers.map(d => d.trackId), patch.dancers.map(d => d.trackId));
  }
  assert.equal(JSON.stringify(cards), before);
});

test("新增保留有间断的横排、纵队，优先填进中间，已满及编号在场仍跳过", () => {
  const row = [30, 50, 90].map((x, i) => ({ id: i + 1, name: String(i + 1), x, y: 60 }));
  const cards = [formation("row", 1, row), formation("column", 2, row.map(d => ({ ...d, x: 60, y: d.x }))),
    formation("full", 3, dancersOf("row-15", 15)), formation("present", 4, [{ id: 16, name: "16", x: 44, y: 44 }])];
  const batch = refitWithVacancies(cards, "row", "all", { kind: "add", dancer: { id: 16, name: "16" } });
  assert.equal(batch.skippedFull, 1);
  assert.deepEqual(batch.patches.map(p => p.formationId), ["row", "column"]);
  assert.deepEqual(batch.patches.map(({ dancers }) => {
    const last = dancers[dancers.length - 1];
    return [last.x, last.y];
  }), [[70, 60], [60, 70]]);
});

test("新增保留跨卡匿名借号位置，匿名腾号，显式新增才带新号", () => {
  const current = formation("a", 1, dancersOf("v-6", 6));
  const other = formation("b", 3, current.dancers.map((d, i) => i === 2 ? { ...d, id: 7, unidentified: true } : d));
  const result = refitWithVacancies([current, other], "a", "all", { kind: "add", dancer: { id: 7, name: "新人" } });
  const after = result.patches[1].dancers;
  assert.equal(after.length, 7);
  assert.ok(after[2].id < 0 && after[2].unidentified);
  assert.deepEqual(after.slice(0, 6).map(({x, y}) => [x, y]), other.dancers.map(({x, y}) => [x, y]));
  assert.deepEqual(after.filter(d => d.id === 7).map(d => d.name), ["新人"]);
});

test("同一张卡试删不同的人、列出加人选项和应用时只认一次原站位", t => {
  const card = formation("a", 4, dancersOf("grid-3x2", 6));
  const dancers = card.dancers;
  const fit = t.mock.method(shapes, "regularizeFormation");
  for (const dancer of dancers) {
    const options = refitAfterRemove(dancers, [dancer.id]);
    assert.ok(options.length >= 2 && options.every(o => !o.dancers.some(d => d.id === dancer.id)));
  }
  const change = { kind: "add" as const, dancer: { id: 7, name: "新人" } };
  const menu = addOptions(card, change.dancer);
  const applied = refitWithVacancies([card], "a", "this", change, menu[0].key);
  assert.deepEqual(applied.patches[0].option, menu[0]);
  assert.equal(fit.mock.callCount(), 1);
});

test("同一数组原地改坐标、编号、顺序、跟踪状态或人数会重认，换数组也不复用", t => {
  const dancers = dancersOf("grid-3x2", 6);
  const fit = t.mock.method(shapes, "regularizeFormation");
  const check = (count: number) => {
    assert.ok(refitAfterRemove(dancers, [6]).length > 0);
    assert.ok(refitAfterRemove(dancers, [6]).length > 0);
    assert.equal(fit.mock.callCount(), count);
  };
  check(1);
  dancers[0].x += 0.000001;
  check(2);
  dancers[1].y += 1;
  check(3);
  dancers[0].id = 10;
  check(4);
  dancers.reverse();
  check(5);
  dancers[1].trackingState = "lost";
  check(6);
  dancers.pop();
  check(7);
  refitAfterRemove(dancers.map(d => ({ ...d })), [6]);
  assert.equal(fit.mock.callCount(), 8);
  check(9);
});

test("只复用形状，候选用当下的姓名、颜色和轨迹，前次结果不影响下次", t => {
  const dancers = dancersOf("v-6", 6);
  const fit = t.mock.method(shapes, "regularizeFormation");
  const run = () => refitAfterRemove(dancers, [6]);
  const old = run();
  old[0].dancers[0].x = -200;
  Object.assign(dancers[0], { name: "新名字", color: "#aecc11", trackId: "replacement" });
  const fresh = run();
  for (const option of fresh) {
    const first = option.dancers.find(d => d.id === 1)!;
    assert.deepEqual([first.name, first.color, first.trackId], ["新名字", "#aecc11", "replacement"]);
    assert.ok(option.dancers.every(d => d.x >= 0));
  }
  assert.equal(fit.mock.callCount(), 1);
  assert.deepEqual(fresh, refitAfterRemove(dancers.map(d => ({ ...d })), [6]));
});

function dance(): Formation[] {
  return [formation("a", 4, dancersOf("grid-3x2", 6)), formation("b", 14, dancersOf("v-6", 6)), formation("c", 24, dancersOf("row-6", 6))];
}

/** 去掉以后点了「重新排匀」（候选里的第二个）。 */
const evened = (start: Formation[], formationId: string, ids: number[]) => refitWithVacancies(start, formationId, "all", { kind: "remove", ids },
  removeOptions(start.find((item) => item.formationId === formationId)!.dancers, ids)[1].key);

for (const change of [{ kind: "remove", ids: [6] }, { kind: "add", dancer: { id: 7, name: "小雨" } }] as const) {
  test(`整支舞指定摆法（${change.kind}）：同形状跟选、异形状默认，每张卡只认一次形状`, (t) => {
    const here = formation("here", 8, dancersOf("v-6", 6));
    const earlier = formation("earlier", 1, here.dancers.map(d => ({ ...d, x: 10 + d.x * 0.8, name: "前" + d.name })));
    const other = formation("other", 14, dancersOf("row-6", 6));
    const options = (card: Formation) => change.kind === "add"
      ? refitAfterAdd(card.dancers, change.dancer) : refitAfterRemove(card.dancers, change.ids);
    const chosen = options(here)[1];
    assert.notEqual(chosen.key, "keep-gap");
    const fallback = change.kind === "add" ? addOptions(other, change.dancer)[0] : options(other)[0];
    if (change.kind === "add") assert.deepEqual(fallback.dancers.slice(0, -1), other.dancers);
    const expected = [options(earlier).find(o => o.key === chosen.key), chosen, fallback];
    assert.ok(expected[0]);
    assert.notEqual(expected[2]!.key, chosen.key);

    const fit = t.mock.method(shapes, "regularizeFormation");
    const batch = refitWithVacancies([here, other, earlier], "here", "all", change, chosen.key);
    assert.deepEqual(batch.patches.map(p => p.option), expected);
    assert.equal(fit.mock.callCount(), 3);
  });
}

test("整支舞留空位时不再给每个队形拟合模板，站位与完整候选一致", (t) => {
  const cards = dance();
  const ids = [3, 3, 99];
  const expected = cards.map(card => refitAfterRemove(card.dancers, ids).find(item => item.key === "keep-gap")!);
  const even = removeOptions(cards[0].dancers, ids)[1].key;
  const fit = t.mock.method(shapes, "regularizeFormation");
  const change = { kind: "remove" as const, ids };
  const batch = refitWithVacancies(cards, "a", "all", change);
  assert.deepEqual(batch.patches.map(patch => patch.option), expected);
  assert.equal(fit.mock.callCount(), 0);
  const closed = refitWithVacancies(cards, "a", "all", change, even);
  assert.ok(fit.mock.callCount() > 0);
  assert.notEqual(closed.patches[0].option.key, "keep-gap");
});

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

test("去掉之后有人被手动挪过：这个队形不再顶上空位，保留手摆；没动过的队形照样顶上", () => {
  const start = dance();
  const without = applied(start, refitWithVacancies(start, "a", "all", { kind: "remove", ids: [3] }).patches);
  const moved = without.map((item) => item.formationId === "b"
    ? { ...item, dancers: item.dancers.map((d) => d.id === 1 ? { ...d, x: d.x + 9 } : d) } : item);
  assert.equal(addOptions(moved[1], newcomer).some((option) => option.key === FILL_GAP_KEY), false);
  assert.deepEqual(addOptions(moved[1], newcomer).map(option => spots(option.dancers)), refitAfterAdd(moved[1].dancers, newcomer).map(option => spots(option.dancers)), "原来的自由摆法也不动别人，不重复列");
  const after = applied(moved, refitWithVacancies(moved, "a", "all", { kind: "add", dancer: newcomer }, FILL_GAP_KEY).patches);
  assert.equal(spots(after[0].dancers), spots(start[0].dancers));
  assert.equal(spots(after[2].dancers), spots(start[2].dancers));
  assert.equal(after[1].dancers.length, 6);
  assert.deepEqual(after[1].dancers.slice(0, -1), moved[1].dancers, "原来的手摆逐人保留");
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

test("新编号占了第一个空位，重开后还可以顶另一个，不能把刚摆好的人重新排走", () => {
  const start = dance();
  const four = applied(start, refitWithVacancies(start, "a", "all", { kind: "remove", ids: [3, 5] }).patches);
  const five = applied(four, refitWithVacancies(four, "a", "all", { kind: "add", dancer: { id: 7, name: "新人" } }).patches);
  const read = importProjectJSON(JSON.stringify({ version: "2.0", project: { title: "补位" }, formations: five }))!.formations;
  const second = refitWithVacancies(read, "a", "all", { kind: "add", dancer: { id: 3, name: "补位" } });
  assert.equal(second.patches.length, 3);
  for (const [index, patch] of second.patches.entries()) {
    assert.equal(patch.option.key, FILL_GAP_KEY);
    assert.equal(patch.option.totalMove, 0);
    assert.equal(patch.vacated, undefined);
    const before = start[index].dancers;
    assert.equal(spots(patch.dancers), spots(before.map(d => ({ ...d, id: d.id === 3 ? 7 : d.id === 5 ? 3 : d.id }))));
    assert.equal(patch.dancers.find(d => d.id === 7)?.trackId, undefined);
    assert.equal(patch.dancers.find(d => d.id === 3)?.trackId, undefined);
    assert.deepEqual(read[index].vacated?.before.map(d => d.id), [1, 2, 7, 4, 5, 6]);
    assert.deepEqual(four[index].vacated?.before.map(d => d.id), [1, 2, 3, 4, 5, 6]);
  }
});

test("空位记录坐标越界或编号重复时不套用，原队形仍能完整打开", () => {
  const start = dance();
  const card = applied(start, refitWithVacancies(start, "a", "this", { kind: "remove", ids: [3] }).patches)[0];
  const { before, after } = card.vacated!;
  for (const bad of [
    { before: before.map(d => d.id === 3 ? { ...d, x: 300 } : d), after },
    { before: [...before, { ...before[0], x: 87 }], after },
    { before, after: [after[0], ...after] },
    { before, after: after.map(d => ({ ...d, y: -1 })) },
  ]) {
    const broken = { ...card, vacated: bad };
    const read = importProjectJSON(JSON.stringify({ version: "2.0", project: { title: "损坏" }, formations: [broken] }))!.formations[0];
    assert.equal(spots(read.dancers), spots(card.dancers));
    assert.equal(read.vacated, undefined);
    assert.ok(addOptions(broken, newcomer).every(option => option.key !== FILL_GAP_KEY));
  }
});

test("直接顶空位的队形不再计算重排，其他卡和候选菜单照常，坏坐标不强行补人", (t) => {
  const cards = dance();
  const four = applied(cards, refitWithVacancies(cards, "a", "all", { kind: "remove", ids: [3, 5] }).patches);
  const fit = t.mock.method(shapes, "regularizeFormation");
  const change = { kind: "add" as const, dancer: newcomer };
  const fills = refitWithVacancies(four, "a", "all", change);
  assert.deepEqual(fills.patches.map(p => p.option.key), Array(3).fill(FILL_GAP_KEY));
  assert.equal(fit.mock.callCount(), 0);
  assert.ok(addOptions(four[0], newcomer).length > 1);
  assert.ok(fit.mock.callCount() > 0);
  const invalid = { ...four[2], dancers: four[2].dancers.map(d => ({ ...d, x: Number.NaN })) };
  const mixed = refitWithVacancies([four[0], { ...four[1], vacated: undefined }, invalid], "a", "all", change);
  assert.deepEqual(mixed.patches.map(p => p.formationId), ["a", "b"]);
  assert.equal(mixed.patches[0].option.key, FILL_GAP_KEY);
  assert.notEqual(mixed.patches[1].option.key, FILL_GAP_KEY);
});

test("没去掉过人的队形、去掉后又换过摆法的队形：默认保留站位，原来的重排摆法仍可选", () => {
  const start = dance();
  const options = addOptions(start[0], { id: 7, name: "7 号" });
  assert.deepEqual(options[0].dancers.slice(0, -1), start[0].dancers);
  assert.deepEqual(options.slice(1), refitAfterAdd(start[0].dancers, { id: 7, name: "7 号" }));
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
