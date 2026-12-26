import assert from "node:assert/strict";
import test from "node:test";

import { refitAcrossFormations } from "../src/cv/formationRefit";
import { countOthersMoved } from "../src/cv/refitMoves";
import type { Formation, FormationDancer } from "../src/types";

const dancers = (points: ReadonlyArray<[number, number]>): FormationDancer[] =>
  points.map(([x, y], index) => ({ id: index + 1, name: `${index + 1}号`, x, y }));

// 盲测第 2 轮 3.1：「整支舞都加」把别的队形里原有的人重排了，提示只说「已给 7 个队形加上 7 号」；
// 当前队形没人动，提示却说「已重新排匀」。提示要照前后站位说话，数在这里数。
test("重排前后原来的人挪了几个：新加的、去掉的不算，取整的零头不算", () => {
  const before = dancers([[20, 50], [40, 50], [60, 50]]);
  const same = before.map((d) => ({ ...d }));
  assert.deepEqual(countOthersMoved(before, [...same, { id: 9, x: 80, y: 50 }]), { moved: 0, stayed: 3 }, "只多了一个人");
  assert.deepEqual(countOthersMoved(before, same.slice(0, 2)), { moved: 0, stayed: 2 }, "只少了一个人");
  assert.deepEqual(countOthersMoved(before, same.map((d) => (d.id === 2 ? { ...d, x: 45 } : d))), { moved: 1, stayed: 2 });
  assert.deepEqual(countOthersMoved(before, same.map((d) => ({ ...d, x: d.x + 0.004, y: d.y - 0.004 }))), { moved: 0, stayed: 3 }, "取整的零头不算挪动");
  assert.deepEqual(countOthersMoved([], [{ id: 1, x: 50, y: 50 }]), { moved: 0, stayed: 0 }, "空队形里放第一个人");
});

test("旧档里借用正编号的「?」位，不会被当成后来加进来的那个编号的人", () => {
  const before = [{ id: 1, x: 20, y: 50 }, { id: 2, x: 60, y: 50, unidentified: true }];
  // 加进 2 号：「?」位改用负编号留在原地，2 号站到别处。2 号是新加的，不算「原来的人被挪了」。
  const after = [{ id: 1, x: 20, y: 50 }, { id: -1, x: 60, y: 50, unidentified: true }, { id: 2, x: 80, y: 50 }];
  assert.deepEqual(countOthersMoved(before, after), { moved: 0, stayed: 1 });
});

test("批量加人：散开的队形里原来的人不动，方阵里原来的人被挪开，数得出来", () => {
  const mk = (id: string, videoTime: number, list: FormationDancer[]): Formation => ({
    formationId: id, name: id, videoTime, dancers: list, isAIGenerated: false, isManuallyEdited: true,
  });
  const loose = mk("here", 10, dancers([[12, 80], [47, 21], [88, 55], [30, 44]]));
  const square = mk("square", 20, dancers([[40, 40], [60, 40], [40, 60], [60, 60]]));
  const batch = refitAcrossFormations([loose, square], "here", "all", { kind: "add", dancer: { id: 5, name: "5号" } });
  assert.deepEqual(batch.patches.map((patch) => patch.formationId), ["here", "square"]);
  const moved = (source: Formation) => countOthersMoved(source.dancers, batch.patches.find((patch) => patch.formationId === source.formationId)!.dancers);
  assert.deepEqual(moved(loose), { moved: 0, stayed: 4 }, "当前队形里没人动");
  assert.ok(moved(square).moved > 0, "方阵加到 5 人，原来的人被重排");
  assert.equal(moved(square).moved + moved(square).stayed, 4);
});
