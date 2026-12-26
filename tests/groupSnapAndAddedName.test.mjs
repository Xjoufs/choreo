// 盲审第八轮 4.16（一排人一起拖，对齐网格把整排横着挪歪）和 2.9 / 3.20（对着视频加的队形看不出是第几个）。
import assert from "node:assert/strict";
import test from "node:test";

import { harness, press, tap } from "./support/formationEditorHarness.mjs";

const spots = (h) => h.state.choreography.formations[0].dancers.map((dancer) => [dancer.x, dancer.y]);
const depth = (h) => h.state.formationEditHistoryPast.length;
function drag(h, from, to) {
  h.handlers.onPanResponderGrant(h.point(...from));
  h.handlers.onPanResponderMove(h.point(...to), {});
  h.render();
  h.handlers.onPanResponderRelease(h.point(...to));
  h.render();
}
/** 十个人排成一横排、全选着、开着对齐网格：他们的横坐标不在格线上。 */
function row() {
  const dancers = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: String(i + 1), x: 5 + i * 10, y: 30 + (i % 3) * 15 }));
  const h = harness({ workspace: true, dancers });
  for (const label of ["舞者", "全选", "队形", "横排", "开启对齐网格"]) press(h, label);
  return h;
}

test("开着对齐网格把一排人往后拖：横着一点不动，前后落到格线上，一次撤销就回去", () => {
  const h = row();
  const before = spots(h);
  const steps = depth(h);
  const held = before[4];
  drag(h, held, [held[0] + 1.2, held[1] - 27]);
  const after = spots(h);
  assert.deepEqual(after.map(([x]) => x), before.map(([x]) => x));
  assert.ok(after.every(([, y]) => y === 20), JSON.stringify(after));
  assert.equal(depth(h), steps + 1);
  press(h, "撤销");
  assert.deepEqual(spots(h), before);
});

test("手指只抖了一下、还落在原来那条格线上：不算改动", () => {
  const h = row();
  const before = spots(h);
  const steps = depth(h);
  drag(h, before[4], [before[4][0] + 0.5, before[4][1] - 2.5]);
  assert.deepEqual(spots(h), before);
  assert.equal(depth(h), steps);
});

test("斜着拖两个人：按住的那个落到格线交点上；只拖一个人时两个方向照旧都对齐", () => {
  const h = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 33, y: 42 }, { id: 2, name: "2", x: 53, y: 42 }] });
  for (const label of ["舞者", "全选", "关闭工具面板", "开启对齐网格"]) press(h, label);
  drag(h, [33, 42], [44, 56]);
  assert.deepEqual(spots(h), [[40, 60], [60, 60]]);
  drag(h, [40, 60], [46, 82]);
  assert.deepEqual(spots(h), [[50, 80], [70, 80]], "挪得少的那个方向也过了半格：两个方向都对齐");
  const one = harness({ workspace: true, dancers: [{ id: 1, name: "1", x: 33, y: 42 }] });
  press(one, "开启对齐网格");
  drag(one, [33, 42], [34, 62]);
  assert.deepEqual(spots(one), [[30, 60]]);
});

test("照旁边的队形原样复制出来的，名字当场就带上形状，不写「新加」；认不出形状的不带", () => {
  const h = harness({ screen: true });
  const add = (formationId, videoTime, spot) => {
    h.dispatch({ type: "INSERT_FORMATION", payload: { formationId, name: `新队形 0:${videoTime}`, videoTime, isAIGenerated: false, isManuallyEdited: true,
      dancers: [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: String(id), ...spot(id) })) } });
    const { name, shape } = h.state.choreography.formations.find((formation) => formation.formationId === formationId);
    return [name, shape];
  };
  const ring = h.load("src/cv/formationTemplates.ts").generateTemplate("circle-6", 6);
  assert.deepEqual(add("ring", 48, (id) => ring[id - 1]), ["新队形 0:48 · 圆形", "circle"]);
  assert.deepEqual(add("loose", 52, (id) => ({ x: id * 13, y: [20, 70, 45, 30, 80, 55][id - 1] })), ["新队形 0:52", undefined]);
});

test("对着视频加的队形，摆出认得的形状以后名字带上形状；改时间、撤销都跟着", () => {
  const six = (spot) => [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: String(id), ...spot(id) }));
  const h = harness({ screen: true });
  h.dispatch({ type: "INSERT_FORMATION", payload: { formationId: "n", name: "新队形 0:50", videoTime: 50, isAIGenerated: false, isManuallyEdited: true,
    dancers: six((id) => ({ x: id * 13, y: [20, 70, 45, 30, 80, 55][id - 1] })) } });
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "n", dancers: six((id) => ({ x: 20 + (id - 1) * 12, y: 50 })) } });
  const name = () => h.state.choreography.formations.find((formation) => formation.formationId === "n").name;
  assert.equal(name(), "新队形 0:50 · 一排");
  h.dispatch({ type: "SET_FORMATION_RANGE", payload: { formationId: "n", startTime: 55, endTime: 58 } });
  assert.equal(name(), "新队形 0:55 · 一排");
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  h.dispatch({ type: "UNDO_FORMATION_EDIT" });
  assert.equal(name(), "新队形 0:50");
  // 人起的名字不动。
  h.dispatch({ type: "RENAME_FORMATION", payload: { formationId: "n", name: "新队形 副歌" } });
  const renamed = name();
  h.dispatch({ type: "UPDATE_FORMATION_DANCERS", payload: { formationId: "n", dancers: six((id) => ({ x: 20 + (id - 1) * 12, y: 40 })) } });
  assert.equal(name(), renamed);
});
