import assert from "node:assert/strict";
import test from "node:test";
import { harness, press, tap } from "./support/formationEditorHarness.mjs";
const spots = (h) => h.state.choreography.formations[0].dancers.map((d) => [d.x, d.y]);
const drag = (h, from, to) => { h.handlers.onPanResponderGrant(h.point(...from)); h.handlers.onPanResponderMove(h.point(...to), {}); h.render(); h.handlers.onPanResponderRelease(h.point(...to)); h.render(); };
const ten = () => Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 5 + i * 10, y: 30 + (i % 3) * 15 }));
const row = () => { const h = harness({ workspace: true, dancers: ten() }); press(h, "舞者"); press(h, "全选"); press(h, "队形"); press(h, "横排"); press(h, "开启对齐网格"); return h; };
test("row straight back keeps x", () => {
  const h = row(); const before = spots(h); const depth = h.state.formationEditHistoryPast.length;
  const held = before[4];
  drag(h, held, [held[0] + 1.2, held[1] - 27]);
  const after = spots(h);
  assert.deepEqual(after.map((p) => p[0]), before.map((p) => p[0]));
  assert.ok(after.every((p) => p[1] === 20), JSON.stringify(after));
  assert.equal(h.state.formationEditHistoryPast.length, depth + 1);
  press(h, "撤销"); assert.deepEqual(spots(h), before);
});
test("small wobble that lands on the same line is no edit", () => {
  const h = row(); const before = spots(h); const depth = h.state.formationEditHistoryPast.length;
  const held = before[4];
  drag(h, held, [held[0] + 0.5, held[1] - 2.5]);
  assert.deepEqual(spots(h), before);
  assert.equal(h.state.formationEditHistoryPast.length, depth);
});
test("diagonal group drag lands held on crossing; single unchanged", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 33, y: 42 }, { id: 2, name: "2", x: 53, y: 42 }] });
  tap(h, 33, 42); tap(h, 53, 42); press(h, "开启对齐网格");
  drag(h, [33, 42], [45, 55]);
  assert.deepEqual(spots(h), [[50, 60], [70, 60]].map((p, i) => i === 0 ? spots(h)[0] : spots(h)[1]));
  assert.deepEqual(spots(h)[0].map((v) => v % 10), [0, 0]);
  const one = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 33, y: 42 }] });
  press(one, "开启对齐网格"); drag(one, [33, 42], [34, 62]);
  assert.deepEqual(spots(one), [[30, 60]]);
});
test("added formation gets shape name once shape is known", () => {
  const h = harness({ screen: true });
  h.dispatch({ type: "INSERT_FORMATION", payload: { formationId: "n", name: "新队形 0:50", videoTime: 50, dancers: [1,2,3,4,5,6].map((id) => ({ id, name: String(id), x: id * 13, y: [20, 70, 45, 30, 80, 55][id - 1] })), isAIGenerated: false, isManuallyEdited: true } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "n", dancers: [1,2,3,4,5,6].map((id) => ({ id, name: String(id), x: 20 + (id - 1) * 12, y: 50 })) } });
  const named = () => h.state.choreography.formations.find((f) => f.formationId === "n").name;
  assert.equal(named(), "新队形 0:50 · 一排");
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "n", startTime: 55, endTime: 58 } });
  assert.equal(named(), "新队形 0:55 · 一排");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" }); h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(named(), "新队形 0:50");
});
