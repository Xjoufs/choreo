import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import {
  isProjectMirrored, mirrorDancers, mirrorTimeline, mirrorX, parseMirrorPreferences, withProjectMirrored,
} from "../src/cv/mirrorView";
import type { Formation } from "../src/types/formation";

const formation = (id: string, time: number, positions: Array<[number, number]>): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: time, isAIGenerated: false, isManuallyEdited: true,
  dancers: positions.map(([x, y], index) => ({ id: index + 1, name: String(index + 1), x, y })),
});

test("mirroring swaps stage left and right and leaves front/back alone", () => {
  assert.equal(mirrorX(20), 80);
  assert.equal(mirrorX(50), 50);
  const [one, two] = mirrorDancers([{ id: 1, name: "A", x: 10, y: 30, color: "#f00" }, { id: 2, name: "B", x: 90, y: 70 }]);
  assert.deepEqual(one, { id: 1, name: "A", x: 90, y: 30, color: "#f00" });
  assert.deepEqual(two, { id: 2, name: "B", x: 10, y: 70 });
});

test("off returns the very same timeline; on never changes the stored formations", () => {
  const formations = [formation("a", 2, [[20, 40], [70, 60]]), formation("b", 6, [[60, 40], [30, 60]])];
  const before = JSON.stringify(formations);
  const timeline = buildFormationTimeline(formations, undefined);
  assert.equal(mirrorTimeline(timeline, false), timeline);
  const flipped = mirrorTimeline(timeline, true);
  assert.deepEqual(flipped[0].dancers.map((dancer) => [dancer.x, dancer.y]), [[80, 40], [30, 60]]);
  assert.equal(JSON.stringify(formations), before, "saved data untouched");
  assert.deepEqual(timeline[0].dancers.map((dancer) => dancer.x), [20, 70], "the unmirrored timeline untouched");
});

test("moves on a mirrored timeline are the mirror image of the original moves", () => {
  const timeline = buildFormationTimeline([formation("a", 2, [[20, 40]]), formation("b", 6, [[60, 40]])], undefined);
  const time = 5;
  const plain = stageAtTime(timeline, time);
  const flipped = stageAtTime(mirrorTimeline(timeline, true), time);
  assert.equal(flipped.phase, "move");
  assert.deepEqual(flipped.moves[0].from, { x: 80, y: 40 });
  assert.deepEqual(flipped.moves[0].to, { x: 40, y: 40 });
  assert.ok(Math.abs(flipped.dancers[0].x - (100 - plain.dancers[0].x)) < 1e-9);
});

test("the per-project choice is remembered per project and survives bad storage", () => {
  assert.deepEqual(parseMirrorPreferences(null), {});
  assert.deepEqual(parseMirrorPreferences("not json"), {});
  assert.deepEqual(parseMirrorPreferences("[1,2]"), {});
  assert.deepEqual(parseMirrorPreferences('{"p1":true,"p2":"yes","p3":false}'), { p1: true });
  let prefs = withProjectMirrored({}, "p1", true);
  prefs = withProjectMirrored(prefs, "p2", true);
  assert.equal(isProjectMirrored(prefs, "p1"), true);
  assert.equal(isProjectMirrored(prefs, "p3"), false);
  prefs = withProjectMirrored(prefs, "p1", false);
  assert.deepEqual(prefs, { p2: true });
});
