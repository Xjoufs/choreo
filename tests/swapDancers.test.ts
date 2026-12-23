// 2026-11-18 人机交互审查：两个改错工具互相锁死、编辑页「交换位置」只换坐标。
// 现在对调编号直接交换两人站位，手动改动保留；可「仅此队形」或「从此起」。
import assert from "node:assert/strict";
import test from "node:test";

import { swapDancerPlacement } from "../src/cv/runCorrections";
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";
import type { Formation } from "../src/types/formation";

const formation = (id: string, time: number, edited = false): Formation => ({
  formationId: id, name: id, videoTime: time, isAIGenerated: true, isManuallyEdited: edited,
  dancers: [
    { id: 1, name: "1", color: "#111111", x: 10, y: 20, depthLayer: "front", trackId: "t1" },
    { id: 2, name: "2", color: "#222222", x: 60, y: 70, depthLayer: "back", trackId: "t2" },
    { id: 3, name: "3", x: 90, y: 90 },
  ],
});

function stateWith(formations: Formation[]): ChoreographyState {
  return { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations } };
}

test("swapDancerPlacement exchanges position and depth but keeps id, name and colour", () => {
  const out = swapDancerPlacement(formation("f", 0).dancers, 1, 2);
  assert.deepEqual(out[0], { id: 1, name: "1", color: "#111111", x: 60, y: 70, depthLayer: "back", trackId: "t2" });
  assert.deepEqual(out[1], { id: 2, name: "2", color: "#222222", x: 10, y: 20, depthLayer: "front", trackId: "t1" });
  assert.deepEqual(out[2], formation("f", 0).dancers[2]);
  assert.equal(swapDancerPlacement(out, 1, 9), out, "missing dancer: unchanged");
});

test("swap from a time changes that formation and every later one, keeps manual edits elsewhere, and can be undone", () => {
  const before = stateWith([formation("a", 1, true), formation("b", 5), formation("c", 9, true)]);
  const after = choreographyReducer(before, { type: "SWAP_DANCERS_FROM", payload: { time: 5, a: 1, b: 2 } });
  const [fa, fb, fc] = after.choreography.formations;
  assert.equal(fa, before.choreography.formations[0], "earlier formation untouched");
  assert.equal(fb.dancers[0].x, 60);
  assert.equal(fc.dancers[0].x, 60);
  assert.equal(fc.dancers[2].x, 90);
  assert.ok(fb.isManuallyEdited && fc.isManuallyEdited);
  const undone = choreographyReducer(after, { type: "UNDO_FORMATION_EDIT" });
  assert.deepEqual(undone.choreography.formations, before.choreography.formations);
});

test("swap in one formation only leaves the others alone; a no-op swap changes nothing", () => {
  const before = stateWith([formation("a", 1), formation("b", 5), formation("c", 9)]);
  const after = choreographyReducer(before, { type: "SWAP_DANCERS_FROM", payload: { time: 5, a: 1, b: 2, formationId: "b" } });
  assert.equal(after.choreography.formations[2], before.choreography.formations[2]);
  assert.equal(after.choreography.formations[1].dancers[1].x, 10);
  assert.equal(choreographyReducer(before, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 1 } }), before);
  assert.equal(choreographyReducer(before, { type: "SWAP_DANCERS_FROM", payload: { time: 0, a: 1, b: 7 } }), before);
});
